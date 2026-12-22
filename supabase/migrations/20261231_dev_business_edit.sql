-- Developer dashboard: editing a business that is already set up. Safe to run more than once.
-- Needs 20261223 .. 20261230 first. Nothing changes for a business until a developer acts.
-- Every function checks that the caller is a developer, and every one of them needs the owner or finance role.
-- Each change writes a clear line to platform_audit_log (DEVICES_CHANGED, STATUS_CHANGED, SHOP_RENAMED, KICK_ALL, PAYMENT_EDIT, PAYMENT_VOID).
--
--   1) dev_set_devices      change the number of devices a business pays for, choose which devices stay signed in, optionally record a top-up
--   2) dev_set_status       suspend, reactivate, cancel or put back on trial, with a reason
--   3) dev_rename_shop      rename a shop (the business name shown everywhere is its first shop)
--   4) dev_kick_all_seats   sign every device of a business out at once
--   5) dev_edit_payment     fix the amount, receipt number or note of a cash payment recorded by mistake
--   6) dev_void_payment     cancel a cash payment, and optionally move the paid-until date back

-- 1) DEVICES -----------------------------------------------------------------------------------------------------------------
-- p_keep   devices (platform_seats ids) the developer wants to stay signed in when the number is reduced. Anything not listed is
--          signed out first, oldest activity first. Never signs out more devices than needed.
-- p_topup  { amount, reference, note, currency }: the money taken for the extra devices. It is stored as a payment but it does NOT move the
--          paid-until date, and it is not linked to the subscription so the "renewals due" estimate keeps using the real plan payment.
create or replace function public.dev_set_devices(p_org uuid, p_devices int, p_reason text default null, p_keep uuid[] default null, p_topup jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.platform_subscriptions;
  v_old int;
  v_active int;
  v_over int;
  v_out int := 0;
  v_amount numeric := coalesce(nullif(p_topup->>'amount', '')::numeric, 0);
  v_ref text := nullif(btrim(coalesce(p_topup->>'reference', '')), '');
  v_pay uuid;
  x record;
begin
  perform public.qs_dev_guard(true);
  if p_devices is null or p_devices not between 1 and 500 then raise exception 'Devices must be from 1 to 500.'; end if;
  select * into s from public.platform_subscriptions where organization_id = p_org for update;
  if not found then raise exception 'Set up the subscription first.'; end if;
  v_old := s.devices_allowed;
  if v_amount < 0 then raise exception 'The top-up amount cannot be negative.'; end if;
  if v_amount > 0 and v_ref is null then raise exception 'Enter the receipt or reference number for the top-up.'; end if;

  perform pg_advisory_xact_lock(hashtext('seats:' || p_org::text));      -- same lock as a device signing in
  update public.platform_subscriptions set devices_allowed = p_devices, updated_at = now() where id = s.id returning * into s;

  if s.status in ('trial', 'active') then
    select count(*) into v_active from public.platform_seats where seat_owner = p_org and revoked_at is null;
    v_over := v_active - p_devices;
    if v_over > 0 then
      for x in select id from public.platform_seats where seat_owner = p_org and revoked_at is null
                order by (p_keep is not null and id = any (p_keep)) asc, last_seen_at asc limit v_over loop
        update public.platform_seats set revoked_at = now(), revoked_reason = 'Signed out: the number of devices was reduced' where id = x.id;
        v_out := v_out + 1;
      end loop;
    end if;
  end if;

  if v_amount > 0 then
    begin
      insert into public.platform_payments (organization_id, subscription_id, mode, source, amount, currency, reference, status, devices, period_months,
                                            paid_at, recorded_by, note)
      values (p_org, null, s.mode, 'cash', v_amount, coalesce(nullif(p_topup->>'currency', ''), 'KES'), v_ref, 'paid', p_devices, null,
              now(), auth.uid(), 'Extra devices top-up (' || v_old || ' to ' || p_devices || ')' || coalesce(' | ' || nullif(btrim(coalesce(p_topup->>'note', '')), ''), ''))
      returning id into v_pay;
    exception when unique_violation then
      raise exception 'The reference % is already recorded.', v_ref;
    end;
  end if;

  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'DEVICES_CHANGED', 'platform_subscriptions', s.id::text,
          jsonb_build_object('organization_id', p_org, 'from', v_old, 'to', p_devices, 'reason', nullif(btrim(coalesce(p_reason, '')), ''),
                             'signed_out', v_out, 'topup', case when v_amount > 0 then v_amount end, 'topup_payment', v_pay));
  return jsonb_build_object('from', v_old, 'to', p_devices, 'signed_out', v_out, 'topup_payment', v_pay,
                            'subscription', to_jsonb(s), 'state', public.org_billing_state(p_org));
end $$;
grant execute on function public.dev_set_devices(uuid, int, text, uuid[], jsonb) to authenticated;

-- 2) STATUS ------------------------------------------------------------------------------------------------------------------
create or replace function public.dev_set_status(p_org uuid, p_status text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.platform_subscriptions;
  v_old text;
  v_trial timestamptz;
  v_days int;
begin
  perform public.qs_dev_guard(true);
  if p_status not in ('trial', 'active', 'suspended', 'cancelled') then raise exception 'Unknown status.'; end if;
  select * into s from public.platform_subscriptions where organization_id = p_org for update;
  if not found then raise exception 'Set up the subscription first.'; end if;
  v_old := s.status;
  if v_old = p_status then raise exception 'It is already %.', p_status; end if;
  if p_status = 'active' and s.current_period_end is null and s.source <> 'complimentary' then
    raise exception 'Set the paid-until date on the Subscription tab first, or record a payment.';
  end if;
  v_trial := s.trial_ends_at;
  if p_status = 'trial' and (v_trial is null or v_trial < now()) then
    select coalesce((value #>> '{}')::int, 14) into v_days from public.platform_settings where key = 'default_trial_days';
    v_trial := now() + make_interval(days => coalesce(v_days, 14));
  end if;
  update public.platform_subscriptions set status = p_status, trial_ends_at = v_trial, updated_at = now() where id = s.id returning * into s;

  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'STATUS_CHANGED', 'platform_subscriptions', s.id::text,
          jsonb_build_object('organization_id', p_org, 'from', v_old, 'to', p_status, 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  return jsonb_build_object('subscription', to_jsonb(s), 'state', public.org_billing_state(p_org));
end $$;
grant execute on function public.dev_set_status(uuid, text, text) to authenticated;

-- 3) RENAME A SHOP -----------------------------------------------------------------------------------------------------------
create or replace function public.dev_rename_shop(p_shop uuid, p_name text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_old text;
  v_org uuid;
begin
  perform public.qs_dev_guard(true);
  if char_length(v_name) not between 2 and 80 then raise exception 'A name needs 2 to 80 characters.'; end if;
  select s.name, public.qs_shop_org(s.id) into v_old, v_org from public.shops s where s.id = p_shop;
  if not found then raise exception 'That shop does not exist.'; end if;
  if v_old is not distinct from v_name then return v_name; end if;
  update public.shops set name = v_name where id = p_shop;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'SHOP_RENAMED', 'shops', p_shop::text,
          jsonb_build_object('organization_id', v_org, 'from', v_old, 'to', v_name));
  return v_name;
end $$;
grant execute on function public.dev_rename_shop(uuid, text) to authenticated;

-- 4) SIGN EVERY DEVICE OUT ---------------------------------------------------------------------------------------------------
-- The devices sign out completely the next time they check in, like dev_kick_seat. Returns how many were signed out.
create or replace function public.dev_kick_all_seats(p_org uuid, p_reason text default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.qs_dev_guard(true);
  perform pg_advisory_xact_lock(hashtext('seats:' || p_org::text));
  update public.platform_seats set revoked_at = now(), revoked_reason = 'Signed out by support' where seat_owner = p_org and revoked_at is null;
  get diagnostics n = row_count;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'KICK_ALL', 'platform_seats', p_org::text,
          jsonb_build_object('organization_id', p_org, 'signed_out', n, 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  return n;
end $$;
grant execute on function public.dev_kick_all_seats(uuid, text) to authenticated;

-- 5) FIX A CASH PAYMENT ------------------------------------------------------------------------------------------------------
-- Only payments you recorded by hand (source cash) that are still paid. Online payments are Paystack's record and are never edited here.
-- This changes the record only: it does not move the paid-until date (use the Subscription tab for that, or void the payment).
create or replace function public.dev_edit_payment(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.platform_payments;
  v_amount numeric;
  v_ref text;
  o public.platform_payments;
begin
  perform public.qs_dev_guard(true);
  select * into o from public.platform_payments where id = p_id for update;
  if not found then raise exception 'That payment does not exist.'; end if;
  if o.source <> 'cash' then raise exception 'Only payments recorded by hand can be edited.'; end if;
  if o.status <> 'paid' then raise exception 'Only a paid payment can be edited.'; end if;
  v_amount := case when p ? 'amount' then nullif(p->>'amount', '')::numeric else o.amount end;
  v_ref := case when p ? 'reference' then nullif(btrim(coalesce(p->>'reference', '')), '') else o.reference end;
  if v_amount is null or v_amount < 0 then raise exception 'Enter an amount of 0 or more.'; end if;
  if v_ref is null then raise exception 'The receipt or reference number cannot be empty.'; end if;
  begin
    update public.platform_payments set amount = v_amount, reference = v_ref,
           note = case when p ? 'note' then nullif(btrim(coalesce(p->>'note', '')), '') else note end
     where id = p_id returning * into r;
  exception when unique_violation then
    raise exception 'The reference % is already recorded.', v_ref;
  end;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'PAYMENT_EDIT', 'platform_payments', p_id::text,
          jsonb_build_object('organization_id', o.organization_id,
                             'amount', jsonb_build_array(o.amount, r.amount), 'reference', jsonb_build_array(o.reference, r.reference)));
  return to_jsonb(r) - 'raw';
end $$;
grant execute on function public.dev_edit_payment(uuid, jsonb) to authenticated;

-- 6) CANCEL A CASH PAYMENT ---------------------------------------------------------------------------------------------------
-- The payment stays in the list as "Refunded" (never deleted) and no longer counts as income.
-- p_rollback also moves the paid-until date back to where it was before this payment. That is only allowed for the payment that set the
-- current paid-until date (the latest one), otherwise the dates would no longer add up.
create or replace function public.dev_void_payment(p_id uuid, p_rollback boolean default false, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o public.platform_payments;
  s public.platform_subscriptions;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_end timestamptz;
begin
  perform public.qs_dev_guard(true);
  select * into o from public.platform_payments where id = p_id for update;
  if not found then raise exception 'That payment does not exist.'; end if;
  if o.source <> 'cash' then raise exception 'Only payments recorded by hand can be cancelled here. Refund online payments in Paystack.'; end if;
  if o.status <> 'paid' then raise exception 'This payment is already %.', o.status; end if;

  if p_rollback then
    select * into s from public.platform_subscriptions where organization_id = o.organization_id for update;
    if not found or o.period_to is null or o.period_from is null then
      raise exception 'This payment did not move the paid-until date, so there is nothing to move back.';
    end if;
    if s.current_period_end is null or abs(extract(epoch from (s.current_period_end - o.period_to))) > 2 then
      raise exception 'This is not the payment that set the current paid-until date. Cancel it without moving the date, then fix the date on the Subscription tab.';
    end if;
    v_end := o.period_from;
    update public.platform_subscriptions set current_period_end = v_end, updated_at = now() where id = s.id;
  end if;

  update public.platform_payments set status = 'refunded', note = coalesce(note || ' | ', '') || 'Cancelled' || coalesce(': ' || v_reason, '') where id = p_id;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'PAYMENT_VOID', 'platform_payments', p_id::text,
          jsonb_build_object('organization_id', o.organization_id, 'amount', o.amount, 'reference', o.reference, 'rolled_back_to', v_end, 'reason', v_reason));
  return jsonb_build_object('payment_id', p_id, 'paid_until', v_end, 'state', public.org_billing_state(o.organization_id));
end $$;
grant execute on function public.dev_void_payment(uuid, boolean, text) to authenticated;

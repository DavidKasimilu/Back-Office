-- ============================================================================
-- Platform step 4: onboarding, cash payments, free days, discounts.
-- Safe to run again. Needs 20261223, 20261224 and 20261225 first.
-- Every function checks that the caller is a developer, and writes need the owner or finance role.
-- ============================================================================

-- Manual onboarding checklist ticks, one row per business.
create table if not exists public.platform_onboarding (
  organization_id uuid primary key,
  steps           jsonb not null default '{}'::jsonb,
  updated_at      timestamptz not null default now()
);
alter table public.platform_onboarding enable row level security;
drop policy if exists platform_onboarding_dev_all on public.platform_onboarding;
create policy platform_onboarding_dev_all on public.platform_onboarding for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

create or replace function public.dev_set_onboarding(p_org uuid, p_step text, p_done boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.qs_dev_guard(true);
  if p_step is null or p_step !~ '^[a-z_]{1,40}$' then raise exception 'Unknown step.'; end if;
  insert into public.platform_onboarding (organization_id, steps) values (p_org, jsonb_build_object(p_step, coalesce(p_done, false)))
  on conflict (organization_id) do update set steps = public.platform_onboarding.steps || jsonb_build_object(p_step, coalesce(p_done, false)), updated_at = now()
  returning steps into r;
  return r;
end $$;
grant execute on function public.dev_set_onboarding(uuid, text, boolean) to authenticated;

-- A payment taken outside the Back Office channel (cash, bank, M-PESA to you directly).
-- It is recorded, and the paid-until date moves forward by the months paid for.
create or replace function public.dev_record_payment(p_org uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.platform_subscriptions;
  v_months int;
  v_amount numeric;
  v_ref text := nullif(btrim(coalesce(p->>'reference', '')), '');
  v_from timestamptz;
  v_to timestamptz;
  v_id uuid;
begin
  perform public.qs_dev_guard(true);
  select * into s from public.platform_subscriptions where organization_id = p_org;
  if not found then raise exception 'Set up the subscription first, then record the payment.'; end if;
  if s.status in ('suspended', 'cancelled') then raise exception 'This subscription is %. Change its status first.', s.status; end if;
  v_months := coalesce(nullif(p->>'period_months', '')::int, s.period_months);
  v_amount := coalesce(nullif(p->>'amount', '')::numeric, 0);
  if v_months not between 1 and 60 then raise exception 'Months must be from 1 to 60.'; end if;
  if v_amount < 0 then raise exception 'The amount cannot be negative.'; end if;
  if v_ref is null then raise exception 'Enter the receipt or reference number.'; end if;

  v_from := case when s.status = 'active' and s.current_period_end is not null and s.current_period_end > now() then s.current_period_end else now() end;
  v_to := v_from + make_interval(months => v_months);

  begin
    insert into public.platform_payments (organization_id, subscription_id, mode, source, amount, currency, reference, status, devices, period_months,
                                          period_from, period_to, paid_at, recorded_by, note)
    values (p_org, s.id, s.mode, 'cash', v_amount, coalesce(nullif(p->>'currency', ''), 'KES'), v_ref, 'paid', s.devices_allowed, v_months,
            v_from, v_to, coalesce(nullif(p->>'paid_at', '')::timestamptz, now()), auth.uid(), nullif(p->>'note', ''))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'The reference % is already recorded.', v_ref;
  end;

  update public.platform_subscriptions set
    status = 'active', source = 'cash', period_months = v_months,
    current_period_start = case when s.status = 'active' and s.current_period_end > now() then s.current_period_start else v_from end,
    current_period_end = v_to, updated_at = now()
  where id = s.id;

  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'CASH_PAYMENT', 'platform_payments', v_id::text,
          jsonb_build_object('organization_id', p_org, 'amount', v_amount, 'months', v_months, 'reference', v_ref, 'until', v_to));
  return jsonb_build_object('payment_id', v_id, 'period_from', v_from, 'period_to', v_to, 'state', public.org_billing_state(p_org));
end $$;
grant execute on function public.dev_record_payment(uuid, jsonb) to authenticated;

-- Free operation time: pushes the trial end (trial) or the paid-until date (active) forward.
create or replace function public.dev_grant_free_days(p_org uuid, p_days int, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s public.platform_subscriptions;
  v_id uuid;
  v_until timestamptz;
begin
  perform public.qs_dev_guard(true);
  if p_days is null or p_days not between 1 and 3650 then raise exception 'Days must be from 1 to 3650.'; end if;
  select * into s from public.platform_subscriptions where organization_id = p_org;
  if not found then raise exception 'Set up the subscription first.'; end if;
  if s.status in ('suspended', 'cancelled') then raise exception 'This subscription is %. Change its status first.', s.status; end if;

  if s.status = 'trial' then
    v_until := greatest(now(), coalesce(s.trial_ends_at, now())) + make_interval(days => p_days);
    update public.platform_subscriptions set trial_ends_at = v_until, updated_at = now() where id = s.id;
  else
    v_until := greatest(now(), coalesce(s.current_period_end, now())) + make_interval(days => p_days);
    update public.platform_subscriptions set current_period_end = v_until, current_period_start = coalesce(current_period_start, now()), updated_at = now() where id = s.id;
  end if;

  insert into public.platform_free_grants (organization_id, days, reason, granted_by) values (p_org, p_days, nullif(btrim(coalesce(p_reason, '')), ''), auth.uid()) returning id into v_id;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'FREE_DAYS', 'platform_free_grants', v_id::text,
          jsonb_build_object('organization_id', p_org, 'days', p_days, 'until', v_until, 'reason', p_reason));
  return jsonb_build_object('until', v_until, 'state', public.org_billing_state(p_org));
end $$;
grant execute on function public.dev_grant_free_days(uuid, int, text) to authenticated;

-- A time-limited discount for the next payments (for example 20% off the next 3 renewals).
create or replace function public.dev_add_discount(p_org uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_kind text := p->>'kind';
  v_value numeric := nullif(p->>'value', '')::numeric;
  v_id uuid;
begin
  perform public.qs_dev_guard(true);
  if not exists (select 1 from public.shops s where public.qs_shop_org(s.id) = p_org) then raise exception 'That business does not exist.'; end if;
  if v_kind not in ('percent', 'fixed') then raise exception 'Choose percent or fixed amount.'; end if;
  if v_value is null or v_value <= 0 then raise exception 'The discount must be more than 0.'; end if;
  if v_kind = 'percent' and v_value > 100 then raise exception 'A percent discount cannot be more than 100.'; end if;
  insert into public.platform_discounts (organization_id, kind, value, ends_at, renewals_left, reason, created_by)
  values (p_org, v_kind, v_value, nullif(p->>'ends_at', '')::timestamptz, nullif(p->>'renewals_left', '')::int, nullif(btrim(coalesce(p->>'reason', '')), ''), auth.uid())
  returning id into v_id;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'DISCOUNT_ADD', 'platform_discounts', v_id::text, p || jsonb_build_object('organization_id', p_org));
  return v_id;
end $$;
grant execute on function public.dev_add_discount(uuid, jsonb) to authenticated;

create or replace function public.dev_remove_discount(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.qs_dev_guard(true);
  delete from public.platform_discounts where id = p_id;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'DISCOUNT_REMOVE', 'platform_discounts', p_id::text, null);
end $$;
grant execute on function public.dev_remove_discount(uuid) to authenticated;

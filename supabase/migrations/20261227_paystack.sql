-- ============================================================================
-- Platform step 5: Paystack payments.
-- Safe to run again. Needs 20261223 to 20261226 first.
-- The edge functions use the service role; clients and developers cannot call the money functions directly.
-- ============================================================================

-- The saved card (Paystack authorization) used for automatic renewals. One per business and mode.
create table if not exists public.platform_paystack_customers (
  organization_id    uuid not null,
  mode               text not null check (mode in ('test', 'live')),
  customer_code      text,
  authorization_code text,
  email              text,
  brand              text,
  last4              text,
  exp                text,
  reusable           boolean not null default false,
  updated_at         timestamptz not null default now(),
  primary key (organization_id, mode)
);
alter table public.platform_paystack_customers enable row level security;
drop policy if exists platform_paystack_customers_dev on public.platform_paystack_customers;
create policy platform_paystack_customers_dev on public.platform_paystack_customers for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

-- The price the server charges. The amount never comes from the browser.
create or replace function public.platform_compute_price(p_org uuid, p_months int default null, p_devices int default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.platform_subscriptions;
  v_months int;
  v_devices int;
  v_price numeric;
  v_cur text;
  v_pd numeric;
  v_base numeric;
  v_total numeric;
  v_ids jsonb := '[]'::jsonb;
  d record;
begin
  select * into s from public.platform_subscriptions where organization_id = p_org;
  if not found then raise exception 'No subscription for this business.'; end if;
  v_months := coalesce(p_months, s.period_months);
  v_devices := coalesce(p_devices, s.devices_allowed);
  select coalesce(s.price_per_device_month, pr.price_per_device_month), coalesce(pr.currency, 'KES') into v_price, v_cur
    from (select 1) x left join public.platform_pricing pr on pr.mode = s.mode;
  if v_price is null then raise exception 'The % price is not set.', s.mode; end if;
  select discount_percent into v_pd from public.platform_pricing_periods where mode = s.mode and months = v_months and active;
  if not found then raise exception 'A % month period is not offered.', v_months; end if;
  v_base := v_price * v_devices * v_months;
  v_total := v_base * (1 - v_pd / 100) * (1 - s.discount_percent / 100);
  for d in select * from public.platform_discounts
            where organization_id = p_org and (ends_at is null or ends_at > now()) and (renewals_left is null or renewals_left > 0)
            order by created_at loop
    v_total := case d.kind when 'percent' then v_total * (1 - d.value / 100) else v_total - d.value end;
    v_ids := v_ids || to_jsonb(d.id);
  end loop;
  v_total := greatest(round(v_total, 2), 0);
  return jsonb_build_object('mode', s.mode, 'currency', v_cur, 'price_per_device', v_price, 'devices', v_devices, 'months', v_months,
    'base', round(v_base, 2), 'period_discount', v_pd, 'client_discount', s.discount_percent, 'discount_ids', v_ids, 'total', v_total);
end $$;
revoke all on function public.platform_compute_price(uuid, int, int) from public, anon, authenticated;
grant execute on function public.platform_compute_price(uuid, int, int) to service_role;

-- What the signed-in client sees in the Back Office before paying.
create or replace function public.my_billing_quote(p_months int default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.platform_compute_price(public.my_org_id(), p_months, null) - 'discount_ids'
$$;
revoke all on function public.my_billing_quote(int) from public, anon;
grant execute on function public.my_billing_quote(int) to authenticated;

-- A payment that was started and is waiting for Paystack.
create or replace function public.platform_create_pending(p_org uuid, p_reference text, p_amount numeric, p_currency text, p_months int, p_devices int, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare s public.platform_subscriptions; v_id uuid;
begin
  select * into s from public.platform_subscriptions where organization_id = p_org;
  if not found then raise exception 'No subscription for this business.'; end if;
  insert into public.platform_payments (organization_id, subscription_id, mode, source, amount, currency, reference, status, devices, period_months, note)
  values (p_org, s.id, s.mode, 'paystack', p_amount, p_currency, p_reference, 'pending', p_devices, p_months, p_note) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.platform_create_pending(uuid, text, numeric, text, int, int, text) from public, anon, authenticated;
grant execute on function public.platform_create_pending(uuid, text, numeric, text, int, int, text) to service_role;

-- Paystack confirmed the money. Safe to call many times: the second call changes nothing.
create or replace function public.platform_apply_payment(p_reference text, p_mode text, p_amount_minor bigint, p_currency text, p_raw jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pay public.platform_payments;
  s public.platform_subscriptions;
  v_from timestamptz;
  v_to timestamptz;
begin
  select * into pay from public.platform_payments where mode = p_mode and source = 'paystack' and reference = p_reference for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'unknown_reference'); end if;
  if pay.status = 'paid' then return jsonb_build_object('ok', true, 'already', true); end if;
  if round(pay.amount * 100)::bigint <> p_amount_minor or upper(pay.currency) <> upper(coalesce(p_currency, pay.currency)) then
    update public.platform_payments set status = 'failed', raw = p_raw, note = coalesce(note || ' | ', '') || 'Amount or currency did not match' where id = pay.id;
    return jsonb_build_object('ok', false, 'error', 'amount_mismatch');
  end if;
  select * into s from public.platform_subscriptions where organization_id = pay.organization_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'no_subscription'); end if;

  v_from := case when s.status = 'active' and s.current_period_end is not null and s.current_period_end > now() then s.current_period_end else now() end;
  v_to := v_from + make_interval(months => coalesce(pay.period_months, s.period_months));

  update public.platform_payments set status = 'paid', paid_at = now(), period_from = v_from, period_to = v_to, raw = p_raw where id = pay.id;
  update public.platform_subscriptions set
    status = case when s.status in ('suspended', 'cancelled') then s.status else 'active' end,
    source = 'paystack', period_months = coalesce(pay.period_months, s.period_months),
    current_period_start = case when s.status = 'active' and s.current_period_end > now() then s.current_period_start else v_from end,
    current_period_end = v_to, updated_at = now()
  where id = s.id;
  update public.platform_discounts set renewals_left = renewals_left - 1
    where organization_id = pay.organization_id and renewals_left > 0 and (ends_at is null or ends_at > now());
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (null, 'paystack', 'PAYSTACK_PAYMENT', 'platform_payments', pay.id::text,
          jsonb_build_object('organization_id', pay.organization_id, 'amount', pay.amount, 'reference', p_reference, 'until', v_to));
  return jsonb_build_object('ok', true, 'period_to', v_to, 'organization_id', pay.organization_id, 'state', public.org_billing_state(pay.organization_id));
end $$;
revoke all on function public.platform_apply_payment(text, text, bigint, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_apply_payment(text, text, bigint, text, jsonb) to service_role;

create or replace function public.platform_fail_payment(p_reference text, p_mode text, p_raw jsonb) returns void
language sql security definer set search_path = public as $$
  update public.platform_payments set status = 'failed', raw = p_raw
   where mode = p_mode and source = 'paystack' and reference = p_reference and status = 'pending';
$$;
revoke all on function public.platform_fail_payment(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_fail_payment(text, text, jsonb) to service_role;

create or replace function public.platform_save_card(p_org uuid, p_mode text, p jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.platform_paystack_customers (organization_id, mode, customer_code, authorization_code, email, brand, last4, exp, reusable)
  values (p_org, p_mode, p->>'customer_code', p->>'authorization_code', p->>'email', p->>'brand', p->>'last4', p->>'exp', coalesce((p->>'reusable')::boolean, false))
  on conflict (organization_id, mode) do update set customer_code = excluded.customer_code, authorization_code = excluded.authorization_code,
    email = excluded.email, brand = excluded.brand, last4 = excluded.last4, exp = excluded.exp, reusable = excluded.reusable, updated_at = now();
$$;
revoke all on function public.platform_save_card(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_save_card(uuid, text, jsonb) to service_role;

-- Businesses whose card should be charged now: active on Paystack, a reusable card saved, ending within p_days (or just ended).
create or replace function public.platform_due_renewals(p_days int default 2) returns table (organization_id uuid, mode text, authorization_code text, email text, months int, devices int, period_end timestamptz)
language sql stable security definer set search_path = public as $$
  select s.organization_id, s.mode, c.authorization_code, c.email, s.period_months, s.devices_allowed, s.current_period_end
    from public.platform_subscriptions s
    join public.platform_paystack_customers c on c.organization_id = s.organization_id and c.mode = s.mode and c.reusable and c.authorization_code is not null
   where s.status = 'active' and s.source = 'paystack'
     and s.current_period_end <= now() + make_interval(days => p_days)
     and s.current_period_end > now() - interval '30 days'
     and not exists (select 1 from public.platform_payments p where p.organization_id = s.organization_id and p.source = 'paystack' and p.status = 'pending' and p.created_at > now() - interval '1 day')
     and (select count(*) from public.platform_payments p where p.organization_id = s.organization_id and p.source = 'paystack' and p.status = 'failed' and p.created_at > s.current_period_end - interval '3 days') < 3
$$;
revoke all on function public.platform_due_renewals(int) from public, anon, authenticated;
grant execute on function public.platform_due_renewals(int) to service_role;

-- Who is calling the edge function? (service role only)
create or replace function public.platform_caller(p_uid uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'developer', (select pa.role from public.platform_admins pa where pa.user_id = p_uid and not coalesce(pa.disabled, false)),
    'organization_id', (select nullif(to_jsonb(p)->>'organization_id', '')::uuid from public.profiles p where p.id = p_uid),
    'is_admin', coalesce((select lower(coalesce(to_jsonb(p)->>'role', '')) in ('admin', 'owner') from public.profiles p where p.id = p_uid), false),
    'email', (select u.email from auth.users u where u.id = p_uid))
$$;
revoke all on function public.platform_caller(uuid) from public, anon, authenticated;
grant execute on function public.platform_caller(uuid) to service_role;

-- The email Paystack sends the receipt to: the business owner.
create or replace function public.platform_org_email(p_org uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(to_jsonb(p)->>'email', (select u.email from auth.users u where u.id = p.id))
    from public.profiles p
   where nullif(to_jsonb(p)->>'organization_id', '')::uuid = p_org
   order by (lower(coalesce(to_jsonb(p)->>'role', '')) in ('admin', 'owner')) desc, p.id
   limit 1
$$;
revoke all on function public.platform_org_email(uuid) from public, anon, authenticated;
grant execute on function public.platform_org_email(uuid) to service_role;

create or replace function public.platform_mark_refunded(p_reference text, p_mode text) returns void
language sql security definer set search_path = public as $$
  update public.platform_payments set status = 'refunded' where mode = p_mode and source = 'paystack' and reference = p_reference and status = 'paid';
$$;
revoke all on function public.platform_mark_refunded(text, text) from public, anon, authenticated;
grant execute on function public.platform_mark_refunded(text, text) to service_role;

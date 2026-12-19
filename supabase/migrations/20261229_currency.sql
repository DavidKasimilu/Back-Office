-- ============================================================================
-- Currency: one base currency (KES), exchange rates, a display currency per developer, and USD checkout on Paystack.
-- Safe to run again. Needs 20261223 to 20261228 first.
--
-- How it works
--   * Prices are set in the BASE currency (KES). Nothing is stored twice.
--   * A business in Tanzania sees and owes its price in TZS (the base price converted with the rate below).
--   * Paystack is charged in USD only. The business sees TZS (or KES), then the USD amount, then pays.
--   * Payments keep the amount in the business currency (amount/currency) and also what Paystack charged (charged_*).
--   * Reports add everything up in the base currency; each developer's screen shows it in their own currency.
-- The rates below are STARTING VALUES. Set the real ones in the Developer Dashboard > Settings > Exchange rates.
-- ============================================================================

-- 1) Exchange rates. per_base = how many units of this currency you get for 1 unit of the base currency.
create table if not exists public.platform_fx_rates (
  currency   text primary key check (currency ~ '^[A-Z]{3}$'),
  per_base   numeric not null check (per_base > 0),
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table public.platform_fx_rates enable row level security;
drop policy if exists platform_fx_rates_dev on public.platform_fx_rates;
create policy platform_fx_rates_dev on public.platform_fx_rates for select to authenticated using (public.is_platform_admin());
insert into public.platform_fx_rates (currency, per_base) values ('KES', 1), ('TZS', 19), ('USD', 0.0077) on conflict (currency) do nothing;
insert into public.platform_settings (key, value) values ('base_currency', '"KES"'::jsonb) on conflict (key) do nothing;

create or replace function public.platform_base_currency() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select upper(value #>> '{}') from public.platform_settings where key = 'base_currency'), 'KES')
$$;

-- Convert an amount between two currencies through the base. Null when a rate is missing.
create or replace function public.platform_fx(p_amount numeric, p_from text, p_to text) returns numeric
language sql stable security definer set search_path = public as $$
  select p_amount / f.per_base * t.per_base
    from public.platform_fx_rates f, public.platform_fx_rates t
   where f.currency = upper(coalesce(nullif(p_from, ''), public.platform_base_currency())) and t.currency = upper(p_to)
$$;

-- Amount in the base currency. If a currency has no rate yet it is counted as it is (and shows up in the Exchange rates list as missing).
create or replace function public.platform_to_base(p_amount numeric, p_currency text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(public.platform_fx(p_amount, p_currency, public.platform_base_currency()), p_amount)
$$;

-- 2) Each developer's own display currency. dev1 uses KES, dev2 uses TZS.
alter table public.platform_admins add column if not exists display_currency text not null default 'KES';
update public.platform_admins set display_currency = 'KES' where lower(email) = 'dev1@gmail.com';
update public.platform_admins set display_currency = 'TZS' where lower(email) = 'dev2@gmail.com';

create or replace function public.dev_set_my_currency(p_currency text) returns text
language plpgsql security definer set search_path = public as $$
declare c text := upper(btrim(coalesce(p_currency, '')));
begin
  perform public.qs_dev_guard(false);
  if not exists (select 1 from public.platform_fx_rates where currency = c) then raise exception 'There is no exchange rate for % yet. Add it first.', c; end if;
  update public.platform_admins set display_currency = c where user_id = auth.uid();
  return c;
end $$;
grant execute on function public.dev_set_my_currency(text) to authenticated;

create or replace function public.dev_set_fx_rate(p_currency text, p_per_base numeric) returns void
language plpgsql security definer set search_path = public as $$
declare c text := upper(btrim(coalesce(p_currency, '')));
begin
  perform public.qs_dev_guard(true);
  if c !~ '^[A-Z]{3}$' then raise exception 'A currency is 3 letters, like USD.'; end if;
  if c = public.platform_base_currency() then raise exception '% is the base currency. Its rate is always 1.', c; end if;
  if p_per_base is null or p_per_base <= 0 then raise exception 'The rate must be more than 0.'; end if;
  insert into public.platform_fx_rates (currency, per_base, updated_at, updated_by)
  values (c, p_per_base, now(), (select email from public.platform_admins where user_id = auth.uid()))
  on conflict (currency) do update set per_base = excluded.per_base, updated_at = now(), updated_by = excluded.updated_by;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'FX_RATE', 'platform_fx_rates', c, jsonb_build_object('per_base', p_per_base));
end $$;
grant execute on function public.dev_set_fx_rate(text, numeric) to authenticated;

create or replace function public.dev_remove_fx_rate(p_currency text) returns void
language plpgsql security definer set search_path = public as $$
declare c text := upper(btrim(coalesce(p_currency, '')));
begin
  perform public.qs_dev_guard(true);
  if c in (public.platform_base_currency(), 'USD', 'TZS') then raise exception '% is needed by the platform and cannot be removed.', c; end if;
  if exists (select 1 from public.platform_admins where display_currency = c) then raise exception 'A developer uses % as their currency.', c; end if;
  delete from public.platform_fx_rates where currency = c;
end $$;
grant execute on function public.dev_remove_fx_rate(text) to authenticated;

-- 3) The currency a business pays in: TZS for Tanzania (owner profile or shop country), otherwise the base currency.
create or replace function public.platform_org_currency(p_org uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_tz boolean;
begin
  select exists (select 1 from public.profiles p
                  where nullif(to_jsonb(p)->>'organization_id', '')::uuid = p_org
                    and lower(btrim(coalesce(to_jsonb(p)->>'country', ''))) in ('tanzania', 'tz', 'tanzania, united republic of', 'united republic of tanzania'))
      or exists (select 1 from public.shops sh
                  where public.qs_shop_org(sh.id) = p_org
                    and lower(btrim(coalesce(to_jsonb(sh)->>'country', ''))) in ('tanzania', 'tz', 'tanzania, united republic of', 'united republic of tanzania'))
    into v_tz;
  if v_tz and exists (select 1 from public.platform_fx_rates where currency = 'TZS') then return 'TZS'; end if;
  return public.platform_base_currency();
end $$;

-- Everything the dashboard needs to show money: rates, the caller's own currency and which businesses pay in another currency.
create or replace function public.dev_currency_context() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_base text := public.platform_base_currency(); v_orgs jsonb;
begin
  perform public.qs_dev_guard(false);
  select coalesce(jsonb_object_agg(o, c), '{}'::jsonb) into v_orgs
    from (select o, public.platform_org_currency(o) as c
            from (select organization_id as o from public.platform_subscriptions
                  union select nullif(to_jsonb(p)->>'organization_id', '')::uuid from public.profiles p) x
           where o is not null) y
   where c <> v_base;
  return jsonb_build_object('base', v_base,
    'rates', (select coalesce(jsonb_object_agg(currency, jsonb_build_object('per_base', per_base, 'updated_at', updated_at, 'updated_by', updated_by)), '{}'::jsonb) from public.platform_fx_rates),
    'mine', (select display_currency from public.platform_admins where user_id = auth.uid()),
    'orgs', v_orgs);
end $$;
grant execute on function public.dev_currency_context() to authenticated;

-- 4) Payments remember what Paystack was actually asked to charge.
alter table public.platform_payments add column if not exists charged_amount numeric;
alter table public.platform_payments add column if not exists charged_currency text;
alter table public.platform_payments add column if not exists fx jsonb;

-- 5) The price. Worked out on the server, in the base currency, then shown in the business currency and in USD for Paystack.
--    "currency" and "total" are what the business owes in its own currency. "charge_*" is what Paystack takes.
create or replace function public.platform_compute_price(p_org uuid, p_months int default null, p_devices int default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.platform_subscriptions;
  v_months int; v_devices int;
  v_price numeric; v_cur text; v_pd numeric; v_base numeric; v_total numeric;
  v_ids jsonb := '[]'::jsonb;
  d record;
  v_loc text; v_scale int; v_k numeric; v_usd numeric; v_per_usd numeric;
begin
  select * into s from public.platform_subscriptions where organization_id = p_org;
  if not found then raise exception 'No subscription for this business.'; end if;
  v_months := coalesce(p_months, s.period_months);
  v_devices := coalesce(p_devices, s.devices_allowed);
  select coalesce(s.price_per_device_month, pr.price_per_device_month), coalesce(pr.currency, public.platform_base_currency()) into v_price, v_cur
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

  -- the business currency
  v_loc := public.platform_org_currency(p_org);
  v_k := case when v_loc = v_cur then 1 else public.platform_fx(1, v_cur, v_loc) end;
  if v_k is null then v_loc := v_cur; v_k := 1; end if;
  v_scale := case when v_loc in ('TZS', 'UGX', 'RWF') then 0 else 2 end;
  -- USD for Paystack
  v_usd := public.platform_fx(v_total, v_cur, 'USD');
  if v_usd is null then raise exception 'The USD exchange rate is not set.'; end if;
  v_per_usd := public.platform_fx(1, 'USD', v_loc);

  return jsonb_build_object('mode', s.mode, 'currency', v_loc, 'price_per_device', round(v_price * v_k, v_scale), 'devices', v_devices, 'months', v_months,
    'base', round(v_base * v_k, v_scale), 'period_discount', v_pd, 'client_discount', s.discount_percent, 'discount_ids', v_ids,
    'total', round(v_total * v_k, v_scale),
    'base_currency', v_cur, 'base_total', v_total,
    'charge_currency', 'USD', 'charge_total', round(v_usd, 2), 'usd_rate', round(v_per_usd, 4));
end $$;
revoke all on function public.platform_compute_price(uuid, int, int) from public, anon, authenticated;
grant execute on function public.platform_compute_price(uuid, int, int) to service_role;

-- 6) A pending payment now carries the USD charge.
drop function if exists public.platform_create_pending(uuid, text, numeric, text, int, int, text);
create or replace function public.platform_create_pending(p_org uuid, p_reference text, p_amount numeric, p_currency text, p_months int, p_devices int, p_note text default null,
                                                         p_charge_amount numeric default null, p_charge_currency text default null, p_fx jsonb default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare s public.platform_subscriptions; v_id uuid;
begin
  select * into s from public.platform_subscriptions where organization_id = p_org;
  if not found then raise exception 'No subscription for this business.'; end if;
  insert into public.platform_payments (organization_id, subscription_id, mode, source, amount, currency, reference, status, devices, period_months, note, charged_amount, charged_currency, fx)
  values (p_org, s.id, s.mode, 'paystack', p_amount, p_currency, p_reference, 'pending', p_devices, p_months, p_note, p_charge_amount, p_charge_currency, p_fx) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.platform_create_pending(uuid, text, numeric, text, int, int, text, numeric, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_create_pending(uuid, text, numeric, text, int, int, text, numeric, text, jsonb) to service_role;

-- 7) Paystack confirmed the money: compare with what we asked it to charge (USD), not with the TZS shown to the business.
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
  if round(coalesce(pay.charged_amount, pay.amount) * 100)::bigint <> p_amount_minor
     or upper(coalesce(pay.charged_currency, pay.currency)) <> upper(coalesce(p_currency, coalesce(pay.charged_currency, pay.currency))) then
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
          jsonb_build_object('organization_id', pay.organization_id, 'amount', pay.amount, 'currency', pay.currency, 'charged', pay.charged_amount, 'charged_currency', pay.charged_currency, 'reference', p_reference, 'until', v_to));
  return jsonb_build_object('ok', true, 'period_to', v_to, 'organization_id', pay.organization_id, 'state', public.org_billing_state(pay.organization_id));
end $$;
revoke all on function public.platform_apply_payment(text, text, bigint, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_apply_payment(text, text, bigint, text, jsonb) to service_role;

-- 8) Dashboard totals add up in the base currency (payments in other currencies are converted with the rates above).
create or replace function public.dev_analytics(p_from date, p_to date, p_mode text default 'live') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := coalesce(p_from, current_date - 29)::timestamptz;
  v_to   timestamptz := (coalesce(p_to, current_date) + 1)::timestamptz;
  v_mode text := case when p_mode = 'test' then 'test' else 'live' end;
  v_mrr numeric; v_states jsonb; v_rev jsonb; v_monthly jsonb; v_top jsonb; v_app jsonb;
  v_created int; v_converted int; v_ended int;
  v_paid int; v_inuse int; v_a24 int; v_a7 int; v_rev_n int;
  v_next numeric; v_next_n int; v_pending int; v_failed int; v_sales jsonb := null; v_cur text;
begin
  perform public.qs_dev_guard(false);
  v_cur := public.platform_base_currency();   -- every total below is in the base currency

  -- monthly recurring revenue: each active paying business, last paid amount spread over its months
  select coalesce(sum(public.platform_to_base(l.amount, l.currency) / greatest(l.period_months, 1)), 0) into v_mrr
    from public.platform_subscriptions s
    cross join lateral (select p.amount, p.currency, coalesce(p.period_months, s.period_months, 1) as period_months from public.platform_payments p
                         where p.subscription_id = s.id and p.status = 'paid' order by p.paid_at desc nulls last limit 1) l
   where s.mode = v_mode and s.status = 'active' and s.source in ('paystack', 'cash')
     and (s.current_period_end is null or s.current_period_end > now());

  select coalesce(jsonb_object_agg(st, n), '{}'::jsonb) into v_states
    from (select coalesce(public.org_billing_state(s.organization_id)->>'state', 'none') as st, count(*) as n
            from public.platform_subscriptions s where s.mode = v_mode group by 1) x;

  select coalesce(jsonb_object_agg(source, amt), '{}'::jsonb), coalesce(sum(amt), 0)::numeric, coalesce(sum(n), 0)::int
    into v_rev, v_next, v_rev_n
    from (select source, sum(public.platform_to_base(amount, currency)) as amt, count(*) as n from public.platform_payments
           where mode = v_mode and status = 'paid' and paid_at >= v_from and paid_at < v_to group by source) x;

  select coalesce(jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'),
           'paystack', coalesce((select sum(public.platform_to_base(p.amount, p.currency)) from public.platform_payments p where p.mode = v_mode and p.status = 'paid' and p.source = 'paystack' and date_trunc('month', p.paid_at) = m), 0),
           'cash', coalesce((select sum(public.platform_to_base(p.amount, p.currency)) from public.platform_payments p where p.mode = v_mode and p.status = 'paid' and p.source = 'cash' and date_trunc('month', p.paid_at) = m), 0)) order by m), '[]'::jsonb)
    into v_monthly
    from generate_series(date_trunc('month', coalesce(p_to, current_date)::timestamp) - interval '11 months', date_trunc('month', coalesce(p_to, current_date)::timestamp), interval '1 month') m;

  select count(*), count(*) filter (where exists (select 1 from public.platform_payments p where p.subscription_id = s.id and p.status = 'paid')) into v_created, v_converted
    from public.platform_subscriptions s where s.mode = v_mode and s.created_at >= v_from and s.created_at < v_to;
  select count(*) into v_ended from public.platform_subscriptions s
   where s.mode = v_mode and s.status in ('cancelled', 'suspended') and s.updated_at >= v_from and s.updated_at < v_to;

  select coalesce(sum(devices_allowed), 0) into v_paid from public.platform_subscriptions where mode = v_mode and status in ('trial', 'active');
  select count(*) into v_inuse from public.platform_seats st join public.platform_subscriptions s on s.organization_id = st.organization_id
   where s.mode = v_mode and s.status in ('trial', 'active') and st.revoked_at is null;
  select count(*) filter (where last_seen_at > now() - interval '24 hours'), count(*) filter (where last_seen_at > now() - interval '7 days') into v_a24, v_a7
    from public.platform_seats where revoked_at is null;

  select coalesce(jsonb_agg(jsonb_build_object('organization_id', organization_id, 'name', (select sh.name from public.shops sh where public.qs_shop_org(sh.id) = x.organization_id order by sh.id limit 1), 'revenue', amt) order by amt desc), '[]'::jsonb) into v_top
    from (select organization_id, sum(public.platform_to_base(amount, currency)) as amt from public.platform_payments where mode = v_mode and status = 'paid' and paid_at >= v_from and paid_at < v_to group by organization_id order by 2 desc limit 5) x;

  select coalesce(jsonb_agg(jsonb_build_object('version', coalesce(app_version, 'unknown'), 'devices', n) order by n desc), '[]'::jsonb) into v_app
    from (select app_version, count(*) as n from public.pos_terminals where is_active and last_seen_at > now() - interval '30 days' group by 1) x;

  select coalesce(sum(public.platform_to_base(l.amount, l.currency)), 0), count(*) into v_next, v_next_n
    from public.platform_subscriptions s
    cross join lateral (select p.amount, p.currency from public.platform_payments p where p.subscription_id = s.id and p.status = 'paid' order by p.paid_at desc nulls last limit 1) l
   where s.mode = v_mode and s.status = 'active' and s.current_period_end between now() and now() + interval '14 days';

  select count(*) filter (where status = 'pending' and created_at < now() - interval '1 hour'), count(*) filter (where status = 'failed')
    into v_pending, v_failed from public.platform_payments where mode = v_mode and created_at >= v_from and created_at < v_to;

  -- sales volume through the POS (skipped quietly when the sales table looks different)
  begin
    execute 'select jsonb_build_object(''count'', count(*), ''total'', coalesce(sum(total), 0)) from public.sales where created_at >= $1 and created_at < $2' into v_sales using v_from, v_to;
  exception when others then v_sales := null; end;

  return jsonb_build_object('mode', v_mode, 'currency', coalesce(v_cur, 'KES'), 'from', v_from, 'to', v_to - interval '1 day',
    'mrr', round(v_mrr, 2), 'arr', round(v_mrr * 12, 2),
    'by_state', v_states, 'revenue_by_source', v_rev, 'revenue_total', (select coalesce(sum(value::numeric), 0) from jsonb_each_text(v_rev)), 'payments_count', v_rev_n,
    'monthly', v_monthly, 'subs_created', v_created, 'subs_converted', v_converted, 'subs_ended', v_ended,
    'devices_paid', v_paid, 'devices_in_use', v_inuse, 'active_24h', v_a24, 'active_7d', v_a7,
    'top', v_top, 'app_versions', v_app, 'renewals_14d', jsonb_build_object('count', v_next_n, 'amount', v_next),
    'pending_stuck', v_pending, 'failed', v_failed, 'sales', v_sales);
end $$;
grant execute on function public.dev_analytics(date, date, text) to authenticated;

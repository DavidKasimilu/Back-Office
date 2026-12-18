-- Developer platform, step 1: the database foundation. Safe to run more than once, on top of the existing tables.
-- Nothing existing is dropped or changed for current clients: a business with no subscription row keeps working exactly as today.
--
--   0) fixes "null value in column subscription_plan of relation store_settings violates not-null constraint"
--   1) platform_admins (the developers) + the two developer logins + is_platform_admin()
--   2) platform_settings, platform_pricing, platform_pricing_periods   (test and live prices, grace days)
--   3) platform_subscriptions, platform_payments, platform_free_grants, platform_discounts        (Paystack, cash and free clients)
--   4) platform_seats + claim_pos_seat / seat_status / release_pos_seat   (the device limit)
--   5) org_billing_state()  and the audit log

create extension if not exists pgcrypto;

-- 0) -------------------------------------------------------------------------------------------------------------------
-- The subscription columns of store_settings were created NOT NULL in an older version. Billing now lives in the developer
-- tables below, so saving any other setting must not need them.
do $$
declare c text;
begin
  if to_regclass('public.store_settings') is null then return; end if;
  for c in select column_name from information_schema.columns
            where table_schema = 'public' and table_name = 'store_settings'
              and column_name like 'subscription\_%' and is_nullable = 'NO' loop
    execute format('alter table public.store_settings alter column %I drop not null', c);
  end loop;
  -- any other column that would block a save: reported, not changed
  for c in select column_name from information_schema.columns
            where table_schema = 'public' and table_name = 'store_settings' and is_nullable = 'NO'
              and column_default is null and column_name not in ('id', 'shop_id') and column_name not like 'subscription\_%' loop
    raise notice 'store_settings.% is NOT NULL without a default: tell me if saving a setting still fails', c;
  end loop;
end $$;

-- 1) -------------------------------------------------------------------------------------------------------------------
create table if not exists public.platform_admins (
  user_id      uuid primary key,
  email        text not null,
  display_name text,
  role         text not null default 'owner' check (role in ('owner', 'support', 'finance')),
  pin_changed  boolean not null default false,       -- false until the developer sets their own PIN
  disabled     boolean not null default false,
  created_at   timestamptz not null default now()
);
alter table public.platform_admins enable row level security;

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid() and not a.disabled)
$$;
create or replace function public.platform_role() returns text
language sql stable security definer set search_path = public as $$
  select a.role from public.platform_admins a where a.user_id = auth.uid() and not a.disabled
$$;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.platform_role() to authenticated;

drop policy if exists platform_admins_select on public.platform_admins;
create policy platform_admins_select on public.platform_admins for select to authenticated using (public.is_platform_admin());
-- no insert / update / delete policy on purpose: developers are added in the SQL editor only

-- A developer marks their own PIN as changed after changing it (the PIN itself is the sign-in password, handled by Supabase Auth)
create or replace function public.dev_mark_pin_changed() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not allowed' using errcode = '42501'; end if;
  update public.platform_admins set pin_changed = true where user_id = auth.uid();
end $$;
grant execute on function public.dev_mark_pin_changed() to authenticated;

-- The two developer logins: email + PIN (the PIN is the password). The starting PIN is written in this file, so each developer
-- MUST change it on first sign-in (the dashboard forces this while pin_changed is false).
do $$
declare
  v_email text;
  v_id uuid;
begin
  foreach v_email in array array['dev1@gmail.com', 'dev2@gmail.com'] loop
    select id into v_id from auth.users where lower(email) = v_email limit 1;
    if v_id is null then
      v_id := gen_random_uuid();
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                              raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                              confirmation_token, recovery_token, email_change, email_change_token_new)
      values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
              crypt('12345678', gen_salt('bf')), now(),
              '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');
      insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
      values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true), 'email', now(), now(), now());
    end if;
    insert into public.platform_admins (user_id, email, display_name, role)
    values (v_id, v_email, split_part(v_email, '@', 1), 'owner')
    on conflict (user_id) do nothing;
  end loop;
end $$;

-- 2) -------------------------------------------------------------------------------------------------------------------
create table if not exists public.platform_settings (
  key        text primary key,
  value      jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.platform_settings enable row level security;
insert into public.platform_settings (key, value) values
  ('grace_days', '4'::jsonb),                 -- days after a subscription ends before the business is limited
  ('read_only_after_grace', 'true'::jsonb),   -- after the grace days: view only, no new sales
  ('default_trial_days', '14'::jsonb),
  ('offline_seat_hours', '72'::jsonb)         -- a device that stays offline longer than this is asked to reconnect
on conflict (key) do nothing;

create table if not exists public.platform_pricing (
  mode                    text primary key check (mode in ('test', 'live')),
  price_per_device_month  numeric(12,2),     -- empty until you set it
  currency                text not null default 'KES',
  updated_at              timestamptz not null default now()
);
alter table public.platform_pricing enable row level security;
insert into public.platform_pricing (mode) values ('test'), ('live') on conflict (mode) do nothing;

create table if not exists public.platform_pricing_periods (
  mode             text not null check (mode in ('test', 'live')),
  months           int  not null check (months between 1 and 60),
  discount_percent numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
  active           boolean not null default true,
  primary key (mode, months)
);
alter table public.platform_pricing_periods enable row level security;
insert into public.platform_pricing_periods (mode, months)
select m, p from (values ('test'), ('live')) a(m), (values (1), (3), (6), (12)) b(p)
on conflict do nothing;

-- 3) -------------------------------------------------------------------------------------------------------------------
-- One row per client business (organization). mode = whether it is a test business or a real one.
create table if not exists public.platform_subscriptions (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null unique,
  mode                  text not null default 'live' check (mode in ('test', 'live')),
  source                text not null default 'paystack' check (source in ('paystack', 'cash', 'complimentary')),
  status                text not null default 'trial' check (status in ('trial', 'active', 'suspended', 'cancelled')),
  devices_allowed       int  not null default 1 check (devices_allowed between 1 and 500),
  period_months         int  not null default 1 check (period_months between 1 and 60),
  price_per_device_month numeric(12,2),      -- the price agreed with this client (kept even if the public price changes later)
  discount_percent      numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
  trial_ends_at         timestamptz,
  current_period_start  timestamptz,
  current_period_end    timestamptz,
  grace_days_override   int check (grace_days_override is null or grace_days_override between 0 and 90),
  notes                 text,
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
alter table public.platform_subscriptions enable row level security;

create table if not exists public.platform_payments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  subscription_id uuid,
  mode            text not null default 'live' check (mode in ('test', 'live')),
  source          text not null check (source in ('paystack', 'cash', 'complimentary')),
  amount          numeric(12,2) not null default 0,
  currency        text not null default 'KES',
  reference       text,                      -- Paystack reference, or the cash receipt number
  status          text not null default 'paid' check (status in ('pending', 'paid', 'failed', 'refunded')),
  devices         int,
  period_months   int,
  period_from     timestamptz,
  period_to       timestamptz,
  paid_at         timestamptz,
  recorded_by     uuid,                      -- the developer who recorded a cash payment
  note            text,
  raw             jsonb,
  created_at      timestamptz not null default now()
);
create unique index if not exists platform_payments_reference_once on public.platform_payments (mode, source, reference) where reference is not null;
create index if not exists platform_payments_org on public.platform_payments (organization_id, created_at desc);
alter table public.platform_payments enable row level security;

create table if not exists public.platform_free_grants (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  days            int  not null check (days between 1 and 3650),
  reason          text,
  granted_by      uuid,
  created_at      timestamptz not null default now()
);
alter table public.platform_free_grants enable row level security;

create table if not exists public.platform_discounts (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null,
  kind               text not null check (kind in ('percent', 'fixed')),
  value              numeric(12,2) not null check (value > 0),
  ends_at            timestamptz,
  renewals_left      int,                    -- null = every renewal until ends_at
  reason             text,
  created_by         uuid,
  created_at         timestamptz not null default now()
);
alter table public.platform_discounts enable row level security;

-- developers: everything. A client can read its own subscription, platform_payments and grants (for the billing page in Back Office).
create or replace function public.my_org_id() returns uuid
language sql stable security definer set search_path = public as $$
  select nullif(to_jsonb(p)->>'organization_id', '')::uuid from public.profiles p where p.id = auth.uid()
$$;
grant execute on function public.my_org_id() to authenticated;

do $$
declare t text;
begin
  foreach t in array array['platform_settings', 'platform_pricing', 'platform_pricing_periods', 'platform_subscriptions', 'platform_payments', 'platform_free_grants', 'platform_discounts'] loop
    execute format('drop policy if exists %I on public.%I', t || '_dev_all', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin())', t || '_dev_all', t);
  end loop;
end $$;

drop policy if exists subscriptions_own_select on public.platform_subscriptions;
create policy subscriptions_own_select on public.platform_subscriptions for select to authenticated using (organization_id = public.my_org_id());
drop policy if exists payments_own_select on public.platform_payments;
create policy payments_own_select on public.platform_payments for select to authenticated using (organization_id = public.my_org_id());
drop policy if exists free_grants_own_select on public.platform_free_grants;
create policy free_grants_own_select on public.platform_free_grants for select to authenticated using (organization_id = public.my_org_id());
-- the public price list of real (live) prices, for the client's checkout later
drop policy if exists platform_pricing_live_select on public.platform_pricing;
create policy platform_pricing_live_select on public.platform_pricing for select to authenticated using (mode = 'live');
drop policy if exists pricing_periods_live_select on public.platform_pricing_periods;
create policy pricing_periods_live_select on public.platform_pricing_periods for select to authenticated using (mode = 'live' and active);

-- 5a) the state of a business's subscription (used by the apps and the dashboard) -------------------------------------------
-- none      no subscription row: nothing is limited (every existing client today)
-- trial / active   inside the paid or trial time
-- grace     ended, still inside the grace days (full use, a warning shows)
-- read_only grace over: view only, no new sales        suspended / cancelled: set by a developer
create or replace function public.org_billing_state(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.platform_subscriptions;
  v_end timestamptz;
  v_grace int;
  v_ro boolean;
  v_state text;
begin
  if p_org is null then return jsonb_build_object('state', 'none'); end if;
  select * into s from public.platform_subscriptions where organization_id = p_org;
  if not found then return jsonb_build_object('state', 'none'); end if;
  v_grace := coalesce(s.grace_days_override, (select (value #>> '{}')::int from public.platform_settings where key = 'grace_days'), 4);
  v_ro := coalesce((select (value #>> '{}')::boolean from public.platform_settings where key = 'read_only_after_grace'), true);
  v_end := case when s.status = 'trial' then s.trial_ends_at else s.current_period_end end;
  if s.status in ('suspended', 'cancelled') then v_state := s.status;
  elsif v_end is null then v_state := case when s.status = 'trial' then 'trial' else 'active' end;   -- no end date set: open-ended
  elsif now() <= v_end then v_state := case when s.status = 'trial' then 'trial' else 'active' end;
  elsif now() <= v_end + make_interval(days => v_grace) then v_state := 'grace';
  else v_state := case when v_ro then 'read_only' else 'active' end;
  end if;
  return jsonb_build_object('state', v_state, 'status', s.status, 'mode', s.mode, 'source', s.source, 'devices_allowed', s.devices_allowed,
                            'ends_at', v_end, 'grace_ends_at', case when v_end is null then null else v_end + make_interval(days => v_grace) end);
end $$;
grant execute on function public.org_billing_state(uuid) to authenticated;

create or replace function public.my_billing_state() returns jsonb
language sql stable security definer set search_path = public as $$ select public.org_billing_state(public.my_org_id()) $$;
grant execute on function public.my_billing_state() to authenticated;

-- 4) -------------------------------------------------------------------------------------------------------------------
-- The device limit. A device is "signed in" while it has a row here. When a business is over the number of devices it pays for,
-- the device that was used longest ago is revoked: it signs out completely and needs the admin's email and password again.
create table if not exists public.platform_seats (
  id                 uuid primary key default gen_random_uuid(),
  seat_owner         uuid not null,          -- the organization (or the shop when the shop has no organization)
  organization_id    uuid,
  shop_id            uuid not null,
  user_id            uuid,
  device_fingerprint text not null,
  device_name        text,
  started_at         timestamptz not null default now(),
  last_seen_at       timestamptz not null default now(),
  revoked_at         timestamptz,
  revoked_reason     text
);
create unique index if not exists platform_seats_device on public.platform_seats (seat_owner, device_fingerprint);
create index if not exists platform_seats_active on public.platform_seats (seat_owner) where revoked_at is null;
alter table public.platform_seats enable row level security;
drop policy if exists pos_sessions_dev_select on public.platform_seats;
create policy pos_sessions_dev_select on public.platform_seats for select to authenticated using (public.is_platform_admin());
drop policy if exists pos_sessions_own_select on public.platform_seats;
create policy pos_sessions_own_select on public.platform_seats for select to authenticated using (organization_id = public.my_org_id());

create or replace function public.qs_shop_org(p_shop uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select nullif(to_jsonb(s)->>'organization_id', '')::uuid from public.shops s where s.id = p_shop
$$;

create or replace function public.claim_pos_seat(p_shop uuid, p_fingerprint text, p_name text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_owner uuid;
  v_limit int;
  v_active int;
  v_over int;
  v_kicked int := 0;
  r record;
begin
  if v_user is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  if coalesce(btrim(p_fingerprint), '') = '' then raise exception 'This device has no id yet.'; end if;
  if p_shop not in (select public.my_shop_ids()) then raise exception 'You are not allowed to use this store' using errcode = '42501'; end if;
  v_org := public.qs_shop_org(p_shop);
  v_owner := coalesce(v_org, p_shop);
  perform pg_advisory_xact_lock(hashtext('seats:' || v_owner::text));       -- two devices signing in together are handled one after the other

  insert into public.platform_seats (seat_owner, organization_id, shop_id, user_id, device_fingerprint, device_name)
  values (v_owner, v_org, p_shop, v_user, btrim(p_fingerprint), nullif(btrim(coalesce(p_name, '')), ''))
  on conflict (seat_owner, device_fingerprint) do update
    set shop_id = excluded.shop_id, user_id = excluded.user_id, device_name = coalesce(excluded.device_name, public.platform_seats.device_name),
        last_seen_at = now(), started_at = case when public.platform_seats.revoked_at is not null then now() else public.platform_seats.started_at end,
        revoked_at = null, revoked_reason = null;

  select devices_allowed into v_limit from public.platform_subscriptions
   where organization_id = v_org and status in ('trial', 'active');       -- no subscription (or suspended): the limit does not apply here
  if v_org is not null and v_limit is not null then
    select count(*) into v_active from public.platform_seats where seat_owner = v_owner and revoked_at is null;
    v_over := v_active - v_limit;
    if v_over > 0 then
      for r in select id from public.platform_seats
                where seat_owner = v_owner and revoked_at is null and device_fingerprint <> btrim(p_fingerprint)
                order by last_seen_at asc limit v_over loop
        update public.platform_seats set revoked_at = now(), revoked_reason = 'Signed out: another device signed in and the device limit was reached' where id = r.id;
        v_kicked := v_kicked + 1;
      end loop;
    end if;
  end if;

  return jsonb_build_object('ok', true, 'seat_limit', v_limit, 'signed_out_other_devices', v_kicked,
                            'billing', public.org_billing_state(v_org));
end $$;
grant execute on function public.claim_pos_seat(uuid, text, text) to authenticated;

-- The device asks regularly "am I still signed in?". valid=false -> it signs out completely.
create or replace function public.seat_status(p_shop uuid, p_fingerprint text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_owner uuid;
  s public.platform_seats;
begin
  if v_user is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  if p_shop not in (select public.my_shop_ids()) then raise exception 'You are not allowed to use this store' using errcode = '42501'; end if;
  v_owner := coalesce(public.qs_shop_org(p_shop), p_shop);
  select * into s from public.platform_seats where seat_owner = v_owner and device_fingerprint = btrim(p_fingerprint);
  if not found then return jsonb_build_object('valid', true, 'registered', false); end if;   -- a device that has not claimed a seat yet keeps working until it does
  if s.revoked_at is not null then return jsonb_build_object('valid', false, 'reason', s.revoked_reason, 'revoked_at', s.revoked_at); end if;
  update public.platform_seats set last_seen_at = now() where id = s.id;
  return jsonb_build_object('valid', true, 'registered', true, 'billing', public.org_billing_state(public.qs_shop_org(p_shop)));
end $$;
grant execute on function public.seat_status(uuid, text) to authenticated;

create or replace function public.release_pos_seat(p_shop uuid, p_fingerprint text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  delete from public.platform_seats
   where seat_owner = coalesce(public.qs_shop_org(p_shop), p_shop) and device_fingerprint = btrim(p_fingerprint)
     and p_shop in (select public.my_shop_ids());
end $$;
grant execute on function public.release_pos_seat(uuid, text) to authenticated;

-- 5b) audit log: every change a developer makes to pricing, platform_subscriptions, platform_payments, grants, platform_discounts ----------------------
create table if not exists public.platform_audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor       uuid,
  actor_email text,
  action      text not null,
  table_name  text,
  row_id      text,
  detail      jsonb
);
alter table public.platform_audit_log enable row level security;
drop policy if exists platform_audit_select on public.platform_audit_log;
create policy platform_audit_select on public.platform_audit_log for select to authenticated using (public.is_platform_admin());

create or replace function public.platform_audit_trg() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_row jsonb := to_jsonb(coalesce(new, old));
begin
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), tg_op, tg_table_name,
          coalesce(v_row->>'id', v_row->>'mode', v_row->>'key', v_row->>'organization_id'),
          case when tg_op = 'UPDATE' then jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new)) else v_row end);
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['platform_settings', 'platform_pricing', 'platform_pricing_periods', 'platform_subscriptions', 'platform_payments', 'platform_free_grants', 'platform_discounts'] loop
    if not exists (select 1 from pg_trigger where tgname = 'qs_audit_' || t and tgrelid = ('public.' || t)::regclass) then
      execute format('create trigger %I after insert or update or delete on public.%I for each row when (public.is_platform_admin()) execute function public.platform_audit_trg()', 'qs_audit_' || t, t);
    end if;
  end loop;
end $$;

-- Developer platform, step 3: what the Developer Dashboard reads and writes. Safe to run more than once.
-- Every function checks that the caller is a developer (platform_admins). Writes need the owner or finance role.
-- Step 1 (20261223) must have run first.

create or replace function public.qs_dev_guard(p_write boolean default false) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_write and public.platform_role() not in ('owner', 'finance') then
    raise exception 'Your developer role is read-only.' using errcode = '42501';
  end if;
end $$;

-- All client businesses (an organization with its shops) with their subscription state.
create or replace function public.dev_list_businesses() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.qs_dev_guard();
  return coalesce((
    select jsonb_agg(row_j order by row_j->>'name')
    from (
      select jsonb_build_object(
        'organization_id', o.org,
        'name', (select s.name from public.shops s where public.qs_shop_org(s.id) = o.org order by s.id limit 1),
        'shops', (select count(*) from public.shops s where public.qs_shop_org(s.id) = o.org),
        'staff', (select count(*) from public.profiles p where nullif(to_jsonb(p)->>'organization_id', '')::uuid = o.org),
        'owner_name', (select coalesce(to_jsonb(p)->>'full_name', '') from public.profiles p where nullif(to_jsonb(p)->>'organization_id', '')::uuid = o.org
                        order by (to_jsonb(p)->>'role') in ('admin', 'owner') desc, p.id limit 1),
        'owner_email', (select coalesce(to_jsonb(p)->>'email', '') from public.profiles p where nullif(to_jsonb(p)->>'organization_id', '')::uuid = o.org
                        order by (to_jsonb(p)->>'role') in ('admin', 'owner') desc, p.id limit 1),
        'subscription', (select to_jsonb(sub) from public.platform_subscriptions sub where sub.organization_id = o.org),
        'state', public.org_billing_state(o.org),
        'seats_active', (select count(*) from public.platform_seats z where z.seat_owner = o.org and z.revoked_at is null)
      ) as row_j
      from (select distinct nullif(to_jsonb(s)->>'organization_id', '')::uuid as org from public.shops s) o
      where o.org is not null
    ) q
  ), '[]'::jsonb);
end $$;
grant execute on function public.dev_list_businesses() to authenticated;

-- One business in detail.
create or replace function public.dev_business_detail(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.qs_dev_guard();
  return jsonb_build_object(
    'organization_id', p_org,
    'shops', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name) from public.shops s where public.qs_shop_org(s.id) = p_org), '[]'),
    'staff', (select count(*) from public.profiles p where nullif(to_jsonb(p)->>'organization_id', '')::uuid = p_org),
    'people', coalesce((select jsonb_agg(jsonb_build_object('name', to_jsonb(p)->>'full_name', 'email', to_jsonb(p)->>'email', 'role', to_jsonb(p)->>'role') order by to_jsonb(p)->>'full_name')
                         from public.profiles p where nullif(to_jsonb(p)->>'organization_id', '')::uuid = p_org), '[]'),
    'subscription', (select to_jsonb(sub) from public.platform_subscriptions sub where sub.organization_id = p_org),
    'state', public.org_billing_state(p_org),
    'seats', coalesce((select jsonb_agg(to_jsonb(z) - 'user_id' order by z.last_seen_at desc) from public.platform_seats z where z.seat_owner = p_org), '[]'),
    'payments', coalesce((select jsonb_agg(to_jsonb(x) - 'raw' order by x.created_at desc) from (select * from public.platform_payments where organization_id = p_org order by created_at desc limit 50) x), '[]'),
    'grants', coalesce((select jsonb_agg(to_jsonb(g) order by g.created_at desc) from public.platform_free_grants g where g.organization_id = p_org), '[]'),
    'discounts', coalesce((select jsonb_agg(to_jsonb(d) order by d.created_at desc) from public.platform_discounts d where d.organization_id = p_org), '[]')
  );
end $$;
grant execute on function public.dev_business_detail(uuid) to authenticated;

-- Create or change a business's subscription. Lowering the number of devices signs out the extra devices straight away.
create or replace function public.dev_save_subscription(p_org uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.platform_subscriptions;
  v_trial_days int;
  v_status text := coalesce(p->>'status', 'trial');
  v_trial timestamptz := nullif(p->>'trial_ends_at', '')::timestamptz;
  v_over int;
  x record;
begin
  perform public.qs_dev_guard(true);
  if not exists (select 1 from public.shops s where public.qs_shop_org(s.id) = p_org) then raise exception 'That business does not exist.'; end if;
  if v_status = 'trial' and v_trial is null then
    select coalesce((value #>> '{}')::int, 14) into v_trial_days from public.platform_settings where key = 'default_trial_days';
    v_trial := now() + make_interval(days => coalesce(v_trial_days, 14));
  end if;

  insert into public.platform_subscriptions (organization_id, mode, source, status, devices_allowed, period_months, price_per_device_month,
                                             discount_percent, trial_ends_at, current_period_start, current_period_end, grace_days_override, notes, created_by)
  values (p_org, coalesce(p->>'mode', 'live'), coalesce(p->>'source', 'paystack'), v_status,
          coalesce((p->>'devices_allowed')::int, 1), coalesce((p->>'period_months')::int, 1), nullif(p->>'price_per_device_month', '')::numeric,
          coalesce((p->>'discount_percent')::numeric, 0), v_trial, nullif(p->>'current_period_start', '')::timestamptz,
          nullif(p->>'current_period_end', '')::timestamptz, nullif(p->>'grace_days_override', '')::int, nullif(p->>'notes', ''), auth.uid())
  on conflict (organization_id) do update set
    mode = excluded.mode, source = excluded.source, status = excluded.status, devices_allowed = excluded.devices_allowed,
    period_months = excluded.period_months, price_per_device_month = excluded.price_per_device_month, discount_percent = excluded.discount_percent,
    trial_ends_at = excluded.trial_ends_at, current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
    grace_days_override = excluded.grace_days_override, notes = excluded.notes, updated_at = now()
  returning * into r;

  if r.status in ('trial', 'active') then
    select count(*) - r.devices_allowed into v_over from public.platform_seats where seat_owner = p_org and revoked_at is null;
    if v_over > 0 then
      for x in select id from public.platform_seats where seat_owner = p_org and revoked_at is null order by last_seen_at asc limit v_over loop
        update public.platform_seats set revoked_at = now(), revoked_reason = 'Signed out: the number of devices was reduced' where id = x.id;
      end loop;
    end if;
  end if;
  return jsonb_build_object('subscription', to_jsonb(r), 'state', public.org_billing_state(p_org));
end $$;
grant execute on function public.dev_save_subscription(uuid, jsonb) to authenticated;

-- Sign one device out (it signs out completely the next time it checks in).
create or replace function public.dev_kick_seat(p_seat uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.qs_dev_guard(true);
  update public.platform_seats set revoked_at = now(), revoked_reason = 'Signed out by support' where id = p_seat and revoked_at is null;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'KICK', 'platform_seats', p_seat::text, null);
end $$;
grant execute on function public.dev_kick_seat(uuid) to authenticated;

-- The numbers on the dashboard's first page.
create or replace function public.dev_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.qs_dev_guard();
  select jsonb_build_object(
    'businesses', (select count(distinct nullif(to_jsonb(s)->>'organization_id', '')) from public.shops s),
    'shops', (select count(*) from public.shops),
    'with_subscription', (select count(*) from public.platform_subscriptions),
    'devices_paid', (select coalesce(sum(devices_allowed), 0) from public.platform_subscriptions where status in ('trial', 'active')),
    'devices_in_use', (select count(*) from public.platform_seats where revoked_at is null),
    'by_state', coalesce((select jsonb_object_agg(st, n) from (select public.org_billing_state(organization_id)->>'state' as st, count(*) n from public.platform_subscriptions group by 1) z), '{}')
  ) into v;
  return v;
end $$;
grant execute on function public.dev_overview() to authenticated;

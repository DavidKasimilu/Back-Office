-- Developers are not clients. A business whose people include a developer login (any email in platform_admins, such as
-- dev1@gmail.com and dev2@gmail.com) is hidden from the Businesses list, the "needs attention" items, the Overview counts and the
-- system info. Add or remove a developer in platform_admins and this follows. Safe to run more than once. Needs 20261225 and 20261228.
-- Not changed: opening such a business by its direct link still works, and the Analytics page still counts every subscription, so do not
-- give a developer test business a live subscription you do not want counted.

create or replace function public.platform_is_dev_org(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_org is not null and exists (
    select 1 from public.profiles p
     where nullif(to_jsonb(p)->>'organization_id', '')::uuid = p_org
       and lower(btrim(coalesce(to_jsonb(p)->>'email', ''))) in (select lower(btrim(a.email)) from public.platform_admins a));
$$;
grant execute on function public.platform_is_dev_org(uuid) to authenticated;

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
      where o.org is not null and not public.platform_is_dev_org(o.org)
    ) q
  ), '[]'::jsonb);
end $$;
grant execute on function public.dev_list_businesses() to authenticated;

create or replace function public.dev_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.qs_dev_guard();
  select jsonb_build_object(
    'businesses', (select count(distinct nullif(to_jsonb(s)->>'organization_id', '')) from public.shops s where not public.platform_is_dev_org(nullif(to_jsonb(s)->>'organization_id', '')::uuid)),
    'shops', (select count(*) from public.shops s where not public.platform_is_dev_org(nullif(to_jsonb(s)->>'organization_id', '')::uuid)),
    'with_subscription', (select count(*) from public.platform_subscriptions where not public.platform_is_dev_org(organization_id)),
    'devices_paid', (select coalesce(sum(devices_allowed), 0) from public.platform_subscriptions where status in ('trial', 'active') and not public.platform_is_dev_org(organization_id)),
    'devices_in_use', (select count(*) from public.platform_seats where revoked_at is null),
    'by_state', coalesce((select jsonb_object_agg(st, n) from (select public.org_billing_state(organization_id)->>'state' as st, count(*) n from public.platform_subscriptions where not public.platform_is_dev_org(organization_id) group by 1) z), '{}')
  ) into v;
  return v;
end $$;
grant execute on function public.dev_overview() to authenticated;

create or replace function public.dev_sysinfo() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_cron boolean; v_net boolean; v_hit numeric; v_conn int; v_long int; v_wait int;
begin
  perform public.qs_dev_guard(false);
  select exists (select 1 from pg_extension where extname = 'pg_cron'), exists (select 1 from pg_extension where extname = 'pg_net') into v_cron, v_net;
  select round(100.0 * sum(blks_hit) / nullif(sum(blks_hit) + sum(blks_read), 0), 2) into v_hit from pg_stat_database where datname = current_database();
  select count(*), count(*) filter (where state = 'active' and now() - query_start > interval '30 seconds'), count(*) filter (where wait_event_type = 'Lock')
    into v_conn, v_long, v_wait from pg_stat_activity where datname = current_database();
  return jsonb_build_object('version', split_part(version(), ' on ', 1), 'server_time', now(), 'started_at', pg_postmaster_start_time(),
    'size_bytes', pg_database_size(current_database()), 'size', pg_size_pretty(pg_database_size(current_database())),
    'connections', v_conn, 'max_connections', current_setting('max_connections')::int, 'long_queries', v_long, 'waiting_on_locks', v_wait,
    'cache_hit_percent', v_hit, 'pg_cron', v_cron, 'pg_net', v_net,
    'tables', (select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'),
    'platform', jsonb_build_object(
      'businesses', (select count(distinct public.qs_shop_org(id)) from public.shops where not public.platform_is_dev_org(public.qs_shop_org(id))),
      'subscriptions', (select count(*) from public.platform_subscriptions),
      'seats_signed_in', (select count(*) from public.platform_seats where revoked_at is null),
      'payments_pending', (select count(*) from public.platform_payments where status = 'pending'),
      'last_audit', (select max(at) from public.platform_audit_log)));
end $$;
grant execute on function public.dev_sysinfo() to authenticated;

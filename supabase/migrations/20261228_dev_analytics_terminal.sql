-- ============================================================================
-- Platform step 6: analytics and terminal helpers (read-only, developers only).
-- Safe to run again. Needs 20261223 to 20261227 first.
-- ============================================================================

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
  select coalesce(currency, 'KES') into v_cur from public.platform_pricing where mode = v_mode;

  -- monthly recurring revenue: each active paying business, last paid amount spread over its months
  select coalesce(sum(l.amount / greatest(l.period_months, 1)), 0) into v_mrr
    from public.platform_subscriptions s
    cross join lateral (select p.amount, coalesce(p.period_months, s.period_months, 1) as period_months from public.platform_payments p
                         where p.subscription_id = s.id and p.status = 'paid' order by p.paid_at desc nulls last limit 1) l
   where s.mode = v_mode and s.status = 'active' and s.source in ('paystack', 'cash')
     and (s.current_period_end is null or s.current_period_end > now());

  select coalesce(jsonb_object_agg(st, n), '{}'::jsonb) into v_states
    from (select coalesce(public.org_billing_state(s.organization_id)->>'state', 'none') as st, count(*) as n
            from public.platform_subscriptions s where s.mode = v_mode group by 1) x;

  select coalesce(jsonb_object_agg(source, amt), '{}'::jsonb), coalesce(sum(amt), 0)::numeric, coalesce(sum(n), 0)::int
    into v_rev, v_next, v_rev_n
    from (select source, sum(amount) as amt, count(*) as n from public.platform_payments
           where mode = v_mode and status = 'paid' and paid_at >= v_from and paid_at < v_to group by source) x;

  select coalesce(jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'),
           'paystack', coalesce((select sum(amount) from public.platform_payments p where p.mode = v_mode and p.status = 'paid' and p.source = 'paystack' and date_trunc('month', p.paid_at) = m), 0),
           'cash', coalesce((select sum(amount) from public.platform_payments p where p.mode = v_mode and p.status = 'paid' and p.source = 'cash' and date_trunc('month', p.paid_at) = m), 0)) order by m), '[]'::jsonb)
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
    from (select organization_id, sum(amount) as amt from public.platform_payments where mode = v_mode and status = 'paid' and paid_at >= v_from and paid_at < v_to group by organization_id order by 2 desc limit 5) x;

  select coalesce(jsonb_agg(jsonb_build_object('version', coalesce(app_version, 'unknown'), 'devices', n) order by n desc), '[]'::jsonb) into v_app
    from (select app_version, count(*) as n from public.pos_terminals where is_active and last_seen_at > now() - interval '30 days' group by 1) x;

  select coalesce(sum(l.amount), 0), count(*) into v_next, v_next_n
    from public.platform_subscriptions s
    cross join lateral (select p.amount from public.platform_payments p where p.subscription_id = s.id and p.status = 'paid' order by p.paid_at desc nulls last limit 1) l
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

-- ---- terminal helpers ----
create or replace function public.dev_ping() returns timestamptz
language plpgsql stable security definer set search_path = public as $$
begin perform public.qs_dev_guard(false); return clock_timestamp(); end $$;
grant execute on function public.dev_ping() to authenticated;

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
      'businesses', (select count(distinct public.qs_shop_org(id)) from public.shops),
      'subscriptions', (select count(*) from public.platform_subscriptions),
      'seats_signed_in', (select count(*) from public.platform_seats where revoked_at is null),
      'payments_pending', (select count(*) from public.platform_payments where status = 'pending'),
      'last_audit', (select max(at) from public.platform_audit_log)));
end $$;
grant execute on function public.dev_sysinfo() to authenticated;

create or replace function public.dev_db_tables(p_limit int default 15) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.qs_dev_guard(false);
  return coalesce((select jsonb_agg(jsonb_build_object('table', relname, 'rows', n_live_tup, 'size', pg_size_pretty(pg_total_relation_size(relid)), 'bytes', pg_total_relation_size(relid)) order by pg_total_relation_size(relid) desc)
    from (select * from pg_stat_user_tables where schemaname = 'public' order by pg_total_relation_size(relid) desc limit greatest(1, least(coalesce(p_limit, 15), 50))) t), '[]'::jsonb);
end $$;
grant execute on function public.dev_db_tables(int) to authenticated;

-- Scheduled jobs and their last runs (empty when pg_cron is off).
create or replace function public.dev_cron_jobs() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb := '[]'::jsonb;
begin
  perform public.qs_dev_guard(false);
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then return r; end if;
  begin
    execute $q$select coalesce(jsonb_agg(jsonb_build_object('name', j.jobname, 'schedule', j.schedule, 'active', j.active,
        'last_run', (select d.start_time from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1),
        'last_status', (select d.status from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1)) order by j.jobname), '[]'::jsonb) from cron.job j$q$ into r;
  exception when others then r := '[]'::jsonb; end;
  return r;
end $$;
grant execute on function public.dev_cron_jobs() to authenticated;

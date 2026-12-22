-- Developer dashboard, Phase 1: data map, export and snapshots, archive instead of delete. Safe to run more than once.
-- Needs 20261223 .. 20261232 first. Nothing here changes client data. The only functions that touch client logins are
-- dev_archive_business and dev_restore_business, and they only add or lift a sign-in block.
--
--   1) platform_tenant_tables   the data map: which tables hold business data and how each row belongs to a business
--      dev_refresh_tenant_map   reads the live database and fills the map (run from the Data map page)
--      dev_tenant_map           the map for the page, with a flag for tables that still need a decision
--      dev_confirm_tenant_table you decide for one table (belongs to a business through a column / is not business data)
--   2) dev_tenant_counts, dev_export_table   row counts and chunked reading of one business, used by export and snapshots
--   3) platform_snapshots       a record of every export or stored snapshot (the files live in the private storage bucket business-snapshots)
--   4) platform_org_state       archive state of a business, with retention days (default 60) and the date after which it is due for deletion
--      dev_archive_business / dev_restore_business / dev_set_archive_retention
--   5) dev_list_businesses      now also returns the archive state (the dashboard moves archived businesses to their own tab)
--
-- A business is only an organization_id on shops and profiles (there is no organizations table), so archive state has its own table.

-- 1) DATA MAP ----------------------------------------------------------------------------------------------------------------
create table if not exists public.platform_tenant_tables (
  table_name    text primary key,
  scope         text not null default 'none' check (scope in ('org', 'shop', 'parent', 'none')),
  scope_column  text,                 -- org: the organization column. shop: the shop column. parent: the column that points to parent_table
  parent_table  text,
  parent_column text,                 -- the column of parent_table that scope_column points to
  kind          text not null default 'data' check (kind in ('data', 'settings', 'log', 'skip')),
  confirmed     boolean not null default false,     -- a developer decided this table; discovery never changes it again
  auto          boolean not null default false,     -- worked out by discovery
  note          text,
  updated_at    timestamptz not null default now()
);
alter table public.platform_tenant_tables enable row level security;

-- Every public table that is not business data stays out of exports: a table is "unclassified" while scope = none and kind is not skip.
create or replace function public.platform_assert_map_complete() returns void
language plpgsql stable security definer set search_path = public as $$
declare v text; n int;
begin
  select string_agg(table_name, ', ' order by table_name) into v from (select table_name from public.platform_tenant_tables where scope = 'none' and kind <> 'skip' order by table_name limit 10) x;
  select count(*) into n from public.platform_tenant_tables where scope = 'none' and kind <> 'skip';
  if n > 0 then raise exception 'The data map is not complete: % table(s) still need a decision (%). Open Data map first.', n, v; end if;
end $$;

create or replace function public.dev_refresh_tenant_map() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_added int;
  v_removed int;
  v_pass int := 0;
  v_unclassified int;
begin
  perform public.qs_dev_guard(true);
  -- new tables. The platform's own tables are never business data.
  insert into public.platform_tenant_tables (table_name, scope, kind, auto, confirmed)
  select c.relname, 'none', case when c.relname like 'platform\_%' escape '\' then 'skip' else 'data' end, true, c.relname like 'platform\_%' escape '\'
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
  on conflict (table_name) do nothing;
  get diagnostics v_added = row_count;
  delete from public.platform_tenant_tables t
   where not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = t.table_name and c.relkind in ('r', 'p'));
  get diagnostics v_removed = row_count;

  -- tables with their own organization or shop column
  for r in select table_name from public.platform_tenant_tables where scope = 'none' and kind <> 'skip' and not confirmed loop
    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = r.table_name and column_name = 'organization_id') then
      update public.platform_tenant_tables set scope = 'org', scope_column = 'organization_id', auto = true, updated_at = now() where table_name = r.table_name;
    elsif exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = r.table_name and column_name = 'shop_id') then
      update public.platform_tenant_tables set scope = 'shop', scope_column = 'shop_id', auto = true, updated_at = now() where table_name = r.table_name;
    end if;
  end loop;

  -- tables that belong to a business through a parent (order_items through orders, and so on), up to six levels deep
  loop
    v_pass := v_pass + 1;
    exit when v_pass > 6;
    with cand as (
      select distinct on (c.relname) c.relname as tbl, a.attname as col, pc.relname as ptbl, pa.attname as pcol
        from pg_constraint k
        join pg_class c on c.oid = k.conrelid
        join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
        join pg_class pc on pc.oid = k.confrelid
        join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
        join pg_attribute pa on pa.attrelid = k.confrelid and pa.attnum = k.confkey[1]
        join public.platform_tenant_tables t on t.table_name = c.relname and t.scope = 'none' and t.kind <> 'skip' and not t.confirmed
        join public.platform_tenant_tables p on p.table_name = pc.relname and p.scope <> 'none' and p.kind <> 'skip'
       where k.contype = 'f' and array_length(k.conkey, 1) = 1
       order by c.relname, a.attname)
    update public.platform_tenant_tables t
       set scope = 'parent', scope_column = cand.col, parent_table = cand.ptbl, parent_column = cand.pcol, auto = true, updated_at = now()
      from cand where t.table_name = cand.tbl;
    exit when not found;
  end loop;

  select count(*) into v_unclassified from public.platform_tenant_tables where scope = 'none' and kind <> 'skip';
  return jsonb_build_object('added', v_added, 'removed', v_removed, 'unclassified', v_unclassified);
end $$;
grant execute on function public.dev_refresh_tenant_map() to authenticated;

create or replace function public.dev_tenant_map() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.qs_dev_guard(false);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'table', t.table_name, 'scope', t.scope, 'scope_column', t.scope_column, 'parent_table', t.parent_table, 'parent_column', t.parent_column,
      'kind', t.kind, 'confirmed', t.confirmed, 'auto', t.auto, 'note', t.note,
      'unclassified', (t.scope = 'none' and t.kind <> 'skip'),
      'rows_estimate', (select greatest(c.reltuples, 0)::bigint from pg_class c where c.oid = format('public.%I', t.table_name)::regclass),
      'columns', (select coalesce(jsonb_agg(c.column_name order by c.ordinal_position), '[]') from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.table_name))
      order by (t.scope = 'none' and t.kind <> 'skip') desc, t.table_name)
    from public.platform_tenant_tables t), '[]'::jsonb);
end $$;
grant execute on function public.dev_tenant_map() to authenticated;

-- Decide one table. scope none = "this is not business data" (a shared list or a system table); the kind is then skip.
create or replace function public.dev_confirm_tenant_table(p_table text, p_scope text, p_scope_column text default null, p_parent_table text default null,
                                                           p_parent_column text default null, p_kind text default 'data', p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_kind text := coalesce(p_kind, 'data');
begin
  perform public.qs_dev_guard(true);
  if not exists (select 1 from public.platform_tenant_tables where table_name = p_table) then raise exception 'Unknown table.'; end if;
  if p_scope not in ('org', 'shop', 'parent', 'none') then raise exception 'Unknown scope.'; end if;
  if v_kind not in ('data', 'settings', 'log', 'skip') then raise exception 'Unknown kind.'; end if;
  if p_scope = 'none' then
    v_kind := 'skip'; p_scope_column := null; p_parent_table := null; p_parent_column := null;
  else
    if v_kind = 'skip' then raise exception 'A table that belongs to a business cannot be skipped. Choose "not business data" instead.'; end if;
    if p_scope_column is null or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = p_table and column_name = p_scope_column) then
      raise exception 'Column % does not exist on %.', p_scope_column, p_table;
    end if;
    if p_scope = 'parent' then
      if p_parent_table is null or p_parent_table = p_table then raise exception 'Choose the parent table.'; end if;
      if not exists (select 1 from public.platform_tenant_tables where table_name = p_parent_table and scope <> 'none' and kind <> 'skip') then
        raise exception 'The parent table % must belong to a business first.', p_parent_table;
      end if;
      if p_parent_column is null or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = p_parent_table and column_name = p_parent_column) then
        raise exception 'Column % does not exist on %.', p_parent_column, p_parent_table;
      end if;
    else
      p_parent_table := null; p_parent_column := null;
    end if;
  end if;
  update public.platform_tenant_tables set scope = p_scope, scope_column = p_scope_column, parent_table = p_parent_table, parent_column = p_parent_column,
         kind = v_kind, confirmed = true, note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now() where table_name = p_table;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'DATA_MAP', 'platform_tenant_tables', p_table,
          jsonb_build_object('table', p_table, 'scope', p_scope, 'scope_column', p_scope_column, 'parent_table', p_parent_table, 'kind', v_kind));
end $$;
grant execute on function public.dev_confirm_tenant_table(text, text, text, text, text, text, text) to authenticated;

-- 2) READING ONE BUSINESS ----------------------------------------------------------------------------------------------------
-- The WHERE clause that picks one business's rows from a table. $1 is the organization id.
create or replace function public.platform_tenant_pred(p_table text, p_alias text, p_depth int default 0) returns text
language plpgsql stable security definer set search_path = public as $$
declare t public.platform_tenant_tables; a2 text;
begin
  select * into t from public.platform_tenant_tables where table_name = p_table;
  if not found or t.scope = 'none' then raise exception 'Table % does not belong to a business in the data map.', p_table; end if;
  if p_depth > 8 then raise exception 'Table % is nested too deeply.', p_table; end if;
  if t.scope = 'org' then return format('%I.%I::text = $1::text', p_alias, t.scope_column); end if;
  if t.scope = 'shop' then return format('public.qs_shop_org(%I.%I::text::uuid) = $1', p_alias, t.scope_column); end if;
  a2 := 'p' || (p_depth + 1);
  return format('%I.%I in (select %I.%I from public.%I %I where %s)', p_alias, t.scope_column, a2, t.parent_column, t.parent_table, a2,
                public.platform_tenant_pred(t.parent_table, a2, p_depth + 1));
end $$;

create or replace function public.platform_pk_order(p_table text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select string_agg(format('t.%I', a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
                     from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
                    where i.indrelid = format('public.%I', p_table)::regclass and i.indisprimary), 't.ctid');
$$;

create or replace function public.dev_tenant_counts(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r record; n bigint; v jsonb := '[]'::jsonb;
begin
  perform public.qs_dev_guard(true);
  perform public.platform_assert_map_complete();
  for r in select table_name, kind, scope from public.platform_tenant_tables where scope <> 'none' and kind <> 'skip' order by table_name loop
    execute format('select count(*) from public.%I t where %s', r.table_name, public.platform_tenant_pred(r.table_name, 't')) into n using p_org;
    v := v || jsonb_build_object('table', r.table_name, 'kind', r.kind, 'rows', n);
  end loop;
  return v;
end $$;
grant execute on function public.dev_tenant_counts(uuid) to authenticated;

-- One chunk of one table for one business. The caller keeps asking with the next offset until fewer rows than the limit come back.
create or replace function public.dev_export_table(p_org uuid, p_table text, p_offset int default 0, p_limit int default 1000) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.qs_dev_guard(true);
  perform public.platform_assert_map_complete();
  if not exists (select 1 from public.platform_tenant_tables where table_name = p_table and scope <> 'none' and kind <> 'skip') then
    raise exception 'Table % is not business data.', p_table;
  end if;
  p_limit := least(greatest(coalesce(p_limit, 1000), 1), 5000);
  execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from (select t.* from public.%I t where %s order by %s offset $2 limit $3) x',
                 p_table, public.platform_tenant_pred(p_table, 't'), public.platform_pk_order(p_table)) into v using p_org, greatest(coalesce(p_offset, 0), 0), p_limit;
  return jsonb_build_object('rows', v, 'count', jsonb_array_length(v));
end $$;
grant execute on function public.dev_export_table(uuid, text, int, int) to authenticated;

-- 3) SNAPSHOTS ---------------------------------------------------------------------------------------------------------------
create table if not exists public.platform_snapshots (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  kind            text not null check (kind in ('stored', 'download')),   -- stored: kept in the private bucket. download: a file a developer downloaded.
  status          text not null default 'running' check (status in ('running', 'complete', 'failed')),
  reason          text,
  created_by      uuid,
  created_by_email text,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz,
  tables          int,
  total_rows      bigint,
  bytes           bigint,
  storage_prefix  text,
  manifest        jsonb,
  expires_at      timestamptz
);
create index if not exists platform_snapshots_org on public.platform_snapshots (organization_id, created_at desc);
alter table public.platform_snapshots enable row level security;

insert into public.platform_settings (key, value) values ('snapshot_retention_days', '60'::jsonb), ('archive_retention_days', '60'::jsonb) on conflict (key) do nothing;

create or replace function public.dev_begin_snapshot(p_org uuid, p_kind text, p_reason text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_days int;
begin
  perform public.qs_dev_guard(true);
  if p_kind not in ('stored', 'download') then raise exception 'Unknown snapshot kind.'; end if;
  if not exists (select 1 from public.shops s where public.qs_shop_org(s.id) = p_org) then raise exception 'That business does not exist.'; end if;
  perform public.platform_assert_map_complete();
  select coalesce((value #>> '{}')::int, 60) into v_days from public.platform_settings where key = 'snapshot_retention_days';
  insert into public.platform_snapshots (organization_id, kind, reason, created_by, created_by_email, expires_at)
  values (p_org, p_kind, nullif(btrim(coalesce(p_reason, '')), ''), auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), now() + make_interval(days => coalesce(v_days, 60)))
  returning id into v_id;
  return v_id;
end $$;
grant execute on function public.dev_begin_snapshot(uuid, text, text) to authenticated;

-- p_manifest: [{ "table": "...", "rows": 12, "bytes": 3456 }, ...]
create or replace function public.dev_finish_snapshot(p_id uuid, p_status text, p_manifest jsonb default '[]', p_prefix text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.platform_snapshots;
begin
  perform public.qs_dev_guard(true);
  if p_status not in ('complete', 'failed') then raise exception 'Unknown status.'; end if;
  update public.platform_snapshots set status = p_status, finished_at = now(), manifest = coalesce(p_manifest, '[]'::jsonb), storage_prefix = p_prefix,
         tables = jsonb_array_length(coalesce(p_manifest, '[]'::jsonb)),
         total_rows = (select coalesce(sum((e->>'rows')::bigint), 0) from jsonb_array_elements(coalesce(p_manifest, '[]'::jsonb)) e),
         bytes = (select coalesce(sum((e->>'bytes')::bigint), 0) from jsonb_array_elements(coalesce(p_manifest, '[]'::jsonb)) e)
   where id = p_id and status = 'running' returning * into s;
  if not found then raise exception 'That snapshot is not running.'; end if;
  if p_status = 'complete' then
    insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
    values (auth.uid(), s.created_by_email, 'SNAPSHOT', 'platform_snapshots', s.id::text,
            jsonb_build_object('organization_id', s.organization_id, 'kind', s.kind, 'rows', s.total_rows, 'tables', s.tables, 'reason', s.reason));
  end if;
  return to_jsonb(s) - 'manifest';
end $$;
grant execute on function public.dev_finish_snapshot(uuid, text, jsonb, text) to authenticated;

create or replace function public.dev_get_snapshot(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.platform_snapshots;
begin
  perform public.qs_dev_guard(true);
  select * into s from public.platform_snapshots where id = p_id;
  if not found then raise exception 'That snapshot does not exist.'; end if;
  return to_jsonb(s);
end $$;
grant execute on function public.dev_get_snapshot(uuid) to authenticated;

create or replace function public.dev_set_snapshot_expiry(p_id uuid, p_days int) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare v timestamptz;
begin
  perform public.qs_dev_guard(true);
  if p_days is null or p_days not between 1 and 3650 then raise exception 'Choose 1 to 3650 days.'; end if;
  update public.platform_snapshots set expires_at = created_at + make_interval(days => p_days) where id = p_id returning expires_at into v;
  if not found then raise exception 'That snapshot does not exist.'; end if;
  return v;
end $$;
grant execute on function public.dev_set_snapshot_expiry(uuid, int) to authenticated;

-- Removing a snapshot record. Returns its storage prefix so the edge function can remove the files. Expired = past expires_at.
create or replace function public.dev_delete_snapshot(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v text; v_org uuid;
begin
  perform public.qs_dev_guard(true);
  delete from public.platform_snapshots where id = p_id returning storage_prefix, organization_id into v, v_org;
  if not found then raise exception 'That snapshot does not exist.'; end if;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'SNAPSHOT_DELETED', 'platform_snapshots', p_id::text, jsonb_build_object('organization_id', v_org));
  return v;
end $$;
grant execute on function public.dev_delete_snapshot(uuid) to authenticated;

create or replace function public.dev_expired_snapshots() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.qs_dev_guard(true);
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'organization_id', s.organization_id, 'storage_prefix', s.storage_prefix, 'expires_at', s.expires_at))
                     from public.platform_snapshots s
                    where s.expires_at < now()
                      and not exists (select 1 from public.platform_org_state st where st.organization_id = s.organization_id and st.archived_at is not null)), '[]'::jsonb);
end $$;
grant execute on function public.dev_expired_snapshots() to authenticated;

-- the private bucket for stored snapshots. No policies: only the service role (the business-snapshot edge function) can read or write it.
do $$ begin
  insert into storage.buckets (id, name, public) values ('business-snapshots', 'business-snapshots', false) on conflict (id) do nothing;
exception when others then
  raise notice 'Could not create the storage bucket. Create a private bucket named business-snapshots in Storage.';
end $$;

-- 4) ARCHIVE -----------------------------------------------------------------------------------------------------------------
create table if not exists public.platform_org_state (
  organization_id  uuid primary key,
  archived_at      timestamptz,                 -- set while the business is archived
  archived_by      uuid,
  archived_by_email text,
  reason           text,
  retention_days   int not null default 60,
  delete_after     timestamptz,                 -- archived_at + retention_days. After this date the business is due for deletion (nothing is deleted automatically).
  prev_status      text,                        -- the subscription status before archiving
  banned_user_ids  uuid[] not null default '{}',-- only the logins archiving blocked. People who were already blocked are not in here.
  restored_at      timestamptz,
  updated_at       timestamptz not null default now()
);
alter table public.platform_org_state enable row level security;

create or replace function public.dev_archive_business(p_org uuid, p_reason text default null, p_retention_days int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_days int;
  v_ids uuid[];
  s public.platform_subscriptions;
  v_prev text;
  st public.platform_org_state;
begin
  perform public.qs_dev_guard(true);
  if not exists (select 1 from public.shops x where public.qs_shop_org(x.id) = p_org) then raise exception 'That business does not exist.'; end if;
  if public.platform_is_dev_org(p_org) then raise exception 'A developer business cannot be archived here.'; end if;
  if exists (select 1 from public.platform_org_state where organization_id = p_org and archived_at is not null) then raise exception 'This business is already archived.'; end if;
  if not exists (select 1 from public.platform_snapshots where organization_id = p_org and status = 'complete' and created_at > now() - interval '24 hours') then
    raise exception 'Take a snapshot or export of this business first (within the last 24 hours).';
  end if;
  select coalesce(p_retention_days, (select (value #>> '{}')::int from public.platform_settings where key = 'archive_retention_days'), 60) into v_days;
  if v_days not between 7 and 3650 then raise exception 'Retention must be 7 to 3650 days.'; end if;

  perform pg_advisory_xact_lock(hashtext('seats:' || p_org::text));
  update public.platform_seats set revoked_at = now(), revoked_reason = 'Business archived' where seat_owner = p_org and revoked_at is null;

  -- block the logins of this business, except people who are already blocked and any developer
  select coalesce(array_agg(distinct u.id), '{}') into v_ids
    from auth.users u join public.profiles p on p.id = u.id
   where nullif(to_jsonb(p)->>'organization_id', '')::uuid = p_org
     and (u.banned_until is null or u.banned_until < now())
     and not exists (select 1 from public.platform_admins a where a.user_id = u.id);
  update auth.users set banned_until = now() + interval '100 years' where id = any (v_ids);
  begin delete from auth.sessions where user_id = any (v_ids); exception when others then null; end;   -- end their sessions where that table exists

  select * into s from public.platform_subscriptions where organization_id = p_org for update;
  if found then
    v_prev := s.status;
    update public.platform_subscriptions set status = 'cancelled', updated_at = now() where id = s.id;
  end if;

  insert into public.platform_org_state (organization_id, archived_at, archived_by, archived_by_email, reason, retention_days, delete_after, prev_status, banned_user_ids, restored_at, updated_at)
  values (p_org, now(), auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), nullif(btrim(coalesce(p_reason, '')), ''), v_days,
          now() + make_interval(days => v_days), v_prev, v_ids, null, now())
  on conflict (organization_id) do update set archived_at = excluded.archived_at, archived_by = excluded.archived_by, archived_by_email = excluded.archived_by_email,
         reason = excluded.reason, retention_days = excluded.retention_days, delete_after = excluded.delete_after, prev_status = excluded.prev_status,
         banned_user_ids = excluded.banned_user_ids, restored_at = null, updated_at = now()
  returning * into st;

  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), st.archived_by_email, 'ARCHIVED', 'platform_org_state', p_org::text,
          jsonb_build_object('organization_id', p_org, 'reason', st.reason, 'retention_days', v_days, 'delete_after', st.delete_after, 'logins_blocked', coalesce(array_length(v_ids, 1), 0)));
  return to_jsonb(st) - 'banned_user_ids';
end $$;
grant execute on function public.dev_archive_business(uuid, text, int) to authenticated;

create or replace function public.dev_restore_business(p_org uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare st public.platform_org_state; v_lifted int;
begin
  perform public.qs_dev_guard(true);
  select * into st from public.platform_org_state where organization_id = p_org and archived_at is not null for update;
  if not found then raise exception 'This business is not archived.'; end if;
  -- lift only the blocks archiving added, and never for a person who was moved to the employee recycle bin in the meantime
  update auth.users u set banned_until = null
   where u.id = any (st.banned_user_ids) and u.banned_until > now() + interval '50 years'
     and not exists (select 1 from public.profiles p where p.id = u.id and to_jsonb(p)->>'deleted_at' is not null);
  get diagnostics v_lifted = row_count;
  update public.platform_subscriptions set status = coalesce(st.prev_status, status), updated_at = now()
   where organization_id = p_org and status = 'cancelled' and st.prev_status is not null;
  update public.platform_org_state set archived_at = null, delete_after = null, restored_at = now(), updated_at = now() where organization_id = p_org returning * into st;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'RESTORED', 'platform_org_state', p_org::text,
          jsonb_build_object('organization_id', p_org, 'logins_unblocked', v_lifted));
  return to_jsonb(st) - 'banned_user_ids';
end $$;
grant execute on function public.dev_restore_business(uuid) to authenticated;

-- lengthen or shorten how long an archived business is kept. 7 days at the least, counted from the day it was archived.
create or replace function public.dev_set_archive_retention(p_org uuid, p_days int) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare v timestamptz; v_old int;
begin
  perform public.qs_dev_guard(true);
  if p_days is null or p_days not between 7 and 3650 then raise exception 'Retention must be 7 to 3650 days.'; end if;
  select retention_days into v_old from public.platform_org_state where organization_id = p_org and archived_at is not null;
  if not found then raise exception 'This business is not archived.'; end if;
  update public.platform_org_state set retention_days = p_days, delete_after = archived_at + make_interval(days => p_days), updated_at = now()
   where organization_id = p_org returning delete_after into v;
  insert into public.platform_audit_log (actor, actor_email, action, table_name, row_id, detail)
  values (auth.uid(), (select email from public.platform_admins where user_id = auth.uid()), 'ARCHIVE_RETENTION', 'platform_org_state', p_org::text,
          jsonb_build_object('organization_id', p_org, 'from', v_old, 'to', p_days, 'delete_after', v));
  return v;
end $$;
grant execute on function public.dev_set_archive_retention(uuid, int) to authenticated;

-- What the business page's Data tab shows: archive state and the snapshot list.
create or replace function public.dev_data_overview(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.qs_dev_guard(false);
  return jsonb_build_object(
    'archive', (select to_jsonb(st) - 'banned_user_ids' || jsonb_build_object('logins_blocked', coalesce(array_length(st.banned_user_ids, 1), 0))
                  from public.platform_org_state st where st.organization_id = p_org and st.archived_at is not null),
    'snapshots', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc)
                             from (select id, kind, status, reason, created_by_email, created_at, finished_at, tables, total_rows, bytes, storage_prefix, expires_at
                                     from public.platform_snapshots where organization_id = p_org order by created_at desc limit 30) x), '[]'::jsonb),
    'map_unclassified', (select count(*) from public.platform_tenant_tables where scope = 'none' and kind <> 'skip'),
    'default_archive_days', coalesce((select (value #>> '{}')::int from public.platform_settings where key = 'archive_retention_days'), 60));
end $$;
grant execute on function public.dev_data_overview(uuid) to authenticated;

-- 5) THE BUSINESSES LIST now carries the archive state ------------------------------------------------------------------------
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
        'seats_active', (select count(*) from public.platform_seats z where z.seat_owner = o.org and z.revoked_at is null),
        'archive', (select jsonb_build_object('archived_at', st.archived_at, 'delete_after', st.delete_after, 'retention_days', st.retention_days, 'reason', st.reason)
                      from public.platform_org_state st where st.organization_id = o.org and st.archived_at is not null)
      ) as row_j
      from (select distinct nullif(to_jsonb(s)->>'organization_id', '')::uuid as org from public.shops s) o
      where o.org is not null and not public.platform_is_dev_org(o.org)
    ) q
  ), '[]'::jsonb);
end $$;
grant execute on function public.dev_list_businesses() to authenticated;

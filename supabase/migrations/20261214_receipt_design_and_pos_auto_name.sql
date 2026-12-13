-- =====================================================================
-- Design receipt (printed receipt, POS printout, e-receipt email)
-- + automatic unique POS device names.
-- Safe to run more than once.
-- =====================================================================

-- 1) receipt_templates: new design columns (one row per shop, as before)
create table if not exists public.receipt_templates (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null unique,
  updated_at timestamptz default now()
);
alter table public.receipt_templates add column if not exists business_name text;
alter table public.receipt_templates add column if not exists tax_pin text;
alter table public.receipt_templates add column if not exists header_text text;
alter table public.receipt_templates add column if not exists footer_text text;
alter table public.receipt_templates add column if not exists show_tax_breakdown boolean default true;
alter table public.receipt_templates add column if not exists show_cashier_name boolean default true;
alter table public.receipt_templates add column if not exists logo_url text;
alter table public.receipt_templates add column if not exists e_logo_url text;
alter table public.receipt_templates add column if not exists print_header boolean default true;
alter table public.receipt_templates add column if not exists e_receipt_format text default 'standard';
alter table public.receipt_templates add column if not exists attach_pdf boolean default false;
alter table public.receipt_templates add column if not exists print_product_code boolean default false;
alter table public.receipt_templates add column if not exists print_product_name boolean default true;
alter table public.receipt_templates add column if not exists print_line_number boolean default true;
alter table public.receipt_templates add column if not exists print_total_products boolean default false;
alter table public.receipt_templates add column if not exists print_total_quantity boolean default false;
alter table public.receipt_templates add column if not exists print_combo_items boolean default true;
alter table public.receipt_templates add column if not exists print_card_details boolean default false;
alter table public.receipt_templates add column if not exists receipt_comments boolean default false;
alter table public.receipt_templates add column if not exists customer_signature boolean default false;
alter table public.receipt_templates add column if not exists e_signature boolean default false;
alter table public.receipt_templates add column if not exists print_gross_total boolean default false;
alter table public.receipt_templates add column if not exists hide_included_tax boolean default false;
alter table public.receipt_templates add column if not exists updated_at timestamptz default now();

do $$ begin
  alter table public.receipt_templates
    add constraint receipt_templates_format_chk check (e_receipt_format in ('standard','professional'));
exception when duplicate_object then null; end $$;

-- 2) Logo storage (public read; signed-in staff can upload)
insert into storage.buckets (id, name, public)
values ('receipt-logos', 'receipt-logos', true)
on conflict (id) do update set public = true;

drop policy if exists "receipt logos read" on storage.objects;
create policy "receipt logos read" on storage.objects
  for select using (bucket_id = 'receipt-logos');
drop policy if exists "receipt logos write" on storage.objects;
create policy "receipt logos write" on storage.objects
  for insert to authenticated with check (bucket_id = 'receipt-logos');
drop policy if exists "receipt logos update" on storage.objects;
create policy "receipt logos update" on storage.objects
  for update to authenticated using (bucket_id = 'receipt-logos');
drop policy if exists "receipt logos delete" on storage.objects;
create policy "receipt logos delete" on storage.objects
  for delete to authenticated using (bucket_id = 'receipt-logos');

-- 3) The POS app reads its shop's design through this function
--    (works for any signed-in user of the same business, no table policy needed)
create or replace function public.get_receipt_template(p_shop_id uuid)
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select to_jsonb(t)
  from public.receipt_templates t
  join public.shops s on s.id = t.shop_id
  where t.shop_id = p_shop_id
    and s.organization_id = (select p.organization_id from public.profiles p where p.id = auth.uid())
  limit 1;
$$;
revoke all on function public.get_receipt_template(uuid) from public;
grant execute on function public.get_receipt_template(uuid) to authenticated;

-- 4) A POS device gets its own unique name the first time it is signed in.
--    Returns the existing terminal when this device is already registered.
create or replace function public.auto_register_pos_terminal(
  p_shop_id uuid,
  p_fingerprint text,
  p_platform text default 'android',
  p_app_version text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_row public.pos_terminals%rowtype;
  v_n int := 1;
  v_name text;
  v_key text;
  v_try int := 0;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select s.organization_id into v_org from public.shops s where s.id = p_shop_id;
  if v_org is null or v_org is distinct from (select p.organization_id from public.profiles p where p.id = auth.uid()) then
    raise exception 'Shop not available';
  end if;

  select * into v_row from public.pos_terminals
   where device_fingerprint = p_fingerprint and deleted_at is null
   order by created_at desc limit 1;
  if found then
    return jsonb_build_object('linked', true, 'id', v_row.id, 'shop_id', v_row.shop_id,
      'name', v_row.name, 'pos_key', v_row.pos_key, 'is_active', coalesce(v_row.is_active, true));
  end if;

  -- next free "POS 1", "POS 2" ... in this shop (max 8 characters)
  loop
    v_name := 'POS ' || v_n;
    exit when not exists (
      select 1 from public.pos_terminals
       where shop_id = p_shop_id and deleted_at is null and lower(name) = lower(v_name));
    v_n := v_n + 1;
  end loop;

  loop
    v_key := 'QS' || lpad((floor(random() * 100000000))::bigint::text, 8, '0');
    exit when not exists (select 1 from public.pos_terminals where pos_key = v_key);
    v_try := v_try + 1; exit when v_try > 20;
  end loop;

  insert into public.pos_terminals (shop_id, name, pos_key, platform, is_active,
                                    device_fingerprint, app_version, name_source, created_by, last_seen_at)
  values (p_shop_id, v_name, v_key, p_platform, true, p_fingerprint, p_app_version, 'device', auth.uid(), now())
  returning * into v_row;

  return jsonb_build_object('linked', true, 'id', v_row.id, 'shop_id', v_row.shop_id,
    'name', v_row.name, 'pos_key', v_row.pos_key, 'is_active', true);
end;
$$;
revoke all on function public.auto_register_pos_terminal(uuid, text, text, text) from public;
grant execute on function public.auto_register_pos_terminal(uuid, text, text, text) to authenticated;

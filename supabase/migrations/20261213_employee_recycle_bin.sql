-- Employee bin: a removed employee is kept for 30 days and can be restored from Deleted items.
alter table public.profiles
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references public.profiles(id) on delete set null,
  add column if not exists purged_at  timestamptz;

create index if not exists profiles_deleted_at_idx on public.profiles (organization_id, deleted_at) where deleted_at is not null;

-- Expired employees (30+ days in the bin) are cleared by the app whenever an administrator opens Deleted items.

-- Customers page: a customer code and an active / inactive status.
-- Safe to run more than once. Without it the Customers page still works; the code is not saved and the status switch cannot be changed.
alter table public.customers add column if not exists code text;
alter table public.customers add column if not exists is_active boolean not null default true;

notify pgrst, 'reload schema';

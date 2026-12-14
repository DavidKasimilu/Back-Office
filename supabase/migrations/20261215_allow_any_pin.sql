-- Allow any 4-digit PIN (0000, 1111, 1234, 2580 ... are no longer refused).
-- The "easy pattern" rule lived in public.is_weak_pin(). It now only checks that the PIN is 4 digits.
-- The function is redefined with the argument list it already has, so every caller keeps working.
-- PINs must still be unique among the people on the same lock screen (pin_conflict_for_scope is untouched).

do $$
declare
  r record;
begin
  for r in
    select p.oid, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'is_weak_pin'
  loop
    execute format(
      'create or replace function public.is_weak_pin(%s) returns boolean language sql immutable as $f$ select $1 is null or $1 !~ ''^[0-9]{4}$'' $f$',
      r.args
    );
  end loop;
end $$;

-- If a PIN is still refused after this, another function has its own copy of the rule. Find it with:
--   select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   where n.nspname = 'public' and p.prosrc ilike '%2580%';

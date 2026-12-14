-- 20261216_categories_and_units_fields.sql
-- Run ONCE in Supabase > SQL Editor (safe to run again). Only adds columns; nothing existing is changed or removed.
--
-- Back Office > Categories
--   parent_id   a sub category points at its main category
--   image_url   picture shown in the category list
--   tile_color  colour tile used when there is no picture
--   sort_order  "Change order" (lowest first)
-- Back Office > Units / measurements
--   weight_scale  the unit is weighed on a scale
--   conversions   [{ "name": "Case", "value": 12, "is_default": false }, ...]
--
-- Without this file both pages still list, add, rename and delete; pictures, colours, sub categories, order,
-- weight scale and conversions are simply not stored.

begin;

alter table public.categories add column if not exists parent_id  uuid references public.categories(id) on delete set null;
alter table public.categories add column if not exists image_url  text;
alter table public.categories add column if not exists tile_color text;
alter table public.categories add column if not exists sort_order integer;

create index if not exists categories_parent_idx on public.categories (parent_id);

alter table public.measurement_units add column if not exists weight_scale boolean not null default false;
alter table public.measurement_units add column if not exists conversions  jsonb   not null default '[]'::jsonb;

commit;

-- Make PostgREST see the new columns straight away
notify pgrst, 'reload schema';

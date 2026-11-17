-- FG Library — finished-goods photo catalogue.
--
-- One row per finished-goods article (an INV code). Articles are browsed by
-- SEASON, then FAMILY (Cupcake, Rock, Athens, …). Season is optional: it can be
-- filled in later from the portal, so it's null until someone sets it.
-- Like rm_item, photos live on Cloudinary and the row keeps the public_id.
--
-- Separate from rm_item on purpose: nothing here reads or changes RM stock.

create table if not exists public.fg_item (
  id               bigint generated always as identity primary key,
  season           text,                       -- e.g. "SS26"; null = not assigned yet
  family           text        not null,       -- e.g. "Cupcake", "New York"
  sr               integer     not null,       -- serial number within the family
  inv              text,                       -- INV code, e.g. "INV34740"
  name             text,                       -- full item name from the sheet
  model            text,                       -- design within the family, e.g. "Cupcake 034"
  category         text,                       -- e.g. "School bag", "Laptop Bag"
  colour           text,                       -- colour code(s), e.g. "LPNK", "LVD-ARBL"
  customer         text,                       -- e.g. "DMart"
  photo_path       text,                       -- Cloudinary public_id, or null
  photo_updated_at timestamptz,
  extra            jsonb       not null default '{}'::jsonb,
  updated_by       text,                       -- name from the portal's "Your name"
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (family, sr)
);

-- An INV code identifies one article, so re-uploading the same sheet updates
-- rather than duplicates. Blank INVs are allowed (items added by hand).
create unique index if not exists fg_item_inv_key
  on public.fg_item (upper(inv)) where inv is not null and inv <> '';

create index if not exists fg_item_season_family_idx
  on public.fg_item (season, family, sr);

create or replace function public.fg_item_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists fg_item_touch_updated_at on public.fg_item;
create trigger fg_item_touch_updated_at
  before update on public.fg_item
  for each row execute function public.fg_item_touch_updated_at();

-- ── Row-level security ──────────────────────────────────────────────────────
-- Same model as rm_item: anyone can browse; every write goes through the
-- server with the service-role key, which bypasses RLS.
alter table public.fg_item enable row level security;

drop policy if exists fg_item_read on public.fg_item;
create policy fg_item_read on public.fg_item for select using (true);

grant select on public.fg_item to anon, authenticated;

-- Live updates across devices, like rm_item.
do $$ begin
  alter publication supabase_realtime add table public.fg_item;
exception when duplicate_object then null; end $$;

-- Verify:
-- select coalesce(season, '(none)') season, family, count(*), count(photo_path) photos
--   from public.fg_item group by 1, 2 order by 1, 2;

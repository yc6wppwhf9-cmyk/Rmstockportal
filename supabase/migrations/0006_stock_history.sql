-- Track when items change and keep a history of every stock change.
--
-- * rm_item.updated_at — stamped automatically whenever any field of a row
--   actually changes (a re-upload of identical data leaves it alone).
-- * rm_stock_history — one row per change to inventory / qty_pcs, holding the
--   old and new values. Filled by a trigger, so both the "Update Stock" button
--   and file uploads on /manage are captured without app changes.

alter table public.rm_item
  add column if not exists updated_at timestamptz;

create or replace function public.rm_item_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if row(new.*) is distinct from row(old.*) then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists rm_item_touch_updated_at on public.rm_item;
create trigger rm_item_touch_updated_at
  before update on public.rm_item
  for each row execute function public.rm_item_touch_updated_at();

create table if not exists public.rm_stock_history (
  id             bigint generated always as identity primary key,
  item_id        bigint not null references public.rm_item (id) on delete cascade,
  department     text   not null,
  thaily         text   not null,
  sr             integer not null,
  name           text,
  old_inventory  numeric,
  new_inventory  numeric,
  old_qty_pcs    numeric,
  new_qty_pcs    numeric,
  uom            text,
  changed_at     timestamptz not null default now()
);

create index if not exists rm_stock_history_changed_at_idx
  on public.rm_stock_history (changed_at desc);
create index if not exists rm_stock_history_item_idx
  on public.rm_stock_history (item_id, changed_at desc);

-- Written only by the trigger / service role; not exposed to the anon key.
alter table public.rm_stock_history enable row level security;

create or replace function public.rm_item_log_stock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.inventory is distinct from old.inventory
     or new.qty_pcs is distinct from old.qty_pcs then
    insert into public.rm_stock_history
      (item_id, department, thaily, sr, name,
       old_inventory, new_inventory, old_qty_pcs, new_qty_pcs, uom)
    values
      (new.id, new.department, new.thaily, new.sr, new.name,
       old.inventory, new.inventory, old.qty_pcs, new.qty_pcs, new.uom);
  end if;
  return new;
end;
$$;

drop trigger if exists rm_item_log_stock on public.rm_item;
create trigger rm_item_log_stock
  after update of inventory, qty_pcs on public.rm_item
  for each row execute function public.rm_item_log_stock();

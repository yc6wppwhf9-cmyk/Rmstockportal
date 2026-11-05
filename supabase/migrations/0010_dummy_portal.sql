-- Rough-work "dummy portal": a separate copy of the stock tables for a second
-- deployment built with NEXT_PUBLIC_TABLE_PREFIX=dummy_. It reads and writes
-- only these tables, with the public (anon) key, so it can never change the
-- real rm_item. Seeded with a copy of the real data at creation time.

create table if not exists public.dummy_rm_item (like public.rm_item including all);
create table if not exists public.dummy_rm_stock_history (like public.rm_stock_history including all);

insert into public.dummy_rm_item overriding system value
select * from public.rm_item
on conflict do nothing;
insert into public.dummy_rm_stock_history overriding system value
select * from public.rm_stock_history
on conflict do nothing;

select setval(pg_get_serial_sequence('public.dummy_rm_item', 'id'), coalesce((select max(id) from public.dummy_rm_item), 1));
select setval(pg_get_serial_sequence('public.dummy_rm_stock_history', 'id'), coalesce((select max(id) from public.dummy_rm_stock_history), 1));

-- Same behaviour as the real tables' triggers (0006, 0009), writing to the dummy history.
create or replace function public.dummy_rm_item_log_stock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.inventory is distinct from old.inventory
     or new.qty_pcs is distinct from old.qty_pcs then
    insert into public.dummy_rm_stock_history
      (item_id, department, thaily, sr, name,
       old_inventory, new_inventory, old_qty_pcs, new_qty_pcs, uom,
       action, changed_by, device, ip)
    values
      (new.id, new.department, new.thaily, new.sr, new.name,
       old.inventory, new.inventory, old.qty_pcs, new.qty_pcs, new.uom,
       case when new.inventory = 0 and coalesce(old.inventory, 0) <> 0 then 'out of stock' else 'stock' end,
       public.request_header('x-changed-by'), public.request_header('x-device'),
       coalesce(public.request_header('x-client-ip'), split_part(public.request_header('x-forwarded-for'), ',', 1)));
  end if;
  return new;
end;
$$;

create or replace function public.dummy_rm_item_log_event()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  r public.dummy_rm_item;
  act text;
begin
  if tg_op = 'INSERT' then r := new; act := 'added';
  elsif tg_op = 'DELETE' then r := old; act := 'deleted';
  elsif new.photo_path is distinct from old.photo_path then
    r := new; act := case when new.photo_path is null then 'photo removed' else 'photo' end;
  else
    return null;
  end if;
  insert into public.dummy_rm_stock_history
    (item_id, department, thaily, sr, name, old_inventory, new_inventory,
     old_qty_pcs, new_qty_pcs, uom, action, changed_by, device, ip)
  values
    (r.id, r.department, r.thaily, r.sr, r.name,
     case when tg_op = 'INSERT' then null else r.inventory end,
     case when tg_op = 'DELETE' then null else r.inventory end,
     case when tg_op = 'INSERT' then null else r.qty_pcs end,
     case when tg_op = 'DELETE' then null else r.qty_pcs end,
     r.uom, act,
     public.request_header('x-changed-by'), public.request_header('x-device'),
     coalesce(public.request_header('x-client-ip'), split_part(public.request_header('x-forwarded-for'), ',', 1)));
  return null;
end;
$$;

drop trigger if exists dummy_rm_item_touch_updated_at on public.dummy_rm_item;
create trigger dummy_rm_item_touch_updated_at
  before update on public.dummy_rm_item
  for each row execute function public.rm_item_touch_updated_at();
drop trigger if exists dummy_rm_item_log_stock on public.dummy_rm_item;
create trigger dummy_rm_item_log_stock
  after update of inventory, qty_pcs on public.dummy_rm_item
  for each row execute function public.dummy_rm_item_log_stock();
drop trigger if exists dummy_rm_item_log_event on public.dummy_rm_item;
create trigger dummy_rm_item_log_event
  after insert or delete or update of photo_path on public.dummy_rm_item
  for each row execute function public.dummy_rm_item_log_event();

-- The dummy site has no service-role key: the public key may read and write
-- the dummy tables only (rm_item stays read-only to it).
alter table public.dummy_rm_item enable row level security;
alter table public.dummy_rm_stock_history enable row level security;
drop policy if exists dummy_item_all on public.dummy_rm_item;
create policy dummy_item_all on public.dummy_rm_item for all to anon, authenticated using (true) with check (true);
drop policy if exists dummy_history_read on public.dummy_rm_stock_history;
create policy dummy_history_read on public.dummy_rm_stock_history for select to anon, authenticated using (true);
drop policy if exists dummy_history_insert on public.dummy_rm_stock_history;
create policy dummy_history_insert on public.dummy_rm_stock_history for insert to anon, authenticated with check (true);
grant select, insert, update, delete on public.dummy_rm_item to anon, authenticated;
grant select, insert on public.dummy_rm_stock_history to anon, authenticated;

-- Live updates on the dummy site, like rm_item on the real one.
do $$ begin
  alter publication supabase_realtime add table public.dummy_rm_item;
exception when duplicate_object then null; end $$;

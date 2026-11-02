-- Record who made each change: the app sends the user's name, device and IP
-- as request headers (x-changed-by, x-device, x-client-ip) on every write, and
-- the triggers copy them into rm_stock_history. Item adds, deletes and photo
-- changes are logged too, so history must outlive deleted items (no FK).

alter table public.rm_stock_history
  drop constraint if exists rm_stock_history_item_id_fkey,
  add column if not exists action text not null default 'stock',
  add column if not exists changed_by text,
  add column if not exists device text,
  add column if not exists ip text;

-- One header from the current API request, or null outside one (SQL editor).
create or replace function public.request_header(name text)
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(trim(nullif(current_setting('request.headers', true), '')::json ->> name), '')
$$;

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

-- Item added / deleted / photo changed.
create or replace function public.rm_item_log_event()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  r public.rm_item;
  act text;
begin
  if tg_op = 'INSERT' then r := new; act := 'added';
  elsif tg_op = 'DELETE' then r := old; act := 'deleted';
  elsif new.photo_path is distinct from old.photo_path then
    r := new; act := case when new.photo_path is null then 'photo removed' else 'photo' end;
  else
    return null;
  end if;
  insert into public.rm_stock_history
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

drop trigger if exists rm_item_log_event on public.rm_item;
create trigger rm_item_log_event
  after insert or delete or update of photo_path on public.rm_item
  for each row execute function public.rm_item_log_event();

-- New columns sit mid-view, so it is recreated.
drop view if exists public.rm_stock_changes;
create view public.rm_stock_changes with (security_invoker = true) as
select to_char(changed_at at time zone 'Asia/Kolkata', 'DD Mon YYYY HH12:MI AM') as changed_at_ist,
       department, thaily, sr, name, action,
       old_inventory, new_inventory, new_inventory - old_inventory as change,
       uom, changed_by, device, ip, changed_at
from public.rm_stock_history;

-- Keep a full copy of every deleted item in the history (snapshot), so the
-- admin page can restore it. Same change for the dummy portal's tables.

alter table public.rm_stock_history add column if not exists snapshot jsonb;
alter table public.dummy_rm_stock_history add column if not exists snapshot jsonb;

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
     old_qty_pcs, new_qty_pcs, uom, action, changed_by, device, ip, snapshot)
  values
    (r.id, r.department, r.thaily, r.sr, r.name,
     case when tg_op = 'INSERT' then null else r.inventory end,
     case when tg_op = 'DELETE' then null else r.inventory end,
     case when tg_op = 'INSERT' then null else r.qty_pcs end,
     case when tg_op = 'DELETE' then null else r.qty_pcs end,
     r.uom, act,
     public.request_header('x-changed-by'), public.request_header('x-device'),
     coalesce(public.request_header('x-client-ip'), split_part(public.request_header('x-forwarded-for'), ',', 1)),
     case when tg_op = 'DELETE' then to_jsonb(old) end);
  return null;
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
     old_qty_pcs, new_qty_pcs, uom, action, changed_by, device, ip, snapshot)
  values
    (r.id, r.department, r.thaily, r.sr, r.name,
     case when tg_op = 'INSERT' then null else r.inventory end,
     case when tg_op = 'DELETE' then null else r.inventory end,
     case when tg_op = 'INSERT' then null else r.qty_pcs end,
     case when tg_op = 'DELETE' then null else r.qty_pcs end,
     r.uom, act,
     public.request_header('x-changed-by'), public.request_header('x-device'),
     coalesce(public.request_header('x-client-ip'), split_part(public.request_header('x-forwarded-for'), ',', 1)),
     case when tg_op = 'DELETE' then to_jsonb(old) end);
  return null;
end;
$$;

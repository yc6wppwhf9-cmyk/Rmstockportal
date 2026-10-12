-- Views for checking when departments and stock were last updated.
-- Open them in the Supabase Table Editor, or query them in the SQL Editor.
-- Times are shown in India time (IST); the raw timestamp column sorts correctly.

create or replace view public.rm_department_last_update with (security_invoker = true) as
select i.department,
       count(*) as items,
       to_char(max(i.updated_at) at time zone 'Asia/Kolkata', 'DD Mon YYYY HH12:MI AM') as last_updated_ist,
       to_char(max(h.changed_at) at time zone 'Asia/Kolkata', 'DD Mon YYYY HH12:MI AM') as last_stock_change_ist,
       count(*) filter (where (i.updated_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date) as items_updated_today,
       max(i.updated_at) as last_updated
from public.rm_item i
left join lateral (select max(changed_at) changed_at from public.rm_stock_history s where s.item_id = i.id) h on true
group by i.department;

create or replace view public.rm_stock_changes with (security_invoker = true) as
select to_char(changed_at at time zone 'Asia/Kolkata', 'DD Mon YYYY HH12:MI AM') as changed_at_ist,
       department, thaily, sr, name,
       old_inventory, new_inventory, new_inventory - old_inventory as change,
       uom, changed_at
from public.rm_stock_history;

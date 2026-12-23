# High Spirit · RM Stock Portal

Raw-material stock by department, with photos, Excel upload/download and a
history of every change (who, device, IP).

## Admin page (`/admin`)

One admin login for the audit log. Staff keep using the portal directly with
the name they enter once per device.

- **Change log**: every stock change, out of stock, item added or deleted and
  photo change, filterable by date, person, department and type, with a
  per-person summary and an **Excel download**.
- **Restore**: a deleted item can be put back from its row in the log.
- **Delete product** is admin-only: staff can set stock to 0 but can't remove
  an item.

### Setup

1. Run `supabase/migrations/0012_delete_snapshot.sql` (keeps a copy of each
   deleted item so it can be restored). Safe to re-run.
2. In Vercel, add `ADMIN_PASSCODE` (the admin password) and redeploy. Without
   it nobody can log in as admin or delete products.

The FG Library tables from `0011_fg_item.sql` are no longer used by the app but
are kept in the database.

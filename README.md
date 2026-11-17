# High Spirit · RM Stock Portal + FG Library

## FG Library (`/fg`)

Photos of every finished-goods article, browsed by **season → family**.

- **/fg**: the gallery. Pick a season, then a family, then search by INV, model,
  colour or category. Tap an article to view it full size, take or upload its
  photo, or **Edit details** (season, family, INV, model, colour, …).
  A colour with no photo of its own shows its model's photo, labelled
  "Model photo". The counts only include articles with their own photo.
- **/fg/manage**: passcode-protected (same `MANAGE_PASSCODE` as `/manage`):
  - **Upload Excel**: one sheet per family, with `INV` and `ITEM NAME` columns
    and the photo on each row. Model, category, customer and colour come from
    the item name (`Priority Cupcake 034 School bag DM LPNK`). Re-uploading
    matches on INV and updates instead of duplicating.
  - **Seasons & families**: set a season for a whole family, rename a season
    or a family.
  - **Add article**: add a single article, with an optional photo.

### One-time setup

1. Run `supabase/migrations/0011_fg_item.sql` in the Supabase SQL editor of the
   portal's project. It creates the `fg_item` table and is safe to re-run. It
   doesn't touch `rm_item`.
2. Deploy. No new environment variables are needed: it uses the same Supabase,
   Cloudinary and `MANAGE_PASSCODE` settings as the RM portal. Photos go to the
   Cloudinary folder `fg-library/<family>/`.

-- Stock per godown for items held in more than one, e.g. {"B7": 75400, "CFC": 8000}.
-- inventory stays the total; extra->>'Godown' lists the godowns ("B7, CFC").
alter table public.rm_item add column if not exists godown_stock jsonb;

# Rules for Claude

These rules come from the repository owner and apply to every session.

## Database: never change it directly

- Do not run or apply SQL or migrations on any database (local, staging or production) by any route, including the Supabase tools, the Supabase CLI, `psql` or scripts.
- When a change needs SQL, write it as a file in `supabase/migrations/`, tell the owner, and let them review and run it.

## Git: never push directly to `main`

- Do not commit to, push to or merge into `main`.
- Put all work on a separate branch. The owner decides when it is merged.
- Open a pull request only when the owner asks for one.

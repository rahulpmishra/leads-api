# AI log

What the AI produced, what was wrong with it, and what changed. One entry per real catch, added when it happens.

| Date | Where | What the AI produced | What was wrong | What changed |
|---|---|---|---|---|
| 30 Nov | `lib/auth.ts`, `lib/http.ts` | `authenticate()` threw the 401 `ApiError` itself, so `auth.ts` imported `http.ts` while `http.ts` imported `auth.ts`. | A circular import. It worked, but load order becomes fragile and a later edit could leave one side `undefined`. Caught on self-review before commit. | `authenticate()` now returns the key name or `null`; `route()` in `http.ts` owns the 401. Imports go one way. |
| 30 Nov | `supabase/migrations/…_init.sql` | A schema that enabled RLS and revoked rights from `anon`, but assumed Supabase still grants new `public` tables to `service_role` automatically (it also "revoked update" from `service_role`, which did nothing). | Supabase stopped auto-granting new public tables to its API roles in 2026. The first integration run failed with `permission denied for table leads` (42501): the server's own key could not reach the tables. | New migration `…_grant_server_role.sql` grants `service_role` exactly what it needs, and no `UPDATE` on `lead_events`, so "history is never edited" is now really enforced. Checked against the Supabase changelog, not memory. |

-- Supabase no longer grants new public tables to its API roles automatically (changed in 2026),
-- so the server's role gets exactly the rights it needs. anon and authenticated get nothing.
grant select, insert, update, delete on public.leads to service_role;
grant select, insert, delete on public.lead_events to service_role; -- no update: history is never edited
grant select, insert, update, delete on public.api_keys to service_role;

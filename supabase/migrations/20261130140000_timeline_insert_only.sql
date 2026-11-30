-- The timeline is insert-only for the server: no update (never granted) and now no delete.
-- Events still go when their lead is deleted: the foreign key's ON DELETE CASCADE runs as the
-- table owner, not as service_role. (Leads have no delete endpoint; only test cleanup deletes.)
revoke delete on public.lead_events from service_role;

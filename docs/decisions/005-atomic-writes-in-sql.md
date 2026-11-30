# 005: Write paths run as SQL functions; the database is locked to the server

**Context.** Creating a lead (with the duplicate check and fill-in) and updating one (status change plus note) each touch two tables. Two agents can update the same lead at once.

**Decision.** `create_lead` and `update_lead` are Postgres functions, so each request is one transaction. The transition rules stay in TypeScript. `update_lead` only applies the change if the lead still has the status the API read, and returns a conflict otherwise. Row-level security is on with no policies, and execute rights on the functions are revoked from `public`, `anon` and `authenticated`. Only the server's secret key gets through.

**Why.** Two separate calls from TypeScript could leave a status change without its timeline entry if the second call failed. The status guard turns a lost update into a clear `409`. Postgres grants execute on new functions to everyone by default, so without the revoke the publishable key could call them through Supabase's REST layer.

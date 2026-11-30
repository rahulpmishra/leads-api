# Leads API

One place for a real estate team's leads. Website forms, ad tools and agents send leads in. Agents list them, read each lead's history and move it along the pipeline.

- **Live:** https://leads-api-pi.vercel.app (`GET /` lists the endpoints)
- **Key:** every `/api/leads` and `/api/mcp` request needs an `x-api-key` header. The reviewer key is in my submission email.
- **Full contract:** [docs/spec.md](docs/spec.md). Why each decision was made: [docs/decisions/](docs/decisions/).
- **Stack:** Next.js 16 route handlers and TypeScript on Vercel (Montréal), Supabase Postgres (Canada Central), zod, Vitest.

## Examples

```sh
B=https://leads-api-pi.vercel.app; K="x-api-key: <key>"

curl -X POST $B/api/leads -H "$K" -H "content-type: application/json" \
  -d '{"name":"Priya Sharma","phone":"(416) 555-0199","source":"Instagram","budget":"$750k","notes":"Asked about schools"}'
# 201 {"data":{"id":"6f1c…","phone":"+14165550199","source":"instagram","budget":750000,"status":"new",…},"duplicate":false}
# same phone again, in any format: 200 with the existing lead and "duplicate":true

curl "$B/api/leads?status=new&source=instagram&limit=20" -H "$K"
# 200 {"data":[…],"next_cursor":"eyJzIjo0Mn0"}   send cursor=<next_cursor> for the next page; null means the last page

curl $B/api/leads/<id> -H "$K"
# 200 the lead plus "timeline": created, notes, status changes, repeat submissions, oldest first, each with the key that made it

curl -X PATCH $B/api/leads/<id> -H "$K" -H "content-type: application/json" -d '{"status":"contacted","note":"Left a voicemail"}'
# 200 the updated lead and timeline
```

When things go wrong (every error has this shape and a `request_id`):

```
no key or a bad key   401 {"error":{"code":"unauthorized","message":"Missing or invalid API key. Send it in the x-api-key header.",…}}
a US phone number     422 {"error":{"code":"validation_failed","details":[{"field":"phone","message":"Must be a Canadian phone number (this one looks like US)."}],…}}
contacted → closed_won 409 {"error":{"code":"invalid_transition","current_status":"contacted","allowed_next":["qualified","closed_lost"],…}}
unknown lead id       404 {"error":{"code":"not_found",…}}
```

## Decisions

- **Duplicates.** The same phone, normalised to `+1XXXXXXXXXX`, means the same person. A repeat doesn't create a second lead: it returns `200` with the existing lead and `duplicate: true`. Empty `email`, `budget` and `looking_for` get filled in, nothing is overwritten, and a `repeat_submission` entry on the timeline shows the agent that the person came back, and from where. A unique index inside one SQL function enforces this, so 10 simultaneous submissions make exactly one lead (there's a test). I've fixed this kind of check-then-insert race in production before, where it had wrongly marked 59 scans as duplicates, so here the database owns the rule.
- **Status changes.** `new → contacted / closed_lost`, `contacted → qualified / closed_lost`, `qualified → closed_won / closed_lost`, `closed_lost → contacted` (they came back), and `closed_won` is final. Sending the current status again is a harmless `200`, so retries are safe. Anything else is a `409` that lists the allowed next steps. If two agents change the same lead at once, the second gets a `409`. The table lives in `lib/statuses.ts`.
- **Errors.** One shape everywhere. `400` for bad JSON or query, `401` for any bad key (one message, so nobody can probe which keys exist), `404` for an unknown id, `422` listing every field problem at once, `500` with no internals. `POST` ignores unknown fields, so an ad tool's `utm_source` never loses a lead. `PATCH` and the list query reject them, so a typo like `stauts` isn't silently dropped.
- **Thousands of leads.** Cursor paging on an internal sequence number, newest first, 20 per page by default and 100 at most. It walks an index, so page 500 is as fast as page 1, and new leads arriving mid-scroll don't shift the pages. There's no total count, because counting a big table on every request is slow and paging doesn't need it.
- **Assumptions.** Canadian numbers only, US ones are rejected. Budget is one CAD amount: `"$750k"`, `"1.2M"` and `"750,000"` work, ranges are rejected rather than guessed. Notes are a timeline you add to, not one text field you overwrite. Only key hashes are stored.

## Run it locally

1. Node 20.9+, then `npm ci`.
2. Create a Supabase project and apply the SQL: `npx supabase link --project-ref <ref>`, then `npx supabase db push --remote`.
3. Copy `.env.example` to `.env.local` and fill it in.
4. Make an API key: the two-line recipe is under Auth in [docs/spec.md](docs/spec.md).
5. `npm run dev`, then call http://localhost:3000.

## Tests

- `npm test`: unit tests, no database. Phone and budget parsing, the transition table, validation, error shapes, and the routes against an in-memory stand-in. GitHub Actions runs them on every push, with a type check and a secret scan of the whole history.
- `npm run test:integration`: the real route handlers against Supabase. Auth failures, error codes, duplicates and the 10-way race, transitions, paging to the end, the database lockdown, and the MCP tools. Test data uses fictional `+1 867 555-01xx` numbers and is deleted at the start and end of each run. Run one at a time.
- `npm run smoke -- <url>`: checks a running deployment against the spec. It reuses one lead, "Smoke Test (automated check)", which you'll see in the live list.

## Extra: MCP

`/api/mcp` offers `create_lead`, `find_leads` and `update_lead` as tools for AI agents, for example a voice agent filing a lead during a call. Same key, same checks, same code. To try it from Claude Code: `claude mcp add --transport http leads https://leads-api-pi.vercel.app/api/mcp --header "x-api-key: <key>"`.

## Skipped, and what I'd do next

Skipped on purpose: editing name, phone, email or budget after creation, deleting leads, assigning leads to agents, and filtering by several statuses or by date. Next I'd add rate limiting and read-only keys per integration, run the integration tests in CI against a separate Supabase project, and return `503` with `Retry-After` when the database can't be reached.

## How I used AI

I built this with Claude Code. I made each decision in a Q&A before any code, the spec was committed first, and the code came in small slices with tests written first. Separate sessions built the tooling (a hook that blocks commits containing secrets, the smoke test, review agents) and did an independent review that checked every finding before reporting it. The mistakes I caught are logged in [docs/ai-log.md](docs/ai-log.md). Three examples: it assumed Supabase still grants new tables to the server's role (that changed in 2026, and the first test run got "permission denied"); it read the budget `"750000,50"` as 75 million; and the log row about raw control bytes was itself written with a raw NUL byte, so GitHub showed the whole log as a binary file.

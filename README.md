# Leads API

One place for a real estate team's leads. Website forms, ad tools and agents send leads in. Agents list them, read their history and move them along.

- **Live:** https://leads-api-pi.vercel.app (`GET /` lists the endpoints)
- **Key:** every `/api/leads` and `/api/mcp` request needs an `x-api-key` header. The reviewer key is in my submission email.
- **Full contract:** [docs/spec.md](docs/spec.md). Why each decision was made: [docs/decisions/](docs/decisions/).
- **Stack:** Next.js 16 route handlers and TypeScript on Vercel (Montréal), Supabase Postgres (Canada Central), zod, Vitest. A daily Vercel cron keeps the free database from pausing.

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
# 200 the lead plus its "timeline", oldest first, each entry naming the key that made it

curl -X PATCH $B/api/leads/<id> -H "$K" -H "content-type: application/json" -d '{"status":"contacted","note":"Left a voicemail"}'
# 200 the updated lead and timeline
```

Failures (every error has this shape and a `request_id`):

```
no key or a bad key   401 {"error":{"code":"unauthorized","message":"Missing or invalid API key. Send it in the x-api-key header.",…}}
a US phone number     422 {"error":{"code":"validation_failed","details":[{"field":"phone","message":"Must be a Canadian phone number (this one looks like US)."}],…}}
contacted → closed_won 409 {"error":{"code":"invalid_transition","current_status":"contacted","allowed_next":["qualified","closed_lost"],…}}
unknown lead id       404 {"error":{"code":"not_found",…}}
```

## Decisions

- **Duplicates.** The same phone, normalised to `+1XXXXXXXXXX`, is the same person. A repeat returns `200` with the existing lead and `duplicate: true`, fills its empty fields without overwriting any, and adds a `repeat_submission` timeline entry. A unique index inside one SQL function enforces it, so 10 simultaneous submissions make one lead. I've fixed this check-then-insert race in production before (it had wrongly marked 59 scans as duplicates), so the database owns the rule.
- **Status changes.** `new → contacted / closed_lost`, `contacted → qualified / closed_lost`, `qualified → closed_won / closed_lost`, `closed_lost / closed_won → contacted` (the person came back). Resending the current status is a harmless `200`. Anything else, or the second of two simultaneous changes, is a `409` listing the allowed next steps. The rules live in `lib/statuses.ts`.
- **Errors.** One shape: `400` bad JSON or query, `401` any bad key (one message, so keys can't be probed), `404` unknown id, `422` every field problem at once, `500` with no internals. `POST` ignores unknown fields so an ad tool's extras never lose a lead; `PATCH` and the list query reject them so typos aren't dropped.
- **Thousands of leads.** Cursor paging on an internal sequence, newest first, 20 per page, at most 100. It walks an index, so page 500 is as fast as page 1 and new leads don't shift pages. No total count, which would mean counting the table on every request.
- **Assumptions.** Canadian numbers only. Budget is one CAD amount (`"$750k"`, `"1.2M"`, `"750,000"`); ranges are rejected, not guessed. Notes are a timeline, not one overwritable field.

## Run it locally

1. Node 22.12+ (CI uses 24), then `npm ci`.
2. Create a Supabase project and apply the SQL: `npx supabase link --project-ref <ref>`, then `npx supabase db push --remote` (Supabase CLI 3; it asks for the database password).
3. Copy `.env.example` to `.env.local` and fill it in.
4. Make an API key: the two-line recipe is under Auth in [docs/spec.md](docs/spec.md).
5. `npm run dev`, then call http://localhost:3000.

## Tests

- `npm test`: unit tests, no database: parsing, validation, transitions, error shapes, and the routes against an in-memory stand-in. CI runs them on every push, with a type check and a secret scan of the whole history.
- `npm run test:integration`: the real route handlers against Supabase: auth, error codes, duplicates and the 10-way race, transitions, paging, the database lockdown and the MCP tools. Test data uses fictional `+1 867 555-01xx` numbers, deleted at the start and end of each run. Run one at a time.
- `npm run smoke -- <url>`: checks a running deployment against the spec, reusing one lead, "Smoke Test (automated check)", which you'll see in the live list.

## Extra: MCP

`/api/mcp` offers `create_lead`, `find_leads` and `update_lead` as tools for AI agents, such as a voice agent filing a lead mid-call. Same key, same checks. To try it from Claude Code: `claude mcp add --transport http leads https://leads-api-pi.vercel.app/api/mcp --header "x-api-key: <key>"`.

## Skipped, and what I'd do next

Skipped on purpose: editing contact details after creation, deleting leads, assigning leads to agents, and multi-status or date filters. Next I'd add rate limiting and read-only keys per integration, run the integration tests in CI against a separate Supabase project, and return `503` with `Retry-After` when the database is unreachable.

## How I used AI

I built this with Claude Code. I made each decision before any code, committed the spec first, then built in small test-first slices. Separate sessions built the tooling (a commit hook that blocks secrets, the smoke test, review agents) and ran an independent review that verified each finding. What it got wrong, and how each was caught, is logged in [docs/ai-log.md](docs/ai-log.md). Three examples. It assumed Supabase still grants new tables to the server's role; that changed in 2026, and the first integration run caught it with "permission denied". The independent review session caught the other two: it read the budget `"750000,50"` as 75 million, and the log row about raw control bytes was itself written with a raw NUL byte, so GitHub showed the whole log as a binary file.

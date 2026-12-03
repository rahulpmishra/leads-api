# Leads API

Start reading at `lib/http.ts`, `lib/validation.ts`, `lib/statuses.ts`, `lib/leads.ts` and the init migration, `supabase/migrations/20261130120000_init.sql`.

One place for a real estate team's leads: forms and ad tools send them in; agents list them and move them along.

- **Live:** https://leads-api-pi.vercel.app. Send an `x-api-key` header; the reviewer key is in my submission email.
- **Stack:** Next.js 16, TypeScript, Supabase Postgres, zod, Vitest, on Vercel. A daily cron keeps the free database awake. Full contract: [docs/spec.md](docs/spec.md).

## Examples

```sh
B=https://leads-api-pi.vercel.app; K="x-api-key: <key>"

curl -X POST $B/api/leads -H "$K" -H "content-type: application/json" \
  -d '{"name":"Priya Sharma","phone":"(416) 555-0199","source":"Instagram","budget":"$750k","notes":"Asked about schools"}'
# 201 {"data":{"id":"8220c973-…","phone":"+14165550199","source":"instagram","budget":750000,"status":"new",…},"duplicate":false}

curl "$B/api/leads?status=new&source=instagram&limit=20" -H "$K"
# 200 {"data":[…],"next_cursor":"eyJzIjo0Mn0"}   (send it back as ?cursor= for the next page; null on the last)

curl $B/api/leads/<id> -H "$K"
# 200 {"data":{"id":"8220c973-…","status":"new",…,"timeline":[
#   {"type":"created","by":"reviewer","at":"2026-12-03T06:21:32.022Z","to_status":"new",…},
#   {"type":"note","by":"reviewer","note":"Asked about schools",…}]}}

curl -X PATCH $B/api/leads/<id> -H "$K" -H "content-type: application/json" -d '{"status":"contacted","note":"Left a voicemail"}'
# 200 {"data":{"id":"8220c973-…","status":"contacted",…,"timeline":[…,
#   {"type":"status_change","by":"reviewer","from_status":"new","to_status":"contacted",…},
#   {"type":"note","by":"reviewer","note":"Left a voicemail",…}]}}
```

Failures, all in one shape with a `request_id`:

```
no key or a bad key    401 {"error":{"code":"unauthorized","message":"Missing or invalid API key…",…}}
a US phone number      422 {"error":{"code":"validation_failed","details":[{"field":"phone",…}],…}}
contacted → closed_won 409 {"error":{"code":"invalid_transition","allowed_next":["qualified","closed_lost"],…}}
unknown lead id        404 {"error":{"code":"not_found",…}}
```

## Decisions

- **Duplicates.** The same phone, normalised to `+1XXXXXXXXXX`, is the same person. A repeat gets `200`, the existing lead and `duplicate: true`; only empty fields are filled, and the timeline records it. A unique index inside one SQL function enforces this, so 10 simultaneous submissions make one lead. I've fixed this race in production before (59 scans wrongly marked duplicate).
- **Status changes.** `new → contacted → qualified → closed_won`, one step at a time; any open lead can be `closed_lost`. A closed lead, won or lost, can go back to `contacted`: a past client buying again is a good lead. Resending the current status is a harmless `200`; anything else is a `409` listing the allowed next steps (`lib/statuses.ts`).
- **Errors.** `400` bad JSON or query, `401` any bad key (one message, so keys can't be probed), `404` unknown id, `422` every field problem at once, `500` with no internals. `POST` ignores unknown fields so an ad tool's extras never lose a lead; `PATCH` rejects them so typos aren't dropped.
- **Thousands of leads.** Cursor paging, newest first, 20 per page, at most 100. It walks an index, so page 500 is as fast as page 1.
- **Assumptions.** Canadian numbers, plus the toll-free codes shared with the US. One phone is one person: an extension is dropped, so two people on one office line share a lead. Budget is one CAD amount; ranges are rejected.

## Run it locally

1. Node 22.12+ (CI uses 24), then `npm ci`.
2. Create a Supabase project and apply the SQL: `npx supabase link --project-ref <ref>`, then `npx supabase db push --remote` (Supabase CLI 3; it asks for the database password).
3. Copy `.env.example` to `.env.local` and fill it in.
4. Make an API key: the two-line recipe is under Auth in [docs/spec.md](docs/spec.md).
5. `npm run dev`, then call http://localhost:3000.

## Tests

- `npm test`: unit tests, no database. CI runs them on every push with a type check and a secret scan.
- `npm run test:integration`: the real routes against Supabase, including the 10-way duplicate race. Test leads use fictional `+1 867 555-01xx` numbers and are deleted before and after. Run one at a time.
- `npm run smoke -- <url>`: checks a deployment against the spec. It leaves a "Smoke Test" lead, which I deleted after the last run, so the live list starts empty.

## Extra: MCP

`/api/mcp` offers the same operations as tools for AI agents, with the same key and checks.

## Skipped, and what I'd do next

Skipped: editing contact details, deleting leads, assigning agents, multi-status or date filters. Every key can read every lead, so keys belong on a server, never in browser code. Write-only keys for web forms come next, then rate limiting.

## How I used AI

I built this with Claude Code. The decisions were mine: the duplicate rule, the transition table, strict PATCH, cursor paging, and which review findings to fix. The process: spec first, then small test-first slices, then an independent review session against the spec. Mistakes and how each was caught are in [docs/ai-log.md](docs/ai-log.md). Two examples: the AI assumed Supabase still grants new tables to the server's role, which changed in 2026, and the first integration run failed with "permission denied". It also stripped every comma from a budget, saving `"750000,50"` as 75 million; the independent review session caught that.

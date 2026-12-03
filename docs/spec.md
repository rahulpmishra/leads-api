# Leads API: spec

Written before the code. The README and the live API must match this file. If the build changes a rule, this file changes in the same commit.

## Problem

A small real estate team in the GTA gets leads from their website, Instagram, Facebook ads, phone calls and referrals. Today the leads sit in spreadsheets and inboxes. Some get lost and some get followed up twice. This API gives every source one place to send leads, and gives agents one place to read them and move them along.

## Stack

- Next.js 16 route handlers, TypeScript, deployed on Vercel in Montréal (`yul1`), the same AWS region as the Supabase project (`ca-central-1`), so each database round trip stays in-region.
- Supabase Postgres. The server talks to it with the secret key only. Row-level security is on with no policies, so the public (publishable) key can read and write nothing.
- Validation with zod. Phone parsing with libphonenumber-js. Tests with Vitest.

## Conventions

- Base path `/api`. JSON in and out.
- Every `/api/leads` request needs the header `x-api-key`.
- Success bodies are `{ "data": ... }`. Errors are `{ "error": { ... } }` (see Errors).
- Every response has an `x-request-id` header. Error bodies repeat it as `request_id`.
- `/api` responses carry `Cache-Control: no-store`, because they hold phone numbers.
- Timestamps are ISO-8601 in UTC.
- String inputs are trimmed. An empty string or `null` on an optional field counts as not sent.
- `status` and `source` are case-insensitive everywhere (bodies and query parameters) and stored lowercase.
- Free text (`name`, `looking_for`, `notes`, `note`) can't contain ASCII control characters (U+0000–U+001F and U+007F) other than tabs and newlines, or half an emoji (text cut in the middle of a character). Either is a `422` on that field. In `name`, any run of whitespace (including a vertical tab or form feed) first becomes one space.

## Lead fields

| Field | In | Rules |
|---|---|---|
| `id` | set by API | UUID |
| `name` | required | 1–200 characters after trimming. A run of spaces inside the name becomes one space. |
| `phone` | required | Must be a valid Canadian number, or a toll-free number (800, 833, 844, 855, 866, 877, 888), which Canada and the US share. Any common format is accepted, as a string or a plain number (`4165550199`), and stored as `+1XXXXXXXXXX`. An extension (`ext 22`) is dropped and not stored anywhere (see Duplicates). Other US numbers and other countries' numbers are rejected. |
| `email` | optional | Valid email, up to 254 characters, stored lowercase |
| `source` | required | `website`, `instagram`, `facebook`, `phone`, `referral`. Case-insensitive on input, stored lowercase. |
| `budget` | optional | CAD, whole dollars, more than 0 and at most 1,000,000,000. Accepts a number or a string like `"750000"`, `"$750,000"`, `"750k"`, `"1.2M"`, `"750 000"`, `"CAD 750k"`. Decimals are rounded to the dollar. At most 40 characters as text. A comma is read only as a thousands separator, so `"750000,50"` or `"1,2M"` is rejected rather than guessed. Ranges (`"500k-700k"`), negatives and words are rejected. |
| `looking_for` | optional | Free text, up to 1,000 characters |
| `notes` | optional on create | Up to 5,000 characters. Saved as the first note in the lead's timeline. |
| `status` | set by API | Starts as `new` (see Status changes) |
| `created_at`, `updated_at` | set by API | `updated_at` moves whenever the lead or its timeline changes |

A lead as returned by the API:

```json
{
  "id": "6f1c2b9e-3d4a-4b8e-9a51-2c7d8e9f0a1b",
  "name": "Priya Sharma",
  "phone": "+14165550199",
  "email": "priya@example.com",
  "source": "instagram",
  "budget": 750000,
  "looking_for": "3-bed detached in Brampton",
  "status": "new",
  "created_at": "2026-11-30T15:04:05.123Z",
  "updated_at": "2026-11-30T15:04:05.123Z"
}
```

## Endpoints

### POST /api/leads: create a lead

Request:

```json
{ "name": "Priya Sharma", "phone": "(416) 555-0199", "email": "Priya@Example.com",
  "source": "Instagram", "budget": "$750k", "looking_for": "3-bed detached in Brampton",
  "notes": "Asked about schools nearby" }
```

- New phone number: `201 Created` with a `Location: /api/leads/<id>` header, `{ "data": <lead>, "duplicate": false }`.
- Phone number already on file: `200 OK`, `{ "data": <existing lead>, "duplicate": true }` (see Duplicates).
- Unknown extra fields (for example `utm_source` from an ad tool) are ignored, so a lead is never lost over an extra key. `status`, `id` and timestamps in the body are ignored too.
- Bad fields: `422` listing every field problem at once.

### GET /api/leads: list leads

Query parameters, all optional:

| Param | Rules |
|---|---|
| `status` | One of the statuses. Anything else is a `400`. |
| `source` | One of the sources. Anything else is a `400`. |
| `limit` | Integer 1–100, default 20. Anything else is a `400`. |
| `cursor` | The `next_cursor` from the previous page. A cursor that doesn't decode is a `400`. |

An empty value (`?status=`) counts as not sent, so `?status=&source=&limit=&cursor=` returns the first page unfiltered. Values are trimmed. Any other query parameter, even with an empty value, is a `400` that names it, so a typo like `?staus=new` doesn't quietly return every lead. So is a parameter sent twice (`?status=new&status=contacted`).

Response `200`:

```json
{ "data": [<lead>, <lead>], "next_cursor": "eyJzIjo0Mn0" }
```

Leads come newest first. `next_cursor` is `null` on the last page. Keep the same filters while paging. There is no total count (see Pagination).

### GET /api/leads/:id: one lead with its timeline

Response `200`: the lead plus `timeline`, oldest event first.

```json
{ "data": { "...lead fields": "...",
  "timeline": [
    { "id": 1, "type": "created", "by": "website-form", "at": "2026-11-30T15:04:05.123Z",
      "note": null, "from_status": null, "to_status": "new", "data": { "source": "instagram" } },
    { "id": 2, "type": "note", "by": "website-form", "at": "2026-11-30T15:04:05.123Z",
      "note": "Asked about schools nearby", "from_status": null, "to_status": null, "data": null }
  ] } }
```

Event types: `created`, `note`, `status_change`, `repeat_submission`. `by` is the name of the API key that made the change. Unknown id, or an id that isn't a UUID: `404`.

### PATCH /api/leads/:id: change status and/or add a note

Body: `{ "status": "contacted", "note": "Left a voicemail" }`. Send at least one of the two. `note` is up to 5,000 characters. Any other field is a `422` (this endpoint is strict, so a typo like `notes` or `stauts` doesn't get silently dropped).

- Allowed change: `200` with the updated lead and timeline (same shape as GET by id).
- `status` equal to the current status: `200`, no change and no timeline entry. This makes integration retries harmless. A note in the same request is still added.
- A change the rules don't allow: `409` with the current status and the allowed next statuses.
- If the status changed between our read and our write (two agents at once), the later request gets a `409` and no change is applied. This check covers status changes only: a request whose `status` equals the status we read is not checked again, so if another agent moved the lead at that moment it still gets a `200` and its note is added.
- If both fields are sent and the status change fails, the note is not added either. A request is all-or-nothing.
- The body is checked before the lead is looked up, so a bad body on an unknown id is a `422`, not a `404`.

## Duplicates

The same normalised phone number means the same person. Phone is the one field every lead has, and it survives formatting differences once normalised. Email is optional and often shared by a household.

On a repeat submission:

1. No second lead is created. The response is `200` with the existing lead and `duplicate: true`.
2. Empty fields on the existing lead (`email`, `budget`, `looking_for`) are filled from the new submission. Existing values are never overwritten. `name`, `source` and `status` do not change.
3. A `repeat_submission` event goes on the timeline. Its `data` holds the submission as normalised (known fields only, phone as `+1…`, budget in dollars) and the list of fields that were filled, so the agent sees that the person came back and from which source.
4. If the submission carries `notes`, a `note` event is added as well.

The rule is enforced by a unique index on the stored phone, inside a single SQL function. Two submissions arriving at the same moment still produce one lead.

Assumption: one phone number is one person. Because the extension is dropped, two people on one office line (`ext 12` and `ext 34`) are treated as the same person. The second gets back the first person's lead with `duplicate: true`, and their name and details are kept only in the `repeat_submission` event, without the extension.

## Status changes

All statuses and allowed moves live in `lib/statuses.ts`.

| From | Allowed next |
|---|---|
| `new` | `contacted`, `closed_lost` |
| `contacted` | `qualified`, `closed_lost` |
| `qualified` | `closed_won`, `closed_lost` |
| `closed_lost` | `contacted` (the person came back, so the lead is reopened) |
| `closed_won` | `contacted` (a past client came back, e.g. to buy again) |

Why: the pipeline moves forward one step at a time, and any open lead can be lost. A closed lead, lost or won, can be reopened, because a person who comes back (a past client buying again is the best kind of lead) shouldn't stay buried under a closed status. A repeat submission does not change status on its own; the agent sees it on the timeline and decides.

## Errors

Shape, always:

```json
{ "error": { "code": "validation_failed", "message": "Some fields are invalid.",
  "details": [ { "field": "phone", "message": "Must be a valid Canadian phone number, e.g. 416-555-0199." } ],
  "request_id": "a1b2c3d4-..." } }
```

`details` appears when there is something per field. A `409` for a status change also carries `current_status` and `allowed_next`.

| HTTP | `code` | When |
|---|---|---|
| 400 | `invalid_json` | Body is not valid JSON, or not a JSON object |
| 400 | `invalid_query` | Bad `status`, `source`, `limit` or `cursor` on the list endpoint, or an unknown or repeated query parameter |
| 401 | `unauthorized` | `x-api-key` missing, unknown or revoked. One message for all three, so callers can't probe which keys exist. |
| 404 | `not_found` | No lead with that id, or the id isn't a UUID, or an unknown `/api` path |
| 405 | `method_not_allowed` | A method the path doesn't support (e.g. `DELETE /api/leads/:id`). The `Allow` header and `allowed_methods` list the supported ones. |
| 409 | `invalid_transition` | The status change isn't allowed from the current status |
| 409 | `status_conflict` | The status changed while the request was being processed |
| 422 | `validation_failed` | Valid JSON with bad or missing fields. Every field problem is listed. |
| 500 | `internal_error` | Anything unexpected, including a database call that takes more than 10 seconds. No internals in the body; details go to the server log under the request id. |

Auth is checked before anything else. A request with no key gets `401` even if its body or id is also bad.

A `500` can be retried. A repeated `POST` never creates a second lead (it comes back as a duplicate, with a `repeat_submission` event). A repeated `PATCH` with the same status changes nothing, but its note is added again. A `500` on a write can arrive after the write was saved, so check the lead before re-sending a note.

## Pagination

Cursor-based, newest first. Each lead has an internal, ever-increasing sequence number (`seq`, never returned). The cursor is that number, base64url-encoded, and the next page is "rows with `seq` below the cursor". The query stays fast at any table size because it walks an index instead of counting past skipped rows. Leads created while someone is paging don't shift the pages, so no row is skipped or repeated. Page size is capped at 100. There is no total count, because counting a large table on every request is expensive and the client doesn't need it to page through.

## Auth

- Header `x-api-key`. Each integration (website form, ad tool, reviewer) gets its own key with a name. The header is trimmed, and a value over 200 characters is refused without a database lookup.
- Keys look like `lk_` followed by 32 random characters. Only the SHA-256 hash is stored in `api_keys`. A database leak doesn't reveal a working key. SHA-256 is enough here (no bcrypt) because the keys are long random strings, not passwords people choose.
- A key is switched off by setting `revoked_at`. The other integrations keep working.
- To make a key, print a new key and its hash, give the key to the integration, and store only the hash (Supabase SQL editor):

  ```sh
  node -e "const c=require('crypto'); const k='lk_'+c.randomBytes(24).toString('base64url'); console.log(k, c.createHash('sha256').update(k).digest('hex'))"
  ```

  ```sql
  insert into public.api_keys (name, key_hash) values ('website-form', '<the hash>');
  ```
- The timeline records which key made each change.
- Every key can read every lead, so a key belongs on a server (a form's backend, an ad tool's webhook), never in browser code. Write-only keys for web forms are the next step (see Out of scope).

## Data model

SQL lives in `supabase/migrations/`.

- `leads`: the fields above, plus `seq` (identity, for paging). Unique index on `phone`. Check constraints on `source`, `status`, `budget` and text lengths. Indexes `(status, seq desc)` and `(source, seq desc)` for the filters.
- `lead_events`: append-only timeline. `lead_id`, `type`, `note`, `from_status`, `to_status`, `data` (jsonb), `api_key_name`, `created_at`.
- `api_keys`: `name` (unique), `key_hash` (unique), `created_at`, `revoked_at`.
- `create_lead(...)` and `update_lead(...)` SQL functions do each write path in one transaction. `update_lead` only applies the status change if the lead still has the status the API checked. Execute rights on them are revoked from `public`, `anon` and `authenticated`, because Postgres lets everyone run new functions by default.
- Row-level security is on for all three tables with no policies. Table rights are granted explicitly, and only to `service_role` (the secret key). On `lead_events` it can only read and insert (no `UPDATE`, no `DELETE`), so the timeline can't be edited or trimmed even by the server. Events are removed only by the foreign key's cascade when their lead is deleted, and the API has no way to delete a lead.

## Other routes

- `GET /`: public JSON index with the API name, the endpoint list and a link to the repo. It holds no lead data and needs no key. Like every response, it has an `x-request-id` header.
- `GET /api/cron/keepalive`: called once a day by Vercel Cron with `Authorization: Bearer <CRON_SECRET>`. It runs one tiny query so the free Supabase project isn't paused for inactivity during the review week. A missing or wrong token gets a `401` (`unauthorized`) in the shared error shape. This route uses the cron secret, not an API key.
- Unknown `/api/...` paths return the JSON `404` above. The key is checked first there too, so without a key they return `401`.
- A few answers come from Next.js itself, not from our code, so they have no `x-request-id` and no key check. None of them holds lead data. `OPTIONS` on any route is a `204` whose `Allow` header lists every method the route file exports, including the ones that answer `405`. A method a route file doesn't export is an empty `405`: `PUT` or `PATCH` on `/api/mcp`, and anything but `GET` on `/` or `/api/cron/keepalive`. `GET /api` with nothing after it is Next's HTML `404`.

## Tests

- `npm test`: unit tests, no database. API key lookup (valid, wrong and revoked keys, with the database stubbed), phone formats, budget parsing, the transition table, cursor encoding, request validation and error shapes, plus the lead routes with the database swapped for an in-memory stand-in (status codes, body shapes, exact page sizes, 405s). Also run by GitHub Actions on every push, with a type check.
- `npm run test:integration`: calls the real route handlers against the Supabase project in `.env.local`. Covers auth failures, every error code except `internal_error` and the `status_conflict` race (those two are pinned in unit tests with the database stubbed, and the race is also run against the real SQL function), duplicates and fill-blanks, 10 simultaneous submissions of the same phone producing exactly one lead, transitions including the race, and paging through to the end with no repeats. The tests share the reviewers' database, so they follow strict rules: every test phone is `+1 867 555-01xx` (the 555-01xx exchange is reserved for fictional numbers), and every test key is named `test-run-*`. Rows matching either are deleted at the start of each run (leftovers from a crashed run) and again at the end. Run one integration run at a time: two at once delete each other's rows and keys and fail.
- The integration run also checks the lockdown: the publishable key can't read or write any table or call either SQL function (each refused with `42501`), and the run fails outright if that key is missing from `.env.local`.
- `npm run smoke -- <base-url>`: an end-to-end check of a running API (local or live) against this spec, using `LEADS_API_KEY`. The API has no delete, so instead of adding a lead per run it reuses one lead: **"Smoke Test (automated check)", phone `+19055550142`**, created by the first run and left in status `contacted`. It was deleted (SQL) after the last run before submission, so the live list starts empty; the next run creates it again.
- `npm run check-secrets -- --history`: scans every commit and commit message for key patterns, and locally also for the real values in `.env.local` (secrets, the Supabase URL and project ref). CI runs it on every push, where there is no `.env.local`, so CI does the pattern scan only.

## Out of scope (written down, not built)

- Editing name, phone, email or budget after creation (PATCH covers status and notes only, as the brief says).
- Deleting leads.
- Rate limiting, and per-key permissions such as write-only keys for web forms.
- Assigning leads to agents.
- Filtering by several statuses at once, or by date.

## MCP endpoint (an extra beyond the brief)

`/api/mcp` exposes the same operations as tools an AI agent can call. For example, a voice agent on a call can file the lead and learn from `duplicate: true` that the caller has been in touch before.

- Transport: MCP Streamable HTTP (served by `mcp-handler`), stateless.
- Auth: the same `x-api-key` header and the same check as the REST routes. Without a valid key it returns the REST `401` body. The timeline records the key name, as for REST.
- Tools, each calling the same `lib/leads.ts` function and validation as its REST route:

| Tool | Same as | Input |
|---|---|---|
| `create_lead` | `POST /api/leads` | `name`, `phone`, `source`, optional `email`, `budget`, `looking_for`, `notes` |
| `find_leads` | `GET /api/leads` | optional `status`, `source`, `limit`, `cursor` |
| `update_lead` | `PATCH /api/leads/:id` | `id`, optional `status` and/or `note` |

- A successful tool call returns one summary line, then the same JSON the REST route returns. A failure is a tool error (`isError: true`). When our validation or the lead rules refuse the call, its text is the REST error object, with field details and `request_id`. Arguments that break the tool's own input schema (a missing `name`, a wrong type, a value not in the list) are refused earlier by the MCP library, in its own wording, which names the field.
- The tool schemas are slightly stricter than REST: `budget` is text (`"750000"`, `"$750k"`), `source` and `status` must be lowercase, and an optional argument is left out rather than sent as `null`.
- Connect from Claude Code: `claude mcp add --transport http leads https://<base-url>/api/mcp --header "x-api-key: <key>"`.

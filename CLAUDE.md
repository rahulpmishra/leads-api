# Leads API

REST API for a real estate team's leads. Next.js route handlers on Vercel, Supabase Postgres, TypeScript, Vitest.

`docs/spec.md` is the source of truth for behaviour. Read it before changing anything.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Local server on http://localhost:3000. Needs `.env.local` (names are in `.env.example`). |
| `npm test` | Unit tests. No database. |
| `npm run test:integration` | Real route handlers against the Supabase project in `.env.local`. One run at a time: two runs delete each other's rows. |
| `npm run typecheck` | Generates Next's route types, then runs `tsc`. |
| `node scripts/smoke.mjs [base-url]` | Checks a running API against the spec. Safe to repeat: it reuses one labelled lead. |
| `node scripts/check-secrets.mjs` | Secret scan of everything git could commit. Add `--history` to scan every commit. |

## Where things live

| Path | What |
|---|---|
| `docs/spec.md` | Fields, endpoints, errors, duplicates, status changes, pagination |
| `docs/decisions/` | Short records of why each main decision was made |
| `docs/ai-log.md` | What the AI got wrong and what changed |
| `app/api/leads/route.ts` | `POST /api/leads`, `GET /api/leads` |
| `app/api/leads/[id]/route.ts` | `GET /api/leads/:id`, `PATCH /api/leads/:id` |
| `app/api/mcp/route.ts` | MCP endpoint: tools `create_lead`, `find_leads`, `update_lead` over the same `lib/` functions, each with its own input schema |
| `app/api/[...path]/route.ts` | JSON `404` for any other `/api` path |
| `app/api/cron/keepalive/route.ts` | Daily keep-alive, scheduled in `vercel.json`, so the free database isn't paused |
| `lib/http.ts` | `route()`: request id, API key check, one place that turns errors into JSON |
| `lib/auth.ts` | API key hashing and lookup |
| `lib/validation.ts` | Request schemas, phone and budget parsing, page size, cursor |
| `lib/statuses.ts` | Sources, statuses and the allowed transitions |
| `lib/leads.ts` | The lead operations: create, get, update, list. Routes stay thin and call these. |
| `lib/db.ts` | Supabase client with the secret key. Server only. |
| `supabase/migrations/` | Tables, constraints, SQL functions and grants |
| `tests/unit/`, `tests/integration/` | Vitest |
| `requests.http` | One example per endpoint and per failure case |
| `scripts/` | Smoke test and secret scanner. Plain Node, no dependencies. |

## Conventions

- Behaviour and `docs/spec.md` change in the same commit. If they disagree, that is a bug.
- Tests first. One slice per commit.
- Every handler is wrapped in `route()` from `lib/http.ts`. Failures are thrown as `ApiError`. No REST route builds its own error JSON; the MCP route turns the same `ApiError` into a tool error.
- A write that touches two tables goes through a SQL function, so it is one transaction.
- A schema change is a new migration file. Don't edit a migration that has been applied.
- `SUPABASE_SECRET_KEY` is server only and never gets a `NEXT_PUBLIC_` prefix. Don't read or print `.env.local`.
- Stage files by path. No `git add -A` and no `git add .`. Commit messages are one line with no trailers.
- Keep the code plain: few files, no clever types, a comment only where a decision needs explaining.
- When the AI gets something wrong, add a row to `docs/ai-log.md` at the time.
- Check the current docs for Next.js, Supabase and zod before relying on memory.

## Common changes

| Change | Files |
|---|---|
| Add a status or a transition | `lib/statuses.ts`, a migration for the check constraint, the table in `docs/spec.md`, `tests/unit/statuses.test.ts`, the `update_lead` tool description in `app/api/mcp/route.ts` |
| Add a lead source | `lib/statuses.ts`, a migration for the check constraint, the spec (`tests/unit/statuses.test.ts` fails if the two lists differ) |
| Add a lead field | A migration (column and `create_lead`), `lib/validation.ts`, `Lead` and `toLead` in `lib/leads.ts`, the `create_lead` tool schema in `app/api/mcp/route.ts`, the spec |
| Add a list filter | `listQuerySchema` in `lib/validation.ts`, `listLeads` in `lib/leads.ts`, the `find_leads` tool schema in `app/api/mcp/route.ts`, an index in a migration, the spec |
| Change the page size | `DEFAULT_PAGE_SIZE` and `MAX_PAGE_SIZE` in `lib/validation.ts`, the `limit` description in the `find_leads` tool, the spec |
| Add a validation rule | `lib/validation.ts`, a unit test, the field table in the spec |

After any of these, update `requests.http` and `scripts/smoke.mjs` if an example or a check is affected.

## Tooling in `.claude/`

- `agents/spec-check.md` compares the code, tests and examples with the spec, rule by rule. Read-only.
- `agents/security-review.md` checks secrets, key handling, the database lockdown and what errors reveal. Read-only.
- `skills/verify-live/SKILL.md` is `/verify-live <url>`: runs the smoke test against a deployment and explains each failure.
- `settings.json` holds one hook. Before any `git commit` it runs `scripts/check-secrets.mjs` over the working tree, and before any `git push` over the full history. A finding blocks the command.

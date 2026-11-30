---
name: verify-live
description: Smoke-test a deployed URL against docs/spec.md and explain any failure
argument-hint: [base-url]
allowed-tools: Bash(node scripts/smoke.mjs *)
disable-model-invocation: true
---

Smoke-test the deployment at `$ARGUMENTS` against `docs/spec.md`.

If no URL was given, stop and ask for one. Don't guess it.

1. Run `node scripts/smoke.mjs $ARGUMENTS`. The script reads `LEADS_API_KEY` from the environment or from `.env.local` by itself. Don't read, print or pass the key yourself.
2. If every check passes, say so in one line with the URL, then stop.
3. For each `FAIL` line:
   - Read the part of `docs/spec.md` that states the rule.
   - Read the code for that request: the route file under `app/api/`, then what it calls in `lib/`.
   - Decide which side is wrong: the deployment (an old build or a missing environment variable), the code, the spec, or the smoke test. Give the reason in one or two sentences.
   - For a `500`, the line shows an `x-request-id`. The server logs the real error under that id, so say which id to look up in the Vercel function logs.
4. Report a table: check, expected, got, which side is wrong, suggested fix.

Don't change the code, the spec or the smoke test from this command, and don't deploy. Propose the fix and wait.

A run writes to the live database. It reuses one lead named "Smoke Test (automated check)" and adds a few timeline entries to it. That is why only a person can start this command.

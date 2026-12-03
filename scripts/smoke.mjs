// Smoke test for a running Leads API, checked against docs/spec.md. No dependencies.
//   node scripts/smoke.mjs [base-url]
// Base URL: the argument, else LEADS_API_URL, else http://localhost:3000. Key: LEADS_API_KEY.
//
// Safe to run against production again and again. The API has no delete, so instead of
// creating a lead per run it reuses one labelled lead and leaves it in "contacted".
import { fileURLToPath } from "node:url";

try {
  process.loadEnvFile(fileURLToPath(new URL("../.env.local", import.meta.url))); // variables already set win
} catch {} // no .env.local: use the environment as it is

const base = (process.argv[2] ?? process.env.LEADS_API_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const key = process.env.LEADS_API_KEY;
if (!key) {
  console.error("Set LEADS_API_KEY in the environment or in .env.local.");
  process.exit(1);
}
console.log(`Smoke test against ${base}\n`);

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `  -> ${detail}`}`);
  if (!ok) failed++;
}

// One request. apiKey: null sends no key. raw sends the body exactly as given.
async function call(method, path, { body, raw, apiKey = key } = {}) {
  const headers = {};
  if (apiKey) headers["x-api-key"] = apiKey;
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  if (payload !== undefined) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(base + path, { method, headers, body: payload });
  } catch (err) {
    console.error(`Could not reach ${base}: ${err.cause?.code ?? err.message}`);
    process.exit(1);
  }
  let json = null;
  try {
    json = await res.json();
  } catch {} // not JSON: the checks below fail on the missing fields
  return { status: res.status, json, requestId: res.headers.get("x-request-id") };
}

// An error must have the status, the code, a message, and a request_id equal to the x-request-id header.
function expectError(name, r, status, code) {
  const e = r.json?.error;
  const ok = r.status === status && e?.code === code && typeof e.message === "string" && !!r.requestId && e.request_id === r.requestId;
  // Only the error object is printed, never a success body: those hold real leads.
  check(name, ok, `got ${r.status} ${JSON.stringify(e ?? "no error object").slice(0, 300)}, x-request-id ${r.requestId}`);
}

const LEADS = "/api/leads";
let r;

// --- public index and auth
r = await call("GET", "/", { apiKey: null });
check("GET / is public JSON, no key needed", r.status === 200 && r.json !== null, `got ${r.status}`);

const noKey = await call("GET", LEADS, { apiKey: null });
const wrongKey = await call("GET", LEADS, { apiKey: "lk_not_a_real_key" });
expectError("no key -> 401", noKey, 401, "unauthorized");
expectError("wrong key -> 401", wrongKey, 401, "unauthorized");
check("missing and wrong key get the same message", noKey.json?.error?.message === wrongKey.json?.error?.message);
expectError("no key with a bad body -> still 401 (auth first)", await call("POST", LEADS, { apiKey: null, raw: "{not json" }), 401, "unauthorized");

// --- bad input on create
expectError("invalid JSON -> 400", await call("POST", LEADS, { raw: "{not json" }), 400, "invalid_json");
expectError("JSON that isn't an object -> 400", await call("POST", LEADS, { body: ["a list"] }), 400, "invalid_json");
r = await call("POST", LEADS, { body: { phone: "212-555-0100", email: "nope", source: "tiktok", budget: "500k-700k" } });
expectError("five bad fields -> 422", r, 422, "validation_failed");
const badFields = (r.json?.error?.details ?? []).map((d) => d.field).sort().join(",");
check("422 lists every bad field at once", badFields === "budget,email,name,phone,source", `got "${badFields}"`);

// --- create, or find, the smoke lead (messy input on purpose)
r = await call("POST", LEADS, {
  body: {
    name: "Smoke Test (automated check)", phone: "(905) 555-0142", email: "Smoke@Example.com", source: "Website",
    budget: "$750k", looking_for: "Automated smoke test lead, safe to ignore", utm_source: "smoke", status: "closed_won",
  },
});
const lead = r.json?.data;
const created = r.status === 201 && r.json?.duplicate === false;
check("create -> 201 (or 200 duplicate when the smoke lead already exists)", created || (r.status === 200 && r.json?.duplicate === true), `got ${r.status}`);
if (!lead?.id) {
  console.error("\nNo lead came back, so the remaining checks can't run.");
  process.exit(1);
}
check(
  "input is normalised; status in the body is ignored; seq is not returned",
  lead.phone === "+19055550142" && lead.email === "smoke@example.com" && lead.source === "website" &&
    lead.budget === 750000 && (!created || lead.status === "new") && !("seq" in lead),
  JSON.stringify(lead),
);
const one = `${LEADS}/${lead.id}`;

// --- duplicate: same number typed differently, other details changed
const note = `smoke run ${new Date().toISOString()}`;
r = await call("POST", LEADS, { body: { name: "Someone Else", phone: "905.555.0142 ext 7", email: "other@example.com", source: "referral", budget: 1, notes: note } });
const dup = r.json?.data;
check("same phone in another format -> 200, duplicate: true, same lead", r.status === 200 && r.json?.duplicate === true && dup?.id === lead.id, `got ${r.status}`);
check("a repeat never overwrites name, email, source or budget", dup?.name === lead.name && dup?.email === lead.email && dup?.source === "website" && dup?.budget === 750000);

r = await call("GET", one);
let timeline = r.json?.data?.timeline ?? [];
check("GET by id -> 200 with the timeline, oldest first", r.status === 200 && timeline[0]?.type === "created");
const lastTwo = timeline.slice(-2);
check("the repeat and its note are on the timeline", lastTwo.some((e) => e.type === "repeat_submission") && lastTwo.some((e) => e.type === "note" && e.note === note));

// --- list
r = await call("GET", `${LEADS}?limit=1`);
check("list -> 200 and respects limit", r.status === 200 && r.json?.data?.length === 1 && "next_cursor" in r.json, `got ${r.status}`);
if (r.json?.next_cursor) {
  const page2 = await call("GET", `${LEADS}?limit=1&cursor=${encodeURIComponent(r.json.next_cursor)}`);
  check("the next page holds a different lead", page2.status === 200 && page2.json?.data?.[0]?.id !== r.json.data[0].id);
}
for (const query of ["status=bogus", "source=bogus", "limit=0", "limit=101", "limit=abc", "cursor=!!!"]) {
  expectError(`list ?${query} -> 400`, await call("GET", `${LEADS}?${query}`), 400, "invalid_query");
}

// --- not found
expectError("unknown lead id -> 404", await call("GET", `${LEADS}/${crypto.randomUUID()}`), 404, "not_found");
expectError("id that isn't a UUID -> 404", await call("GET", `${LEADS}/not-a-uuid`), 404, "not_found");
expectError("unknown /api path -> 404", await call("GET", "/api/nope"), 404, "not_found");
expectError("DELETE on a lead -> 405 (leads can't be deleted)", await call("DELETE", one), 405, "method_not_allowed");

// --- PATCH is strict
expectError("PATCH {} -> 422", await call("PATCH", one, { body: {} }), 422, "validation_failed");
expectError("PATCH with a misspelt field -> 422", await call("PATCH", one, { body: { notes: "should be note" } }), 422, "validation_failed");

// --- status changes. First bring the lead to "contacted" from wherever the last run left it.
const stepsToContacted = { new: ["contacted"], contacted: [], closed_lost: ["contacted"], closed_won: ["contacted"], qualified: ["closed_lost", "contacted"] };
const steps = stepsToContacted[dup?.status];
if (!steps) {
  check("smoke lead can still be moved", false, `it is ${dup?.status}, which is final`);
} else {
  for (const status of steps) await call("PATCH", one, { body: { status } });

  r = await call("PATCH", one, { body: { status: "closed_won" } });
  expectError("contacted -> closed_won -> 409", r, 409, "invalid_transition");
  const allowed = [...(r.json?.error?.allowed_next ?? [])].sort().join(",");
  check("409 gives current_status and allowed_next", r.json?.error?.current_status === "contacted" && allowed === "closed_lost,qualified", `got "${allowed}"`);

  r = await call("PATCH", one, { body: { status: "closed_lost", note: "smoke: closing" } });
  timeline = r.json?.data?.timeline ?? [];
  const change = timeline.slice(-2).find((e) => e.type === "status_change");
  check(
    "contacted -> closed_lost with a note -> 200, both on the timeline, updated_at moved",
    r.status === 200 && r.json?.data?.status === "closed_lost" && change?.from_status === "contacted" && change?.to_status === "closed_lost" &&
      timeline.slice(-2).some((e) => e.note === "smoke: closing") && r.json.data.updated_at > lead.updated_at,
    `got ${r.status}`,
  );

  r = await call("PATCH", one, { body: { status: "contacted" } });
  check("closed_lost -> contacted (reopen) -> 200", r.status === 200 && r.json?.data?.status === "contacted", `got ${r.status}`);
  const eventsBefore = r.json?.data?.timeline?.length;

  r = await call("PATCH", one, { body: { status: "contacted" } });
  check("same status again -> 200 and no new timeline entry", r.status === 200 && r.json?.data?.timeline?.length === eventsBefore, `got ${r.status}`);

  r = await call("GET", `${LEADS}?status=contacted&source=website&limit=100`);
  check("filters return only matching leads", r.status === 200 && r.json?.data?.length > 0 && r.json.data.every((l) => l.status === "contacted" && l.source === "website"));
}

console.log(failed ? `\n${failed} check(s) FAILED against ${base}` : `\nAll checks passed against ${base}`);
process.exit(failed ? 1 : 0);

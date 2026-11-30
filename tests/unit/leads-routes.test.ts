import { describe, expect, it, vi } from "vitest";

// The lead routes with the database swapped for a small in-memory stand-in, like status-conflict.test.ts,
// so status codes, body shapes and paging are checked in CI too. The real queries are covered by the
// integration tests.
const lead = (seq: number, source = "website") => ({
  seq,
  id: `00000000-0000-4000-8000-00000000000${seq}`,
  name: `Lead ${seq}`,
  phone: `+1867555010${seq}`,
  email: null,
  source,
  budget: null,
  looking_for: null,
  status: "new",
  created_at: "2026-11-30T15:04:05.123+00:00",
  updated_at: "2026-11-30T15:04:05.123+00:00",
});
const event = (id: number, type: string) => ({
  id, type, api_key_name: "unit-test-key", created_at: "2026-11-30T15:04:05.123+00:00",
  note: null, from_status: null, to_status: null, data: null,
});
const rows: Record<string, unknown>[] = [
  { ...lead(5), lead_events: [event(2, "note"), event(1, "created")] }, // stored out of order on purpose
  lead(4, "phone"),
  { ...lead(3), status: "contacted" },
  lead(2, "phone"),
  lead(1),
]; // newest first, as the query orders them

// Applies eq, lt, limit and the timeline order the way Postgres would, so a wrong operator,
// page size or sort direction shows up.
function leadsQuery() {
  let found: Record<string, unknown>[] = rows;
  let max = Infinity;
  const q = {
    select: () => q,
    order: (col: string, opts?: { referencedTable?: string; ascending?: boolean }) => {
      if (opts?.referencedTable === "lead_events") {
        const dir = opts.ascending ? 1 : -1;
        const byId = (a: { id: number }, b: { id: number }) => dir * (a.id - b.id);
        found = found.map((r) => ({ ...r, lead_events: [...((r.lead_events as { id: number }[]) ?? [])].sort(byId) }));
      }
      return q;
    },
    eq: (col: string, v: unknown) => ((found = found.filter((r) => r[col] === v)), q),
    lt: (col: string, v: number) => ((found = found.filter((r) => (r[col] as number) < v)), q),
    limit: (n: number) => ((max = n), q),
    maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
    then: (resolve: (v: unknown) => void) => resolve({ data: found.slice(0, max), error: null }),
  };
  return q;
}
let duplicate = false;
vi.mock("@/lib/db", () => ({
  db: () => ({ from: leadsQuery, rpc: async () => ({ data: { lead: rows[0], duplicate }, error: null }) }),
}));
vi.mock("@/lib/auth", () => ({ authenticate: async () => "unit-test-key" }));

const leadsRoute = await import("@/app/api/leads/route");
const oneLeadRoute = await import("@/app/api/leads/[id]/route");
const { GET, POST } = leadsRoute;
const { PATCH } = oneLeadRoute;
const noParams = { params: Promise.resolve({}) };

const post = () =>
  POST(
    new Request("http://test/api/leads", {
      method: "POST",
      body: JSON.stringify({ name: "A B", phone: "867-555-0105", source: "website" }),
    }),
    noParams,
  );
const list = async (query: string) => (await GET(new Request(`http://test/api/leads${query}`), noParams)).json();
const patch = (id: string, body: unknown) =>
  PATCH(new Request(`http://test/api/leads/${id}`, { method: "PATCH", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  });

describe("POST /api/leads", () => {
  it("201 with duplicate: false for a new phone, 200 with duplicate: true for a known one; seq never returned", async () => {
    duplicate = false;
    const created = await post();
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body.duplicate).toBe(false);
    expect(body.data).not.toHaveProperty("seq");
    expect(created.headers.get("location")).toBe(`/api/leads/${body.data.id}`);

    duplicate = true;
    const again = await post();
    expect(again.status).toBe(200);
    expect((await again.json()).duplicate).toBe(true);
  });
});

describe("GET /api/leads", () => {
  it("walks every page: exactly `limit` leads each, no repeats, next_cursor null at the end", async () => {
    const pages: string[][] = [];
    let cursor = "";
    do {
      const body = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      pages.push(body.data.map((l: { name: string }) => l.name));
      for (const l of body.data) expect(l).not.toHaveProperty("seq");
      cursor = body.next_cursor;
    } while (cursor && pages.length < 10);
    expect(pages).toEqual([["Lead 5", "Lead 4"], ["Lead 3", "Lead 2"], ["Lead 1"]]);
  });

  it("a page that ends exactly on the last lead has next_cursor null", async () => {
    const body = await list("?limit=5");
    expect(body.data).toHaveLength(5);
    expect(body.next_cursor).toBeNull();
  });

  it("filters by source and by status", async () => {
    expect((await list("?source=phone")).data.map((l: { name: string }) => l.name)).toEqual(["Lead 4", "Lead 2"]);
    expect((await list("?status=contacted")).data.map((l: { name: string }) => l.name)).toEqual(["Lead 3"]);
  });
});

describe("GET /api/leads/:id", () => {
  it("returns the lead with its timeline oldest first, and no seq", async () => {
    const res = await oneLeadRoute.GET(new Request("http://test/api/leads/x"), { params: Promise.resolve({ id: lead(5).id }) });
    const { data } = await res.json();
    expect(data.timeline.map((e: { type: string }) => e.type)).toEqual(["created", "note"]);
    expect(data).not.toHaveProperty("seq");
    expect(data).not.toHaveProperty("lead_events");
  });
});

// A method a route doesn't export gets Next's own empty 405, so each one is exported as our JSON 405.
describe("unsupported methods", () => {
  it.each([
    [leadsRoute, ["PUT", "PATCH", "DELETE"], "GET, POST"],
    [oneLeadRoute, ["POST", "PUT", "DELETE"], "GET, PATCH"],
  ] as const)("405 with Allow: %#", async (mod, methods, allow) => {
    for (const method of methods) {
      const handler = (mod as Record<string, unknown>)[method] as typeof GET | undefined;
      expect(handler, method).toBeTypeOf("function");
      const res = await handler!(new Request("http://test/api/leads", { method }), { params: Promise.resolve({ id: "x" }) });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow"), method).toBe(allow);
      expect((await res.json()).error.code, method).toBe("method_not_allowed");
    }
  });
});

describe("PATCH /api/leads/:id", () => {
  it("checks the body before the id: a bad body is a 422 even when the lead doesn't exist", async () => {
    for (const id of ["not-a-uuid", "00000000-0000-4000-8000-000000000000"]) {
      expect((await patch(id, { stauts: "contacted" })).status, id).toBe(422);
      expect((await patch(id, { status: "contacted" })).status, id).toBe(404);
    }
  });

  it("409 invalid_transition for a move the rules don't allow", async () => {
    const res = await patch(lead(5).id, { status: "closed_won" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatchObject({ code: "invalid_transition", current_status: "new" });
  });
});

import { describe, expect, inject, it } from "vitest";
import { POST } from "@/app/api/leads/route";
import { PATCH } from "@/app/api/leads/[id]/route";
import { call, eventsFor, serviceClient, testPhone } from "./helpers";

const { active: key, activeName } = inject("testKeys");
let n = 50; // phones 50..79 for this file

async function newLead() {
  const res = await call(POST, {
    method: "POST",
    key,
    body: { name: "Patch Test", phone: testPhone(n++).input, source: "website" },
  });
  return res.json.data.id as string;
}
const patch = (id: string, body: unknown) => call(PATCH, { method: "PATCH", key, body, params: { id } });

describe("PATCH /api/leads/:id: allowed changes", () => {
  it("walks the pipeline to closed_won and records each step", async () => {
    const id = await newLead();
    for (const status of ["contacted", "qualified", "closed_won"]) {
      const res = await patch(id, { status });
      expect(res.status).toBe(200);
      expect(res.json.data.status).toBe(status);
    }
    const res = await patch(id, { note: "Signed on the Brampton detached" });
    const changes = res.json.data.timeline.filter((e: { type: string }) => e.type === "status_change");
    expect(changes.map((e: { from_status: string; to_status: string }) => `${e.from_status}>${e.to_status}`)).toEqual([
      "new>contacted",
      "contacted>qualified",
      "qualified>closed_won",
    ]);
    expect(changes.every((e: { by: string }) => e.by === activeName)).toBe(true);
    expect(res.json.data.timeline.at(-1)).toMatchObject({ type: "note", note: "Signed on the Brampton detached" });
  });

  it("status and note in one request", async () => {
    const id = await newLead();
    const res = await patch(id, { status: "contacted", note: "Left a voicemail" });
    expect(res.status).toBe(200);
    expect(res.json.data.timeline.map((e: { type: string }) => e.type)).toEqual(["created", "status_change", "note"]);
  });

  it("a lost lead can be reopened", async () => {
    const id = await newLead();
    await patch(id, { status: "closed_lost" });
    const res = await patch(id, { status: "contacted", note: "Called back, wants to restart the search" });
    expect(res.status).toBe(200);
    expect(res.json.data.status).toBe("contacted");
  });

  it("setting the current status is a no-op: 200, no event, updated_at unchanged", async () => {
    const id = await newLead();
    const before = await patch(id, { note: "first" });
    const res = await patch(id, { status: "new" });
    expect(res.status).toBe(200);
    expect(res.json.data.updated_at).toBe(before.json.data.updated_at);
    expect(res.json.data.timeline).toHaveLength(before.json.data.timeline.length);
  });
});

describe("PATCH /api/leads/:id: updated_at", () => {
  it("moves on a status change and on a note; created_at never moves", async () => {
    const id = await newLead();
    const t0 = (await patch(id, { status: "new" })).json.data; // no-op: read the starting values
    const t1 = (await patch(id, { status: "contacted" })).json.data;
    expect(t1.updated_at > t0.updated_at).toBe(true);
    const t2 = (await patch(id, { note: "second call booked" })).json.data;
    expect(t2.updated_at > t1.updated_at).toBe(true);
    expect(t2.created_at).toBe(t0.created_at);
  });

  it("same status plus a note: the note is added, no status change, updated_at moves", async () => {
    const id = await newLead();
    const before = (await patch(id, { status: "new" })).json.data;
    const res = await patch(id, { status: "new", note: "Still deciding between two areas" });
    expect(res.status).toBe(200);
    expect(res.json.data.status).toBe("new");
    expect(res.json.data.timeline.map((e: { type: string }) => e.type)).toEqual(["created", "note"]);
    expect(res.json.data.updated_at > before.updated_at).toBe(true);
  });
});

describe("PATCH /api/leads/:id: refused changes", () => {
  it("409 for a skipped step, with the allowed next statuses; nothing written", async () => {
    const id = await newLead();
    const res = await patch(id, { status: "closed_won", note: "should not be saved" });
    expect(res.status).toBe(409);
    expect(res.json.error).toMatchObject({
      code: "invalid_transition",
      current_status: "new",
      allowed_next: ["contacted", "closed_lost"],
    });
    expect((await eventsFor(id)).map((e) => e.type)).toEqual(["created"]);
  });

  it("a won lead can only be reopened as contacted (a past client came back)", async () => {
    const id = await newLead();
    for (const status of ["contacted", "qualified", "closed_won"]) await patch(id, { status });
    const bad = await patch(id, { status: "qualified" });
    expect(bad.status).toBe(409);
    expect(bad.json.error.allowed_next).toEqual(["contacted"]);
    const res = await patch(id, { status: "contacted", note: "Wants to buy again" });
    expect(res.status).toBe(200);
    expect(res.json.data.status).toBe("contacted");
  });

  it("422 for an empty body, an unknown field or a bad status", async () => {
    const id = await newLead();
    expect((await patch(id, {})).status).toBe(422);
    const typo = await patch(id, { notes: "typo" });
    expect(typo.status).toBe(422);
    expect(typo.json.error.details[0].field).toBe("notes");
    expect((await patch(id, { status: "won" })).status).toBe(422);
  });

  it("400 for malformed JSON", async () => {
    const id = await newLead();
    const res = await call(PATCH, { method: "PATCH", key, rawBody: "{", params: { id } });
    expect(res.status).toBe(400);
  });

  it("404 for an unknown or malformed id", async () => {
    expect((await patch("00000000-0000-4000-8000-000000000000", { note: "x" })).status).toBe(404);
    expect((await patch("abc", { status: "contacted" })).status).toBe(404);
  });

  it("401 without a key", async () => {
    const res = await call(PATCH, { method: "PATCH", body: { note: "x" }, params: { id: "abc" } });
    expect(res.status).toBe(401);
  });
});

describe("PATCH /api/leads/:id: two agents at once", () => {
  it("the database refuses a change based on a stale status", async () => {
    const id = await newLead();
    await patch(id, { status: "contacted" });
    // A second agent still thinks the lead is "new" and tries new -> closed_lost.
    const { data, error } = await serviceClient().rpc("update_lead", {
      p_id: id,
      p_expected_status: "new",
      p_new_status: "closed_lost",
      p_note: "should not be saved",
      p_api_key_name: activeName,
    });
    expect(error).toBeNull();
    expect(data.result).toBe("status_conflict");
    expect(data.lead.status).toBe("contacted");
    expect((await eventsFor(id)).map((e) => e.type)).toEqual(["created", "status_change"]);
  });

  it("five simultaneous 'contacted' clicks produce exactly one status change", async () => {
    const id = await newLead();
    const results = await Promise.all(Array.from({ length: 5 }, () => patch(id, { status: "contacted" })));
    for (const r of results) {
      expect([200, 409]).toContain(r.status);
      if (r.status === 409) expect(r.json.error.code).toBe("status_conflict");
    }
    const changes = (await eventsFor(id)).filter((e) => e.type === "status_change");
    expect(changes).toHaveLength(1);
  });
});

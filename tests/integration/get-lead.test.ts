import { describe, expect, inject, it } from "vitest";
import { POST } from "@/app/api/leads/route";
import { DELETE, GET } from "@/app/api/leads/[id]/route";
import * as catchAll from "@/app/api/[...path]/route";
import { call, testPhone } from "./helpers";

const { active: key, activeName } = inject("testKeys");
const get = (id: string) => call(GET, { key, params: { id } });

describe("GET /api/leads/:id", () => {
  it("returns the lead with its timeline, oldest first", async () => {
    const created = await call(POST, {
      method: "POST",
      key,
      body: { name: "Mei Chen", phone: testPhone(40).input, source: "phone", notes: "Wants a condo near Union" },
    });
    const id = created.json.data.id;

    const res = await get(id);
    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject({ ...created.json.data });
    expect(res.json.data.timeline).toEqual([
      {
        id: expect.any(Number),
        type: "created",
        by: activeName,
        at: expect.stringMatching(/Z$/),
        note: null,
        from_status: null,
        to_status: "new",
        data: { source: "phone" },
      },
      {
        id: expect.any(Number),
        type: "note",
        by: activeName,
        at: expect.stringMatching(/Z$/),
        note: "Wants a condo near Union",
        from_status: null,
        to_status: null,
        data: null,
      },
    ]);
  });

  it("404 for an unknown id", async () => {
    const res = await get("00000000-0000-4000-8000-000000000000");
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe("not_found");
  });

  it("404 (not 500) for an id that isn't a UUID", async () => {
    const res = await get("12345");
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe("not_found");
  });

  it("401 before 404 when the key is missing", async () => {
    const res = await call(GET, { params: { id: "12345" } }); // no key
    expect(res.status).toBe(401);
  });
});

describe("routes that don't exist", () => {
  it("405 in the shared shape for an unsupported method, with an Allow header", async () => {
    const res = await call(DELETE, { method: "DELETE", key, params: { id: "00000000-0000-4000-8000-000000000000" } });
    expect(res.status).toBe(405);
    expect(res.json.error.code).toBe("method_not_allowed");
    expect(res.headers.get("allow")).toBe("GET, PATCH");
    expect(res.json.error).toEqual({
      code: "method_not_allowed",
      message: "Use GET or PATCH on this path.",
      allowed_methods: ["GET", "PATCH"],
      request_id: res.headers.get("x-request-id"),
    });
  });

  it("405 on the collection lists GET and POST", async () => {
    const { DELETE: deleteAll } = await import("@/app/api/leads/route");
    const res = await call(deleteAll, { method: "DELETE", key });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, POST");
    expect(res.json.error.allowed_methods).toEqual(["GET", "POST"]);
  });

  it("JSON 404 for an unknown /api path", async () => {
    const res = await call(catchAll.GET, { key, params: { path: ["lead"] } });
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe("not_found");
  });

  it("unknown /api paths still check the key first", async () => {
    const res = await call(catchAll.POST, { method: "POST", params: { path: ["anything"] } });
    expect(res.status).toBe(401);
  });
});

import { describe, expect, inject, it } from "vitest";
import { POST } from "@/app/api/leads/route";
import { call, eventsFor, serviceClient, testPhone } from "./helpers";

const { active: key, activeName, revoked } = inject("testKeys");
const post = (body: unknown, k: string | undefined = key) => call(POST, { method: "POST", key: k, body });

describe("POST /api/leads: auth comes first", () => {
  it("401 without a key, even when the body is also bad", async () => {
    const res = await call(POST, { method: "POST", rawBody: "{not json" });
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("unauthorized");
  });

  it("401 with a revoked key", async () => {
    const res = await post({ name: "A", phone: testPhone(1).input, source: "website" }, revoked);
    expect(res.status).toBe(401);
  });
});

describe("POST /api/leads: new lead", () => {
  it("201 with the normalised lead, a Location header and a timeline", async () => {
    const phone = testPhone(10);
    const res = await post({
      name: " Priya  Sharma ",
      phone: phone.input,
      email: "Priya@Example.com",
      source: "Instagram",
      budget: "$750k",
      looking_for: "3-bed detached in Brampton",
      notes: "Asked about schools nearby",
      utm_source: "ig-story-7", // ignored
      status: "closed_won", // ignored: status is set by the API
    });

    expect(res.status).toBe(201);
    expect(res.json.duplicate).toBe(false);
    const lead = res.json.data;
    expect(lead).toMatchObject({
      name: "Priya Sharma",
      phone: phone.stored,
      email: "priya@example.com",
      source: "instagram",
      budget: 750000,
      looking_for: "3-bed detached in Brampton",
      status: "new",
    });
    expect(lead).not.toHaveProperty("seq");
    expect(lead.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(res.headers.get("location")).toBe(`/api/leads/${lead.id}`);

    const events = await eventsFor(lead.id);
    expect(events.map((e) => e.type)).toEqual(["created", "note"]);
    expect(events[1].note).toBe("Asked about schools nearby");
    expect(events.every((e) => e.api_key_name === activeName)).toBe(true);
  });

  it("a lead with only the required fields", async () => {
    const res = await post({ name: "Min Lead", phone: testPhone(11).input, source: "referral" });
    expect(res.status).toBe(201);
    expect(res.json.data).toMatchObject({ email: null, budget: null, looking_for: null });
  });
});

describe("POST /api/leads: bad input", () => {
  it("400 for malformed JSON", async () => {
    const res = await call(POST, { method: "POST", key, rawBody: '{"name": "A",' });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe("invalid_json");
  });

  it("422 listing every bad field, and nothing is written", async () => {
    const phone = testPhone(12);
    const res = await post({ phone: phone.input, email: "nope", source: "tiktok", budget: "500k-700k" });
    expect(res.status).toBe(422);
    expect(res.json.error.code).toBe("validation_failed");
    expect(res.json.error.details.map((d: { field: string }) => d.field).sort()).toEqual([
      "budget",
      "email",
      "name",
      "source",
    ]);
    const { data } = await serviceClient().from("leads").select("id").eq("phone", phone.stored);
    expect(data).toEqual([]);
  });

  it("422 when phone or source is missing", async () => {
    const noPhone = await post({ name: "No Phone", source: "website" });
    expect(noPhone.status).toBe(422);
    expect(noPhone.json.error.details).toEqual([{ field: "phone", message: "Required." }]);

    const noSource = await post({ name: "No Source", phone: testPhone(14).input });
    expect(noSource.status).toBe(422);
    expect(noSource.json.error.details).toEqual([{ field: "source", message: "Required." }]);
  });

  it("422 for a US number, with a reason", async () => {
    const res = await post({ name: "US Lead", phone: "212-555-0199", source: "website" });
    expect(res.status).toBe(422);
    expect(res.json.error.details[0]).toEqual({ field: "phone", message: expect.stringMatching(/Canadian/) });
  });
});

describe("POST /api/leads: duplicates", () => {
  it("200 with the existing lead; fills empty fields only and records the repeat", async () => {
    const phone = testPhone(20);
    const first = await post({ name: "Arjun Patel", phone: phone.input, source: "facebook", budget: 600000 });
    expect(first.status).toBe(201);

    const again = await post({
      name: "A. Patel", // not overwritten
      phone: "+1 867-555-0120", // same number, different format
      source: "website",
      email: "arjun@example.com", // was empty: filled
      budget: "900k", // already set: kept at 600000
      notes: "Came back through the website form",
    });

    expect(again.status).toBe(200);
    expect(again.json.duplicate).toBe(true);
    expect(again.json.data).toMatchObject({
      id: first.json.data.id,
      name: "Arjun Patel",
      source: "facebook",
      email: "arjun@example.com",
      budget: 600000,
      status: "new",
    });

    const events = await eventsFor(first.json.data.id);
    expect(events.map((e) => e.type)).toEqual(["created", "repeat_submission", "note"]);
    expect(events[1].data.filled).toEqual(["email"]);
    expect(events[1].data.submitted).toMatchObject({ name: "A. Patel", source: "website", budget: 900000 });
  });

  // the fill path that once failed with "malformed array literal": every fillable field, and updated_at moves
  it("fills an empty budget and looking_for too, and moves updated_at", async () => {
    const phone = testPhone(21);
    const first = await post({ name: "Mei Chen", phone: phone.input, source: "referral", email: "mei@example.com" });
    const again = await post({ name: "Mei Chen", phone: phone.input, source: "instagram", budget: "$850k", looking_for: "Condo near Union" });

    expect(again.json.data).toMatchObject({ email: "mei@example.com", budget: 850000, looking_for: "Condo near Union" });
    expect(Date.parse(again.json.data.updated_at)).toBeGreaterThan(Date.parse(first.json.data.updated_at));
    const events = await eventsFor(first.json.data.id);
    expect(events[1].data.filled).toEqual(["budget", "looking_for"]);
  });

  it("10 simultaneous submissions of one phone create exactly one lead", async () => {
    const phone = testPhone(30);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        post({ name: `Racer ${i}`, phone: phone.input, source: "website" }),
      ),
    );

    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.json.data.id)).size).toBe(1);

    const { data } = await serviceClient().from("leads").select("id").eq("phone", phone.stored);
    expect(data).toHaveLength(1);
    const events = await eventsFor(data![0].id);
    expect(events.filter((e) => e.type === "repeat_submission")).toHaveLength(9);
  });
});

describe("POST /api/leads: characters Postgres can't store", () => {
  it("422, not 500, for a NUL in the name", async () => {
    const res = await post({ name: "Nul\u0000Name", phone: testPhone(13).input, source: "website" });
    expect(res.status).toBe(422);
    expect(res.json.error.details[0].field).toBe("name");
  });
});

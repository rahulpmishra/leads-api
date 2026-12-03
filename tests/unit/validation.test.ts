import { describe, expect, it } from "vitest";
import {
  createLeadSchema,
  decodeCursor,
  encodeCursor,
  isUuid,
  normalisePhone,
  parseBudget,
  parseInput,
  parseListQuery,
  readJsonObject,
  updateLeadSchema,
} from "@/lib/validation";

describe("normalisePhone", () => {
  it.each([
    ["416-555-0199", "+14165550199"],
    ["(416) 555 0199", "+14165550199"],
    ["+1 416 555 0199", "+14165550199"],
    ["1-416-555-0199", "+14165550199"],
    ["4165550199", "+14165550199"],
    ["416.555.0199", "+14165550199"],
    ["  647 555 0142  ", "+16475550142"],
    ["416-555-0199 ext 22", "+14165550199"], // extension is ignored
    ["(867) 555-0100", "+18675550100"],
  ])("accepts %j as %s", (input, expected) => {
    expect(normalisePhone(input)).toEqual({ ok: true, phone: expected });
  });

  // The library labels toll-free numbers US, but they're shared by Canada and the US.
  it.each([
    ["1-800-555-0199", "+18005550199"],
    ["(888) 555 0199", "+18885550199"],
    ["+1 833.555.0199", "+18335550199"],
  ])("accepts the toll-free number %j as %s", (input, expected) => {
    expect(normalisePhone(input)).toEqual({ ok: true, phone: expected });
  });

  it("rejects a US number and says why", () => {
    const r = normalisePhone("212-555-0199");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/Canadian/);
  });

  it.each(["900-555-0199", "555-0199", "416-555-019", "+44 20 7946 0958", "call me", "", "4165550199999"])(
    "rejects %j",
    (input) => {
      expect(normalisePhone(input).ok).toBe(false);
    },
  );
});

describe("parseBudget", () => {
  it.each([
    [750000, 750000],
    [750000.4, 750000],
    ["750000", 750000],
    ["$750,000", 750000],
    ["750k", 750000],
    ["750K", 750000],
    ["$750k", 750000],
    ["1.2M", 1200000],
    ["1.25m", 1250000],
    ["750 000", 750000],
    ["CAD 750k", 750000],
    ["750,000 CAD", 750000],
    ["2500", 2500], // a monthly rental budget is a real budget too
  ])("reads %j as %d", (input, expected) => {
    expect(parseBudget(input)).toEqual({ ok: true, value: expected });
  });

  it.each([undefined, null, "", "   "])("treats %j as not sent", (input) => {
    expect(parseBudget(input)).toEqual({ ok: true, value: undefined });
  });

  it.each(["500k-700k", "-5", -5, 0, "0", "around 700k", "abc", "1.2.3", true, 2_000_000_000, "2000M", Infinity, "CAD", "$", " $ ", "CAD $"])(
    "rejects %j",
    (input) => {
      expect(parseBudget(input).ok).toBe(false);
    },
  );

  // A comma is only a thousands separator. Read any other way it saves a wrong amount with a 201.
  it.each([
    ["1,000,000", 1000000],
    ["$1,250,000.50", 1250001],
    ["1, 000", 1000],
  ])("reads thousands separators: %j as %d", (input, expected) => {
    expect(parseBudget(input)).toEqual({ ok: true, value: expected });
  });

  // The cleaning regexes are slow on a long run of spaces, so the length is checked first.
  it("rejects a budget longer than 40 characters, and does it at once", () => {
    expect(parseBudget("1" + " ".repeat(40) + "000").ok).toBe(false);
    expect(parseBudget("  CAD 1,250,000.50  ").ok).toBe(true);
    const start = performance.now();
    expect(parseBudget("1" + " ".repeat(60_000) + "x").ok).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
  });

  it.each(["750000,50", "1,2M", "7,50,000", "1,0000", "1,00"])("rejects %j: a comma that isn't a thousands separator", (input) => {
    expect(parseBudget(input).ok).toBe(false);
  });
});

describe("createLeadSchema", () => {
  const valid = { name: "Priya Sharma", phone: "(416) 555-0199", source: "instagram" };

  it("normalises a messy but valid lead", () => {
    const r = createLeadSchema.safeParse({
      name: "  Priya   Sharma ",
      phone: "416.555.0199",
      email: " Priya@Example.COM ",
      source: " Instagram ",
      budget: "$750k",
      looking_for: "3-bed detached in Brampton",
      notes: "Asked about schools",
    });
    expect(r.success).toBe(true);
    expect(r.data).toEqual({
      name: "Priya Sharma",
      phone: "+14165550199",
      email: "priya@example.com",
      source: "instagram",
      budget: 750000,
      looking_for: "3-bed detached in Brampton",
      notes: "Asked about schools",
    });
  });

  it("treats empty optional fields as not sent", () => {
    const r = createLeadSchema.safeParse({ ...valid, email: "", budget: "", looking_for: "  ", notes: null });
    expect(r.success).toBe(true);
    expect(r.data).toEqual({ name: "Priya Sharma", phone: "+14165550199", source: "instagram" });
  });

  it("ignores unknown fields and fields the API sets itself", () => {
    const r = createLeadSchema.safeParse({ ...valid, utm_source: "fb-ad-12", status: "closed_won", id: "x" });
    expect(r.success).toBe(true);
    expect(r.data).not.toHaveProperty("utm_source");
    expect(r.data).not.toHaveProperty("status");
  });

  it("accepts a phone sent as a number", () => {
    expect(createLeadSchema.safeParse({ ...valid, phone: 4165550199 }).data?.phone).toBe("+14165550199");
  });

  it("reports every bad field at once", () => {
    try {
      parseInput(createLeadSchema, { phone: "212-555-0199", email: "not-an-email", source: "tiktok", budget: "500k-700k" });
      expect.unreachable();
    } catch (err) {
      expect(err).toMatchObject({ status: 422, code: "validation_failed" });
      const fields = (err as { details: { field: string }[] }).details.map((d) => d.field).sort();
      expect(fields).toEqual(["budget", "email", "name", "phone", "source"]);
    }
  });

  it.each(["phone", "source", "name"])("422 'Required.' when %s is missing", (field) => {
    const body: Record<string, unknown> = { ...valid };
    delete body[field];
    const r = createLeadSchema.safeParse(body);
    expect(r.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([[field, "Required."]]);
  });

  it("says what the allowed sources are", () => {
    const r = createLeadSchema.safeParse({ ...valid, source: "tiktok" });
    expect(r.error?.issues[0].message).toContain("website, instagram, facebook, phone, referral");
  });

  it("limits text lengths", () => {
    expect(createLeadSchema.safeParse({ ...valid, name: "x".repeat(201) }).success).toBe(false);
    expect(createLeadSchema.safeParse({ ...valid, looking_for: "x".repeat(1001) }).success).toBe(false);
    expect(createLeadSchema.safeParse({ ...valid, notes: "x".repeat(5001) }).success).toBe(false);
  });
});

describe("readJsonObject", () => {
  const req = (body: string) => new Request("http://test", { method: "POST", body });

  it("returns the parsed object", async () => {
    await expect(readJsonObject(req('{"a":1}'))).resolves.toEqual({ a: 1 });
  });

  it.each(["{not json", "", "[1,2]", "null", '"text"', "42"])("rejects %j with 400 invalid_json", async (body) => {
    await expect(readJsonObject(req(body))).rejects.toMatchObject({ status: 400, code: "invalid_json" });
  });
});

describe("isUuid", () => {
  it("accepts UUIDs in either case", () => {
    expect(isUuid("6f1c2b9e-3d4a-4b8e-9a51-2c7d8e9f0a1b")).toBe(true);
    expect(isUuid("6F1C2B9E-3D4A-4B8E-9A51-2C7D8E9F0A1B")).toBe(true);
  });
  it.each(["123", "not-a-uuid", "6f1c2b9e-3d4a-4b8e-9a51-2c7d8e9f0a1", "6f1c2b9e3d4a4b8e9a512c7d8e9f0a1b", ""])(
    "rejects %j",
    (s) => expect(isUuid(s)).toBe(false),
  );
});

describe("updateLeadSchema", () => {
  it("accepts status, note or both", () => {
    expect(updateLeadSchema.parse({ status: "contacted" })).toEqual({ status: "contacted" });
    expect(updateLeadSchema.parse({ note: " Left a voicemail " })).toEqual({ note: "Left a voicemail" });
    expect(updateLeadSchema.parse({ status: " Qualified ", note: "x" })).toEqual({ status: "qualified", note: "x" });
  });

  it.each([{}, { note: "" }, { note: "   " }, { status: null }, { status: "" }])("422 when there is nothing to do: %j", (body) => {
    expect(() => parseInput(updateLeadSchema, body)).toThrow(expect.objectContaining({ status: 422 }));
    expect(updateLeadSchema.safeParse(body).error?.issues.map((i) => i.message)).toEqual(["Send status, note, or both."]);
  });

  it("an empty status counts as not sent, like every other optional field", () => {
    expect(updateLeadSchema.parse({ status: "", note: "x" })).toEqual({ note: "x" });
    expect(updateLeadSchema.parse({ status: "  ", note: "x" })).toEqual({ note: "x" });
  });

  it("names an unknown field instead of dropping it", () => {
    try {
      parseInput(updateLeadSchema, { notes: "typo of note", stauts: "contacted" });
      expect.unreachable();
    } catch (err) {
      const details = (err as { details: { field: string; message: string }[] }).details;
      // both typos are named; "body: Send status, note, or both." may follow, which is also true here
      expect(details.map((d) => d.field)).toEqual(expect.arrayContaining(["notes", "stauts"]));
      expect(details[0].message).toMatch(/status, note/);
    }
  });

  it("lists the valid statuses for a bad one", () => {
    const r = updateLeadSchema.safeParse({ status: "won" });
    expect(r.error?.issues[0].message).toContain("new, contacted, qualified, closed_won, closed_lost");
  });

  it("limits note length", () => {
    expect(updateLeadSchema.safeParse({ note: "x".repeat(5001) }).success).toBe(false);
  });
});

describe("cursor", () => {
  it("round-trips a sequence number", () => {
    expect(decodeCursor(encodeCursor(42))).toBe(42);
    expect(encodeCursor(42)).toBe("eyJzIjo0Mn0"); // the example in docs/spec.md
  });

  it.each(["", "abc", "eyJ4IjoxfQ", encodeCursor(-1), encodeCursor(1.5), "%%%"])("rejects %j", (c) => {
    expect(decodeCursor(c)).toBeNull();
  });
});

describe("parseListQuery", () => {
  const q = (s: string) => parseListQuery(new URLSearchParams(s));

  it("defaults to 20 per page with no filters", () => {
    expect(q("")).toEqual({ limit: 20 });
  });

  it("treats empty values as not sent, so the index's ?status=&source=&limit=&cursor= works as written", () => {
    expect(q("status=&source=&limit=&cursor=")).toEqual({ limit: 20 });
    expect(q("status=%20&source=website")).toEqual({ source: "website", limit: 20 });
  });

  it("reads filters, limit and cursor", () => {
    expect(q(`status=Contacted&source=website&limit=50&cursor=${encodeCursor(9)}`)).toEqual({
      status: "contacted",
      source: "website",
      limit: 50,
      cursor: 9,
    });
  });

  it.each(["limit=0", "limit=101", "limit=abc", "limit=2.5", "status=won", "source=tiktok", "cursor=nope", "staus=new"])(
    "400 invalid_query for %s",
    (s) => {
      expect(() => q(s)).toThrow(expect.objectContaining({ status: 400, code: "invalid_query" }));
    },
  );

  it("names the problem parameter", () => {
    try {
      q("limit=500&staus=new");
      expect.unreachable();
    } catch (err) {
      const fields = (err as { details: { field: string }[] }).details.map((d) => d.field).sort();
      expect(fields).toEqual(["limit", "staus"]);
    }
  });

  // Keeping the last value silently would hand the caller a list they didn't ask for.
  it("400 naming a parameter sent twice", () => {
    try {
      q("status=new&status=contacted");
      expect.unreachable();
    } catch (err) {
      expect(err).toMatchObject({
        status: 400,
        code: "invalid_query",
        details: [{ field: "status", message: "Sent more than once. Send each parameter once." }],
      });
    }
    expect(q("status=&status=new")).toEqual({ status: "new", limit: 20 }); // an empty one counts as not sent
  });

  it("an unknown parameter is a 400 even with an empty value, so ?staus= doesn't return every lead", () => {
    expect(() => q("staus=")).toThrow(expect.objectContaining({ status: 400, details: [expect.objectContaining({ field: "staus" })] }));
  });

  it("values are trimmed, like every other string input", () => {
    expect(q(`limit=%2020%20&cursor=%20${encodeCursor(9)}`)).toEqual({ limit: 20, cursor: 9 });
  });
});

describe("control characters", () => {
  const valid = { name: "Priya Sharma", phone: "(416) 555-0199", source: "instagram" };
  const fieldsOf = (r: { error?: { issues: { path: PropertyKey[] }[] } }) =>
    r.error?.issues.map((i) => i.path.join("."));

  // Postgres text can't hold \u0000: without this check it reached the database and came back as a 500.
  it.each([
    ["name", { ...valid, name: "Nul\u0000Name" }],
    ["looking_for", { ...valid, looking_for: "condo\u0000" }],
    ["notes", { ...valid, notes: "a\u0000b" }],
    ["notes", { ...valid, notes: "bell\u0007" }],
    ["email", { ...valid, email: "a\u0000@example.com" }],
  ])("422 on %s", (field, body) => {
    expect(fieldsOf(createLeadSchema.safeParse(body))).toEqual([field]);
  });

  // Half an emoji (text cut in the middle of one) is also refused by Postgres: a 500 until this check.
  it.each([
    ["name", { ...valid, name: "Priya \ud83d" }],
    ["looking_for", { ...valid, looking_for: "\ude00 condo" }],
    ["notes", { ...valid, notes: "Loves the house \ud83d" }],
  ])("422 on half an emoji in %s", (field, body) => {
    const r = createLeadSchema.safeParse(body);
    expect(fieldsOf(r)).toEqual([field]);
    expect(r.error?.issues[0].message).toBe("Must not contain control characters or broken emoji.");
  });

  it("a PATCH note with NUL or half an emoji is a 422", () => {
    expect(fieldsOf(updateLeadSchema.safeParse({ note: "x\u0000" }))).toEqual(["note"]);
    expect(fieldsOf(updateLeadSchema.safeParse({ note: "Called \ud83d" }))).toEqual(["note"]);
  });

  it("newlines, tabs and whole emoji are fine", () => {
    expect(createLeadSchema.safeParse({ ...valid, notes: "line 1\nline 2\r\n\tindented" }).success).toBe(true);
    expect(createLeadSchema.safeParse({ ...valid, name: "Priya 😀", notes: "🏡" }).success).toBe(true);
  });
});

// Each limit tested from both sides, so a limit moved by one (or dropped) fails a test.
describe("limits are exact", () => {
  const valid = { name: "Priya Sharma", phone: "(416) 555-0199", source: "instagram" };
  const ok = (body: object) => createLeadSchema.safeParse({ ...valid, ...body }).success;

  it.each(["", "   "])("a name of %j is 'Required.'", (name) => {
    const r = createLeadSchema.safeParse({ ...valid, name });
    expect(r.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([["name", "Required."]]);
  });

  it("name: 200 characters, email: 254 characters", () => {
    expect(ok({ name: "x".repeat(200) })).toBe(true);
    expect(ok({ name: "x".repeat(201) })).toBe(false);
    expect(ok({ email: "a".repeat(242) + "@example.com" })).toBe(true); // 254
    expect(ok({ email: "a".repeat(243) + "@example.com" })).toBe(false); // 255
  });

  it("budget: 1,000,000,000 is the last accepted amount, and it matches the database's check", () => {
    expect(parseBudget(1_000_000_000)).toEqual({ ok: true, value: 1_000_000_000 });
    expect(parseBudget("1000M")).toEqual({ ok: true, value: 1_000_000_000 });
    expect(parseBudget(1_000_000_001).ok).toBe(false);
    expect(parseBudget(0.5)).toEqual({ ok: true, value: 1 });
    expect(parseBudget(0.4).ok).toBe(false);
  });

  it("limit: 1 and 100 are accepted; a number too long to read gets the usual message", () => {
    expect(parseListQuery(new URLSearchParams("limit=1"))).toEqual({ limit: 1 });
    expect(parseListQuery(new URLSearchParams("limit=100"))).toEqual({ limit: 100 });
    expect(() => parseListQuery(new URLSearchParams("limit=" + "9".repeat(400)))).toThrow(
      expect.objectContaining({ details: [{ field: "limit", message: "Must be a whole number from 1 to 100." }] }),
    );
  });

  it("cursor: 0 is not a cursor this API makes", () => {
    expect(decodeCursor(encodeCursor(0))).toBeNull();
  });

  it("DEL counts as a control character", () => {
    expect(ok({ notes: "a" + String.fromCharCode(0x7f) })).toBe(false);
  });

  it("list filters are case-insensitive, like the body fields", () => {
    expect(parseListQuery(new URLSearchParams("source=Website&status=NEW"))).toEqual({ source: "website", status: "new", limit: 20 });
  });

  it("a problem with the body as a whole is reported on the field 'body'", () => {
    expect(() => parseInput(updateLeadSchema, {})).toThrow(
      expect.objectContaining({ details: [{ field: "body", message: "Send status, note, or both." }] }),
    );
  });

  it("an unknown query parameter says which ones exist", () => {
    expect(() => parseListQuery(new URLSearchParams("staus=new"))).toThrow(
      expect.objectContaining({ details: [{ field: "staus", message: "Unknown query parameter. Use status, source, limit or cursor." }] }),
    );
  });
});

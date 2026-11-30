import { describe, expect, it } from "vitest";
import { authenticate, hashApiKey } from "@/lib/auth";

describe("hashApiKey", () => {
  it("is SHA-256 hex of the raw key", () => {
    // known test vector for SHA-256("abc")
    expect(hashApiKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("authenticate", () => {
  it.each([
    ["no header", {}],
    ["empty header", { "x-api-key": "   " }],
    ["absurdly long header", { "x-api-key": "lk_" + "a".repeat(500) }],
  ])("returns null for %s without asking the database", async (_label, headers) => {
    // no SUPABASE_* env in unit tests: reaching the database would throw instead of returning null
    const req = new Request("http://test/api/leads", { headers });
    await expect(authenticate(req)).resolves.toBeNull();
  });
});

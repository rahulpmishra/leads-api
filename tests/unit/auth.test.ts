import { beforeEach, describe, expect, it, vi } from "vitest";
import { authenticate, hashApiKey } from "@/lib/auth";

// The database swapped for a small api_keys table. Each filter is applied the way Postgres would,
// so a dropped filter (like the revoked_at check) lets the wrong row through and a test fails.
const { keys, dbCalls } = vi.hoisted(() => ({
  keys: [] as { name: string; key_hash: string; revoked_at: string | null }[],
  dbCalls: { count: 0 },
}));

vi.mock("@/lib/db", () => ({
  db: () => {
    dbCalls.count++;
    return {
      from: (table: string) => {
        let found = table === "api_keys" ? [...keys] : [];
        const q = {
          select: () => q,
          eq: (col: "key_hash" | "name", value: string) => ((found = found.filter((k) => k[col] === value)), q),
          is: (col: "revoked_at", value: null) => ((found = found.filter((k) => k[col] === value)), q),
          maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
        };
        return q;
      },
    };
  },
}));

const withKey = (key: string) => new Request("http://test/api/leads", { headers: { "x-api-key": key } });

describe("hashApiKey", () => {
  it("is SHA-256 hex of the raw key", () => {
    // known test vector for SHA-256("abc")
    expect(hashApiKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("authenticate", () => {
  beforeEach(() => {
    dbCalls.count = 0;
    keys.length = 0;
    keys.push(
      { name: "website-form", key_hash: hashApiKey("lk_valid_key"), revoked_at: null },
      { name: "old-form", key_hash: hashApiKey("lk_revoked_key"), revoked_at: "2026-11-30T12:00:00Z" },
    );
  });

  it("returns the key's name for an active key", async () => {
    await expect(authenticate(withKey("lk_valid_key"))).resolves.toBe("website-form");
    await expect(authenticate(withKey("  lk_valid_key  "))).resolves.toBe("website-form"); // surrounding spaces are trimmed
  });

  it("returns null for a key that isn't on file", async () => {
    await expect(authenticate(withKey("lk_wrong_key"))).resolves.toBeNull();
  });

  it("returns null for a revoked key", async () => {
    await expect(authenticate(withKey("lk_revoked_key"))).resolves.toBeNull();
  });

  it("never matches on the raw key, only its hash", async () => {
    keys.push({ name: "stored-raw", key_hash: "lk_raw_in_table", revoked_at: null });
    await expect(authenticate(withKey("lk_raw_in_table"))).resolves.toBeNull();
  });

  it.each([
    ["no header", {}],
    ["empty header", { "x-api-key": "   " }],
    ["absurdly long header", { "x-api-key": "lk_" + "a".repeat(500) }],
  ])("returns null for %s without asking the database", async (_label, headers) => {
    const req = new Request("http://test/api/leads", { headers });
    await expect(authenticate(req)).resolves.toBeNull();
    expect(dbCalls.count).toBe(0);
  });
});

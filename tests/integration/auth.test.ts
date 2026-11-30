import { createClient } from "@supabase/supabase-js";
import { describe, expect, inject, it } from "vitest";
import { authenticate } from "@/lib/auth";
import { serviceClient, testPhone } from "./helpers";

const keys = inject("testKeys");
const req = (key?: string) =>
  new Request("http://test/api/leads", { headers: key ? { "x-api-key": key } : {} });

describe("authenticate (real database)", () => {
  it("returns the key's name for an active key", async () => {
    await expect(authenticate(req(keys.active))).resolves.toBe(keys.activeName);
  });

  it("ignores surrounding whitespace in the header", async () => {
    await expect(authenticate(req(`  ${keys.active} `))).resolves.toBe(keys.activeName);
  });

  it("returns null for a revoked key", async () => {
    await expect(authenticate(req(keys.revoked))).resolves.toBeNull();
  });

  it("returns null for an unknown key", async () => {
    await expect(authenticate(req("lk_this_key_does_not_exist"))).resolves.toBeNull();
  });
});

describe("database lockdown", () => {
  // No skipping: without the publishable key these tests would prove nothing, so the run fails instead.
  const anon = () => {
    const publishable = process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!publishable) throw new Error("SUPABASE_PUBLISHABLE_KEY is missing from .env.local; the lockdown tests need it.");
    return createClient(process.env.SUPABASE_URL!, publishable, { auth: { persistSession: false } });
  };

  it("the publishable key cannot read any table", async () => {
    for (const table of ["leads", "lead_events", "api_keys"]) {
      const { data, error } = await anon().from(table).select("*").limit(1);
      expect(error?.code, `${table} should refuse with permission denied`).toBe("42501");
      expect(data).toBeNull();
    }
  });

  it("the publishable key cannot call create_lead", async () => {
    const phone = testPhone(99);
    const { error } = await anon().rpc("create_lead", {
      p_name: "Should Not Exist", p_phone: phone.stored, p_email: null, p_source: "website",
      p_budget: null, p_looking_for: null, p_notes: null, p_api_key_name: "anon",
    });
    expect(error?.code).toBe("42501");

    const { data } = await serviceClient().from("leads").select("id").eq("phone", phone.stored);
    expect(data).toEqual([]);
  });

  it("the publishable key cannot call update_lead or write to a table", async () => {
    // a no-op body even if the lockdown were missing: the id doesn't exist and nothing changes
    const rpc = await anon().rpc("update_lead", {
      p_id: "00000000-0000-4000-8000-000000000000", p_expected_status: "new",
      p_new_status: null, p_note: null, p_api_key_name: "anon",
    });
    expect(rpc.error?.code).toBe("42501");

    const phone = testPhone(98);
    const insert = await anon().from("leads").insert({ name: "Should Not Exist", phone: phone.stored, source: "website" });
    expect(insert.error?.code).toBe("42501");
  });
});

describe("keep-alive cron (real database)", () => {
  it("200 with the real CRON_SECRET", async () => {
    const { GET } = await import("@/app/api/cron/keepalive/route");
    const res = await GET(
      new Request("http://test/api/cron/keepalive", {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      }),
    );
    expect(res.status).toBe(200);
  });
});

describe("timeline is insert-only for the server", () => {
  it("the secret key can't update or delete events", async () => {
    const sb = serviceClient();
    // id 0 never exists: if the protection were missing, this test must not destroy a real event
    const upd = await sb.from("lead_events").update({ note: "edited" }).eq("id", 0);
    expect(upd.error?.code).toBe("42501");
    const del = await sb.from("lead_events").delete().eq("id", 0);
    expect(del.error?.code).toBe("42501");
  });
});

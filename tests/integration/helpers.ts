import { createClient } from "@supabase/supabase-js";

// Test data rules (the integration tests share the reviewers' database):
// - every test phone is +1 867 555-01xx (555-0100..0199 is reserved for fictional use)
// - every test key is named test-run-*
// Rows matching either are deleted before and after each run.
export const TEST_PHONE_PREFIX = "+186755501";
export const TEST_KEY_PREFIX = "test-run-";

// n = 0..99 -> "(867) 555-01nn", a messy input format on purpose
export function testPhone(n: number): { input: string; stored: string } {
  const last = String(n).padStart(2, "0");
  return { input: `(867) 555-01${last}`, stored: `${TEST_PHONE_PREFIX}${last}` };
}

export function serviceClient(env: Record<string, string | undefined> = process.env) {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Integration tests need SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function cleanupTestData(env?: Record<string, string | undefined>) {
  const sb = serviceClient(env);
  const leads = await sb.from("leads").delete().like("phone", `${TEST_PHONE_PREFIX}%`);
  if (leads.error) throw leads.error;
  const keys = await sb.from("api_keys").delete().like("name", `${TEST_KEY_PREFIX}%`);
  if (keys.error) throw keys.error;
}

type Handler = (req: Request, ctx: { params: Promise<any> }) => Promise<Response>;

// Calls a route handler the way Next.js does, and returns status, headers and parsed JSON.
export async function call(
  handler: Handler,
  opts: { method?: string; key?: string; body?: unknown; rawBody?: string; query?: string; params?: object } = {},
) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.key) headers["x-api-key"] = opts.key;
  const body = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  const req = new Request(`http://test/api/leads${opts.query ?? ""}`, { method: opts.method ?? "GET", headers, body });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : undefined };
}

export async function eventsFor(leadId: string) {
  const { data, error } = await serviceClient()
    .from("lead_events")
    .select("type, note, from_status, to_status, data, api_key_name")
    .eq("lead_id", leadId)
    .order("id");
  if (error) throw error;
  return data;
}

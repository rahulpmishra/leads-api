import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | undefined;

// Server-only client with the secret key. Created on first use so importing this file never needs the env vars.
export function db(): SupabaseClient {
  if (!client) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY must be set");
    client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      // a stalled call becomes our JSON 500 after 10 s, instead of hanging until Vercel's own timeout page
      db: { timeout: 10_000 },
    });
  }
  return client;
}

import { createHash } from "node:crypto";
import { db } from "@/lib/db";

const MAX_KEY_LENGTH = 200;

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

// Returns the key's name (e.g. "website-form") for an active key, otherwise null.
// The name goes on the timeline as who made each change.
export async function authenticate(req: Request): Promise<string | null> {
  const rawKey = req.headers.get("x-api-key")?.trim();
  if (!rawKey || rawKey.length > MAX_KEY_LENGTH) return null;

  const { data, error } = await db()
    .from("api_keys")
    .select("name")
    .eq("key_hash", hashApiKey(rawKey))
    .is("revoked_at", null)
    .maybeSingle();

  if (error) throw error;
  return data ? (data.name as string) : null;
}

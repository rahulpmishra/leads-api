import { createHash, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { ApiError, errorResponse, logError } from "@/lib/http";

const sha = (s: string) => createHash("sha256").update(s).digest();

// Called once a day by Vercel Cron (vercel.json) so the free Supabase project isn't paused for
// inactivity. Vercel sends "Authorization: Bearer <CRON_SECRET>"; this route doesn't use API keys.
export async function GET(req: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";

  // hashing both sides gives equal-length buffers for a constant-time compare
  if (!secret || !timingSafeEqual(sha(auth), sha(`Bearer ${secret}`))) {
    return errorResponse(new ApiError(401, "unauthorized", "Missing or invalid cron secret."), requestId);
  }

  const { error } = await db().from("leads").select("id").limit(1);
  if (error) {
    logError(requestId, "keepalive", error);
    return errorResponse(new ApiError(500, "internal_error", "Something went wrong on our side."), requestId);
  }
  return Response.json({ ok: true }, { headers: { "x-request-id": requestId, "cache-control": "no-store" } });
}

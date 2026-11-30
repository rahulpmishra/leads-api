import { randomBytes } from "node:crypto";
import type { TestProject } from "vitest/node";
import { loadEnv } from "vite";
import { hashApiKey } from "@/lib/auth";
import { cleanupTestData, serviceClient, TEST_KEY_PREFIX } from "./helpers";

declare module "vitest" {
  export interface ProvidedContext {
    testKeys: { active: string; activeName: string; revoked: string };
  }
}

// Runs once per `npm run test:integration`: clear leftovers, create two temporary keys, clear again at the end.
export default async function setup(project: TestProject) {
  const env = loadEnv("development", process.cwd(), "");
  const missing = ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_PUBLISHABLE_KEY"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Integration tests need ${missing.join(", ")} in .env.local (see .env.example).`);
  await cleanupTestData(env);

  const run = `${TEST_KEY_PREFIX}${Date.now()}`;
  const active = `lk_test_${randomBytes(16).toString("hex")}`;
  const revoked = `lk_test_${randomBytes(16).toString("hex")}`;

  const { error } = await serviceClient(env)
    .from("api_keys")
    .insert([
      { name: run, key_hash: hashApiKey(active) },
      { name: `${run}-revoked`, key_hash: hashApiKey(revoked), revoked_at: new Date().toISOString() },
    ]);
  if (error) throw error;

  project.provide("testKeys", { active, activeName: run, revoked });

  return async () => {
    await cleanupTestData(env);
  };
}

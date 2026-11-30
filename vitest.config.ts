import path from "node:path";
import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";

const alias = { "@": path.resolve(import.meta.dirname) };

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          // reads .env.local (Supabase URL + secret key); the tests talk to the real project
          env: loadEnv("development", process.cwd(), ""),
          globalSetup: ["tests/integration/global-setup.ts"],
          // files share one database, so they run one at a time
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});

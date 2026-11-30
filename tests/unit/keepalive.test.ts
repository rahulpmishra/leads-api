import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const limit = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/db", () => ({ db: () => ({ from: () => ({ select: () => ({ limit }) }) }) }));

const { GET } = await import("@/app/api/cron/keepalive/route");
const req = (auth?: string) =>
  new Request("http://test/api/cron/keepalive", { headers: auth ? { authorization: auth } : {} });

describe("GET /api/cron/keepalive", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "a-test-secret-of-32-characters!!");
    limit.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("runs one tiny query when Vercel Cron sends the right secret", async () => {
    const res = await GET(req("Bearer a-test-secret-of-32-characters!!"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(limit).toHaveBeenCalledOnce();
  });

  it.each([undefined, "Bearer wrong", "a-test-secret-of-32-characters!!", "Bearer "])(
    "401 and no query for authorization %j",
    async (auth) => {
      const res = await GET(req(auth));
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("unauthorized");
      expect(limit).not.toHaveBeenCalled();
    },
  );

  it("refuses everything if CRON_SECRET isn't configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(req("Bearer "))).status).toBe(401);
  });
});

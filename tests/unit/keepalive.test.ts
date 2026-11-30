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

  // With no secret set, the expected header would be the text "Bearer undefined" (or "Bearer "). Neither may work.
  it.each([
    [undefined, "Bearer undefined"],
    ["", "Bearer"],
  ])("refuses everything if CRON_SECRET is %j", async (secret, auth) => {
    vi.stubEnv("CRON_SECRET", secret);
    expect((await GET(req(auth))).status).toBe(401);
    expect(limit).not.toHaveBeenCalled();
  });

  it("500 in the shared error shape if the database call fails", async () => {
    limit.mockResolvedValueOnce({ error: { message: "connection reset" } } as never);
    const res = await GET(req("Bearer a-test-secret-of-32-characters!!"));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("internal_error");
  });
});

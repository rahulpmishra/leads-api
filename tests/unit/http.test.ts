import { describe, expect, it, vi } from "vitest";
import { ApiError, errorResponse, route } from "@/lib/http";

// route() looks up the key in the database; unit tests swap that for a stub
vi.mock("@/lib/auth", () => ({
  authenticate: vi.fn(async (req: Request) => (req.headers.get("x-api-key") ? "unit-test-key" : null)),
}));

const ctx = { params: Promise.resolve({}) };
const withKey = () => new Request("http://test/api/leads", { headers: { "x-api-key": "lk_anything" } });

describe("route()", () => {
  it("rejects a request with no key before running the handler", async () => {
    const handler = vi.fn();
    const res = await route(handler)(new Request("http://test/api/leads"), ctx);

    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error.code).toBe("unauthorized");
    expect(body.error.request_id).toBe(res.headers.get("x-request-id"));
  });

  it("passes the key name and params to the handler and adds x-request-id", async () => {
    const res = await route<{ id: string }>(async (_req, { params, keyName }) =>
      Response.json({ data: { id: params.id, keyName } }),
    )(withKey(), { params: Promise.resolve({ id: "abc" }) });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(await res.json()).toEqual({ data: { id: "abc", keyName: "unit-test-key" } });
  });

  it("turns an ApiError into the shared error shape", async () => {
    const res = await route(async () => {
      throw new ApiError(422, "validation_failed", "Some fields are invalid.", [
        { field: "phone", message: "Must be a valid Canadian phone number." },
      ]);
    })(withKey(), ctx);

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: "validation_failed",
        message: "Some fields are invalid.",
        details: [{ field: "phone", message: "Must be a valid Canadian phone number." }],
        request_id: res.headers.get("x-request-id"),
      },
    });
  });

  it("carries extra fields such as allowed_next on a 409", async () => {
    const res = await route(async () => {
      throw new ApiError(409, "invalid_transition", "Not allowed.", undefined, {
        current_status: "closed_won",
        allowed_next: [],
      });
    })(withKey(), ctx);

    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error.current_status).toBe("closed_won");
    expect(body.error.allowed_next).toEqual([]);
    expect(body.error).not.toHaveProperty("details");
  });

  it("hides internals on an unexpected error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await route(async () => {
      throw new Error("connection string postgres://secret@host");
    })(withKey(), ctx);

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("secret");
    expect(JSON.parse(text).error.code).toBe("internal_error");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  // A failed check constraint puts the whole row (name, phone, email) in `details`: keep it out of the logs.
  it("logs a database error's code and message, not its details", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await route(async () => {
      throw { code: "23514", message: "new row violates check constraint", details: "Failing row contains (Priya, +14165550199)" };
    })(withKey(), ctx);

    const logged = JSON.stringify(spy.mock.calls);
    expect(logged).toContain("23514");
    expect(logged).toContain("violates check constraint");
    expect(logged).not.toContain("+14165550199");
    spy.mockRestore();
  });
});

describe("caching", () => {
  // answers hold phone numbers, so no browser or proxy may keep a copy
  it("success and error responses say Cache-Control: no-store", async () => {
    const ok = await route(async () => Response.json({ data: 1 }))(withKey(), ctx);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const unauthorised = await route(async () => Response.json({ data: 1 }))(new Request("http://test/api/leads"), ctx);
    expect(unauthorised.headers.get("cache-control")).toBe("no-store");
  });
});

describe("errorResponse", () => {
  it("a 405 built without allowed_methods still answers, just without an Allow header", async () => {
    const res = errorResponse(new ApiError(405, "method_not_allowed", "Not here."), "rid");
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBeNull();
    expect((await res.json()).error.request_id).toBe("rid");
  });
});

import { describe, expect, it, vi } from "vitest";

// Simulates the race deterministically: our read sees "new", but by the time update_lead runs
// another agent has moved the lead to "contacted".
const rpc = vi.fn(async () => ({
  data: { result: "status_conflict", lead: { status: "contacted" } },
  error: null,
}));
vi.mock("@/lib/db", () => ({
  db: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { status: "new" }, error: null }) }) }),
    }),
    rpc,
  }),
}));
vi.mock("@/lib/auth", () => ({ authenticate: async () => "unit-test-key" }));

const { PATCH } = await import("@/app/api/leads/[id]/route");

describe("PATCH when the status changes mid-request", () => {
  it("409 status_conflict with the status the lead has now and its allowed next steps", async () => {
    const id = "6f1c2b9e-3d4a-4b8e-9a51-2c7d8e9f0a1b";
    const res = await PATCH(
      new Request(`http://test/api/leads/${id}`, {
        method: "PATCH",
        headers: { "x-api-key": "k" },
        body: JSON.stringify({ status: "closed_lost", note: "not saved" }),
      }),
      { params: Promise.resolve({ id }) },
    );

    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error).toMatchObject({
      code: "status_conflict",
      current_status: "contacted",
      allowed_next: ["qualified", "closed_lost"],
    });
    expect(rpc).toHaveBeenCalledWith("update_lead", expect.objectContaining({ p_expected_status: "new" }));
  });
});

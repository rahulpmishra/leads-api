import { describe, expect, it } from "vitest";
import { GET } from "@/app/route";

describe("GET /", () => {
  it("returns a public JSON index of the endpoints", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/); // "every response" includes this one

    const body = await res.json();
    expect(body.name).toBe("leads-api");
    expect(body.auth).toContain("x-api-key");
    expect(body.endpoints).toEqual([
      "POST /api/leads",
      "GET /api/leads?status=&source=&limit=&cursor=",
      "GET /api/leads/:id",
      "PATCH /api/leads/:id",
    ]);
    expect(body.mcp).toBe("POST /api/mcp (Streamable HTTP, same x-api-key header)");
  });
});

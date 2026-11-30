import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, inject, it } from "vitest";
import { GET as getLead } from "@/app/api/leads/[id]/route";
import * as mcpRoute from "@/app/api/mcp/route";
import { call, testPhone } from "./helpers";

const { active: key, activeName, revoked } = inject("testKeys");
const clients: Client[] = [];

// A real MCP client whose fetch calls the route handler directly, the way Next.js would.
async function connect(apiKey?: string) {
  const fetchToRoute = async (url: string | URL, init?: RequestInit) => {
    const req = new Request(url, init);
    const handler = { GET: mcpRoute.GET, POST: mcpRoute.POST, DELETE: mcpRoute.DELETE }[req.method]!;
    return handler(req, { params: Promise.resolve({}) });
  };
  const transport = new StreamableHTTPClientTransport(new URL("http://test/api/mcp"), {
    fetch: fetchToRoute,
    requestInit: { headers: apiKey ? { "x-api-key": apiKey } : {} },
  });
  const client = new Client({ name: "leads-api-tests", version: "1.0.0" });
  await client.connect(transport);
  clients.push(client);
  return client;
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

const text = (r: { content?: unknown }) => (r.content as { type: string; text: string }[])[0].text;
// tools answer with a one-line summary, then the JSON
const json = (r: { content?: unknown }) => JSON.parse(text(r).slice(text(r).indexOf("\n") + 1));

describe("MCP endpoint: auth", () => {
  it("refuses a client with no key", async () => {
    await expect(connect()).rejects.toThrow();
  });

  it("refuses a revoked key", async () => {
    await expect(connect(revoked)).rejects.toThrow();
  });

  it("returns the REST 401 shape to a plain request without a key", async () => {
    const res = await call(mcpRoute.POST, { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("unauthorized");
  });
});

describe("MCP endpoint: tools", () => {
  it("offers exactly three tools", async () => {
    const client = await connect(key);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["create_lead", "find_leads", "update_lead"]);
    const find = tools.find((t) => t.name === "find_leads")!;
    expect(find.annotations?.readOnlyHint).toBe(true);
    // a repeat call adds a timeline event and the note again, so create_lead is not idempotent
    const create = tools.find((t) => t.name === "create_lead")!;
    expect(create.annotations?.idempotentHint).not.toBe(true);
  });

  it("every tool property has a single JSON Schema type, for strict clients", async () => {
    const client = await connect(key);
    const { tools } = await client.listTools();
    for (const tool of tools) {
      for (const [prop, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        expect(Array.isArray((schema as { type?: unknown }).type), `${tool.name}.${prop}`).toBe(false);
      }
    }
  });

  it("create_lead files a lead through the same code as REST, and recognises a returning caller", async () => {
    const client = await connect(key);
    const phone = testPhone(41);
    const first = await client.callTool({
      name: "create_lead",
      arguments: { name: "Daniel Okafor", phone: phone.input, source: "phone", budget: "1.1M", looking_for: "Semi in Mississauga" },
    });
    expect(first.isError).toBeFalsy();
    expect(text(first).split("\n")[0]).toMatch(/^Created/);
    const lead = json(first).data;
    expect(lead).toMatchObject({ phone: phone.stored, budget: 1100000, status: "new", source: "phone" });

    const again = await client.callTool({
      name: "create_lead",
      arguments: { name: "Daniel", phone: "+1 867 555 0141", source: "phone", notes: "Called again from the same number" },
    });
    expect(text(again).split("\n")[0]).toMatch(/already on file/i);
    expect(json(again)).toMatchObject({ duplicate: true, data: { id: lead.id } });

    // visible through REST, and the timeline names the key the MCP client used
    const rest = await call(getLead, { key, params: { id: lead.id } });
    expect(rest.json.data.timeline.map((e: { type: string }) => e.type)).toEqual(["created", "repeat_submission", "note"]);
    expect(rest.json.data.timeline.every((e: { by: string }) => e.by === activeName)).toBe(true);
  });

  it("create_lead reports bad input as a tool error with the same field details", async () => {
    const client = await connect(key);
    const res = await client.callTool({
      name: "create_lead",
      arguments: { name: "US Caller", phone: "212-555-0199", source: "phone" },
    });
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res)).error).toMatchObject({
      code: "validation_failed",
      details: [{ field: "phone", message: expect.stringMatching(/Canadian/) }],
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  // Arguments that break the tool's own schema are refused by the MCP library first, in its wording.
  it("a missing required argument is a tool error from the MCP library, naming the field", async () => {
    const client = await connect(key);
    const res = await client.callTool({ name: "create_lead", arguments: { phone: "416-555-0199", source: "phone" } });
    expect(res.isError).toBe(true);
    expect(text(res)).toBe(
      "Input validation error: Invalid arguments for tool create_lead: name: Invalid input: expected string, received undefined",
    );
  });

  it("update_lead moves the status and adds a note; a bad move is a tool error with allowed_next", async () => {
    const client = await connect(key);
    const created = await client.callTool({
      name: "create_lead",
      arguments: { name: "Sofia Rossi", phone: testPhone(42).input, source: "referral" },
    });
    const id = json(created).data.id;

    const moved = await client.callTool({
      name: "update_lead",
      arguments: { id, status: "contacted", note: "Booked a viewing for Saturday" },
    });
    expect(moved.isError).toBeFalsy();
    expect(json(moved).data.status).toBe("contacted");

    const bad = await client.callTool({ name: "update_lead", arguments: { id, status: "closed_won" } });
    expect(bad.isError).toBe(true);
    expect(JSON.parse(text(bad)).error).toMatchObject({
      code: "invalid_transition",
      current_status: "contacted",
      allowed_next: ["qualified", "closed_lost"],
    });
  });

  it("find_leads filters and pages like GET /api/leads", async () => {
    const client = await connect(key);
    const created = await client.callTool({
      name: "create_lead",
      arguments: { name: "Find Me", phone: testPhone(43).input, source: "instagram" },
    });
    const id = json(created).data.id;

    const res = await client.callTool({ name: "find_leads", arguments: { source: "instagram", limit: 100 } });
    expect(res.isError).toBeFalsy();
    const page = json(res);
    expect(page.data.every((l: { source: string }) => l.source === "instagram")).toBe(true);
    expect(page.data.map((l: { id: string }) => l.id)).toContain(id);
    expect(page).toHaveProperty("next_cursor");

    const bad = await client.callTool({ name: "find_leads", arguments: { limit: 500 } });
    expect(bad.isError).toBe(true);
  });
});

// The REST twins are strict about unknown fields; the tools must be too, or a typo is silently dropped.
describe("MCP endpoint: misspelt arguments", () => {
  it("update_lead names a misspelt field and changes nothing, like PATCH", async () => {
    const client = await connect(key);
    const created = await client.callTool({
      name: "create_lead",
      arguments: { name: "Typo Check", phone: testPhone(44).input, source: "website" },
    });
    const id = json(created).data.id;

    const res = await client.callTool({ name: "update_lead", arguments: { id, status: "contacted", notes: "typo of note" } });
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res)).error).toMatchObject({ code: "validation_failed", details: [{ field: "notes" }] });

    const rest = await call(getLead, { key, params: { id } });
    expect(rest.json.data.status).toBe("new");
    expect(rest.json.data.timeline.map((e: { type: string }) => e.type)).toEqual(["created"]);
  });

  it("find_leads names a misspelt filter instead of returning every lead, like GET", async () => {
    const client = await connect(key);
    const res = await client.callTool({ name: "find_leads", arguments: { staus: "new" } });
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res)).error).toMatchObject({ code: "invalid_query", details: [{ field: "staus" }] });
  });
});

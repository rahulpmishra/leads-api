// MCP endpoint: the same lead operations as the REST API, as tools an AI agent can call
// (for example a voice agent filing a lead during a call). Same x-api-key check, same
// lib/validation.ts checks and lib/leads.ts functions. Each tool also has its own input schema,
// which the MCP library checks first (see the spec's MCP section).
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { ApiError, logError, route } from "@/lib/http";
import { createLead, listLeads, updateLead } from "@/lib/leads";
import { SOURCES, STATUSES } from "@/lib/statuses";
import { createLeadSchema, parseInput, parseListQuery, updateLeadSchema } from "@/lib/validation";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (summary: string, data: unknown): ToolResult => ({
  content: [{ type: "text", text: `${summary}\n${JSON.stringify(data, null, 2)}` }],
});

// Errors come back as tool errors in the REST error shape, so the agent can read the field details.
async function run(requestId: string, fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    const e =
      err instanceof ApiError ? err : new ApiError(500, "internal_error", "Something went wrong on our side.");
    if (!(err instanceof ApiError)) logError(requestId, "mcp tool", err);
    const error = {
      code: e.code,
      message: e.message,
      ...(e.details?.length ? { details: e.details } : {}),
      ...e.extra,
      request_id: requestId,
    };
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ error }) }] };
  }
}

function tools(keyName: string, requestId: string) {
  return createMcpHandler(
    (server) => {
      server.registerTool(
        "create_lead",
        {
          title: "Create a lead",
          description:
            "File a new real estate lead. If the phone number is already on file, nothing new is created: " +
            "the existing lead comes back with duplicate: true, which tells you the person has been in touch before.",
          inputSchema: z.object({
            name: z.string().describe("Full name"),
            phone: z.string().describe("Canadian phone number in any format, e.g. 416-555-0199"),
            source: z.enum(SOURCES).describe("Where the lead came from"),
            email: z.string().optional(),
            // text, not number|string: a union becomes type: ["number","string"], which strict clients reject
            budget: z.string().optional().describe('CAD amount as text, e.g. "750000", "$750k" or "1.2M"'),
            looking_for: z.string().optional().describe('e.g. "3-bed detached in Brampton"'),
            notes: z.string().optional().describe("First note for the agent"),
          }),
          // not idempotent: a repeat adds a repeat_submission event and the note again
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        async (args) =>
          run(requestId, async () => {
            const { lead, duplicate } = await createLead(parseInput(createLeadSchema, args), keyName);
            return ok(
              duplicate
                ? `This phone number is already on file: returning the existing lead (${lead.status}).`
                : "Created a new lead.",
              { data: lead, duplicate },
            );
          }),
      );

      server.registerTool(
        "find_leads",
        {
          title: "Find leads",
          description: "List leads newest first, optionally filtered by status and/or source. Pass next_cursor back to get the next page.",
          // loose, not z.object: unknown keys must reach parseListQuery, which rejects them like GET does
          inputSchema: z.looseObject({
            status: z.enum(STATUSES).optional(),
            source: z.enum(SOURCES).optional(),
            limit: z.number().int().optional().describe("1 to 100, default 20"),
            cursor: z.string().optional().describe("next_cursor from the previous page"),
          }),
          annotations: { readOnlyHint: true },
        },
        async (args) =>
          run(requestId, async () => {
            // same parser as GET /api/leads, so limits and messages match
            const params = new URLSearchParams(
              Object.entries(args).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])),
            );
            const page = await listLeads(parseListQuery(params));
            return ok(`Found ${page.data.length} lead(s)${page.next_cursor ? "; more pages available" : ""}.`, page);
          }),
      );

      server.registerTool(
        "update_lead",
        {
          title: "Update a lead",
          description:
            "Change a lead's status and/or add a note. Allowed moves: new -> contacted/closed_lost, " +
            "contacted -> qualified/closed_lost, qualified -> closed_won/closed_lost, " +
            "closed_lost -> contacted and closed_won -> contacted (the person came back).",
          // loose for the same reason: a misspelt "notes" must reach updateLeadSchema and be named there
          inputSchema: z.looseObject({
            id: z.string().describe("Lead id (UUID)"),
            status: z.enum(STATUSES).optional(),
            note: z.string().optional(),
          }),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        async ({ id, ...body }) =>
          run(requestId, async () => {
            const lead = await updateLead(id, parseInput(updateLeadSchema, body), keyName);
            return ok(`Lead is now ${lead.status}.`, { data: lead });
          }),
      );
    },
    { serverInfo: { name: "leads-api", version: "1.0.0" } },
  );
}

// The key check runs first (route()), then the tools are built for this caller so the timeline
// records which key made each change. Building per request is cheap: the handler is stateless.
const mcp = route(async (req, { keyName, requestId }) => tools(keyName, requestId)(req));

export { mcp as GET, mcp as POST, mcp as DELETE };

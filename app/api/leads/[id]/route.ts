import { methodNotAllowed, notFound, route } from "@/lib/http";
import { getLead, updateLead } from "@/lib/leads";
import { parseInput, readJsonObject, updateLeadSchema } from "@/lib/validation";

// GET /api/leads/:id: the lead and its timeline.
export const GET = route<{ id: string }>(async (_req, { params }) => {
  const lead = await getLead(params.id);
  if (!lead) throw notFound();
  return Response.json({ data: lead });
});

// PATCH /api/leads/:id: change status and/or add a note. All-or-nothing.
export const PATCH = route<{ id: string }>(async (req, { params, keyName }) => {
  const input = parseInput(updateLeadSchema, await readJsonObject(req));
  return Response.json({ data: await updateLead(params.id, input, keyName) });
});

export const POST = methodNotAllowed(["GET", "PATCH"]);
export const PUT = POST;
export const DELETE = POST;

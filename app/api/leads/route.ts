import { methodNotAllowed, route } from "@/lib/http";
import { createLead } from "@/lib/leads";
import { createLeadSchema, parseInput, readJsonObject } from "@/lib/validation";

// POST /api/leads: 201 for a new lead, 200 with duplicate: true when the phone is already on file.
export const POST = route(async (req, { keyName }) => {
  const input = parseInput(createLeadSchema, await readJsonObject(req));
  const { lead, duplicate } = await createLead(input, keyName);
  return Response.json(
    { data: lead, duplicate },
    { status: duplicate ? 200 : 201, headers: duplicate ? {} : { location: `/api/leads/${lead.id}` } },
  );
});

export const PUT = methodNotAllowed(["GET", "POST"]);
export const PATCH = PUT;
export const DELETE = PUT;

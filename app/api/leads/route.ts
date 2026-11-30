import { methodNotAllowed, route } from "@/lib/http";
import { createLead, listLeads } from "@/lib/leads";
import { createLeadSchema, parseInput, parseListQuery, readJsonObject } from "@/lib/validation";

// GET /api/leads?status=&source=&limit=&cursor=: newest first, cursor paging.
export const GET = route(async (req) => {
  const query = parseListQuery(new URL(req.url).searchParams);
  return Response.json(await listLeads(query));
});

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

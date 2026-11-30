import { methodNotAllowed, notFound, route } from "@/lib/http";
import { getLead } from "@/lib/leads";

// GET /api/leads/:id: the lead and its timeline.
export const GET = route<{ id: string }>(async (_req, { params }) => {
  const lead = await getLead(params.id);
  if (!lead) throw notFound();
  return Response.json({ data: lead });
});

export const POST = methodNotAllowed(["GET", "PATCH"]);
export const PUT = POST;
export const DELETE = POST;

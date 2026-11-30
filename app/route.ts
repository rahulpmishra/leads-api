// Public index so a reviewer opening the base URL sees what's here instead of a 404. Holds no lead data.
export function GET() {
  return Response.json({
    name: "leads-api",
    description: "One place for a real estate team's leads.",
    auth: "Send your key in the x-api-key header on every /api/leads request.",
    endpoints: [
      "POST /api/leads",
      "GET /api/leads?status=&source=&limit=&cursor=",
      "GET /api/leads/:id",
      "PATCH /api/leads/:id",
    ],
    mcp: "POST /api/mcp (Streamable HTTP, same x-api-key header)",
    docs: "https://github.com/rahulpmishra/leads-api",
  }, { headers: { "x-request-id": crypto.randomUUID() } });
}

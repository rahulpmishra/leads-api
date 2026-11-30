import { notFound, route } from "@/lib/http";

// Any /api path that isn't a real route: JSON 404 in the shared shape (after the key check, like every route).
const unknownPath = route(async () => {
  throw notFound("Endpoint");
});

export { unknownPath as GET, unknownPath as POST, unknownPath as PUT, unknownPath as PATCH, unknownPath as DELETE };

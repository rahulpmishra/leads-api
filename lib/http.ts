import { authenticate } from "@/lib/auth";

export type FieldError = { field: string; message: string };

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: FieldError[],
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export function errorResponse(err: ApiError, requestId: string): Response {
  const body = {
    error: {
      code: err.code,
      message: err.message,
      ...(err.details?.length ? { details: err.details } : {}),
      ...err.extra,
      request_id: requestId,
    },
  };
  const headers: Record<string, string> = { "x-request-id": requestId, "cache-control": "no-store" };
  const allowed = err.extra?.allowed_methods;
  if (err.status === 405 && Array.isArray(allowed)) headers.allow = allowed.join(", ");
  return Response.json(body, { status: err.status, headers });
}

// Logs what went wrong without the database's `details`, which can quote the whole row (name, phone, email).
export function logError(requestId: string, where: string, err: unknown) {
  const e = (err ?? {}) as { code?: unknown; message?: unknown; stack?: unknown };
  console.error(`[${requestId}] ${where}`, e.code ?? "", e.message ?? String(err), err instanceof Error ? e.stack : "");
}

type Handler<P> = (
  req: Request,
  ctx: { params: P; keyName: string; requestId: string },
) => Promise<Response>;

export const notFound = (what = "Lead") => new ApiError(404, "not_found", `${what} not found.`);

// Same 401 for missing, unknown and revoked keys, so a caller can't tell which keys exist.
const unauthorized = () =>
  new ApiError(401, "unauthorized", "Missing or invalid API key. Send it in the x-api-key header.");

// Every API route goes through here: request id, API key check first, then one place that maps errors to JSON.
export function route<P = unknown>(handler: Handler<P>) {
  return async (req: Request, ctx: { params: Promise<P> }): Promise<Response> => {
    const requestId = crypto.randomUUID();
    try {
      const keyName = await authenticate(req);
      if (!keyName) throw unauthorized();
      const res = await handler(req, { params: await ctx.params, keyName, requestId });
      res.headers.set("x-request-id", requestId);
      // answers hold phone numbers: without this the host adds "public, max-age=0"
      if (!res.headers.has("cache-control")) res.headers.set("cache-control", "no-store");
      return res;
    } catch (err) {
      if (err instanceof ApiError) return errorResponse(err, requestId);
      logError(requestId, req.method, err);
      return errorResponse(new ApiError(500, "internal_error", "Something went wrong on our side."), requestId);
    }
  };
}

// For methods a path doesn't support: the shared error shape instead of Next's empty 405.
export function methodNotAllowed(allowed: string[]) {
  return route(async () => {
    throw new ApiError(405, "method_not_allowed", `Use ${allowed.join(" or ")} on this path.`, undefined, {
      allowed_methods: allowed,
    });
  });
}

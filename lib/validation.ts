import { parsePhoneNumberFromString } from "libphonenumber-js";
import { z } from "zod";
import { ApiError, type FieldError } from "@/lib/http";
import { SOURCES, STATUSES } from "@/lib/statuses";

export const MAX_BUDGET = 1_000_000_000;

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

// ---------------------------------------------------------------- phone

// Toll-free area codes are shared by Canada and the US, but the library labels them US.
const TOLL_FREE = ["800", "833", "844", "855", "866", "877", "888"];

export function normalisePhone(input: string): { ok: true; phone: string } | { ok: false; message: string } {
  const parsed = parsePhoneNumberFromString(input.trim(), "CA");
  if (!parsed || !parsed.isValid()) {
    return { ok: false, message: "Must be a valid Canadian phone number, e.g. 416-555-0199." };
  }
  const tollFree = parsed.countryCallingCode === "1" && TOLL_FREE.includes(parsed.nationalNumber.slice(0, 3));
  if (parsed.country !== "CA" && !tollFree) {
    return { ok: false, message: `Must be a Canadian phone number (this one looks like ${parsed.country ?? "another country"}).` };
  }
  return { ok: true, phone: parsed.number }; // E.164, e.g. +14165550199; any extension is dropped
}

// ---------------------------------------------------------------- budget

const BUDGET_HELP =
  'Must be one amount in CAD, e.g. 750000, "$750,000", "750k" or "1.2M". Ranges and words are not accepted.';

// Forgiving on format ($, commas, spaces, k/M, "CAD"), strict on meaning: one positive amount, whole dollars.
export function parseBudget(input: unknown): Result<number | undefined> {
  if (input === undefined || input === null) return { ok: true, value: undefined };

  let amount: number;
  if (typeof input === "number") {
    amount = input;
  } else if (typeof input === "string") {
    if (input.trim() === "") return { ok: true, value: undefined };
    // length first: the cleaning regexes below are slow on a long run of spaces
    if (input.trim().length > 40) return { ok: false, message: BUDGET_HELP };
    const cleaned = input
      .trim()
      .replace(/^cad\s*/i, "")
      .replace(/\s*cad$/i, "")
      .replace(/^\$/, "")
      .replace(/\s/g, "");
    // A comma only counts as a thousands separator: "750,000" yes; "750000,50" or "1,2M" is a 422.
    const match = /^(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?([km])?$/i.exec(cleaned);
    if (!match) return { ok: false, message: BUDGET_HELP };
    const suffix = match[3]?.toLowerCase();
    const multiplier = suffix === "k" ? 1_000 : suffix === "m" ? 1_000_000 : 1;
    amount = Number(match[1].replace(/,/g, "") + (match[2] ?? "")) * multiplier;
  } else {
    return { ok: false, message: BUDGET_HELP };
  }

  if (!Number.isFinite(amount)) return { ok: false, message: BUDGET_HELP };
  const dollars = Math.round(amount);
  if (dollars < 1) return { ok: false, message: "Must be more than 0." };
  if (dollars > MAX_BUDGET) return { ok: false, message: `Must be at most ${MAX_BUDGET.toLocaleString("en-US")}.` };
  return { ok: true, value: dollars };
}

// ---------------------------------------------------------------- request bodies

// Control characters other than tab and newlines. Postgres text can't store \u0000 at all,
// and the rest are never meant to be in a name or a note.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// isWellFormed() is false for half an emoji (text cut mid-character), which Postgres also refuses.
const noControlChars = (s: string) => !CONTROL_CHARS.test(s) && s.isWellFormed();
const CONTROL_MESSAGE = "Must not contain control characters or broken emoji.";

// Forms send "" or null for fields the person left empty: treat both as "not sent".
const blankToUndefined = (v: unknown) =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;

const optionalText = (max: number) =>
  z.preprocess(
    blankToUndefined,
    z
      .string({ error: "Must be text." })
      .trim()
      .max(max, `Must be at most ${max} characters.`)
      .refine(noControlChars, CONTROL_MESSAGE)
      .optional(),
  );

export const createLeadSchema = z.object({
  name: z
    .string({ error: (iss) => (iss.input === undefined ? "Required." : "Must be text.") })
    .trim()
    .transform((s) => s.replace(/\s+/g, " "))
    .pipe(
      z
        .string()
        .min(1, "Required.")
        .max(200, "Must be at most 200 characters.")
        .refine(noControlChars, CONTROL_MESSAGE),
    ),

  phone: z
    .preprocess(
      (v) => (typeof v === "number" ? String(v) : v),
      z.string({ error: (iss) => (iss.input === undefined ? "Required." : "Must be text.") }),
    )
    .transform((v, ctx) => {
      const r = normalisePhone(v);
      if (!r.ok) {
        ctx.addIssue({ code: "custom", message: r.message });
        return z.NEVER;
      }
      return r.phone;
    }),

  email: z.preprocess(
    blankToUndefined,
    z
      .string({ error: "Must be text." })
      .trim()
      .toLowerCase()
      .pipe(z.email("Must be a valid email address.").max(254, "Must be at most 254 characters."))
      .optional(),
  ),

  source: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.enum(SOURCES, {
      error: (iss) => (iss.input === undefined ? "Required." : `Must be one of: ${SOURCES.join(", ")}.`),
    }),
  ),

  budget: z.unknown().transform((v, ctx) => {
    const r = parseBudget(v);
    if (!r.ok) {
      ctx.addIssue({ code: "custom", message: r.message });
      return z.NEVER;
    }
    return r.value;
  }).optional(),

  looking_for: optionalText(1000),
  notes: optionalText(5000),
}); // unknown keys (utm_source, status, id...) are dropped, not rejected

export type CreateLeadInput = z.infer<typeof createLeadSchema>;

// PATCH is strict: a typo like "notes" or "stauts" is reported, not silently dropped.
export const updateLeadSchema = z
  .strictObject({
    status: z.preprocess(
      (v) => {
        const sent = blankToUndefined(v);
        return typeof sent === "string" ? sent.trim().toLowerCase() : sent;
      },
      z.enum(STATUSES, { error: `Must be one of: ${STATUSES.join(", ")}.` }).optional(),
    ),
    note: optionalText(5000),
  })
  .refine((b) => b.status !== undefined || b.note !== undefined, {
    message: "Send status, note, or both.",
  });

export type UpdateLeadInput = z.infer<typeof updateLeadSchema>;

// ---------------------------------------------------------------- list query

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

// The cursor is the internal seq of the last lead on the page, as base64url JSON: {"s":42} -> eyJzIjo0Mn0
export function encodeCursor(seq: number): string {
  return Buffer.from(JSON.stringify({ s: seq })).toString("base64url");
}

export function decodeCursor(cursor: string): number | null {
  try {
    const { s } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return Number.isSafeInteger(s) && s > 0 ? s : null;
  } catch {
    return null;
  }
}

const listQuerySchema = z.strictObject({
  status: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.enum(STATUSES, { error: `Must be one of: ${STATUSES.join(", ")}.` }).optional(),
  ),
  source: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.enum(SOURCES, { error: `Must be one of: ${SOURCES.join(", ")}.` }).optional(),
  ),
  limit: z
    .string()
    .regex(/^\d{1,3}$/, `Must be a whole number from 1 to ${MAX_PAGE_SIZE}.`) // 3 digits: a huge number never reaches zod's own message
    .transform(Number)
    .pipe(
      z
        .number()
        .min(1, `Must be a whole number from 1 to ${MAX_PAGE_SIZE}.`)
        .max(MAX_PAGE_SIZE, `Must be a whole number from 1 to ${MAX_PAGE_SIZE}.`),
    )
    .default(DEFAULT_PAGE_SIZE),
  cursor: z
    .string()
    .transform((c, ctx) => {
      const seq = decodeCursor(c);
      if (seq === null) {
        ctx.addIssue({ code: "custom", message: "Not a cursor from this API. Use next_cursor from the previous page." });
        return z.NEVER;
      }
      return seq;
    })
    .optional(),
});

export type ListQuery = z.infer<typeof listQuerySchema>;

// Bad query parameters are a 400 (the request itself is malformed), unlike body fields (422).
export function parseListQuery(params: URLSearchParams): ListQuery {
  // an empty value (?status=) means "not sent", like an empty optional field in a body
  // values are trimmed; an unknown name is kept even when empty, so ?staus= is still reported
  const known = Object.keys(listQuerySchema.shape);
  const sent = [...params]
    .map(([k, v]) => [k, v.trim()] as const)
    .filter(([k, v]) => v !== "" || !known.includes(k));
  // ?status=new&status=contacted is refused like a typo, rather than quietly keeping the last one
  const names = sent.map(([k]) => k);
  const repeated = [...new Set(names.filter((k, i) => names.indexOf(k) !== i))];
  if (repeated.length > 0) {
    const details = repeated.map((field) => ({ field, message: "Sent more than once. Send each parameter once." }));
    throw new ApiError(400, "invalid_query", "Some query parameters are invalid.", details);
  }
  const r = listQuerySchema.safeParse(Object.fromEntries(sent));
  if (!r.success) {
    const details = r.error.issues.flatMap((i) =>
      i.code === "unrecognized_keys"
        ? i.keys.map((k) => ({ field: k, message: "Unknown query parameter. Use status, source, limit or cursor." }))
        : [{ field: i.path.join("."), message: i.message }],
    );
    throw new ApiError(400, "invalid_query", "Some query parameters are invalid.", details);
  }
  return r.data;
}

// ---------------------------------------------------------------- helpers for routes

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Ids that can't be UUIDs are simply "not found": checking first avoids a Postgres cast error (a 500).
export function isUuid(s: string): boolean {
  return UUID.test(s);
}

function toFieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.flatMap((i) =>
    i.code === "unrecognized_keys"
      ? i.keys.map((k) => ({ field: k, message: "Unknown field. This endpoint accepts status, note." }))
      : [{ field: i.path.join(".") || "body", message: i.message }],
  );
}

// Parses a request body against a schema, or throws a 422 listing every field problem.
export function parseInput<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new ApiError(422, "validation_failed", "Some fields are invalid.", toFieldErrors(r.error));
  return r.data;
}

export async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "Body must be valid JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError(400, "invalid_json", "Body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

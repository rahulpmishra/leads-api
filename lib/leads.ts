// The lead operations. REST routes and the MCP tools both call these, so there is one code path.
import { db } from "@/lib/db";
import { ApiError, notFound } from "@/lib/http";
import { allowedNext, canTransition, type Source, type Status } from "@/lib/statuses";
import {
  encodeCursor,
  isUuid,
  type CreateLeadInput,
  type ListQuery,
  type UpdateLeadInput,
} from "@/lib/validation";

export type Lead = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  source: Source;
  budget: number | null;
  looking_for: string | null;
  status: Status;
  created_at: string;
  updated_at: string;
};

type LeadRow = Lead & { seq: number };

export type TimelineEvent = {
  id: number;
  type: "created" | "note" | "status_change" | "repeat_submission";
  by: string; // name of the API key that made the change
  at: string;
  note: string | null;
  from_status: Status | null;
  to_status: Status | null;
  data: Record<string, unknown> | null;
};

type EventRow = Omit<TimelineEvent, "by" | "at"> & { api_key_name: string; created_at: string };

const iso = (t: string) => new Date(t).toISOString();

// Drops the internal seq and returns timestamps as ISO-8601 UTC, whichever way Postgres formatted them.
export function toLead(row: LeadRow): Lead {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    source: row.source,
    budget: row.budget,
    looking_for: row.looking_for,
    status: row.status,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

// Creates a lead, or returns the existing one for a known phone (see create_lead in the migration).
export async function createLead(
  input: CreateLeadInput,
  keyName: string,
): Promise<{ lead: Lead; duplicate: boolean }> {
  const { data, error } = await db().rpc("create_lead", {
    p_name: input.name,
    p_phone: input.phone,
    p_email: input.email ?? null,
    p_source: input.source,
    p_budget: input.budget ?? null,
    p_looking_for: input.looking_for ?? null,
    p_notes: input.notes ?? null,
    p_api_key_name: keyName,
  });
  if (error) throw error;
  const result = data as { lead: LeadRow; duplicate: boolean };
  return { lead: toLead(result.lead), duplicate: result.duplicate };
}

function toEvent(row: EventRow): TimelineEvent {
  return {
    id: row.id,
    type: row.type,
    by: row.api_key_name,
    at: iso(row.created_at),
    note: row.note,
    from_status: row.from_status,
    to_status: row.to_status,
    data: row.data,
  };
}

// One lead plus its timeline (oldest event first), or null if there's no such lead.
export async function getLead(id: string): Promise<(Lead & { timeline: TimelineEvent[] }) | null> {
  if (!isUuid(id)) return null;
  const { data, error } = await db()
    .from("leads")
    .select("*, lead_events(*)")
    .eq("id", id)
    .order("id", { referencedTable: "lead_events", ascending: true })
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { lead_events, ...row } = data as LeadRow & { lead_events: EventRow[] };
  return { ...toLead(row), timeline: lead_events.map(toEvent) };
}

// Changes status and/or adds a note. The transition rules are checked here (lib/statuses.ts);
// update_lead then applies the change only if the status is still the one we read, so two
// agents updating at once can't both win.
export async function updateLead(
  id: string,
  input: UpdateLeadInput,
  keyName: string,
): Promise<Lead & { timeline: TimelineEvent[] }> {
  if (!isUuid(id)) throw notFound();
  const { data: current, error } = await db().from("leads").select("status").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!current) throw notFound();

  const from = current.status as Status;
  if (input.status && input.status !== from && !canTransition(from, input.status)) {
    throw new ApiError(
      409,
      "invalid_transition",
      `Can't move a lead from ${from} to ${input.status}.`,
      undefined,
      { current_status: from, allowed_next: allowedNext(from) },
    );
  }

  const { data: result, error: rpcError } = await db().rpc("update_lead", {
    p_id: id,
    p_expected_status: from,
    p_new_status: input.status ?? null,
    p_note: input.note ?? null,
    p_api_key_name: keyName,
  });
  if (rpcError) throw rpcError;

  const r = result as { result: "ok" | "not_found" | "status_conflict"; lead?: LeadRow };
  if (r.result === "not_found") throw notFound();
  if (r.result === "status_conflict") {
    const now = r.lead!.status;
    throw new ApiError(
      409,
      "status_conflict",
      `The lead's status changed to ${now} while this request was being handled. Reload it and try again.`,
      undefined,
      { current_status: now, allowed_next: allowedNext(now) },
    );
  }

  const lead = await getLead(id);
  if (!lead) throw notFound();
  return lead;
}

// Newest first, keyset paging on seq: "the next `limit` leads with seq below the cursor".
// One extra row is fetched to know whether another page exists.
export async function listLeads(q: ListQuery): Promise<{ data: Lead[]; next_cursor: string | null }> {
  let query = db().from("leads").select("*").order("seq", { ascending: false }).limit(q.limit + 1);
  if (q.status) query = query.eq("status", q.status);
  if (q.source) query = query.eq("source", q.source);
  if (q.cursor) query = query.lt("seq", q.cursor);

  const { data, error } = await query;
  if (error) throw error;
  const rows = data as LeadRow[];
  const page = rows.slice(0, q.limit);
  const hasMore = rows.length > q.limit;
  return { data: page.map(toLead), next_cursor: hasMore ? encodeCursor(page[page.length - 1].seq) : null };
}

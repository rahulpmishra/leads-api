// The lead operations. REST routes and the MCP tools both call these, so there is one code path.
import { db } from "@/lib/db";
import type { Source, Status } from "@/lib/statuses";
import { isUuid, type CreateLeadInput } from "@/lib/validation";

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

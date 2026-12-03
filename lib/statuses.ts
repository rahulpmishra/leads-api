// Lead sources and statuses. The database has matching check constraints
// (supabase/migrations), so adding a value here needs a migration too.

export const SOURCES = ["website", "instagram", "facebook", "phone", "referral"] as const;
export type Source = (typeof SOURCES)[number];

export const STATUSES = ["new", "contacted", "qualified", "closed_won", "closed_lost"] as const;
export type Status = (typeof STATUSES)[number];

// Allowed status changes. Forward one step at a time; any open lead can be lost;
// a closed lead, won or lost, is reopened as contacted when the person comes back. Setting the current status again is a no-op
// handled by the API, so it is not listed here.
export const TRANSITIONS: Record<Status, readonly Status[]> = {
  new: ["contacted", "closed_lost"],
  contacted: ["qualified", "closed_lost"],
  qualified: ["closed_won", "closed_lost"],
  closed_lost: ["contacted"],
  closed_won: ["contacted"],
};

export function allowedNext(from: Status): Status[] {
  return [...TRANSITIONS[from]];
}

export function canTransition(from: Status, to: Status): boolean {
  return TRANSITIONS[from].includes(to);
}

// Lead sources and statuses. The database has matching check constraints
// (supabase/migrations), so adding a value here needs a migration too.

export const SOURCES = ["website", "instagram", "facebook", "phone", "referral"] as const;
export type Source = (typeof SOURCES)[number];

export const STATUSES = ["new", "contacted", "qualified", "closed_won", "closed_lost"] as const;
export type Status = (typeof STATUSES)[number];

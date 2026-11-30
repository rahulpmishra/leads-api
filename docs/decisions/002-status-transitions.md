# 002: Status changes follow one transition table

**Context.** The brief lists five statuses and asks which changes make sense.

**Decision.** `lib/statuses.ts` holds the statuses and allowed moves: new → contacted / closed_lost, contacted → qualified / closed_lost, qualified → closed_won / closed_lost, closed_lost → contacted, closed_won is final. A change outside the table returns `409` with the allowed next statuses. Setting the current status again is a `200` no-op.

**Why.** Forward-only steps keep reports honest. Reopening a lost lead matches what happens when a person comes back. One file means adding a status or a move is a one-place edit. The no-op keeps integration retries from looking like failures.

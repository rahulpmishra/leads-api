# 001: Duplicates are matched on the normalised phone number

**Context.** Leads arrive from five sources, and the same person often fills in more than one form. The client's stated problem is leads followed up twice.

**Decision.** A phone number that is already on file means the same person. The API returns the existing lead with `200` and `duplicate: true` instead of creating a second one. Empty fields (`email`, `budget`, `looking_for`) are filled from the new submission. Existing values are never overwritten. A `repeat_submission` event records the full submission on the timeline. A unique index on `phone` enforces the rule, inside one SQL function.

**Why.** Phone is required and stable once normalised. Email is optional and often shared. Returning `200` instead of an error keeps website forms and ad tools from treating a normal repeat as a failure. A check-then-insert in application code lets two simultaneous requests both pass the check. The unique index makes that impossible.

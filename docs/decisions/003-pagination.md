# 003: Cursor pagination on an internal sequence number

**Context.** The list endpoint has to stay usable at thousands of leads, while new leads keep arriving.

**Decision.** Newest first, keyset paging on an internal identity column `seq`. The client gets an opaque `next_cursor` and sends it back. Default page size 20, max 100, no total count. Indexes on `(status, seq desc)` and `(source, seq desc)`.

**Why.** Offset paging gets slower as the offset grows, and it skips or repeats rows when new leads are inserted mid-scroll. A sequence number avoids timestamp ties and gives a cursor that is one integer. A total count costs a scan on every request, and paging doesn't need it.

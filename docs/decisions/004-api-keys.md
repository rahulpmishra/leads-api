# 004: One hashed API key per integration

**Context.** Every request needs an API key in a header. Several integrations (website form, ad tools, agents' app) will call the API.

**Decision.** `x-api-key` header. Keys are `lk_` plus 32 random characters, stored only as a SHA-256 hash in `api_keys`, with a name and an optional `revoked_at`. Missing, unknown and revoked keys all get the same `401`. The timeline records which key made each change.

**Why.** A leaked key can be revoked without breaking the others. A database leak reveals no usable key. SHA-256 is enough for long random keys; slow hashes like bcrypt exist for short human-chosen passwords. One 401 message gives an attacker nothing to probe. The key is in a header, not the URL, so it doesn't end up in logs or browser history.

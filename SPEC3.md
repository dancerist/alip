# Alip owner accounts: spec for the third build

Read SPEC.md and SPEC2.md first; everything there still holds unless this file changes it. shared.js does not change.
Decision by the owner: the payer signs in with email and password. Friends never need an account. The owner link
(`#k=`) keeps working exactly as now and is the fallback for anyone without an account.

## Why
Owner rights live in a key in the browser's localStorage. Clearing the browser or changing phone loses them.
An account ties trips to a person so they can sign in anywhere and get their trips and owner rights back.

## Server (zero dependencies still; node:crypto only)
Tables (create if missing; migrate the existing `trips` table with ALTER TABLE ADD COLUMN when the column is absent):
- `users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL, created_at TEXT NOT NULL)`; email stored trimmed and lowercased.
- `sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`.
- `trips.owner_user_id TEXT` (nullable).

Passwords: `crypto.scrypt` (async, never the Sync form on the request path) with N=65536, r=8, p=2, keylen 64, a 16-byte
random salt, `maxmem` set high enough; stored as `scrypt$65536$8$2$<saltB64>$<hashB64>` so parameters can change later.
Verify with `crypto.timingSafeEqual`. When the email is unknown, still run one scrypt against a fixed dummy record so
timing does not reveal which emails exist. At most 2 password hashes in flight at once (queue the rest) so a burst
cannot exhaust memory. Rules: email 3 to 254 chars and matches a simple `x@y.z` shape; password 8 to 200 chars.

Sessions: 32 random bytes, base64url, sent as cookie `alip_s`; only its sha256 is stored. Cookie attributes:
`HttpOnly; SameSite=Lax; Path=/; Max-Age=15552000` plus `Secure` when the request arrived over https
(`x-forwarded-proto: https` when TRUST_PROXY=1, or a TLS socket). Expired sessions are rejected and deleted lazily.

Endpoints (JSON; errors `{error}` as always):
| Method | Path | Body | Result |
|---|---|---|---|
| POST | /api/auth/signup | `{email, password}` | 201 `{user:{email}}` + cookie. 409 "That email already has an account. Sign in instead." 400 for bad input with a plain reason. |
| POST | /api/auth/login | `{email, password}` | 200 `{user:{email}}` + cookie. 401 "That email and password do not match." for every failure. |
| POST | /api/auth/logout | | 204, session deleted, cookie cleared (Max-Age=0). Works signed out too. |
| POST | /api/auth/password | `{current, password}` | 204. Needs a session and the right current password (401 otherwise). Deletes every other session of that user. |
| GET | /api/me | | 200 `{user:{email}|null, trips:[{id, name, updatedAt}]}`; trips owned by the account, newest first; empty when signed out. `cache-control: no-store`. |
| POST | /api/trips/:id/claim | | Needs a session AND a valid `x-alip-key` for that trip. Sets `owner_user_id` to the user. 200 `{ok:true}`. Already theirs: 200. Owned by another account: 409 "This trip already belongs to another account." No session: 401. Bad key: 403. |

Changes to existing endpoints:
- A request is the owner of a trip when it carries the right `x-alip-key` OR its session user equals `trips.owner_user_id`.
  This one rule feeds `isOwner` for GET (the `owner` flag), ops, and DELETE.
- GET /api/trips/:id adds `account`: `"mine"` when the trip belongs to the signed-in user, `"other"` when it belongs to
  a different account, `"none"` when it has no account. Never reveal the owner's email or id.
- POST /api/trips while signed in sets `owner_user_id`. The key is still returned.
- Responses that depend on the cookie carry `cache-control: no-store`.

Abuse and CSRF:
- Rate limits (in memory, same mechanism as now): login 10 per 15 minutes per IP and 10 per 15 minutes per email;
  signup 5 per hour per IP; password change 5 per hour per user. 429 "Too many tries. Wait a few minutes and try again."
- Every non-GET `/api/` request: if an `Origin` header is present and its host differs from the request `Host`, reject
  with 403 "That request came from another site." (Requests without Origin, such as curl and the tests, pass.)
- POST bodies must parse as JSON objects as now. Never log emails, passwords, tokens or keys. Never return the hash.
- SSE and friend access are unchanged: reading a trip by id needs no session.

Tests (node:test), at least: signup, duplicate signup, login good and bad (same message for unknown email and wrong
password), cookie attributes with and without https, logout, session expiry, /api/me, trip created while signed in is
owned without a key, claim with key, claim without key or without session, claim of a trip owned by someone else,
owner-by-session can run owner ops and delete while a different signed-in user cannot, friend still can do friend ops
with no cookie, password change invalidates other sessions, rate limits for login, the Origin check, the hash format
and that the stored hash never appears in any response, migration of a database file created by the previous version
(create the old `trips` table by hand, then start the server on it).

## Client
- Use the server's `owner` flag as the only test for showing the owner view (a saved key alone is not enough; a
  session alone is enough). Keep sending `x-alip-key` when a key is saved. fetch is same-origin so the cookie rides along.
- App start: GET /api/me once (and again after sign in, sign up, sign out). Keep `account = {email}|null` and the
  account's trips in memory.
- Home `/`: signed out shows the start form as now plus a card "Keep your trips safe" with one line of why and two
  buttons: "Create an account" and "Sign in". Signed in shows a small account row (email, "Sign out") and "Your trips"
  built from the account's trips merged with this browser's saved trips (no duplicates; account trips first).
- Sign-in / create-account screen at `#account`: one form, a switch between the two modes, `<label>`ed inputs with
  `type="email" autocomplete="email"` and `type="password"` with `autocomplete="current-password"` or `"new-password"`,
  a "Show password" toggle, the server's error under the form, the button disabled while the request runs.
  Passwords are never stored in localStorage, never put in the address, never kept in `data-keep` snapshots after submit.
- After signing in or creating an account: for every saved trip that has a key, POST its `/claim` (sequentially,
  ignoring 409 and 404), then refresh /api/me, then a toast "Saved N trips to your account." when N > 0.
- On a trip page: owner by key, signed in, `account: "none"` → claim it silently. Owner by key, signed out → in trip
  settings, a card "Sign in so you never lose this trip" leading to `#account` and returning to the trip afterwards.
  `account: "mine"` → trip settings shows "Saved to <email>".
- Trip settings also gets "Change password" (current, new) for signed-in owners, and "Sign out".
- Friend view is untouched and never shows account prompts.
- Same design system as SPEC2.md (tokens, type, buttons, cards). Plain English, sentence case.

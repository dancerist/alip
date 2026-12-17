# Alip: hosted version spec

Alip tracks what friends owe one person (the payer) across a trip. The payer creates a trip, adds meals and a
menu, and shares one link. Friends open it, tap their name and tally what they had. No sign-up, no accounts.

`prototype.html` is the working single-user prototype. Its look, wording and screens are approved: keep them.
`shared.js` is final and is the contract between server and client. Do not change it; report a problem instead.

## Layout
```
shared.js            money maths + applyOp reducer (Node and browser)   DONE, do not edit
server.js            zero-dependency Node 22 server (node:http, node:sqlite)   worker A
test/*.test.js       node:test suites                                            worker A
Dockerfile, .dockerignore, package.json, README.md                               worker A
public/index.html    shell, loads /shared.js, /app.css, /app.js                  worker B
public/app.css       styles lifted from prototype.html                           worker B
public/app.js        client                                                      worker B
```

## Roles
- Trip id: 16 chars `[a-z0-9]`, unguessable (crypto). Knowing it = friend access.
- Owner key: 24 chars `[a-z0-9]`, returned once at creation. Sent as header `x-alip-key`. Stored hashed (sha256).
- Friend may only send ops in `Alip.FRIEND_OPS` (qty, none, among). Everything else needs the owner key.
  `applyOp(state, op, isOwner)` enforces this; the server is the authority.

## HTTP API (JSON, same origin)
| Method | Path | Body | Result |
|---|---|---|---|
| POST | /api/trips | `{name, me, friends:[names]}` | 201 `{id, key, version, state}`. Server mints ids for people (8 chars) via `Alip.newTrip`. |
| GET | /api/trips/:id | | 200 `{version, state, owner}`; `owner` true when `x-alip-key` matches. 404 unknown. |
| POST | /api/trips/:id/ops | `{ops:[op,...]}` (1 to 20) | 200 `{version, state}`. All-or-nothing. 403 `{error}` for forbidden, 400 `{error}` for invalid, 404 unknown. |
| DELETE | /api/trips/:id | | 204, owner only (403 otherwise). |
| GET | /api/trips/:id/events | | SSE. Sends `data: {"version":n,"state":{...}}` at once and after every change; `event: gone` if deleted; `: ping` every 25 s. |
| GET | /healthz | | 200 `ok` |

Errors are always `{error: "plain sentence"}`. The owner key never appears in `state` or any response except creation.
Static: `/` and `/t/:id` serve `public/index.html`; `/shared.js`, `/app.js`, `/app.css` are served with
`cache-control: no-cache`. Unknown paths 404. No directory traversal.

## Server rules
- Storage: SQLite file at `$DATA_DIR/alip.db` (default `./data`), table `trips(id PRIMARY KEY, key_hash, state TEXT, version INTEGER, updated_at)`.
  WAL mode. Apply ops to a `structuredClone` of the state; save only if every op succeeds.
- Limits: JSON body max 400 KB; per-IP rate limit (in memory): 20 trip creations per hour, 600 op requests per 5 minutes
  (use `x-forwarded-for` first hop when `TRUST_PROXY=1`); max 50 SSE connections per trip.
- Headers: `x-content-type-options: nosniff`, `referrer-policy: no-referrer` (the trip id is in the URL),
  CSP `default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'`.
- Compare the key hash with `crypto.timingSafeEqual`. Never log keys or full trip ids.
- `PORT` env (default 3000). Graceful shutdown on SIGTERM. Export `createServer({dataDir})` for tests; listen only when run directly.

## Client
One page, vanilla JS, no build step, no inline script or inline style attributes (CSP). Route on the path:
- `/` home: the "Start a list" form (prototype `viewSetup`), plus "Your trips" from localStorage
  (`alip-trips` = `[{id, name, key?}]`; `key` present for trips this browser owns).
- `/t/:id` trip. If the URL has `#k=<key>`, save the key for that trip and remove it from the URL with `history.replaceState`.

State sync: `server` state from GET, then SSE. Local changes go through `dispatch(op)`: push to a pending queue,
view state = pending ops applied over a clone of `server` with `Alip.applyOp`, render, POST one request at a time
(batch queued ops, max 20). On success set `server` from the response and drop those ops. On 400/403 drop them,
show the server's `error` as a toast. On network failure keep them, show "Not saved yet. Retrying." and retry with backoff.
An SSE state with a version lower than the one already held is ignored.

Owner view (has key): the prototype's three sections (Who owes, Meals, Trip) driven by ops instead of `put`.
- Add to the Trip section: "Copy the link for your friends" (`origin + /t/:id`), "Copy your owner link" (with `#k=`,
  explained as "Open this on your other devices. Anyone with it can change everything."), GCash QR upload
  (file input, downscale on a canvas to max 640 px, JPEG quality 0.8, must fit `Alip.LIMITS.qr`), and delete trip.
- Meal list chip keeps showing how many people have not filled in (`Alip.entered`).
- Shared items have no quantity: price split between whoever had some (shared.js already works this way).

Friend view (no key):
- First visit: "Who are you?" with one button per person. Saved in localStorage per trip; a "Not you?" control changes it.
- Sections: "My tab" (default; the sentence "You owe <payer> ₱X.", breakdown per meal, payments recorded by the payer,
  then the payer's GCash name, number and QR image if set, with a Copy number button) and "Meals".
- Opening a meal shows only that friend's tally steppers, shared-item toggles and "I had nothing"; no menu editing,
  no bill check, no other people's steppers. Even-split meals show their share read-only.
- Friends never see payment recording, people editing or delete controls.

Keep from the prototype: focus-safe rendering (no rebuild under a focused field or a pressed pointer), `data-keep`
inputs, the copy fallback textarea, tally marks, both colour themes, 44 px touch targets, plain-English copy
(no em-dash asides, no all-caps labels, sentence case). Escape everything with `esc`; a QR image is only ever used as
an `<img src>` after the same data-URL check shared.js applies.

## Handover expected from each worker
Files changed, how you verified (commands and their real output), assumptions made, anything unfinished.

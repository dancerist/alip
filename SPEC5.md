# Alip push notifications (fifth build)

Read SPEC.md to SPEC4.md first; everything there still holds. `shared.js` and `notify.js` are final for this build
(do not edit; report problems). `notify.js` decides who is told what; the server only delivers.

## Dependency
`web-push` 4.0.0, pinned exactly in package.json `dependencies`, with a committed package-lock.json. This is the first
runtime dependency: the Dockerfile must copy package.json and package-lock.json and run `npm ci --omit=dev` before
copying the rest (keep the non-root user and everything else). `node_modules` stays out of git and out of the build context.

## Server
Storage (create if missing):
- `meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`: holds the VAPID key pair, generated once with
  `webpush.generateVAPIDKeys()` on first start and reused for ever (it lives in the same SQLite file under /data).
  The private key is never logged or returned.
- `push_subs(endpoint TEXT NOT NULL, trip_id TEXT NOT NULL, role TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY (endpoint, trip_id))` where role is `owner` or a person id.

Endpoints:
| Method | Path | Body | Result |
|---|---|---|---|
| GET | /api/push/key | | 200 `{key}`: the VAPID public key (base64url). |
| POST | /api/trips/:id/push | `{subscription:{endpoint, keys:{p256dh, auth}}, pid?}` | 200 `{ok:true, role}`. With `pid`: must be a person on the trip; role = that id (no owner rights needed, same trust as tapping a name). Without `pid`: the request must be the owner (key or session), role = `owner`; otherwise 403. Upserts on (endpoint, trip). |
| DELETE | /api/trips/:id/push | `{endpoint}` | 204 whether or not it existed. |
| POST | /api/trips/:id/remind | `{pid?}` | Owner only. Sends `notify.reminders(state, pid)`. 200 `{sent:[pids that had at least one device], missing:[pids who owe but have no device]}`. |

Validation and safety (this endpoint makes the server call a URL supplied by a browser, so be strict):
- `endpoint` must be an `https:` URL, at most 1000 chars, default port, no credentials, and its hostname must end with one of:
  `.googleapis.com`, `.push.apple.com`, `.mozilla.com`, `.mozilla.net`, `.windows.com`, `.microsoft.com` (exact suffix match on
  a dot boundary). Anything else: 400 "That device cannot get notifications from Alip." Never follow redirects.
- `p256dh` and `auth` are base64url strings of sane length (p256dh 80 to 100 chars, auth 16 to 32 chars).
- At most 300 subscriptions per trip and 20 per (trip, role); beyond that the oldest for that role is replaced.
- Rate limits: subscribe 30 per hour per IP; remind 6 per hour per trip. 429 with the usual message.
- Deleting a trip deletes its subscriptions. Removing a person (personDel op) deletes that role's subscriptions.

Delivery:
- VAPID subject: the `PUBLIC_URL` env var when set (for example `https://alip.nico.ph`), else `https://` + the Host of
  the request that created the subscription, stored nowhere else. The notification's click target is
  `<that origin>/t/<tripId>`.
- Payload (JSON, under 2 KB): `{title, body, tag, url}`. Options: TTL 86400, urgency `normal`.
- Sending never delays or fails the request that caused it: respond first, send after, catch everything.
  A 404 or 410 from the push service deletes that subscription. Other failures are dropped silently (log only the status code).
- At most 5 sends in flight; per subscription at most 40 notifications per hour (extra ones are dropped).
- When to send, after an ops request succeeds (apply `notify.immediate(prev, next, op, isOwner)` per op, with the state
  before and after that op):
  - immediately: whatever `immediate` returns.
  - debounced "expense ready": when the owner sends mealAdd, mealSet, itemAdd, itemSet or itemDel for an expense, (re)start
    a 90-second timer for that (trip, expense); when it fires, send `notify.expenseReady(currentState, mealId)` once.
    It fires at most once per expense per hour unless the expense was created in that request (a new expense always gets one).
  - debounced "tally done": when a non-owner request sends qty, none or among for (expense, pid), (re)start a 45-second
    timer for that (trip, expense, pid); when it fires, send `notify.tallyDone(currentState, mealId, pid)`.
  - Never notify the role that performed the action: owner ops never notify `owner`; a friend op for `pid` never notifies that `pid`.
  - Timers are in memory, cleared on server.stop(), and must not keep the process alive (`unref`). Make both delays
    options of createServer (for tests).
- A `createServer` option `pushSender` replaces the real web-push call in tests with a function
  `(subscription, payloadString, options) => Promise` so no test touches the network.

Tests (node:test, no network): key endpoint is stable across restarts on the same data dir; subscribe as friend and as
owner; non-owner without pid is 403; unknown pid 400; every bad endpoint shape and host is refused (http, IP literal,
localhost, credentials, other host, look-alike suffix such as `evilgoogleapis.com`); upsert; unsubscribe; a claim sends
exactly one push to the owner's devices and none to the claimer; confirm reaches the friend; the debounced ones fire once
after their delay with several ops in the window; 410 removes the subscription; remind returns sent and missing and is
owner only; personDel and trip delete remove subscriptions; nothing is sent to the actor's role; payload shape and size;
the private key never appears in any response.

## Client (public/app.js, app.css, sw.js)
- sw.js: `push` event shows the notification (`title`, `{body, tag, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
  data: {url}}`, renotify true when a tag is set); `notificationclick` closes it and focuses an open Alip window on that
  trip (navigate it to the url) or opens a new one. Bump VERSION. Keep everything else.
- A "Notifications" card for the owner in trip settings and for a friend at the bottom of My tab (above Appearance). States:
  - not supported in this browser, or on iPhone/iPad not running from the home screen: explain in one or two lines
    ("On iPhone, add Alip to your home screen first, then turn notifications on from there.") and, on iPhone, point to
    the existing home-screen card. No dead button.
  - not secure (page not https and not localhost): "Notifications need the secure address." (no button).
  - off: one button "Turn on notifications" with a line on what they get (owner: "When a friend says they have paid or
    fills in what they had." friend: "When <payer> adds an expense, confirms your payment or sends a reminder.").
    The tap asks permission (`Notification.requestPermission()` only from this tap), subscribes with the server key
    (`userVisibleOnly: true`), and POSTs the subscription (with `pid` for a friend).
  - on: "On for this phone" in the paid colour with a "Turn off" button (unsubscribes this trip on the server; the
    browser subscription is left alone if other trips use it).
  - blocked (permission denied): "Notifications are blocked for Alip in this phone's settings." with one line on where to change it.
- State kept per trip and role in localStorage (`alip-push-<tripId>` = role). On load, if it says on but permission is no
  longer granted or the browser has no subscription, show it as off. When a friend changes who they are ("Not you?"),
  move the subscription to the new person (POST again with the new pid).
- Remind buttons: "Remind <name>" first calls POST /remind with that pid. If the person is in `sent`, the button shows a
  check and "Sent to their phone" (the in-button state pattern used for Copied) and nothing else happens. If they are in
  `missing`, fall back to the share or copy text as today. "Remind everyone": call /remind with no pid, then carry on to
  the share or copy text as today (it is still useful for the group chat), and when `sent` is not empty add a toast
  "Also sent to N phones." A 429 or a failure falls back to today's behaviour silently.
- Same design system, polish rules, CSP rules and esc() as before. Never ask for notification permission on page load.

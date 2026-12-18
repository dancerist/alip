# Alip

Track what friends owe you across a trip. You make the trip, add expenses (meals, fares, tickets, stays,
groceries), and share one link. Friends open it, tap their name and tally what they had. Friends never sign up;
the payer can make an account to keep their trips (see Accounts below).

It needs Node 22.13 or newer (for the built-in `node:sqlite`) and one npm package, `web-push` (pinned in
`package-lock.json`), for notifications.

## Run it on your computer

```sh
npm ci               # once, and again whenever package-lock.json changes
npm start            # or: node server.js
```

Open http://localhost:3000. Data is saved in `./data/alip.db`.
Node prints a one-line warning that SQLite is experimental. That is expected and harmless.

Settings (environment variables):

| Name | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port to listen on. |
| `DATA_DIR` | `./data` | Folder for the database file `alip.db`. |
| `TRUST_PROXY` | off | Set to `1` when running behind a proxy, so rate limits use the visitor's address from `x-forwarded-for`. |
| `PUBLIC_URL` | unset | The app's real address, for example `https://alip.example.com`. See "The app's address" below. |
| `ANTHROPIC_API_KEY` | unset | Turns on receipt scanning. See "Receipt scanning" below. |
| `ALIP_SCAN_MODEL` | `claude-sonnet-5-5` | The Claude model that reads receipts. |

## Files

| Path | What it is |
|---|---|
| `server.js` | The whole server. Serves every file under `public/` (the list is read once at start, so restart after adding files). |
| `shared.js` | Money maths and the rules for every change, run by both the server and the browser. |
| `notify.js` | Decides who gets which notification and what it says. The server only delivers. |
| `public/` | The app: `index.html`, `app.js`, `app.css`, `fonts/`, `icons/`, `manifest.webmanifest` and `sw.js`. |
| `tools/make-icons.js` | Draws the app icons. Not part of the running app. |

Files in `public/fonts/` and `public/icons/` are cached by browsers for a year, so never change one in place:
give a changed file a new name and update the references.

### App icons

The icons in `public/icons/` are drawn from the real font with Playwright. To redraw them after changing the mark:

```sh
node tools/make-icons.js     # needs Playwright and Chromium installed; the app itself does not
```

### Offline and "add to home screen"

`public/sw.js` is a service worker that keeps the app shell (the page, `app.css`, `app.js`, `shared.js`, the fonts
and the main icon) so Alip opens without a connection. Trip data under `/api/` always goes to the network.

**When you change any shell file, bump `VERSION` in `public/sw.js`** (for example `alip-v1` to `alip-v2`).
Browsers then fetch the new files and delete the old cache. The shell is fetched network first, so a changed
`app.js` reaches people on their next visit anyway, but bumping the version keeps old copies from lingering.

Service workers and the browser's install prompt only work over HTTPS (or on `localhost`). On a plain `http://`
address the app still works, it just cannot be installed or opened offline.

## Run the tests

```sh
npm test             # or: node --test
```

## Deploy on Coolify

1. Push this folder to a Git repository Coolify can reach, then in Coolify add a new resource from it.
2. Build pack: **Dockerfile**.
3. Ports exposed: **3000**. Add your domain; Coolify's proxy handles HTTPS (needed for offline use and installing).
4. Persistent storage: add a volume mounted at **`/data`**. Without it every redeploy wipes all trips.
5. Environment variables: add **`TRUST_PROXY=1`**. Coolify's proxy sits in front of the app, so without this
   every visitor looks like the same address and they would share one rate limit. Add **`PUBLIC_URL`** too
   (see below).
6. Deploy. The container reports healthy once `/healthz` answers `ok`.

The app runs as a non-root user (uid 1000). If you mount a host folder instead of a Docker volume, make sure
uid 1000 can write to it.

Live updates use server-sent events, which work through Coolify's proxy as is.

The image installs the dependencies with `npm ci --omit=dev` from `package-lock.json`; `node_modules` is never
copied in from your machine.

### The app's address

Set `PUBLIC_URL` to the real address (scheme and host, for example `https://alip.example.com`) so shared links,
notifications and visitors on an old address all use it. When it is set, `/api/me` reports it to the app as
`site` so copied links use it, and a page (`/` or `/t/...`) opened on any other host name (an old sslip.io
address, say) is redirected there with its path kept; the browser carries the `#k=` or `#me=` part across by
itself, so saved owner links keep working. API calls, static files and `/healthz` are never redirected. A value
that is not a valid `http://` or `https://` address is ignored (and logged once at start).

## Backups

Everything lives in one SQLite file, `alip.db`, in the data folder (`/data` in the container). The database
runs in WAL mode, so recent changes may sit in `alip.db-wal` next to it until SQLite folds them in.

Safest way to take a copy while the app is running:

```sh
docker exec <container> node -e "new (require('node:sqlite').DatabaseSync)('/data/alip.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker cp <container>:/data/backup.db ./alip-backup-$(date +%F).db
```

Or stop the app and copy `alip.db` together with any `alip.db-wal` and `alip.db-shm` files.
To restore, stop the app, put the copy back as `/data/alip.db` (removing any old `-wal` and `-shm` files) and start it.

Each trip's owner key is stored only as a hash, so a backup does not reveal the owner links.

## Notifications

Owners and friends can turn on notifications per trip (a claim, a confirmed payment, a new expense on their tab,
a finished tally, a reminder). They are standard Web Push: the server encrypts each message and posts it to the
push service of the phone's browser (Google, Apple, Mozilla or Microsoft), which delivers it.

What is stored, in the same `alip.db`:

- `meta`: the VAPID key pair that identifies this server to the push services. It is **generated once, on the first
  start, and kept in the SQLite file**. The private half is never logged or sent anywhere. **If the database is
  lost or replaced by one without it, every phone's subscription stops working** and people have to turn
  notifications on again; restoring a backup brings the keys back with it.
- `push_subs`: one row per phone per trip: the push service address the browser gave, its two encryption keys,
  who it is for (`owner` or a person on the trip), when it was made, and the site address it was made on. No
  names, emails or tokens. A phone that the push service reports as gone (404 or 410) is deleted; removing a person
  or deleting a trip deletes theirs.

Things to know:

- **`PUBLIC_URL`** (an `https://` address) is used as the contact address in every push and as the page a tap
  opens. Without it, each phone uses the address it subscribed on.
- The server needs **outbound HTTPS** to the push services (`*.googleapis.com`, `*.push.apple.com`,
  `*.mozilla.com`, `*.mozilla.net`, `*.windows.com`, `*.microsoft.com`). It only ever posts to those hosts, never
  follows redirects, and never sends from inside a request: a failed push is dropped and never affects the app.
- Browsers only allow notifications on **HTTPS** (or `localhost`).
- **iPhone and iPad** only get them when Alip has been added to the home screen and opened from there
  (iOS 16.4 or newer). In Safari itself they are not available.
- Limits: at most 20 phones per person per trip, 300 per trip, 40 notifications per phone per hour, reminders
  6 per hour per trip.

## Receipt scanning

The owner can take a photo of a receipt and have its items read for them. They always see the items in a review
screen first; nothing is added to the trip until they tap "Add".

- **`ANTHROPIC_API_KEY`**: an Anthropic API key. Without it the feature is off and the button is not shown. The key
  is read once at start and is never logged, returned to the app or put in an error message.
- **`ALIP_SCAN_MODEL`** (optional, default `claude-sonnet-5-5`): which Claude model reads the receipts.
- **Photos are sent to Anthropic's API to be read.** Alip does not store them: the photo lives in memory for the
  length of that one request and is never written to disk or logged, and neither is what the model replied.
- **Each scan costs API usage** on that key (one image plus a short reply). Limits keep this bounded: 12 scans an
  hour per trip, 40 a day per visitor address, at most 2 scans running at once, photos up to about 1.1 MB.
- The server needs **outbound HTTPS to `api.anthropic.com`**. It only ever posts to
  `https://api.anthropic.com/v1/messages`, refuses redirects, and gives up after 40 seconds; then the owner is told
  to try again or type the items in.

## Accounts

The payer can make an account (email and password) so their trips and owner rights come back on any device.
Friends never need one, and the owner link (`#k=`) still works without an account.

What is stored, all in the same `alip.db`:

- `users`: the email (trimmed, lowercased) and the password as an scrypt hash with its own random salt
  (`scrypt$N$r$p$salt$hash`). The password itself is never stored or logged.
- `sessions`: one row per signed-in browser, holding only the sha256 of the session token, the user and an expiry
  (180 days). The token itself lives only in the browser's cookie.
- `trips.owner_user_id`: which account a trip belongs to (empty for trips nobody has saved to an account).
  Older databases get this column added automatically on start.

The cookie is `alip_s`, `HttpOnly; SameSite=Lax; Path=/`, and gets `Secure` when the request came over HTTPS.
**In production serve the app over HTTPS only and keep `TRUST_PROXY=1`** behind Coolify's proxy, so the server can see
the request was HTTPS and mark the cookie `Secure`. Over plain `http://` the cookie, and the password on sign in,
travel unencrypted. The proxy must pass the browser's `Host` header through unchanged (Coolify's does): changes
sent from a page whose address differs from `Host` are refused as coming from another site.

Backups need nothing new: accounts, sessions and notification keys are in `alip.db`, so the backup steps above cover them.
Restoring an old backup also restores the sessions from that time.

To remove an account by hand (for example when someone asks to be deleted), stop the app or use the
`docker exec ... node -e` form above, then run these with the email in question:

```sql
-- the trips stay (friends' links keep working); they are just no longer tied to an account
UPDATE trips SET owner_user_id = NULL WHERE owner_user_id = (SELECT id FROM users WHERE email = 'someone@example.com');
DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = 'someone@example.com');
DELETE FROM users WHERE email = 'someone@example.com';
```

To delete their trips as well, run `DELETE FROM trips WHERE owner_user_id = (SELECT id FROM users WHERE email = '...')`
before the last two lines instead of the `UPDATE`. To sign someone out everywhere, run only the `sessions` line.
With the Docker image (no sqlite3 binary inside), run each statement through Node, for example:

```sh
docker exec <container> node -e "new (require('node:sqlite').DatabaseSync)('/data/alip.db').prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)').run(process.argv[1])" someone@example.com
```

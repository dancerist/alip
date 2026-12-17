# Alip

Track what friends owe you across a trip. You make the trip, add expenses (meals, fares, tickets, stays,
groceries), and share one link. Friends open it, tap their name and tally what they had. No sign-up, no accounts.

No npm packages: it needs only Node 22.13 or newer (for the built-in `node:sqlite`).

## Run it on your computer

```sh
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

## Files

| Path | What it is |
|---|---|
| `server.js` | The whole server. Serves every file under `public/` (the list is read once at start, so restart after adding files). |
| `shared.js` | Money maths and the rules for every change, run by both the server and the browser. |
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
   every visitor looks like the same address and they would share one rate limit.
6. Deploy. The container reports healthy once `/healthz` answers `ok`.

The app runs as a non-root user (uid 1000). If you mount a host folder instead of a Docker volume, make sure
uid 1000 can write to it.

Live updates use server-sent events, which work through Coolify's proxy as is.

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

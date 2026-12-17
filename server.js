'use strict';
/* Alip server: zero-dependency Node 22 (node:http + node:sqlite). Trip state only ever changes through
   Alip.newTrip and Alip.applyOp from shared.js, so the browser and the server agree on every rule. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const Alip = require('./shared.js');

const MAX_BODY = 400 * 1024;
const DRAIN_CAP = 4 * 1024 * 1024; // past this we stop reading and drop the connection
const MAX_OPS = 20;
const MAX_STREAMS_PER_TRIP = 50;
const SLOW_CLIENT_BYTES = 4 * 1024 * 1024; // an SSE client this far behind is disconnected
const DEFAULT_RATE = { create: [20, 60 * 60 * 1000], ops: [600, 5 * 60 * 1000] };
const TRIP_ID = /^[a-z0-9]{16}$/;
const OWNER_KEY = /^[a-z0-9]{24}$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; " +
    "manifest-src 'self'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};
/* Only files with one of these extensions are served; anything else under public/ stays private. */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};
const IMMUTABLE = /^\/(fonts|icons)\//; // fingerprint-free but never edited in place: rename to change

const MSG = {
  notFound: 'That page does not exist.',
  noTrip: 'That trip does not exist. It may have been deleted.',
  method: 'That kind of request is not allowed here.',
  unreadable: 'That request could not be read.',
  tooBig: 'That is too much data for one request.',
  opsCount: 'Send between 1 and 20 changes at a time.',
  ownerOnly: 'Only the person who pays the bills can do that.',
  tooManyTrips: 'Too many new trips from here. Try again in an hour.',
  tooManyOps: 'Too many changes from here. Wait a few minutes and try again.',
  tooManyStreams: 'Too many people have this trip open right now. Try again soon.',
  conflict: 'Someone else changed this trip at the same moment. Try again.',
  server: 'Something went wrong on our side. Try again.',
};

/* crypto.randomInt is unbiased, so every character is uniform over [a-z0-9]. */
function randomId(length) {
  let s = '';
  for (let i = 0; i < length; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}
const hashKey = key => crypto.createHash('sha256').update(key).digest();

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function rateLimiter(max, windowMs) {
  const hits = new Map();
  return {
    take(ip) {
      const now = Date.now();
      let h = hits.get(ip);
      if (!h || h.reset <= now) { h = { n: 0, reset: now + windowMs }; hits.set(ip, h); }
      return ++h.n <= max;
    },
    sweep() {
      const now = Date.now();
      for (const [ip, h] of hits) if (h.reset <= now) hits.delete(ip);
    },
  };
}

function sendJson(res, status, body) {
  if (res.headersSent) return res.destroy();
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > DRAIN_CAP) return reject(httpError(413, MSG.tooBig));
    let size = 0, chunks = [], tooBig = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > DRAIN_CAP) return req.destroy();
      if (size > MAX_BODY) { tooBig = true; chunks = []; } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return reject(httpError(413, MSG.tooBig));
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
        resolve(value);
      } catch { reject(httpError(400, MSG.unreadable)); }
    });
    req.on('error', () => reject(httpError(400, MSG.unreadable)));
    req.on('close', () => reject(httpError(400, MSG.unreadable))); // no-op if already settled
  });
}

function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'alip.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  db.exec(`CREATE TABLE IF NOT EXISTS trips (
    id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  return {
    db,
    get: db.prepare('SELECT id, key_hash, state, version FROM trips WHERE id = ?'),
    exists: db.prepare('SELECT 1 FROM trips WHERE id = ?'),
    insert: db.prepare('INSERT INTO trips (id, key_hash, state, version, updated_at) VALUES (?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE trips SET state = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?'),
    remove: db.prepare('DELETE FROM trips WHERE id = ?'),
  };
}

/* Walks public/ once and maps each servable URL path ("/fonts/x.woff2") to its file. Requests are only ever
   looked up in this map, so no part of a URL is joined onto a filesystem path. Dotfiles, symlinks and
   unknown extensions are left out. */
function buildStaticMap(publicDir) {
  const map = new Map();
  const walk = (dir, prefix) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, prefix + e.name + '/');
      else if (e.isFile() && TYPES[path.extname(e.name)]) map.set(prefix + e.name, full);
    }
  };
  walk(publicDir, '/');
  return map;
}

/* Rows saved by older versions lack newer fields; every state read from the database goes through here. */
const readState = row => Alip.normalize(JSON.parse(row.state));

/* Options: dataDir (required), publicDir, trustProxy, pingMs, rate ({create:[max, ms], ops:[max, ms]}).
   Returns an http.Server that is not listening yet; call server.stop() to end streams and close the database. */
function createServer(options = {}) {
  if (!options.dataDir) throw new Error('createServer needs a dataDir.');
  const publicDir = options.publicDir || path.join(__dirname, 'public');
  const trustProxy = !!options.trustProxy;
  const rate = Object.assign({}, DEFAULT_RATE, options.rate);
  const limits = { create: rateLimiter(...rate.create), ops: rateLimiter(...rate.ops) };
  const store = openDatabase(options.dataDir);
  const streams = new Map(); // trip id -> Set of SSE responses
  let closed = false;

  const staticFiles = buildStaticMap(publicDir);
  staticFiles.set('/shared.js', path.join(__dirname, 'shared.js'));

  function clientIp(req) {
    if (trustProxy) {
      const first = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (first) return first;
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function loadTrip(id) {
    const row = store.get.get(id);
    if (!row) throw httpError(404, MSG.noTrip);
    return row;
  }

  function isOwner(req, row) {
    const key = req.headers['x-alip-key'];
    if (typeof key !== 'string' || !OWNER_KEY.test(key)) return false;
    return crypto.timingSafeEqual(hashKey(key), Buffer.from(row.key_hash, 'hex'));
  }

  /* ---------- SSE ---------- */
  function push(res, chunk) {
    if (res.writableLength > SLOW_CLIENT_BYTES) return res.destroy();
    res.write(chunk);
  }
  const stateEvent = (version, stateJson) => `data: {"version":${version},"state":${stateJson}}\n\n`;

  function broadcast(id, version, stateJson) {
    const set = streams.get(id);
    if (!set) return;
    const msg = stateEvent(version, stateJson);
    for (const res of set) push(res, msg);
  }

  function endStreams(id, chunk) {
    const set = streams.get(id);
    if (!set) return;
    streams.delete(id);
    for (const res of set) res.end(chunk);
  }

  const pingTimer = setInterval(() => {
    for (const set of streams.values()) for (const res of set) push(res, ': ping\n\n');
  }, options.pingMs || 25000);
  const sweepTimer = setInterval(() => { limits.create.sweep(); limits.ops.sweep(); }, 60 * 1000);
  pingTimer.unref();
  sweepTimer.unref();

  /* ---------- API ---------- */
  async function createTrip(req, res) {
    if (!limits.create.take(clientIp(req))) throw httpError(429, MSG.tooManyTrips);
    const body = await readJson(req);
    const friends = body.friends === undefined ? [] : body.friends;
    if (!Array.isArray(friends) || !friends.every(f => typeof f === 'string')) throw httpError(400, 'Every person needs a name.');
    if (friends.length >= Alip.LIMITS.people) throw httpError(400, 'That is too many people for one trip.');
    const used = new Set();
    const personId = () => { let p; do p = randomId(8); while (used.has(p)); used.add(p); return p; };
    const result = Alip.newTrip({
      name: body.name, me: body.me, meId: personId(),
      friends: friends.map(name => ({ id: personId(), name })),
      createdAt: new Date().toISOString(),
    });
    if (result.error) throw httpError(400, result.error);
    let id;
    do id = randomId(16); while (store.exists.get(id));
    const key = randomId(24);
    store.insert.run(id, hashKey(key).toString('hex'), JSON.stringify(result.state), 1, Date.now());
    sendJson(res, 201, { id, key, version: 1, state: result.state });
  }

  async function applyOps(req, res, id) {
    if (!limits.ops.take(clientIp(req))) throw httpError(429, MSG.tooManyOps);
    const body = await readJson(req);
    const ops = body.ops;
    if (!Array.isArray(ops) || ops.length < 1 || ops.length > MAX_OPS) throw httpError(400, MSG.opsCount);
    // Load after the body has arrived so the version we compare against is current.
    const row = loadTrip(id);
    const owner = isOwner(req, row);
    // Parsing the stored JSON gives a fresh copy (same effect as structuredClone): nothing is saved unless every op succeeds.
    const state = readState(row);
    for (const op of ops) {
      let err;
      try { err = Alip.applyOp(state, op, owner); } catch { err = { code: 'invalid', message: 'That change could not be read.' }; }
      if (err) throw httpError(err.code === 'forbidden' ? 403 : 400, err.message);
    }
    const version = row.version + 1;
    const stateJson = JSON.stringify(state);
    const result = store.update.run(stateJson, version, Date.now(), id, row.version);
    if (result.changes !== 1) throw httpError(409, MSG.conflict);
    sendJson(res, 200, { version, state });
    broadcast(id, version, stateJson);
  }

  function openStream(req, res, id) {
    const row = loadTrip(id);
    const set = streams.get(id) || new Set();
    if (set.size >= MAX_STREAMS_PER_TRIP) throw httpError(429, MSG.tooManyStreams);
    streams.set(id, set);
    set.add(res);
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(stateEvent(row.version, JSON.stringify(readState(row))));
    req.on('close', () => {
      set.delete(res);
      if (!set.size && streams.get(id) === set) streams.delete(id);
    });
  }

  async function api(req, res, p) {
    if (p === '/api/trips') {
      if (req.method !== 'POST') throw httpError(405, MSG.method);
      return createTrip(req, res);
    }
    const m = /^\/api\/trips\/([^/]+)(\/ops|\/events)?$/.exec(p);
    if (!m) throw httpError(404, MSG.notFound);
    const [, id, sub] = m;
    if (!TRIP_ID.test(id)) throw httpError(404, MSG.noTrip);
    if (sub === '/ops') {
      if (req.method !== 'POST') throw httpError(405, MSG.method);
      return applyOps(req, res, id);
    }
    if (sub === '/events') {
      if (req.method !== 'GET') throw httpError(405, MSG.method);
      return openStream(req, res, id);
    }
    if (req.method === 'GET') {
      const row = loadTrip(id);
      return sendJson(res, 200, { version: row.version, state: readState(row), owner: isOwner(req, row) });
    }
    if (req.method === 'DELETE') {
      const row = loadTrip(id);
      if (!isOwner(req, row)) throw httpError(403, MSG.ownerOnly);
      store.remove.run(id);
      res.writeHead(204);
      res.end();
      return endStreams(id, 'event: gone\ndata: {}\n\n');
    }
    throw httpError(405, MSG.method);
  }

  /* ---------- static ---------- */
  // Only paths in the startup map are served; the raw path is never decoded or joined onto a directory.
  async function serveStatic(req, res, p) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, MSG.method);
    const shell = p === '/' || /^\/t\/[a-z0-9]{1,32}\/?$/.test(p);
    const file = shell ? path.join(publicDir, 'index.html') : staticFiles.get(p);
    if (!file) throw httpError(404, MSG.notFound);
    let body;
    try { body = await fs.promises.readFile(file); } catch { throw httpError(404, MSG.notFound); }
    const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 22) + '"';
    const cache = !shell && IMMUTABLE.test(p) ? 'public, max-age=31536000, immutable' : 'no-cache';
    const headers = { 'content-type': TYPES[path.extname(file)], 'cache-control': cache, etag };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, Object.assign(headers, { 'content-length': body.length }));
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handle(req, res) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = req.url || '/';
    const q = url.indexOf('?');
    const p = q === -1 ? url : url.slice(0, q);
    if (p === '/healthz') {
      store.exists.get('healthcheck'); // throws if the database is unusable
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('ok');
    }
    if (p.startsWith('/api/')) return api(req, res, p);
    return serveStatic(req, res, p);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      if (err && err.status) {
        if (err.status === 413) res.setHeader('connection', 'close');
        return sendJson(res, err.status, { error: err.message });
      }
      console.error('Request failed:', err && err.message);
      sendJson(res, 500, { error: MSG.server });
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 20000;

  server.stop = () => new Promise(resolve => {
    clearInterval(pingTimer);
    clearInterval(sweepTimer);
    for (const id of [...streams.keys()]) endStreams(id);
    const finish = () => {
      if (!closed) { closed = true; store.db.close(); }
      resolve();
    };
    if (server.listening) { server.close(finish); server.closeIdleConnections(); } else finish();
  });
  return server;
}

module.exports = { createServer };

if (require.main === module) {
  const server = createServer({
    dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
    trustProxy: process.env.TRUST_PROXY === '1',
  });
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, () => console.log(`Alip is listening on port ${port}.`));
  const shutdown = signal => {
    console.log(`${signal} received. Shutting down.`);
    setTimeout(() => process.exit(1), 8000).unref();
    server.stop().then(() => process.exit(0));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

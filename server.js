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
const HOUR = 60 * 60 * 1000;
const DEFAULT_RATE = {
  create: [20, HOUR], ops: [600, 5 * 60 * 1000],
  login: [10, 15 * 60 * 1000], loginEmail: [10, 15 * 60 * 1000], signup: [5, HOUR], password: [5, HOUR],
};
const TRIP_ID = /^[a-z0-9]{16}$/;
const OWNER_KEY = /^[a-z0-9]{24}$/;
/* Accounts. Passwords: scrypt, parameters recorded in each stored hash so they can change later.
   Tests may pass a lower work factor through createServer({scrypt}); nothing else can change it. */
const DEFAULT_SCRYPT = { N: 65536, r: 8, p: 2 };
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const MAX_HASHES_IN_FLIGHT = 2;
const SESSION_COOKIE = 'alip_s';
const SESSION_SECONDS = 15552000; // 180 days
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url
const EMAIL_SHAPE = /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+\.[^\s@\x00-\x1f\x7f]+$/;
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
  badEmail: 'Enter a real email address.',
  badPassword: 'Use a password of 8 to 200 characters.',
  emailTaken: 'That email already has an account. Sign in instead.',
  loginFailed: 'That email and password do not match.',
  signIn: 'Sign in first.',
  wrongPassword: 'Your current password is not right.',
  tooManyTries: 'Too many tries. Wait a few minutes and try again.',
  otherSite: 'That request came from another site.',
  otherAccount: 'This trip already belongs to another account.',
  needKey: 'You need this trip\'s owner link to save it to your account.',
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

/* ---------- accounts: helpers ---------- */
const sha256 = value => crypto.createHash('sha256').update(value).digest();

/* Byte-for-byte comparison of two secrets (or their hashes) in constant time. */
function sameBytes(a, b) {
  return Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/* Runs at most `max` of the given async jobs at once; the rest wait in order. */
function limitConcurrency(max) {
  let active = 0;
  const waiting = [];
  const next = () => {
    while (active < max && waiting.length) {
      const job = waiting.shift();
      active++;
      Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => { active--; next(); });
    }
  };
  return fn => new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next(); });
}

/* Accepts only parameters this server is willing to run: a corrupt or hostile record cannot ask for gigabytes. */
function checkScryptParams(params) {
  const { N, r, p } = params || {};
  const ok = Number.isInteger(N) && N >= 2 && N <= 2 ** 20 && (N & (N - 1)) === 0 &&
    Number.isInteger(r) && r >= 1 && r <= 32 && Number.isInteger(p) && p >= 1 && p <= 16 && 128 * N * r <= 256 * 1024 * 1024;
  return ok ? { N, r, p } : null;
}
// OpenSSL needs 128*r*(N+2) bytes for V plus 128*r*p for B; twice 128*N*r covers both with room to spare.
const scryptMaxmem = ({ N, r }) => 256 * N * r;

function scryptRaw(password, salt, keylen, params) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(Buffer.from(password, 'utf8'), salt, keylen, { N: params.N, r: params.r, p: params.p, maxmem: scryptMaxmem(params) },
      (err, key) => err ? reject(err) : resolve(key));
  });
}

/* "scrypt$N$r$p$<saltB64>$<hashB64>" -> {params, salt, hash}, or null when the record is not one we can verify. */
function parsePasswordRecord(record) {
  if (typeof record !== 'string') return null;
  const parts = record.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt' || !parts.slice(1, 4).every(x => /^[1-9][0-9]{0,7}$/.test(x))) return null;
  const params = checkScryptParams({ N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) });
  const b64 = /^[A-Za-z0-9+/]+={0,2}$/;
  if (!params || !b64.test(parts[4]) || !b64.test(parts[5])) return null;
  const salt = Buffer.from(parts[4], 'base64'), hash = Buffer.from(parts[5], 'base64');
  if (salt.length < 8 || hash.length < 16 || hash.length > 128) return null;
  return { params, salt, hash };
}

/* Splits a Cookie header without trusting it: no decoding, junk pairs skipped, the first alip_s wins. */
function sessionTokenFrom(req) {
  const header = req.headers.cookie;
  if (typeof header !== 'string' || header.length > 8192) return null;
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1 || pair.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    let value = pair.slice(eq + 1).trim();
    if (value.length >= 2 && value[0] === '"' && value[value.length - 1] === '"') value = value.slice(1, -1);
    return SESSION_TOKEN.test(value) ? value : null;
  }
  return null;
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length >= 3 && email.length <= 254 && EMAIL_SHAPE.test(email) ? email : null;
}
const passwordOk = value => typeof value === 'string' && value.length >= 8 && value.length <= 200;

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
  db.exec(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL, created_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`);
  // Databases made by earlier versions have no owner column: add it once.
  const columns = db.prepare('PRAGMA table_info(trips)').all().map(c => c.name);
  if (!columns.includes('owner_user_id')) db.exec('ALTER TABLE trips ADD COLUMN owner_user_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS trips_owner ON trips (owner_user_id)');
  db.exec('CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)');
  return {
    db,
    get: db.prepare('SELECT id, key_hash, state, version, owner_user_id FROM trips WHERE id = ?'),
    exists: db.prepare('SELECT 1 FROM trips WHERE id = ?'),
    insert: db.prepare('INSERT INTO trips (id, key_hash, state, version, updated_at, owner_user_id) VALUES (?, ?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE trips SET state = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?'),
    remove: db.prepare('DELETE FROM trips WHERE id = ?'),
    claim: db.prepare('UPDATE trips SET owner_user_id = ? WHERE id = ? AND owner_user_id IS NULL'),
    ownedTrips: db.prepare(`SELECT id, json_extract(state, '$.name') AS name, updated_at FROM trips
      WHERE owner_user_id = ? ORDER BY updated_at DESC, id`),
    userByEmail: db.prepare('SELECT id, email, pass FROM users WHERE email = ?'),
    userById: db.prepare('SELECT id, email, pass FROM users WHERE id = ?'),
    insertUser: db.prepare('INSERT INTO users (id, email, pass, created_at) VALUES (?, ?, ?, ?)'),
    setPassword: db.prepare('UPDATE users SET pass = ? WHERE id = ?'),
    session: db.prepare(`SELECT s.token_hash, s.user_id, s.expires_at, u.email FROM sessions s
      JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteOtherSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?'),
    deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?'),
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

/* Options: dataDir (required), publicDir, trustProxy, pingMs,
   rate ({create, ops, login, loginEmail, signup, password}: each [max, ms]),
   scrypt ({N, r, p}: work factor for NEW password hashes; for tests only, defaults to the production values).
   Returns an http.Server that is not listening yet; call server.stop() to end streams and close the database. */
function createServer(options = {}) {
  if (!options.dataDir) throw new Error('createServer needs a dataDir.');
  const publicDir = options.publicDir || path.join(__dirname, 'public');
  const trustProxy = !!options.trustProxy;
  const rate = Object.assign({}, DEFAULT_RATE, options.rate);
  const limits = {};
  for (const name of Object.keys(DEFAULT_RATE)) limits[name] = rateLimiter(...rate[name]);
  const scryptParams = checkScryptParams(Object.assign({}, DEFAULT_SCRYPT, options.scrypt));
  if (!scryptParams) throw new Error('createServer got scrypt parameters it cannot use.');
  const hashQueue = limitConcurrency(MAX_HASHES_IN_FLIGHT);
  /* Checked against when an email has no account, so a miss costs the same scrypt as a wrong password. */
  const dummyRecord = ['scrypt', scryptParams.N, scryptParams.r, scryptParams.p,
    crypto.randomBytes(SCRYPT_SALT_BYTES).toString('base64'), crypto.randomBytes(SCRYPT_KEYLEN).toString('base64')].join('$');
  const dummyParsed = parsePasswordRecord(dummyRecord);
  const sessions = new WeakMap(); // request -> its session (or null), looked up once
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

  function keyMatches(req, row) {
    const key = req.headers['x-alip-key'];
    if (typeof key !== 'string' || !OWNER_KEY.test(key)) return false;
    return sameBytes(hashKey(key), Buffer.from(String(row.key_hash), 'hex'));
  }

  /* ---------- accounts ---------- */
  async function hashPassword(password) {
    const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
    const hash = await hashQueue(() => scryptRaw(password, salt, SCRYPT_KEYLEN, scryptParams));
    return ['scrypt', scryptParams.N, scryptParams.r, scryptParams.p, salt.toString('base64'), hash.toString('base64')].join('$');
  }

  /* Always runs exactly one scrypt (with the record's own parameters). record null = no such account: the dummy
     record is hashed instead so the answer takes as long, and the result is always false. */
  async function verifyPassword(password, record) {
    const parsed = record === null ? null : parsePasswordRecord(record);
    const target = parsed || dummyParsed;
    const got = await hashQueue(() => scryptRaw(password, target.salt, target.hash.length, target.params));
    return parsed !== null && sameBytes(got, target.hash);
  }

  const isHttps = req => !!req.socket.encrypted ||
    (trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https');
  const cookieTail = req => '; HttpOnly; SameSite=Lax; Path=/' + (isHttps(req) ? '; Secure' : '');

  function startSession(req, res, userId) {
    const old = sessionTokenFrom(req);
    if (old) store.deleteSession.run(sha256(old).toString('hex')); // do not leave the previous session behind
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    store.insertSession.run(sha256(token).toString('hex'), userId, new Date(now).toISOString(),
      new Date(now + SESSION_SECONDS * 1000).toISOString());
    res.setHeader('set-cookie', `${SESSION_COOKIE}=${token}; Max-Age=${SESSION_SECONDS}${cookieTail(req)}`);
  }

  /* The signed-in user for this request, or null. Looked up once per request. Expired sessions are deleted here. */
  function sessionOf(req) {
    if (sessions.has(req)) return sessions.get(req);
    let found = null;
    const token = sessionTokenFrom(req);
    if (token) {
      const tokenHash = sha256(token);
      const row = store.session.get(tokenHash.toString('hex'));
      if (row && sameBytes(Buffer.from(String(row.token_hash), 'hex'), tokenHash)) {
        const expires = Date.parse(row.expires_at);
        if (Number.isFinite(expires) && expires > Date.now()) found = { userId: row.user_id, email: row.email, tokenHash: row.token_hash };
        else store.deleteSession.run(row.token_hash);
      }
    }
    sessions.set(req, found);
    return found;
  }

  /* The one owner rule: the right key, or the session of the account the trip belongs to. */
  function isOwner(req, row) {
    if (keyMatches(req, row)) return true;
    const s = row.owner_user_id ? sessionOf(req) : null;
    return !!s && s.userId === row.owner_user_id;
  }
  function accountOf(req, row) {
    if (!row.owner_user_id) return 'none';
    const s = sessionOf(req);
    return s && s.userId === row.owner_user_id ? 'mine' : 'other';
  }

  async function signup(req, res) {
    if (!limits.signup.take(clientIp(req))) throw httpError(429, MSG.tooManyTries);
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    if (!email) throw httpError(400, MSG.badEmail);
    if (!passwordOk(body.password)) throw httpError(400, MSG.badPassword);
    if (store.userByEmail.get(email)) throw httpError(409, MSG.emailTaken);
    const pass = await hashPassword(body.password);
    const id = randomId(16);
    try {
      store.insertUser.run(id, email, pass, new Date().toISOString());
    } catch (err) {
      if (store.userByEmail.get(email)) throw httpError(409, MSG.emailTaken); // two signups raced
      throw err;
    }
    startSession(req, res, id);
    sendJson(res, 201, { user: { email } });
  }

  async function login(req, res) {
    if (!limits.login.take(clientIp(req))) throw httpError(429, MSG.tooManyTries);
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    if (!email || !passwordOk(body.password)) throw httpError(401, MSG.loginFailed); // no account can match this
    if (!limits.loginEmail.take(email)) throw httpError(429, MSG.tooManyTries);
    const user = store.userByEmail.get(email);
    const ok = await verifyPassword(body.password, user ? user.pass : null);
    if (!user || !ok) throw httpError(401, MSG.loginFailed);
    store.deleteExpiredSessions.run(user.id, new Date().toISOString());
    startSession(req, res, user.id);
    sendJson(res, 200, { user: { email: user.email } });
  }

  function logout(req, res) {
    const token = sessionTokenFrom(req);
    if (token) store.deleteSession.run(sha256(token).toString('hex'));
    res.writeHead(204, { 'cache-control': 'no-store', 'set-cookie': `${SESSION_COOKIE}=; Max-Age=0${cookieTail(req)}` });
    res.end();
  }

  async function changePassword(req, res) {
    const s = sessionOf(req);
    if (!s) throw httpError(401, MSG.signIn);
    if (!limits.password.take(s.userId)) throw httpError(429, MSG.tooManyTries);
    const body = await readJson(req);
    if (!passwordOk(body.password)) throw httpError(400, MSG.badPassword);
    // The caller is already signed in, so failing early on a malformed current password reveals nothing.
    if (!passwordOk(body.current)) throw httpError(401, MSG.wrongPassword);
    const user = store.userById.get(s.userId);
    if (!user) throw httpError(401, MSG.signIn);
    if (!(await verifyPassword(body.current, user.pass))) throw httpError(401, MSG.wrongPassword);
    store.setPassword.run(await hashPassword(body.password), user.id);
    store.deleteOtherSessions.run(user.id, s.tokenHash);
    res.writeHead(204, { 'cache-control': 'no-store' });
    res.end();
  }

  function me(req, res) {
    const s = sessionOf(req);
    if (!s) return sendJson(res, 200, { user: null, trips: [] });
    const trips = store.ownedTrips.all(s.userId).map(t => {
      const at = Number(t.updated_at);
      return { id: t.id, name: typeof t.name === 'string' ? t.name : '', updatedAt: Number.isFinite(at) ? new Date(at).toISOString() : null };
    });
    sendJson(res, 200, { user: { email: s.email }, trips });
  }

  function claimTrip(req, res, id) {
    const s = sessionOf(req);
    if (!s) throw httpError(401, MSG.signIn);
    const row = loadTrip(id);
    if (!keyMatches(req, row)) throw httpError(403, MSG.needKey);
    // Only ever fills an empty owner: a trip that belongs to another account can never be taken, key or not.
    if (store.claim.run(s.userId, id).changes !== 1) {
      const now = loadTrip(id);
      if (now.owner_user_id !== s.userId) throw httpError(409, MSG.otherAccount);
    }
    sendJson(res, 200, { ok: true });
  }

  /* Non-GET API requests sent by a browser from another site are refused. Requests with no Origin pass. */
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    try {
      const o = new URL(String(origin));
      if (o.protocol !== 'http:' && o.protocol !== 'https:') return false;
      const host = req.headers.host;
      if (typeof host !== 'string' || !/^[A-Za-z0-9.\-]+(:[0-9]{1,5})?$|^\[[0-9A-Fa-f:.]+\](:[0-9]{1,5})?$/.test(host)) return false;
      return new URL(o.protocol + '//' + host).host === o.host;
    } catch { return false; }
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
  const sweepTimer = setInterval(() => { for (const l of Object.values(limits)) l.sweep(); }, 60 * 1000);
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
    const s = sessionOf(req); // signed in: the trip belongs to the account as well as to the key
    store.insert.run(id, hashKey(key).toString('hex'), JSON.stringify(result.state), 1, Date.now(), s ? s.userId : null);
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

  const AUTH = { '/api/auth/signup': signup, '/api/auth/login': login, '/api/auth/logout': logout, '/api/auth/password': changePassword };

  async function api(req, res, p) {
    if (req.method !== 'GET' && !sameOrigin(req)) throw httpError(403, MSG.otherSite);
    if (p === '/api/trips') {
      if (req.method !== 'POST') throw httpError(405, MSG.method);
      return createTrip(req, res);
    }
    if (Object.prototype.hasOwnProperty.call(AUTH, p)) {
      if (req.method !== 'POST') throw httpError(405, MSG.method);
      return AUTH[p](req, res);
    }
    if (p === '/api/me') {
      if (req.method !== 'GET') throw httpError(405, MSG.method);
      return me(req, res);
    }
    const m = /^\/api\/trips\/([^/]+)(\/ops|\/events|\/claim)?$/.exec(p);
    if (!m) throw httpError(404, MSG.notFound);
    const [, id, sub] = m;
    if (!TRIP_ID.test(id)) throw httpError(404, MSG.noTrip);
    if (sub === '/claim') {
      if (req.method !== 'POST') throw httpError(405, MSG.method);
      return claimTrip(req, res, id);
    }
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
      return sendJson(res, 200, { version: row.version, state: readState(row), owner: isOwner(req, row), account: accountOf(req, row) });
    }
    if (req.method === 'DELETE') {
      const row = loadTrip(id);
      if (!isOwner(req, row)) throw httpError(403, MSG.ownerOnly);
      store.remove.run(id);
      res.writeHead(204, { 'cache-control': 'no-store' });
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
      // Only the error's kind is logged: never its message, which could one day carry request data.
      console.error('Request failed:', [err && err.name, err && err.code, err && err.errstr].filter(Boolean).join(' ') || 'unknown error');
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

/* _internal is for the tests only. */
module.exports = { createServer, _internal: { limitConcurrency, sessionTokenFrom, parsePasswordRecord, DEFAULT_SCRYPT } };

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

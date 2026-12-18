'use strict';
/* Owner accounts (SPEC3.md). Uses a low scrypt work factor through the createServer option so the suite stays fast;
   one test runs the real default parameters once. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createServer, _internal } = require('../server.js');

const FAST = { N: 1024, r: 8, p: 1 };
const PASSWORD = 'correct horse battery';
const LOGIN_FAILED = 'That email and password do not match.';
const TOO_MANY = 'Too many tries. Wait a few minutes and try again.';
const OTHER_SITE = 'That request came from another site.';
const COOKIE = /^alip_s=([A-Za-z0-9_-]{43}); Max-Age=15552000; HttpOnly; SameSite=Lax; Path=\/$/;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alip-accounts-'));
const publicDir = path.join(tmp, 'public');
fs.mkdirSync(publicDir);
fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>fixture</title>');

const open = [];
async function start(options = {}) {
  const server = createServer(Object.assign({ dataDir: path.join(tmp, 'main'), publicDir, scrypt: FAST,
    rate: { create: [1e4, 3600e3], ops: [1e4, 300e3], login: [1e4, 900e3], loginEmail: [1e4, 900e3], signup: [1e4, 3600e3], password: [1e4, 3600e3] } }, options));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  open.push(server);
  const url = `http://127.0.0.1:${server.address().port}`;
  return { server, url, call: (...args) => request(url, ...args), stop: () => { open.splice(open.indexOf(server), 1); return server.stop(); } };
}

/* opts: body, cookie (the alip_s token), key, headers. Returns status, headers, text, json, setCookie (array), token. */
async function request(url, method, p, opts = {}) {
  const headers = Object.assign({}, opts.headers);
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `alip_s=${opts.cookie}`;
  if (opts.key) headers['x-alip-key'] = opts.key;
  const res = await fetch(url + p, { method, headers, body: opts.body === undefined ? undefined : (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const setCookie = res.headers.getSetCookie();
  const m = setCookie.length ? COOKIE.exec(setCookie[0]) : null;
  return { status: res.status, headers: res.headers, text, json, setCookie, token: m ? m[1] : null };
}

let main;
test.before(async () => { main = await start(); });
test.after(async () => {
  for (const s of [...open]) await s.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

let n = 0;
const freshEmail = () => `owner${++n}-${crypto.randomBytes(3).toString('hex')}@example.test`;
async function signup(app = main, email = freshEmail(), password = PASSWORD) {
  const r = await app.call('POST', '/api/auth/signup', { body: { email, password } });
  assert.equal(r.status, 201, r.text);
  assert.ok(r.token, 'signup sets the session cookie');
  return { email, token: r.token };
}
async function newTrip(app = main, cookie) {
  const r = await app.call('POST', '/api/trips', { body: { name: 'Cebu', me: 'Nico', friends: ['Ana', 'Ben'] }, cookie });
  assert.equal(r.status, 201, r.text);
  return r.json;
}
const openDb = dir => new DatabaseSync(path.join(dir, 'alip.db'));

test('signup creates the account, signs in, and stores the email trimmed and lowercased', async () => {
  const raw = `  Owner.${crypto.randomBytes(3).toString('hex')}@Example.TEST `;
  const r = await main.call('POST', '/api/auth/signup', { body: { email: raw, password: PASSWORD } });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.json, { user: { email: raw.trim().toLowerCase() } });
  assert.match(r.setCookie[0], COOKIE);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const me = await main.call('GET', '/api/me', { cookie: r.token });
  assert.deepEqual(me.json, { user: { email: raw.trim().toLowerCase() }, trips: [], site: null, scan: false });
});

test('signup rejects bad input with a plain reason, and a second signup for the same email is 409', async () => {
  const cases = [
    [{ email: 'nope', password: PASSWORD }, 'Enter a real email address.'],
    [{ email: 'a@b', password: PASSWORD }, 'Enter a real email address.'],
    [{ email: `${'x'.repeat(250)}@example.test`, password: PASSWORD }, 'Enter a real email address.'],
    [{ email: 'a b@example.test', password: PASSWORD }, 'Enter a real email address.'],
    [{ email: 42, password: PASSWORD }, 'Enter a real email address.'],
    [{ email: freshEmail(), password: 'short' }, 'Use a password of 8 to 200 characters.'],
    [{ email: freshEmail(), password: 'x'.repeat(201) }, 'Use a password of 8 to 200 characters.'],
    [{ email: freshEmail() }, 'Use a password of 8 to 200 characters.'],
  ];
  for (const [body, error] of cases) {
    const r = await main.call('POST', '/api/auth/signup', { body });
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
    assert.deepEqual(r.json, { error });
    assert.deepEqual(r.setCookie, []);
  }
  assert.equal((await main.call('POST', '/api/auth/signup', { body: '[1]' })).status, 400);
  const { email } = await signup();
  const again = await main.call('POST', '/api/auth/signup', { body: { email: email.toUpperCase(), password: 'another password' } });
  assert.equal(again.status, 409);
  assert.deepEqual(again.json, { error: 'That email already has an account. Sign in instead.' });
  assert.deepEqual(again.setCookie, []);
});

test('login: right password signs in; unknown email and wrong password give the same 401', async () => {
  const { email } = await signup();
  const good = await main.call('POST', '/api/auth/login', { body: { email: ` ${email.toUpperCase()} `, password: PASSWORD } });
  assert.equal(good.status, 200, good.text);
  assert.deepEqual(good.json, { user: { email } });
  assert.ok(good.token);
  assert.equal((await main.call('GET', '/api/me', { cookie: good.token })).json.user.email, email);

  const wrong = await main.call('POST', '/api/auth/login', { body: { email, password: 'wrong password' } });
  const unknown = await main.call('POST', '/api/auth/login', { body: { email: 'nobody@example.test', password: PASSWORD } });
  const malformed = await main.call('POST', '/api/auth/login', { body: { email: 'nobody', password: 1 } });
  for (const r of [wrong, unknown, malformed]) {
    assert.equal(r.status, 401);
    assert.deepEqual(r.json, { error: LOGIN_FAILED });
    assert.deepEqual(r.setCookie, []);
  }
  assert.equal(wrong.text, unknown.text);
});

test('the cookie is Secure only when the request came over https', async () => {
  const plain = await main.call('POST', '/api/auth/signup', { body: { email: freshEmail(), password: PASSWORD } });
  assert.match(plain.setCookie[0], COOKIE);
  assert.ok(!/secure/i.test(plain.setCookie[0]));

  const proxied = await start({ dataDir: path.join(tmp, 'proxy'), trustProxy: true });
  const https = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '9.9.9.9' };
  let r = await proxied.call('POST', '/api/auth/signup', { body: { email: freshEmail(), password: PASSWORD }, headers: https });
  assert.match(r.setCookie[0], /^alip_s=[A-Za-z0-9_-]{43}; Max-Age=15552000; HttpOnly; SameSite=Lax; Path=\/; Secure$/);
  r = await proxied.call('POST', '/api/auth/logout', { cookie: r.setCookie[0].slice(7, 50), headers: https });
  assert.deepEqual(r.setCookie, ['alip_s=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/; Secure']);
  await proxied.stop();

  // Without TRUST_PROXY the forwarded header is not believed.
  r = await main.call('POST', '/api/auth/signup', { body: { email: freshEmail(), password: PASSWORD }, headers: { 'x-forwarded-proto': 'https' } });
  assert.ok(!/secure/i.test(r.setCookie[0]));
});

test('logout deletes the session and clears the cookie, and works signed out', async () => {
  const { token } = await signup();
  const r = await main.call('POST', '/api/auth/logout', { cookie: token });
  assert.equal(r.status, 204);
  assert.deepEqual(r.setCookie, ['alip_s=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/']);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await main.call('GET', '/api/me', { cookie: token })).json, { user: null, trips: [], site: null, scan: false });
  const db = openDb(path.join(tmp, 'main'));
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE token_hash = ?').get(crypto.createHash('sha256').update(token).digest('hex')).c, 0);
  db.close();
  assert.equal((await main.call('POST', '/api/auth/logout')).status, 204);
  assert.equal((await main.call('POST', '/api/auth/logout', { cookie: token })).status, 204);
});

test('only the sha256 of the session token is stored, and an expired session is rejected and deleted', async () => {
  const { token } = await signup();
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const db = openDb(path.join(tmp, 'main'));
  const rows = db.prepare('SELECT token_hash, created_at, expires_at FROM sessions').all();
  assert.ok(rows.some(row => row.token_hash === tokenHash));
  assert.ok(rows.every(row => row.token_hash !== token));
  const row = rows.find(x => x.token_hash === tokenHash);
  assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 15552000 * 1000);
  assert.equal((await main.call('GET', '/api/me', { cookie: token })).json.user !== null, true);
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(new Date(Date.now() - 1000).toISOString(), tokenHash);
  assert.deepEqual((await main.call('GET', '/api/me', { cookie: token })).json, { user: null, trips: [], site: null, scan: false });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE token_hash = ?').get(tokenHash).c, 0);
  db.close();
});

test('the Cookie header is parsed defensively and the first alip_s wins', async () => {
  const { token, email } = await signup();
  const meWith = async cookie => (await fetch(main.url + '/api/me', { headers: { cookie } })).json();
  assert.equal((await meWith(`junk; =x; theme=dark; alip_s=${token}; alip_s=nonsense`)).user.email, email);
  assert.equal((await meWith(`alip_s="${token}"`)).user.email, email);
  assert.equal((await meWith(`alip_s=nonsense; alip_s=${token}`)).user, null);
  for (const junk of ['alip_s', 'alip_s=', ';;;', 'alip_s=%ZZ', `alip_s=${token}x`, `xalip_s=${token}`, '\u0000=\u0001']) {
    const r = await fetch(main.url + '/api/me', { headers: { cookie: junk } }).catch(() => null);
    if (r) { assert.equal(r.status, 200, junk); assert.equal((await r.json()).user, null, junk); }
  }
  const { sessionTokenFrom } = _internal;
  assert.equal(sessionTokenFrom({ headers: {} }), null);
  assert.equal(sessionTokenFrom({ headers: { cookie: 'a=b;alip_s=' + 'A'.repeat(43) } }), 'A'.repeat(43));
});

test('/api/me lists the account\'s trips newest first and is never cached', async () => {
  const signedOut = await main.call('GET', '/api/me');
  assert.deepEqual(signedOut.json, { user: null, trips: [], site: null, scan: false });
  assert.equal(signedOut.headers.get('cache-control'), 'no-store');
  const { token } = await signup();
  const first = await newTrip(main, token);
  await new Promise(r => setTimeout(r, 5));
  const second = await newTrip(main, token);
  await newTrip(main); // signed out: not on the account
  await new Promise(r => setTimeout(r, 5));
  await main.call('POST', `/api/trips/${first.id}/ops`, { body: { ops: [{ type: 'trip', name: 'Doomsday Cebu' }] }, cookie: token });
  const r = await main.call('GET', '/api/me', { cookie: token });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(r.json.trips.map(t => [t.id, t.name]), [[first.id, 'Doomsday Cebu'], [second.id, 'Cebu']]);
  r.json.trips.forEach(t => assert.ok(!Number.isNaN(Date.parse(t.updatedAt)) && t.updatedAt.endsWith('Z')));
  assert.ok(!r.text.includes(first.key) && !r.text.includes(second.key));
});

test('a trip created while signed in belongs to the account: owner ops and delete work with the cookie alone', async () => {
  const { token } = await signup();
  const t = await newTrip(main, token);
  assert.match(t.key, /^[a-z0-9]{24}$/, 'the key is still returned');
  let r = await main.call('GET', `/api/trips/${t.id}`, { cookie: token });
  assert.equal(r.json.owner, true);
  assert.equal(r.json.account, 'mine');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  r = await main.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [{ type: 'trip', name: 'Bohol' }] }, cookie: token });
  assert.equal(r.status, 200, r.text);
  r = await main.call('GET', `/api/trips/${t.id}`);
  assert.equal(r.json.owner, false);
  assert.equal(r.json.account, 'other', 'signed out, the trip belongs to an account that is not yours');
  assert.ok(!/@/.test(r.text), 'the owner email never shows');
  r = await main.call('DELETE', `/api/trips/${t.id}`, { cookie: token });
  assert.equal(r.status, 204);
  assert.equal((await main.call('GET', `/api/trips/${t.id}`)).status, 404);
});

test('a different signed-in user without the key gets exactly friend rights', async () => {
  const owner = await signup();
  const other = await signup();
  const t = await newTrip(main, owner.token);
  const ana = t.state.people[1].id;
  await main.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [
    { type: 'mealAdd', id: 'meal01', name: 'Lunch', at: '2026-12-01' },
    { type: 'itemAdd', meal: 'meal01', id: 'item01', name: 'Rice', price: 5000 },
  ] }, cookie: owner.token });
  let r = await main.call('GET', `/api/trips/${t.id}`, { cookie: other.token });
  assert.equal(r.json.owner, false);
  assert.equal(r.json.account, 'other');
  for (const cookie of [other.token, undefined]) {
    r = await main.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [{ type: 'trip', name: 'Mine now' }] }, cookie });
    assert.equal(r.status, 403);
    r = await main.call('DELETE', `/api/trips/${t.id}`, { cookie });
    assert.equal(r.status, 403);
    r = await main.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [{ type: 'qty', meal: 'meal01', pid: ana, item: 'item01', n: cookie ? 2 : 3 }] }, cookie });
    assert.equal(r.status, 200, r.text);
  }
  r = await main.call('GET', `/api/trips/${t.id}`);
  assert.equal(r.json.state.name, 'Cebu');
  assert.deepEqual(r.json.state.meals[0].qty, { [ana]: { item01: 3 } });
  // With the key, the other account is an owner by key, as the owner link always allowed.
  r = await main.call('GET', `/api/trips/${t.id}`, { cookie: other.token, key: t.key });
  assert.deepEqual([r.json.owner, r.json.account], [true, 'other']);
});

test('claim: needs a session and the key; never takes a trip from another account', async () => {
  const t = await newTrip(main);
  let r = await main.call('GET', `/api/trips/${t.id}`, { key: t.key });
  assert.deepEqual([r.json.owner, r.json.account], [true, 'none']);
  const a = await signup();
  const b = await signup();

  r = await main.call('POST', `/api/trips/${t.id}/claim`, { key: t.key });
  assert.equal(r.status, 401);
  r = await main.call('POST', `/api/trips/${t.id}/claim`, { cookie: a.token });
  assert.equal(r.status, 403);
  r = await main.call('POST', `/api/trips/${t.id}/claim`, { cookie: a.token, key: 'q'.repeat(24) });
  assert.equal(r.status, 403);
  r = await main.call('POST', '/api/trips/zzzzzzzzzzzzzzzz/claim', { cookie: a.token, key: t.key });
  assert.equal(r.status, 404);
  r = await main.call('GET', `/api/trips/${t.id}`, { cookie: a.token });
  assert.deepEqual([r.json.owner, r.json.account], [false, 'none'], 'failed claims changed nothing');

  r = await main.call('POST', `/api/trips/${t.id}/claim`, { cookie: a.token, key: t.key });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  r = await main.call('POST', `/api/trips/${t.id}/claim`, { cookie: a.token, key: t.key });
  assert.equal(r.status, 200, 'already theirs');
  r = await main.call('GET', `/api/trips/${t.id}`, { cookie: a.token });
  assert.deepEqual([r.json.owner, r.json.account], [true, 'mine'], 'owner by session alone after claiming');
  assert.deepEqual((await main.call('GET', '/api/me', { cookie: a.token })).json.trips.map(x => x.id), [t.id]);

  r = await main.call('POST', `/api/trips/${t.id}/claim`, { cookie: b.token, key: t.key });
  assert.equal(r.status, 409);
  assert.deepEqual(r.json, { error: 'This trip already belongs to another account.' });
  r = await main.call('GET', `/api/trips/${t.id}`, { cookie: a.token });
  assert.equal(r.json.account, 'mine', 'still belongs to the first account');
  assert.equal((await main.call('GET', `/api/trips/${t.id}`, { cookie: b.token })).json.account, 'other');
  assert.equal((await main.call('GET', `/api/trips/${t.id}/claim`, { cookie: a.token })).status, 405);
});

test('changing the password needs the current one and signs out every other session', async () => {
  const { email, token: first } = await signup();
  const second = (await main.call('POST', '/api/auth/login', { body: { email, password: PASSWORD } })).token;
  const newPassword = 'a much better password';
  let r = await main.call('POST', '/api/auth/password', { body: { current: PASSWORD, password: newPassword } });
  assert.equal(r.status, 401);
  r = await main.call('POST', '/api/auth/password', { body: { current: 'not my password', password: newPassword }, cookie: first });
  assert.equal(r.status, 401);
  assert.deepEqual(r.json, { error: 'Your current password is not right.' });
  r = await main.call('POST', '/api/auth/password', { body: { current: PASSWORD + 'x'.repeat(200), password: newPassword }, cookie: first });
  assert.equal(r.status, 401);
  r = await main.call('POST', '/api/auth/password', { body: { current: PASSWORD, password: 'short' }, cookie: first });
  assert.equal(r.status, 400);
  r = await main.call('POST', '/api/auth/password', { body: { current: PASSWORD, password: newPassword }, cookie: first });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal((await main.call('GET', '/api/me', { cookie: first })).json.user.email, email, 'this session stays');
  assert.equal((await main.call('GET', '/api/me', { cookie: second })).json.user, null, 'the other session is gone');
  assert.equal((await main.call('POST', '/api/auth/login', { body: { email, password: PASSWORD } })).status, 401);
  assert.equal((await main.call('POST', '/api/auth/login', { body: { email, password: newPassword } })).status, 200);
});

test('rate limits: login per address and per email, signup per address, password change per user', async () => {
  const app = await start({ dataDir: path.join(tmp, 'rate'), trustProxy: true,
    rate: { login: [3, 60e3], loginEmail: [4, 60e3], signup: [2, 60e3], password: [2, 60e3] } });
  const from = ip => ({ 'x-forwarded-for': `${ip}, 10.0.0.1` });
  const login = (email, ip, password = 'wrong password') => app.call('POST', '/api/auth/login', { body: { email, password }, headers: from(ip) });

  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await login(`person${i}@example.test`, '1.1.1.1')).status);
  assert.deepEqual(statuses, [401, 401, 401, 429]);
  const limited = await login('person9@example.test', '1.1.1.1');
  assert.deepEqual([limited.status, limited.json], [429, { error: TOO_MANY }]);

  const target = 'Target@example.test';
  const byEmail = [];
  for (let i = 0; i < 5; i++) byEmail.push((await login(i % 2 ? target.toLowerCase() : target, `2.2.2.${i}`)).status);
  assert.deepEqual(byEmail, [401, 401, 401, 401, 429]);

  const signups = [];
  for (let i = 0; i < 3; i++) signups.push((await app.call('POST', '/api/auth/signup', { body: { email: freshEmail(), password: PASSWORD }, headers: from('3.3.3.3') })));
  assert.deepEqual(signups.map(r => r.status), [201, 201, 429]);
  assert.equal(signups[2].json.error, TOO_MANY);

  const cookie = signups[0].token;
  const changes = [];
  for (let i = 0; i < 3; i++) changes.push((await app.call('POST', '/api/auth/password', { body: { current: 'wrong password', password: 'new password 1' }, cookie, headers: from(`4.4.4.${i}`) })).status);
  assert.deepEqual(changes, [401, 401, 429]);
  await app.stop();
});

test('non-GET API requests from another site are refused; no Origin and same Origin pass', async () => {
  const body = { name: 'T', me: 'Me' };
  for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1.evil.example', 'http://127.0.0.1:1', 'file://', 'not a url']) {
    const r = await main.call('POST', '/api/trips', { body, headers: { origin } });
    assert.equal(r.status, 403, origin);
    assert.deepEqual(r.json, { error: OTHER_SITE });
  }
  const t = await newTrip();
  const evil = { origin: 'https://evil.example' };
  assert.equal((await main.call('DELETE', `/api/trips/${t.id}`, { key: t.key, headers: evil })).status, 403);
  assert.equal((await main.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [{ type: 'trip', name: 'X' }] }, key: t.key, headers: evil })).status, 403);
  assert.equal((await main.call('POST', '/api/auth/login', { body: { email: 'a@b.c', password: PASSWORD }, headers: evil })).status, 403);
  assert.equal((await main.call('POST', '/api/auth/logout', { headers: evil })).status, 403);
  assert.equal((await main.call('GET', `/api/trips/${t.id}`, { headers: evil })).status, 200, 'reads are not affected');
  assert.equal((await main.call('POST', '/api/trips', { body, headers: { origin: main.url } })).status, 201);
  assert.equal((await main.call('POST', '/api/trips', { body })).status, 201);
  assert.equal((await main.call('DELETE', `/api/trips/${t.id}`, { key: t.key, headers: { origin: main.url } })).status, 204);
});

test('the password hash has the recorded format and never appears in any response', async () => {
  const email = freshEmail();
  const responses = [];
  let r = await main.call('POST', '/api/auth/signup', { body: { email, password: PASSWORD } });
  responses.push(r);
  const token = r.token;
  const db = openDb(path.join(tmp, 'main'));
  const user = db.prepare('SELECT id, pass FROM users WHERE email = ?').get(email);
  db.close();
  assert.match(user.pass, /^scrypt\$1024\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/);
  const [, , , , salt, hash] = user.pass.split('$');
  const t = await newTrip(main, token);
  responses.push(
    await main.call('POST', '/api/auth/login', { body: { email, password: PASSWORD } }),
    await main.call('POST', '/api/auth/login', { body: { email, password: 'wrong password' } }),
    await main.call('POST', '/api/auth/signup', { body: { email, password: PASSWORD } }),
    await main.call('GET', '/api/me', { cookie: token }),
    await main.call('GET', `/api/trips/${t.id}`, { cookie: token }),
    await main.call('GET', `/api/trips/${t.id}`),
    await main.call('POST', `/api/trips/${t.id}/claim`, { cookie: token, key: t.key }),
  );
  for (const res of responses) {
    const all = res.text + JSON.stringify([...res.headers]);
    for (const secret of [user.pass, salt, hash, PASSWORD, user.id]) assert.ok(!all.includes(secret), `${res.status} ${res.text.slice(0, 40)}`);
  }
});

test('verification reads the parameters from the stored record, so the work factor can change later', async () => {
  const dir = path.join(tmp, 'params');
  const before = await start({ dataDir: dir, scrypt: { N: 1024, r: 8, p: 1 } });
  const { email } = await signup(before);
  await before.stop();
  const after = await start({ dataDir: dir, scrypt: { N: 2048, r: 4, p: 1 } });
  assert.equal((await after.call('POST', '/api/auth/login', { body: { email, password: PASSWORD } })).status, 200);
  const second = await signup(after);
  await after.stop();
  const db = openDb(dir);
  assert.match(db.prepare('SELECT pass FROM users WHERE email = ?').get(email).pass, /^scrypt\$1024\$8\$1\$/);
  assert.match(db.prepare('SELECT pass FROM users WHERE email = ?').get(second.email).pass, /^scrypt\$2048\$4\$1\$/);
  db.close();
  assert.throws(() => createServer({ dataDir: dir, scrypt: { N: 1000 } }), /scrypt/);
});

test('the real default parameters (N=65536, r=8, p=2) hash and verify within the memory limit', async ctx => {
  assert.deepEqual(_internal.DEFAULT_SCRYPT, { N: 65536, r: 8, p: 2 });
  const dir = path.join(tmp, 'default');
  const app = await start({ dataDir: dir, scrypt: undefined });
  const email = freshEmail();
  const t0 = Date.now();
  const r = await app.call('POST', '/api/auth/signup', { body: { email, password: PASSWORD } });
  assert.equal(r.status, 201, r.text);
  assert.equal((await app.call('POST', '/api/auth/login', { body: { email, password: PASSWORD } })).status, 200);
  assert.equal((await app.call('POST', '/api/auth/login', { body: { email, password: 'wrong password' } })).status, 401);
  ctx.diagnostic(`three default scrypt runs took ${Date.now() - t0} ms`);
  await app.stop();
  const db = openDb(dir);
  assert.match(db.prepare('SELECT pass FROM users WHERE email = ?').get(email).pass, /^scrypt\$65536\$8\$2\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==$/);
  db.close();
});

test('at most two password hashes run at once; the rest wait their turn', async () => {
  const run = _internal.limitConcurrency(2);
  let active = 0, peak = 0;
  const job = i => run(async () => {
    active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 10));
    active--;
    if (i === 3) throw new Error('job failed');
    return i;
  });
  const results = await Promise.allSettled([0, 1, 2, 3, 4, 5].map(job));
  assert.equal(peak, 2);
  assert.deepEqual(results.map(r => r.status === 'fulfilled' ? r.value : 'failed'), [0, 1, 2, 'failed', 4, 5]);
});

test('a database made by the previous version is migrated in place and its trips still work', async () => {
  const dir = path.join(tmp, 'old');
  fs.mkdirSync(dir);
  const id = 'oldtrip000000001', key = 'k'.repeat(24);
  const state = { name: 'Old trip', createdAt: '2026-11-01T00:00:00.000Z', bankerId: 'nico0001', gcash: { name: '', number: '', qr: '' },
    people: [{ id: 'nico0001', name: 'Nico' }, { id: 'ana00001', name: 'Ana' }], meals: [], payments: [] };
  let db = openDb(dir);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`CREATE TABLE trips (
    id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  db.prepare('INSERT INTO trips (id, key_hash, state, version, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, crypto.createHash('sha256').update(key).digest('hex'), JSON.stringify(state), 3, Date.now());
  db.close();

  let app = await start({ dataDir: dir });
  let r = await app.call('GET', `/api/trips/${id}`, { key });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.owner, r.json.account, r.json.version], [true, 'none', 3]);
  assert.deepEqual(r.json.state.claims, []);
  r = await app.call('POST', `/api/trips/${id}/ops`, { body: { ops: [{ type: 'trip', name: 'Old trip, renamed' }] }, key });
  assert.equal(r.status, 200, r.text);
  const { token } = await signup(app);
  assert.equal((await app.call('POST', `/api/trips/${id}/claim`, { cookie: token, key })).status, 200);
  await app.stop();

  db = openDb(dir);
  assert.ok(db.prepare('PRAGMA table_info(trips)').all().some(c => c.name === 'owner_user_id'));
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(x => x.name), ['meta', 'push_subs', 'sessions', 'trips', 'users']); // meta and push_subs: SPEC5
  db.close();

  app = await start({ dataDir: dir }); // starting again on a migrated file changes nothing
  r = await app.call('GET', `/api/trips/${id}`, { cookie: token });
  assert.deepEqual([r.json.owner, r.json.account, r.json.state.name], [true, 'mine', 'Old trip, renamed']);
  assert.deepEqual((await app.call('GET', '/api/me', { cookie: token })).json.trips.map(x => [x.id, x.name]), [[id, 'Old trip, renamed']]);
  await app.stop();
});

test('friends keep full friend access with no cookie, including the live stream', async () => {
  const { token } = await signup();
  const t = await newTrip(main, token);
  const ana = t.state.people[1].id;
  let r = await main.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [{ type: 'claim', id: 'claim001', pid: ana, amount: 1000, method: 'gcash', at: '2026-12-18' }] } });
  assert.equal(r.status, 200, r.text);
  r = await main.call('GET', `/api/trips/${t.id}`);
  assert.deepEqual([r.status, r.json.owner], [200, false]);
  const res = await fetch(`${main.url}/api/trips/${t.id}/events`);
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /^data: \{"version":2/);
  await reader.cancel();
});

'use strict';
/* Push notifications (SPEC5.md). No test touches the network: every server here gets a pushSender that records
   what would have been sent, and the debounce delays are cut to a few milliseconds. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createServer, _internal } = require('../server.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alip-push-'));
const publicDir = path.join(tmp, 'public');
fs.mkdirSync(publicDir);
fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>fixture</title>');

const BAD_DEVICE = 'That device cannot get notifications from Alip.';
const OWNER_ONLY = 'Only the person who pays the bills can do that.';
const READY_MS = 60, TALLY_MS = 40;
const FAST_RATES = { create: [1e4, 3600e3], ops: [1e4, 300e3], subscribe: [1e4, 3600e3] };

/* Records every push the server would send. `behaviour` decides what the push service answers. */
function recorder() {
  const sent = [];
  let behaviour = () => Promise.resolve({ statusCode: 201 });
  return {
    sent,
    fn: (sub, payload, options) => { sent.push({ endpoint: sub.endpoint, sub, payload, json: JSON.parse(payload), options }); return behaviour(sub, payload, options); },
    set: b => { behaviour = b; },
    to: dev => sent.filter(s => s.endpoint === dev.endpoint),
  };
}

const responses = []; // every response body in this file, checked for the private key at the end
const open = [];
async function start(options = {}) {
  const rec = recorder();
  const dataDir = options.dataDir || path.join(tmp, 'd' + crypto.randomBytes(4).toString('hex'));
  const server = createServer(Object.assign({ dataDir, publicDir, rate: FAST_RATES, pushSender: rec.fn,
    expenseReadyMs: READY_MS, tallyDoneMs: TALLY_MS }, options));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  open.push(server);
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    server, url, rec, dataDir, host: `127.0.0.1:${server.address().port}`,
    call: (...args) => request(url, ...args),
    stop: () => { open.splice(open.indexOf(server), 1); return server.stop(); },
  };
}
async function request(url, method, p, opts = {}) {
  const headers = Object.assign({}, opts.headers);
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.key) headers['x-alip-key'] = opts.key;
  const res = await fetch(url + p, { method, headers, body: opts.body === undefined ? undefined : (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) });
  const text = await res.text();
  responses.push(text);
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

let seq = 0;
/* A browser PushSubscription with real-shaped keys (a P-256 public key and 16 random bytes). */
function device(host = 'fcm.googleapis.com') {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: `https://${host}/fcm/send/dev${++seq}-${crypto.randomBytes(6).toString('hex')}`,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
  };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(check, what, ms = 2000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (check()) return; await wait(5); }
  assert.fail('timed out waiting for ' + what);
}
const rows = (dataDir, sql, ...args) => {
  const db = new DatabaseSync(path.join(dataDir, 'alip.db'));
  try { return db.prepare(sql).all(...args).map(r => Object.assign({}, r)); } finally { db.close(); }
};

/* A trip with Nico (payer), Ana and Ben, and helpers bound to it. */
async function setup(app) {
  const r = await app.call('POST', '/api/trips', { body: { name: 'Cebu', me: 'Nico', friends: ['Ana', 'Ben'] } });
  assert.equal(r.status, 201, r.text);
  const { id, key, state } = r.json;
  const [nico, ana, ben] = state.people.map(p => p.id);
  const sub = async (dev, pid, opts = {}) => {
    const res = await app.call('POST', `/api/trips/${id}/push`, Object.assign({ body: pid === undefined ? { subscription: dev } : { subscription: dev, pid } }, opts));
    assert.equal(res.status, 200, res.text);
    return res.json;
  };
  const ops = async (list, asOwner) => {
    const res = await app.call('POST', `/api/trips/${id}/ops`, { body: { ops: list }, key: asOwner ? key : undefined });
    assert.equal(res.status, 200, res.text);
    return res.json;
  };
  return { id, key, nico, ana, ben, sub, ops };
}
const fare = (mealId, total) => [
  { type: 'mealAdd', id: mealId, name: 'Fare', at: '2026-12-18', kind: 'fare' },
  { type: 'mealSet', meal: mealId, evenTotal: total },
];

let main;
test.before(async () => { main = await start(); });
test.after(async () => {
  for (const s of [...open]) await s.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the public key is base64url, stable across restarts on the same data folder, and stored once', async () => {
  const dataDir = path.join(tmp, 'keys');
  let app = await start({ dataDir });
  const first = await app.call('GET', '/api/push/key');
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first.json), ['key']);
  assert.match(first.json.key, /^[A-Za-z0-9_-]{87}$/); // 65-byte uncompressed P-256 point
  await app.stop();
  app = await start({ dataDir });
  const second = await app.call('GET', '/api/push/key');
  assert.equal(second.json.key, first.json.key);
  await app.stop();
  const meta = rows(dataDir, 'SELECT key, value FROM meta');
  assert.equal(meta.length, 1);
  assert.equal(JSON.parse(meta[0].value).publicKey, first.json.key);
  assert.equal((await main.call('POST', '/api/push/key')).status, 405);
});

test('endpoints: only https push-service hosts on a dot boundary, default port, no credentials, no IP literals', () => {
  const accepted = [
    'https://fcm.googleapis.com/fcm/send/abc:APA91bHx-y_z',
    'https://web.push.apple.com/QGxkYXRh-ZGF0YQ',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABn',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAABx%2bY%3d',
    'https://FCM.GoogleAPIs.com/fcm/send/upper',            // hostnames are case-insensitive
    'https://fcm.googleapis.com:443/fcm/send/explicit-443', // the default port written out
  ];
  const refused = [
    'http://fcm.googleapis.com/fcm/send/x', 'wss://fcm.googleapis.com/x', 'ftp://fcm.googleapis.com/x', 'javascript:alert(1)',
    'https://127.0.0.1/x', 'https://[::1]/x', 'https://[::ffff:127.0.0.1]/x', 'https://2130706433/x', 'https://0x7f.1/x', 'https://10.0.0.1/x',
    'https://localhost/x', 'https://localhost:3000/x',
    'https://user:pass@fcm.googleapis.com/x', 'https://user@fcm.googleapis.com/x', 'https://:pass@fcm.googleapis.com/x',
    'https://example.com/fcm.googleapis.com', 'https://evil.com/x?.googleapis.com', 'https://evil.com#.googleapis.com',
    'https://evilgoogleapis.com/x', 'https://googleapis.com/x', 'https://evil-push.apple.com.evil.com/x',
    'https://storage.googleapis.com/bucket/x', 'https://x.fcm.googleapis.com/x', 'https://push.services.mozilla.net/wpush/v1/abc', 'https://db5.notify.microsoft.com/w/?token=abc', 'https://evil.windows.com/x', 'https://evil.mozilla.com/x',
    'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com./x', 'https://fcm.googleapis.com%2eevil.com/x',
    'https://evil.com\\@fcm.googleapis.com/x', 'https://notmozilla.com/x', 'https://mozilla.net/x',
    'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com:0/x',
    ' https://fcm.googleapis.com/x', 'https://fcm.googleapis.com/x\n', 'https://fcm.google\tapis.com/x', 'https://fcm.googleapis.com\u3002evil.com/x',
    'https://fcm.googleapis.com/' + 'a'.repeat(1000), '', 'not a url', 42, null, undefined, {}, ['https://fcm.googleapis.com/x'],
  ];
  for (const e of accepted) assert.equal(_internal.checkEndpoint(e), e, 'accepted unchanged: ' + e);
  for (const e of refused) assert.equal(_internal.checkEndpoint(e), null, 'refused: ' + JSON.stringify(e));
});

test('subscribing refuses every bad endpoint and bad keys with the plain message, and stores nothing', async () => {
  const t = await setup(main);
  const good = device();
  const shapes = [
    { endpoint: 'http://fcm.googleapis.com/fcm/send/x', keys: good.keys },
    { endpoint: 'https://127.0.0.1/x', keys: good.keys },
    { endpoint: 'https://[::1]/x', keys: good.keys },
    { endpoint: 'https://localhost/x', keys: good.keys },
    { endpoint: 'https://user:pass@fcm.googleapis.com/x', keys: good.keys },
    { endpoint: 'https://example.com/x', keys: good.keys },
    { endpoint: 'https://evilgoogleapis.com/x', keys: good.keys },
    { endpoint: 'https://fcm.googleapis.com:8443/x', keys: good.keys },
    { endpoint: good.endpoint, keys: { p256dh: good.keys.p256dh.slice(0, 60), auth: good.keys.auth } },
    { endpoint: good.endpoint, keys: { p256dh: good.keys.p256dh, auth: 'a'.repeat(40) } },
    { endpoint: good.endpoint, keys: { p256dh: good.keys.p256dh.slice(0, 86) + '/', auth: good.keys.auth } },
    { endpoint: good.endpoint, keys: { p256dh: good.keys.p256dh, auth: good.keys.auth.slice(0, 21) + '+' } },
    { endpoint: good.endpoint },
    { endpoint: good.endpoint, keys: 'x' },
    'x', null,
  ];
  for (const subscription of shapes) {
    const r = await main.call('POST', `/api/trips/${t.id}/push`, { body: { subscription, pid: t.ana } });
    assert.equal(r.status, 400, JSON.stringify(subscription).slice(0, 80));
    assert.deepEqual(r.json, { error: BAD_DEVICE });
  }
  assert.equal((await main.call('POST', `/api/trips/${t.id}/push`, { body: { pid: t.ana } })).status, 400);
  assert.deepEqual(rows(main.dataDir, 'SELECT * FROM push_subs WHERE trip_id = ?', t.id), []);
});

test('subscribe as a friend (any pid on the trip) and as the owner; no pid without owner rights is 403; unknown pid 400', async () => {
  const t = await setup(main);
  const [phoneAna, phoneOwner] = [device(), device('web.push.apple.com')];
  assert.deepEqual(await t.sub(phoneAna, t.ana), { ok: true, role: t.ana });
  assert.deepEqual(await t.sub(phoneOwner, undefined, { key: t.key }), { ok: true, role: 'owner' });
  let r = await main.call('POST', `/api/trips/${t.id}/push`, { body: { subscription: device() } });
  assert.deepEqual([r.status, r.json.error], [403, OWNER_ONLY]);
  r = await main.call('POST', `/api/trips/${t.id}/push`, { body: { subscription: device() }, key: 'z'.repeat(24) });
  assert.equal(r.status, 403);
  for (const pid of ['zzzzzzzz', 'owner', 42, true]) {
    r = await main.call('POST', `/api/trips/${t.id}/push`, { body: { subscription: device(), pid } });
    assert.equal(r.status, 400, String(pid));
  }
  r = await main.call('POST', '/api/trips/zzzzzzzzzzzzzzzz/push', { body: { subscription: device(), pid: t.ana } });
  assert.equal(r.status, 404);
  const stored = rows(main.dataDir, 'SELECT endpoint, role, p256dh, auth, origin FROM push_subs WHERE trip_id = ?', t.id);
  assert.deepEqual(stored.map(x => [x.endpoint, x.role]).sort(), [[phoneAna.endpoint, t.ana], [phoneOwner.endpoint, 'owner']].sort());
  assert.ok(stored.every(x => x.origin === `https://${main.host}`));
  assert.equal(stored.find(x => x.role === t.ana).p256dh, phoneAna.keys.p256dh);
});

test('subscribing again upserts on (endpoint, trip): one row, and the role moves to the new person', async () => {
  const t = await setup(main);
  const phone = device();
  await t.sub(phone, t.ana);
  await t.sub(phone, t.ana);
  assert.deepEqual(rows(main.dataDir, 'SELECT role FROM push_subs WHERE trip_id = ?', t.id), [{ role: t.ana }]);
  await t.sub(phone, t.ben); // "Not you?": the same phone is now Ben
  assert.deepEqual(rows(main.dataDir, 'SELECT role FROM push_subs WHERE trip_id = ?', t.id), [{ role: t.ben }]);
  const other = await setup(main); // the same phone on another trip is a separate row
  await other.sub(phone, other.ana);
  assert.equal(rows(main.dataDir, 'SELECT COUNT(*) AS n FROM push_subs WHERE endpoint = ?', phone.endpoint)[0].n, 2);
});

test('a role keeps its newest 20 phones; the oldest is replaced', async () => {
  const t = await setup(main);
  const phones = Array.from({ length: 21 }, () => device());
  for (const p of phones) await t.sub(p, t.ana);
  const left = rows(main.dataDir, 'SELECT endpoint FROM push_subs WHERE trip_id = ? AND role = ?', t.id, t.ana).map(x => x.endpoint);
  assert.equal(left.length, 20);
  assert.ok(!left.includes(phones[0].endpoint));
  assert.ok(left.includes(phones[20].endpoint));
});

test('unsubscribe is 204 whether or not the phone was subscribed, and that phone gets nothing more', async () => {
  const t = await setup(main);
  const phone = device();
  await t.sub(phone, t.ana);
  for (let i = 0; i < 2; i++) {
    const r = await main.call('DELETE', `/api/trips/${t.id}/push`, { body: { endpoint: phone.endpoint } });
    assert.equal(r.status, 204);
  }
  assert.deepEqual(rows(main.dataDir, 'SELECT * FROM push_subs WHERE trip_id = ?', t.id), []);
  assert.equal((await main.call('DELETE', `/api/trips/${t.id}/push`, { body: { endpoint: 7 } })).status, 400);
  await t.ops([{ type: 'payAdd', id: 'pay00001', pid: t.ana, amount: 100, method: 'cash', at: 'x' }], true);
  await wait(30);
  assert.equal(main.rec.to(phone).length, 0);
});

test('a claim sends exactly one push to the owner phone and none to the claimer; payload shape, size and options', async () => {
  const t = await setup(main);
  const owner = device(), ana = device(), ben = device();
  await t.sub(owner, undefined, { key: t.key });
  await t.sub(ana, t.ana);
  await t.sub(ben, t.ben);
  await t.ops(fare('fare0001', 30000), true);
  await waitFor(() => main.rec.to(ana).length === 1, 'expense ready'); // so the claim is the only thing in flight
  const r = await main.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [
    { type: 'claim', id: 'claim001', pid: t.ana, amount: 10000, method: 'gcash', at: 'x', parts: [{ meal: 'fare0001', amount: 10000 }] }] } });
  assert.equal(r.status, 200, r.text);
  await waitFor(() => main.rec.to(owner).length === 1, 'the owner push');
  await wait(READY_MS + 60); // past both debounce delays
  assert.equal(main.rec.to(owner).length, 1);
  assert.equal(main.rec.to(ana).length, 1, 'the claimer is not told about their own claim');
  assert.equal(main.rec.to(ben).length, 1, 'Ben only had the expense-ready push');
  const push = main.rec.to(owner)[0];
  assert.deepEqual(Object.keys(push.json).sort(), ['body', 'tag', 'title', 'url']);
  assert.deepEqual(push.json, { title: 'Ana says they sent ₱100', body: 'For Fare. Check your GCash, then confirm.', tag: 'claim-' + t.ana, url: `https://${main.host}/t/${t.id}` });
  assert.ok(Buffer.byteLength(push.payload) < 2048);
  assert.deepEqual(push.sub, { endpoint: owner.endpoint, keys: owner.keys });
  assert.equal(push.options.TTL, 86400);
  assert.equal(push.options.urgency, 'normal');
  assert.equal(push.options.vapidDetails.subject, `https://${main.host}`);
  assert.equal(push.options.vapidDetails.publicKey, (await main.call('GET', '/api/push/key')).json.key);
});

test('confirm and a recorded payment reach the friend; the owner who did it is never told', async () => {
  const t = await setup(main);
  const owner = device(), ana = device(), ben = device();
  await t.sub(owner, undefined, { key: t.key });
  await t.sub(ana, t.ana);
  await t.sub(ben, t.ben);
  await t.ops(fare('fare0001', 30000), true);
  await t.ops([{ type: 'claim', id: 'claim001', pid: t.ana, amount: 10000, method: 'gcash', at: 'x' }], false);
  await waitFor(() => main.rec.to(owner).length === 1, 'the claim push');
  await t.ops([{ type: 'claimConfirm', id: 'claim001' }, { type: 'payAdd', id: 'pay00001', pid: t.ben, amount: 5000, method: 'cash', at: 'x' }], true);
  await waitFor(() => main.rec.to(ana).some(s => /confirmed your ₱100/.test(s.json.title)) && main.rec.to(ben).some(s => /recorded ₱50 from you/.test(s.json.title)), 'confirm and payment pushes');
  // The owner sends a claim for Ana (owners may send any op): it would tell "owner", which is the actor.
  await t.ops([{ type: 'claim', id: 'claim002', pid: t.ana, amount: 100, method: 'cash', at: 'x' }], true);
  await wait(READY_MS + 60);
  assert.equal(main.rec.to(owner).length, 1, 'only the friend\'s claim reached the owner');
  assert.equal(main.rec.to(ana).filter(s => /confirmed/.test(s.json.title)).length, 1);
  assert.equal(main.rec.to(ben).filter(s => /recorded/.test(s.json.title)).length, 1);
});

test('"expense ready" fires once after the delay, however many edits land in the window', async () => {
  const t = await setup(main);
  const owner = device(), ana = device(), ben = device();
  await t.sub(owner, undefined, { key: t.key });
  await t.sub(ana, t.ana);
  await t.sub(ben, t.ben);
  await t.ops([{ type: 'mealAdd', id: 'fare0001', name: 'Fare', at: '2026-12-18', kind: 'fare' }], true);
  await t.ops([{ type: 'mealSet', meal: 'fare0001', evenTotal: 10000 }], true);
  await t.ops([{ type: 'mealSet', meal: 'fare0001', evenTotal: 30000 }], true);
  assert.equal(main.rec.to(ana).length, 0, 'nothing before the delay');
  await waitFor(() => main.rec.to(ana).length === 1 && main.rec.to(ben).length === 1, 'expense ready');
  await wait(READY_MS * 2);
  assert.equal(main.rec.to(ana).length, 1);
  assert.equal(main.rec.to(ana)[0].json.body, 'Your share is ₱100.', 'sent with the state as it is when the timer fires');
  assert.equal(main.rec.to(owner).length, 0, 'the owner made it and is not told');
  // A later edit to the same expense within the hour does not tell anyone again...
  await t.ops([{ type: 'mealSet', meal: 'fare0001', evenTotal: 60000 }], true);
  await wait(READY_MS * 3);
  assert.equal(main.rec.to(ana).length, 1);
  // ...but a new expense always does.
  await t.ops(fare('fare0002', 9000), true);
  await waitFor(() => main.rec.to(ana).length === 2, 'the second expense');
  assert.equal(main.rec.to(ana)[1].json.body, 'Your share is ₱30.');
});

test('"tally done" fires once to the owner after the friend stops, never to the friend', async () => {
  const t = await setup(main);
  const owner = device(), ana = device();
  await t.sub(owner, undefined, { key: t.key });
  await t.sub(ana, t.ana);
  await t.ops([{ type: 'mealAdd', id: 'dine0001', name: 'Dine', at: '2026-12-18', kind: 'dine' },
    { type: 'itemAdd', meal: 'dine0001', id: 'rice0001', name: 'Rice', price: 1500 }], true);
  await waitFor(() => main.rec.to(ana).length === 1, 'expense ready for the dine');
  for (const n of [1, 2, 3]) await t.ops([{ type: 'qty', meal: 'dine0001', pid: t.ana, item: 'rice0001', n }], false);
  await waitFor(() => main.rec.to(owner).length === 1, 'tally done');
  await wait(Math.max(TALLY_MS, READY_MS) * 3);
  const done = main.rec.to(owner);
  assert.equal(done.length, 1);
  assert.deepEqual([done[0].json.title, done[0].json.body], ['Ana filled in Dine', '₱45 on their tab.']);
  assert.equal(main.rec.to(ana).length, 1, 'only the earlier expense-ready push; a friend\'s tally starts no expense-ready');
});

test('a 410 or 404 from the push service deletes the subscription; other failures keep it; the request never fails', async () => {
  const app = await start();
  const t = await setup(app);
  const gone = device(), missing = device(), flaky = device(), broken = device();
  for (const d of [gone, missing, flaky, broken]) await t.sub(d, undefined, { key: t.key });
  const status = { [gone.endpoint]: 410, [missing.endpoint]: 404, [flaky.endpoint]: 500 };
  app.rec.set(sub => {
    if (sub.endpoint === broken.endpoint) throw new Error('sender blew up synchronously');
    return Promise.reject(Object.assign(new Error('push failed'), { statusCode: status[sub.endpoint] }));
  });
  const r = await app.call('POST', `/api/trips/${t.id}/ops`, { body: { ops: [{ type: 'claim', id: 'claim001', pid: t.ana, amount: 100, method: 'cash', at: 'x' }] } });
  assert.equal(r.status, 200, r.text);
  await waitFor(() => app.rec.sent.length === 4, 'four attempts');
  await wait(20);
  const left = rows(app.dataDir, 'SELECT endpoint FROM push_subs WHERE trip_id = ?', t.id).map(x => x.endpoint).sort();
  assert.deepEqual(left, [flaky.endpoint, broken.endpoint].sort());
  assert.equal((await app.call('GET', `/api/trips/${t.id}`)).status, 200, 'the server is fine');
  await app.stop();
});

test('remind: owner only, returns sent and missing, pushes to the phones of the people who owe', async () => {
  const t = await setup(main);
  const owner = device(), ana = device();
  await t.sub(owner, undefined, { key: t.key });
  await t.sub(ana, t.ana);
  await t.ops(fare('fare0001', 30000), true);
  let r = await main.call('POST', `/api/trips/${t.id}/remind`, { body: {} });
  assert.deepEqual([r.status, r.json.error], [403, OWNER_ONLY]);
  await waitFor(() => main.rec.to(ana).length === 1, 'expense ready');
  r = await main.call('POST', `/api/trips/${t.id}/remind`, { body: {}, key: t.key });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { sent: [t.ana], missing: [t.ben] });
  await waitFor(() => main.rec.to(ana).length === 2, 'the reminder');
  assert.deepEqual([main.rec.to(ana)[1].json.title, main.rec.to(ana)[1].json.body], ['You owe Nico ₱100', 'For Fare. Tap to pay.']);
  r = await main.call('POST', `/api/trips/${t.id}/remind`, { body: { pid: t.ben }, key: t.key });
  assert.deepEqual(r.json, { sent: [], missing: [t.ben] });
  r = await main.call('POST', `/api/trips/${t.id}/remind`, { key: t.key }); // an empty body means no pid
  assert.deepEqual(r.json, { sent: [t.ana], missing: [t.ben] });
  r = await main.call('POST', `/api/trips/${t.id}/remind`, { body: { pid: 'zzzzzzzz' }, key: t.key });
  assert.equal(r.status, 400);
  await t.ops([{ type: 'payAdd', id: 'pay00001', pid: t.ana, amount: 10000, method: 'gcash', at: 'x' }], true);
  r = await main.call('POST', `/api/trips/${t.id}/remind`, { body: { pid: t.ana }, key: t.key });
  assert.deepEqual(r.json, { sent: [], missing: [] }, 'Ana is square now');
  // Six reminders an hour per trip; the 403 above did not count, the 400 did. Five so far: one more, then 429.
  r = await main.call('POST', `/api/trips/${t.id}/remind`, { body: {}, key: t.key });
  assert.equal(r.status, 200);
  r = await main.call('POST', `/api/trips/${t.id}/remind`, { body: {}, key: t.key });
  assert.equal(r.status, 429);
  assert.equal(r.json.error, 'Too many tries. Wait a few minutes and try again.');
  await wait(20);
  assert.equal(main.rec.to(owner).length, 0, 'the owner is never reminded');
});

test('removing a person and deleting the trip remove their subscriptions', async () => {
  const t = await setup(main);
  const ana = device(), ben = device(), owner = device();
  await t.sub(ana, t.ana);
  await t.sub(ben, t.ben);
  await t.sub(owner, undefined, { key: t.key });
  await t.ops([{ type: 'personDel', pid: t.ana }], true);
  assert.deepEqual(rows(main.dataDir, 'SELECT role FROM push_subs WHERE trip_id = ?', t.id).map(x => x.role).sort(), [t.ben, 'owner'].sort());
  assert.equal((await main.call('DELETE', `/api/trips/${t.id}`, { key: t.key })).status, 204);
  assert.deepEqual(rows(main.dataDir, 'SELECT * FROM push_subs WHERE trip_id = ?', t.id), []);
});

test('at most 5 sends are in flight at once', async () => {
  const app = await start();
  const t = await setup(app);
  const phones = Array.from({ length: 12 }, () => device());
  for (const p of phones) await t.sub(p, undefined, { key: t.key });
  let active = 0, peak = 0;
  const release = [];
  app.rec.set(() => { active++; peak = Math.max(peak, active); return new Promise(r => release.push(() => { active--; r(); })); });
  await t.ops([{ type: 'claim', id: 'claim001', pid: t.ana, amount: 100, method: 'cash', at: 'x' }], false);
  await waitFor(() => release.length === 5, 'five in flight');
  await wait(30);
  assert.equal(app.rec.sent.length, 5);
  const until = Date.now() + 2000;
  while ((app.rec.sent.length < 12 || release.length) && Date.now() < until) { if (release.length) release.shift()(); await wait(1); }
  assert.equal(peak, 5);
  assert.equal(app.rec.sent.length, 12);
  await app.stop();
});

test('per phone at most N pushes an hour (40 by default); subscribing is rate limited per address', async () => {
  const app = await start({ rate: Object.assign({}, FAST_RATES, { pushPerSub: [2, 3600e3], subscribe: [3, 3600e3] }) });
  const t = await setup(app);
  const owner = device();
  await t.sub(owner, undefined, { key: t.key });
  for (let i = 1; i <= 3; i++) await t.ops([{ type: 'claim', id: 'claim00' + i, pid: t.ana, amount: 100 * i, method: 'cash', at: 'x' }], false);
  await waitFor(() => app.rec.to(owner).length === 2, 'two pushes');
  await wait(30);
  assert.equal(app.rec.to(owner).length, 2);
  await t.sub(device(), t.ana);
  await t.sub(device(), t.ana);
  const r = await app.call('POST', `/api/trips/${t.id}/push`, { body: { subscription: device(), pid: t.ana } });
  assert.equal(r.status, 429);
  await app.stop();
});

test('an https PUBLIC_URL sets the VAPID subject and the click target; anything else falls back to the Host', async () => {
  const app = await start({ publicUrl: 'https://alip.example.com/ignored/path' });
  const t = await setup(app);
  const owner = device();
  await t.sub(owner, undefined, { key: t.key });
  await t.ops([{ type: 'claim', id: 'claim001', pid: t.ana, amount: 100, method: 'cash', at: 'x' }], false);
  await waitFor(() => app.rec.to(owner).length === 1, 'the push');
  assert.equal(app.rec.to(owner)[0].json.url, `https://alip.example.com/t/${t.id}`);
  assert.equal(app.rec.to(owner)[0].options.vapidDetails.subject, 'https://alip.example.com');
  await app.stop();
  for (const publicUrl of ['http://alip.example.com', 'not a url', 'ftp://alip.example.com']) {
    const other = await start({ publicUrl });
    const u = await setup(other);
    const phone = device();
    await u.sub(phone, undefined, { key: u.key });
    await u.ops([{ type: 'claim', id: 'claim001', pid: u.ana, amount: 100, method: 'cash', at: 'x' }], false);
    await waitFor(() => other.rec.to(phone).length === 1, 'the push');
    assert.equal(other.rec.to(phone)[0].options.vapidDetails.subject, `https://${other.host}`, publicUrl);
    await other.stop();
  }
});

test('pending timers are cleared on stop and nothing is sent afterwards', async () => {
  const app = await start();
  const t = await setup(app);
  await t.sub(device(), t.ana);
  await t.ops(fare('fare0001', 30000), true);
  await app.stop();
  await wait(READY_MS * 3);
  assert.equal(app.rec.sent.length, 0);
});

test('the VAPID private key never appears in any response', () => {
  const privates = [];
  for (const dir of fs.readdirSync(tmp)) {
    if (!fs.existsSync(path.join(tmp, dir, 'alip.db'))) continue;
    for (const row of rows(path.join(tmp, dir), "SELECT value FROM meta WHERE key = 'vapid'")) privates.push(JSON.parse(row.value).privateKey);
  }
  assert.ok(privates.length >= 3);
  assert.ok(responses.length > 50);
  for (const key of privates) assert.ok(responses.every(text => !text.includes(key)));
});

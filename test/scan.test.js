'use strict';
/* Receipt scanning (SPEC6.md). No test touches the network: servers get a `scanner` option, and the one test that
   checks the real request shape replaces global fetch for api.anthropic.com only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createServer, normalizeScanReply, _internal } = require('../server.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alip-scan-'));
const publicDir = path.join(tmp, 'public');
fs.mkdirSync(publicDir);
fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>fixture</title>');

const KEY = 'sk-ant-test-' + crypto.randomBytes(12).toString('hex');
const OFF = 'Receipt scanning is not set up on this server.';
const PHOTO = 'Send a photo of the receipt.';
const TOO_LARGE = 'That photo is too large. Try again a little further away.';
const TOO_MANY = 'Too many scans for now. Type the items in instead.';
const FAILED = 'The receipt could not be read just now. Try again, or type the items in.';
const OWNER_ONLY = 'Only the person who pays the bills can do that.';
const FAST_RATES = { create: [1e4, 3600e3], ops: [1e4, 300e3], signup: [1e4, 3600e3] };
const GOOD_REPLY = JSON.stringify({ readable: true, items: [{ name: 'Chicken Inasal', qty: 2, unit_price: 129, line_total: 258 }],
  service_charge: 25.8, tax_added: 0, discount: 0, total: 283.8 });

/* A data URL whose bytes start like a real file of that type. `chars` pads the base64 part to about that length. */
const MAGIC = { 'image/jpeg': [0xff, 0xd8, 0xff, 0xe0], 'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/webp': [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBPVP8 ')] };
function image(type = 'image/jpeg', chars = 400) {
  const bytes = Buffer.concat([Buffer.from(MAGIC[type]), crypto.randomBytes(Math.max(0, Math.floor(chars / 4) * 3 - MAGIC[type].length))]);
  return `data:${type};base64,` + bytes.toString('base64');
}

/* Everything the server logs while this file runs, checked for the key at the end. */
const logs = [];
const original = { error: console.error, log: console.log, warn: console.warn };
for (const k of Object.keys(original)) console[k] = (...args) => { logs.push(args.map(String).join(' ')); };
const responses = [];

const open = [];
async function start(options = {}) {
  const calls = [];
  const server = createServer(Object.assign({ dataDir: path.join(tmp, 'd' + crypto.randomBytes(4).toString('hex')), publicDir,
    rate: FAST_RATES, scrypt: { N: 1024, r: 8, p: 1 }, anthropicKey: KEY,
    scanner: async (base64, mediaType) => { calls.push({ base64, mediaType }); return GOOD_REPLY; } }, options,
    { rate: Object.assign({}, FAST_RATES, options.rate) }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  open.push(server);
  const url = `http://127.0.0.1:${server.address().port}`;
  return { server, url, calls, call: (...args) => request(url, ...args) };
}
async function request(url, method, p, opts = {}) {
  const headers = Object.assign({}, opts.headers);
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.key) headers['x-alip-key'] = opts.key;
  if (opts.cookie) headers.cookie = 'alip_s=' + opts.cookie;
  const res = await fetch(url + p, { method, headers, body: opts.body === undefined ? undefined : (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) });
  const text = await res.text();
  responses.push(text, JSON.stringify([...res.headers]));
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}
async function newTrip(app, cookie) {
  const r = await app.call('POST', '/api/trips', { body: { name: 'Cebu', me: 'Nico', friends: ['Ana'] }, cookie });
  assert.equal(r.status, 201, r.text);
  return r.json;
}
const scan = (app, trip, body, key = trip.key) => app.call('POST', `/api/trips/${trip.id}/scan`, { key, body });

test.after(async () => {
  for (const s of open) await s.stop();
  Object.assign(console, original);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('without a key: /api/me says scan false and scanning is 503 even with a scanner', async () => {
  const app = await start({ anthropicKey: undefined });
  assert.deepEqual((await app.call('GET', '/api/me')).json, { user: null, trips: [], site: null, scan: false });
  const trip = await newTrip(app);
  const r = await scan(app, trip, { image: image() });
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, { error: OFF });
  assert.equal(app.calls.length, 0);
  for (const bad of ['', '   ', 'has a\nnewline']) {
    const off = await start({ anthropicKey: bad });
    assert.equal((await off.call('GET', '/api/me')).json.scan, false, JSON.stringify(bad));
  }
});

test('with a key: /api/me says scan true signed in or out', async () => {
  const app = await start();
  assert.deepEqual((await app.call('GET', '/api/me')).json, { user: null, trips: [], site: null, scan: true });
  const r = await app.call('POST', '/api/auth/signup', { body: { email: 'scan@example.test', password: 'correct horse battery' } });
  const token = /alip_s=([^;]+)/.exec(r.headers.get('set-cookie'))[1];
  const me = (await app.call('GET', '/api/me', { cookie: token })).json;
  assert.equal(me.scan, true);
  assert.deepEqual(me.user, { email: 'scan@example.test' });
});

test('the owner gets the normalised reading; the scanner gets the bare base64 and type; the trip is unchanged', async () => {
  const app = await start();
  const trip = await newTrip(app);
  for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
    const img = image(type);
    const r = await scan(app, trip, { image: img });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(r.json, { readable: true, items: [{ name: 'Chicken Inasal', price: 12900, qty: 2 }], extra: 2580, total: 28380 });
    assert.deepEqual(app.calls.at(-1), { base64: img.slice(img.indexOf(',') + 1), mediaType: type });
  }
  const after = await app.call('GET', `/api/trips/${trip.id}`);
  assert.equal(after.json.version, 1, 'a scan never changes the trip');
  assert.equal(after.json.state.meals.length, 0);
});

test('owner only: no key, a wrong key and another account are 403; the owner\'s session works', async () => {
  const app = await start();
  const trip = await newTrip(app);
  for (const key of [null, 'a'.repeat(24), 'not-a-key']) {
    const r = await scan(app, trip, { image: image() }, key);
    assert.equal(r.status, 403);
    assert.deepEqual(r.json, { error: OWNER_ONLY });
  }
  const signup = async email => {
    const r = await app.call('POST', '/api/auth/signup', { body: { email, password: 'correct horse battery' } });
    return /alip_s=([^;]+)/.exec(r.headers.get('set-cookie'))[1];
  };
  const mine = await signup('mine@example.test'), other = await signup('other@example.test');
  const owned = await newTrip(app, mine);
  assert.equal((await app.call('POST', `/api/trips/${owned.id}/scan`, { cookie: other, body: { image: image() } })).status, 403);
  assert.equal((await app.call('POST', `/api/trips/${owned.id}/scan`, { cookie: mine, body: { image: image() } })).status, 200);
  assert.equal((await app.call('POST', '/api/trips/zzzzzzzzzzzzzzzz/scan', { key: trip.key, body: { image: image() } })).status, 404);
  assert.equal((await app.call('GET', `/api/trips/${trip.id}/scan`, { key: trip.key })).status, 405);
  assert.equal(app.calls.length, 1, 'only the owner reached the scanner');
});

test('missing, malformed and oversized images are 400 and never reach the scanner', async () => {
  const app = await start();
  const trip = await newTrip(app);
  const jpeg = image();
  const b64 = jpeg.slice(jpeg.indexOf(',') + 1);
  const bad = [
    {}, { image: null }, { image: 42 }, { image: [jpeg] }, { image: '' }, { image: b64 },
    { image: 'data:image/gif;base64,' + b64 }, { image: 'data:image/svg+xml;base64,' + b64 }, { image: 'data:image/jpeg,' + b64 },
    { image: 'data:image/jpeg;charset=utf-8;base64,' + b64 }, { image: 'DATA:IMAGE/JPEG;BASE64,' + b64 },
    { image: 'data:image/jpeg;base64,' }, { image: 'data:image/jpeg;base64,' + b64.slice(1) },
    { image: 'data:image/jpeg;base64,' + b64.slice(0, -4) + 'ab-_' }, { image: 'data:image/jpeg;base64,' + b64.slice(0, -4) + 'a=b=' },
    { image: 'data:image/jpeg;base64,' + b64 + '\n' }, { image: 'data:image/jpeg;base64, ' + b64.slice(1) },
    { image: 'data:image/png;base64,' + b64 }, // says png, is a jpeg
    { image: 'data:image/jpeg;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') },
  ];
  for (const body of bad) {
    const r = await scan(app, trip, body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
    assert.deepEqual(r.json, { error: PHOTO });
  }
  assert.equal((await app.call('POST', `/api/trips/${trip.id}/scan`, { key: trip.key, body: 'not json' })).status, 400);
  // 1,500,000 base64 chars is the most allowed; one block more is too large, and so is anything past the 2 MB body.
  const max = image('image/jpeg', 1500000);
  assert.equal(max.length - max.indexOf(',') - 1, 1500000);
  assert.equal((await scan(app, trip, { image: max })).status, 200);
  for (const body of [{ image: image('image/jpeg', 1500004) }, { image: image('image/jpeg', 1900000) }, { image: image('image/jpeg', 2200000) }]) {
    const r = await scan(app, trip, body);
    assert.equal(r.status, 400);
    assert.deepEqual(r.json, { error: TOO_LARGE });
  }
  assert.equal(app.calls.length, 1);
});

test('every other route keeps its old body limit', async () => {
  const app = await start();
  const trip = await newTrip(app);
  const big = 'x'.repeat(500 * 1024);
  for (const [method, p, key] of [['POST', `/api/trips/${trip.id}/ops`, trip.key], ['POST', '/api/trips'], ['POST', `/api/trips/${trip.id}/push`, trip.key],
    ['POST', `/api/trips/${trip.id}/remind`, trip.key], ['POST', '/api/auth/signup']]) {
    const r = await app.call(method, p, { key, body: JSON.stringify({ name: big }) });
    assert.equal(r.status, 413, p);
  }
});

test('normaliser: a good reply, and one wrapped in a code fence or prose', () => {
  const want = { readable: true, items: [{ name: 'Chicken Inasal', price: 12900, qty: 2 }], extra: 2580, total: 28380 };
  assert.deepEqual(normalizeScanReply(GOOD_REPLY), want);
  assert.deepEqual(normalizeScanReply('```json\n' + GOOD_REPLY + '\n```'), want);
  assert.deepEqual(normalizeScanReply('Here is the receipt as JSON: ' + GOOD_REPLY + ' Hope this helps :}'), null, 'a stray brace after it breaks the parse');
  assert.deepEqual(normalizeScanReply('Here is the receipt as JSON:\n' + GOOD_REPLY + '\nHope this helps.'), want);
  assert.equal(_internal.normalizeScanReply, normalizeScanReply);
});

test('normaliser: unparseable replies are null (the 502 case)', () => {
  for (const text of [undefined, null, 42, '', 'no json here', '}{', '{"readable": true', '{readable: true}', '{"a": 1} trailing }']) {
    assert.equal(normalizeScanReply(text), null, String(text));
  }
});

test('normaliser: junk numbers, names and items are dropped or defaulted', () => {
  const r = normalizeScanReply(JSON.stringify({ readable: true, items: [
    { name: '  Halo   halo\n\tspecial ', qty: 2.4, unit_price: 95.5 },
    { name: 'Qty rounds and falls back', qty: 150, unit_price: 10 },
    { name: 'String qty', qty: '3', unit_price: 10 },
    { name: 'Rounded price', unit_price: 12.345 },
    { name: 'x'.repeat(80), unit_price: 1 },
    { name: 'Zero price', unit_price: 0 },
    { name: 'Negative price', unit_price: -5, line_total: -5 },
    { name: 'String price', unit_price: '129.00' },
    { name: 'Huge price', unit_price: 2e6 },
    { name: 'Tiny price', unit_price: 0.004 },
    { name: '', unit_price: 10 }, { name: '   ', unit_price: 10 }, { name: 42, unit_price: 10 }, { unit_price: 10 },
    null, 'Rice', [1, 2], { name: 'Bell\u0007 \u2028pepper', unit_price: 1 },
  ], service_charge: 'ten', tax_added: Infinity, discount: null, total: '258' }));
  assert.deepEqual(r, { readable: true, items: [
    { name: 'Halo halo special', price: 9550, qty: 2 },
    { name: 'Qty rounds and falls back', price: 1000, qty: 1 },
    { name: 'String qty', price: 1000, qty: 1 },
    { name: 'Rounded price', price: 1235, qty: 1 },
    { name: 'x'.repeat(60), price: 100, qty: 1 },
    { name: 'Bell pepper', price: 100, qty: 1 },
  ], extra: 0, total: 0 });
  // Caps: price at most 100,000,000 centavos survives; extra and total are capped there.
  const capped = normalizeScanReply(JSON.stringify({ items: [{ name: 'Max', unit_price: 1e6 }], service_charge: 5e9, total: 5e9 }));
  assert.deepEqual(capped, { readable: true, items: [{ name: 'Max', price: 100000000, qty: 1 }], extra: 100000000, total: 100000000 });
  // A name cut at 60 characters never splits an emoji in half.
  const emoji = normalizeScanReply(JSON.stringify({ items: [{ name: 'a'.repeat(59) + '\u{1F357}\u{1F357}', unit_price: 1 }] }));
  assert.equal(emoji.items[0].name, 'a'.repeat(59) + '\u{1F357}');
});

test('normaliser: missing unit_price uses line_total divided by qty', () => {
  const r = normalizeScanReply(JSON.stringify({ items: [
    { name: 'Pancit', qty: 3, line_total: 450 },
    { name: 'Odd split', qty: 3, line_total: 100 },
    { name: 'Zero unit', qty: 2, unit_price: 0, line_total: 90 },
    { name: 'No prices', qty: 2 },
  ], total: 640 }));
  assert.deepEqual(r.items, [{ name: 'Pancit', price: 15000, qty: 3 }, { name: 'Odd split', price: 3333, qty: 3 }, { name: 'Zero unit', price: 4500, qty: 2 }]);
  assert.equal(r.total, 64000);
});

test('normaliser: extra is service plus tax minus discount, never below 0', () => {
  const extra = (sc, tax, disc) => normalizeScanReply(JSON.stringify({ items: [{ name: 'A', unit_price: 100 }], service_charge: sc, tax_added: tax, discount: disc })).extra;
  assert.equal(extra(10, 12, 0), 2200);
  assert.equal(extra(10, 12, 2.5), 1950);
  assert.equal(extra(10, 0, 50), 0, 'a discount bigger than the charges gives 0, not a negative extra');
  assert.equal(extra(0, 0, 20), 0);
  assert.equal(extra(10, 12, -2.5), 1950, 'a discount written as a negative number is still taken off');
  assert.equal(extra(-30, 0, 0), 0);
  assert.equal(extra(0.1, 0.2, 0), 30);
  const neg = normalizeScanReply(JSON.stringify({ items: [{ name: 'A', unit_price: 100 }], total: -50 }));
  assert.equal(neg.total, 0);
});

test('normaliser: more than 60 items keeps the first 60', () => {
  const items = Array.from({ length: 75 }, (_, i) => ({ name: 'Item ' + (i + 1), unit_price: i + 1 }));
  const r = normalizeScanReply(JSON.stringify({ readable: true, items }));
  assert.equal(r.items.length, 60);
  assert.equal(r.items[59].name, 'Item 60');
});

test('normaliser: unreadable when the model says so or no item survives', () => {
  const none = { readable: false, items: [], extra: 0, total: 0 };
  assert.deepEqual(normalizeScanReply('{"readable": false, "items": [], "service_charge": 0, "tax_added": 0, "discount": 0, "total": 0}'), none);
  assert.deepEqual(normalizeScanReply(JSON.stringify({ readable: false, items: [{ name: 'A', unit_price: 1 }], total: 5 })), none);
  assert.deepEqual(normalizeScanReply(JSON.stringify({ readable: true, items: [{ name: 'A', unit_price: 0 }], total: 5 })), none);
  assert.deepEqual(normalizeScanReply(JSON.stringify({ readable: true, items: 'lots', total: 5 })), none);
  assert.deepEqual(normalizeScanReply('{}'), none);
});

test('rate limits: per trip and per IP, 429 with the scan message', async () => {
  const app = await start({ rate: { scanTrip: [2, 3600e3], scanIp: [3, 86400e3] } });
  const a = await newTrip(app), b = await newTrip(app);
  assert.equal((await scan(app, a, { image: image() })).status, 200);
  assert.equal((await scan(app, a, { image: image() })).status, 200);
  const r = await scan(app, a, { image: image() });
  assert.equal(r.status, 429);
  assert.deepEqual(r.json, { error: TOO_MANY });
  assert.equal((await scan(app, b, { image: image() })).status, 200, 'another trip has its own hourly allowance');
  assert.equal((await scan(app, b, { image: image() })).status, 429, 'but this IP has used its day');
  assert.equal(app.calls.length, 3);
  // The defaults are the spec's: 12 an hour per trip, 40 a day per IP.
  const defaults = await start({ rate: {} });
  const t = await newTrip(defaults);
  for (let i = 0; i < 12; i++) assert.equal((await scan(defaults, t, { image: image() })).status, 200);
  assert.equal((await scan(defaults, t, { image: image() })).status, 429);
});

test('a failing, slow or unparseable scanner gives 502 and logs only a status', async () => {
  const cases = [
    async () => { throw new Error('boom ' + KEY); },
    async () => { const e = new Error('rate limited ' + KEY); e.scanStatus = 529; throw e; },
    () => new Promise(() => {}), // never answers: the timeout ends it
    async () => 'I cannot help with that.',
    async () => '{"readable": true, "items": [',
    async () => 42,
  ];
  for (const scanner of cases) {
    const app = await start({ scanner, scanTimeoutMs: 80 });
    const trip = await newTrip(app);
    const before = logs.length;
    const r = await scan(app, trip, { image: image() });
    assert.equal(r.status, 502);
    assert.deepEqual(r.json, { error: FAILED });
    const lines = logs.slice(before);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^Receipt scan failed: (no response|unreadable reply|529)$/);
  }
});

test('the timeout aborts the signal the scanner was given', async () => {
  let signal;
  const app = await start({ scanTimeoutMs: 50, scanner: (b, t, s) => { signal = s; return new Promise(() => {}); } });
  const trip = await newTrip(app);
  assert.equal((await scan(app, trip, { image: image() })).status, 502);
  assert.equal(signal.aborted, true);
});

test('at most 2 scans run at once; the rest wait their turn', async () => {
  let active = 0, peak = 0;
  const app = await start({ scanner: async () => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 60)); active--; return GOOD_REPLY; } });
  const trips = await Promise.all([1, 2, 3, 4, 5].map(() => newTrip(app)));
  const results = await Promise.all(trips.map(t => scan(app, t, { image: image() })));
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200]);
  assert.equal(peak, 2);
});

test('the real call: one POST to the Messages API in the exact SPEC6 shape, redirects refused', async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  let answer = () => new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant',
    content: [{ type: 'text', text: '{"readable": true, "items": [{"name": "Sisig", "qty": 1, ' }, { type: 'thinking', thinking: '{' },
      { type: 'text', text: '"unit_price": 199, "line_total": 199}], "total": 199}' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, init);
    seen.push({ url: String(url), init });
    return answer();
  };
  try {
    const app = await start({ scanner: undefined, scanModel: 'claude-test-model' });
    const trip = await newTrip(app);
    const img = image('image/png');
    const r = await scan(app, trip, { image: img });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { readable: true, items: [{ name: 'Sisig', price: 19900, qty: 1 }], extra: 0, total: 19900 });
    assert.equal(seen.length, 1);
    const { url, init } = seen[0];
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(init.headers, { 'x-api-key': KEY, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' });
    const body = JSON.parse(init.body);
    const spec = fs.readFileSync(path.join(__dirname, '..', 'SPEC6.md'), 'utf8');
    const system = /System text \(use verbatim\):\n```\n([\s\S]*?)\n```/.exec(spec)[1];
    assert.deepEqual(body, { model: 'claude-test-model', max_tokens: 4096, system, messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img.slice(img.indexOf(',') + 1) } },
      { type: 'text', text: 'Read this receipt and reply with the JSON object only.' },
    ] }] });
    assert.equal(Object.keys(body).includes('tools') || Object.keys(body).includes('tool_choice'), false);

    // Default model, and API failures: the status is logged, nothing else.
    const plain = await start({ scanner: undefined });
    const t2 = await newTrip(plain);
    for (const [status, text] of [[401, '{"type":"error","error":{"message":"invalid x-api-key ' + KEY + '"}}'], [529, 'overloaded'], [200, 'not json'], [200, '{"content": "nope"}']]) {
      answer = () => new Response(text, { status });
      const before = logs.length;
      const res = await scan(plain, t2, { image: image() });
      assert.equal(res.status, 502);
      assert.deepEqual(res.json, { error: FAILED });
      assert.deepEqual(logs.slice(before), [`Receipt scan failed: ${status}`]);
    }
    assert.equal(JSON.parse(seen.at(-1).init.body).model, 'claude-sonnet-5-5');
    answer = () => { throw new TypeError('fetch failed'); };
    assert.equal((await scan(plain, t2, { image: image() })).status, 502);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the API key never appears in any response, header or log line', () => {
  assert.ok(responses.length > 50);
  for (const text of responses) assert.equal(text.includes(KEY), false);
  for (const line of logs) assert.equal(line.includes(KEY), false, line);
  assert.equal(logs.some(l => l.includes('base64') || l.includes('/9j/')), false);
});

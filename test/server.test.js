'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createServer } = require('../server.js');
const Alip = require('../shared.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alip-test-'));
const publicDir = path.join(tmp, 'public');
fs.mkdirSync(publicDir);
fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>fixture</title>');
fs.mkdirSync(path.join(publicDir, 'fonts'));
fs.mkdirSync(path.join(publicDir, 'icons'));
fs.writeFileSync(path.join(publicDir, 'fonts', 'face.woff2'), 'wOF2fixture');
fs.writeFileSync(path.join(publicDir, 'fonts', 'LICENSE.txt'), 'font licence');
fs.writeFileSync(path.join(publicDir, 'icons', 'icon-192.png'), 'PNGfixture');
fs.writeFileSync(path.join(publicDir, 'manifest.webmanifest'), '{"name":"Alip"}');
fs.writeFileSync(path.join(publicDir, 'sw.js'), '// sw fixture');
fs.writeFileSync(path.join(publicDir, '.env'), 'SECRET=1');
fs.writeFileSync(path.join(publicDir, 'notes.md'), 'private notes');
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; manifest-src 'self'; " +
  "worker-src 'self'; connect-src 'self'; frame-ancestors 'none'";

let server, base;
test.before(async () => {
  server = createServer({ dataDir: path.join(tmp, 'data'), publicDir, rate: { create: [1000, 3600e3], ops: [10000, 300e3] } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await server.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, p, body, key) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['x-alip-key'] = key;
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}
async function newTrip() {
  const r = await call('POST', '/api/trips', { name: 'Siargao', me: 'Nico', friends: ['Ana', 'Ben'] });
  assert.equal(r.status, 201, r.text);
  return r.json;
}
/* Sends a raw path exactly as written (fetch would normalise ../ away). */
function rawGet(p) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + '/', { path: p, method: 'GET' }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    req.end();
  });
}
/* Opens an SSE stream and resolves each parsed event in order. */
function openEvents(id) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${base}/api/trips/${id}/events`, res => {
      const events = [], waiters = [];
      let buf = '', raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        raw += chunk; buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = { event: 'message', data: '' };
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) ev.event = line.slice(7);
            else if (line.startsWith('data: ')) ev.data += line.slice(6);
          }
          if (!ev.data) continue;
          ev.json = JSON.parse(ev.data);
          (waiters.shift() || (e => events.push(e)))(ev);
        }
      });
      resolve({
        status: res.statusCode, headers: res.headers, raw: () => raw, close: () => req.destroy(),
        next: () => events.length ? Promise.resolve(events.shift()) : new Promise(r => waiters.push(r)),
      });
    });
    req.on('error', reject);
  });
}
const twoRice = trip => ([
  { type: 'mealAdd', id: 'meal01', name: 'Lunch', at: '2026-12-01' },
  { type: 'itemAdd', meal: 'meal01', id: 'item01', name: 'Rice', price: 5000 },
  { type: 'itemAdd', meal: 'meal01', id: 'item02', name: 'Pitcher', price: 9000 },
  { type: 'itemSet', meal: 'meal01', item: 'item02', shared: true },
]);

test('creating a trip returns id, key, version and state with server-made person ids', async () => {
  const t = await newTrip();
  assert.match(t.id, /^[a-z0-9]{16}$/);
  assert.match(t.key, /^[a-z0-9]{24}$/);
  assert.equal(t.version, 1);
  assert.equal(t.state.name, 'Siargao');
  assert.deepEqual(t.state.people.map(p => p.name), ['Nico', 'Ana', 'Ben']);
  t.state.people.forEach(p => assert.match(p.id, /^[a-z0-9]{8}$/));
  assert.equal(t.state.bankerId, t.state.people[0].id);
});

test('creating a trip rejects bad input with a plain sentence', async () => {
  let r = await call('POST', '/api/trips', { name: '', me: 'Nico' });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'Give the trip a name.');
  r = await call('POST', '/api/trips', { name: 'Trip', me: 'Nico', friends: 'Ana' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/trips', { name: 'Trip', me: 'Nico', friends: Array(40).fill('X') });
  assert.equal(r.json.error, 'That is too many people for one trip.');
  r = await call('POST', '/api/trips', '{not json');
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'That request could not be read.');
});

test('GET shows owner only with the right key; a wrong key is a friend', async () => {
  const t = await newTrip();
  let r = await call('GET', `/api/trips/${t.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.owner, false);
  assert.equal(r.json.version, 1);
  assert.deepEqual(r.json.state, t.state);
  r = await call('GET', `/api/trips/${t.id}`, undefined, t.key);
  assert.equal(r.json.owner, true);
  r = await call('GET', `/api/trips/${t.id}`, undefined, 'a'.repeat(24));
  assert.equal(r.json.owner, false);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('unknown trips are 404 everywhere', async () => {
  for (const [m, p] of [['GET', '/api/trips/zzzzzzzzzzzzzzzz'], ['GET', '/api/trips/short'], ['DELETE', '/api/trips/zzzzzzzzzzzzzzzz'],
    ['GET', '/api/trips/zzzzzzzzzzzzzzzz/events']]) {
    const r = await call(m, p);
    assert.equal(r.status, 404, `${m} ${p}`);
    assert.equal(typeof r.json.error, 'string');
  }
  const r = await call('POST', '/api/trips/zzzzzzzzzzzzzzzz/ops', { ops: [{ type: 'none', meal: 'x', pid: 'y', on: true }] });
  assert.equal(r.status, 404);
});

test('friends can tally (qty, none, among) and the version goes up each time', async () => {
  const t = await newTrip();
  const [, ana, ben] = t.state.people.map(p => p.id);
  let r = await call('POST', `/api/trips/${t.id}/ops`, { ops: twoRice() }, t.key);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.version, 2);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'qty', meal: 'meal01', pid: ana, item: 'item01', n: 2 }] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.version, 3);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'among', meal: 'meal01', pid: ana, item: 'item02', on: true }, { type: 'none', meal: 'meal01', pid: ben, on: true }] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.version, 4);
  const m = r.json.state.meals[0];
  assert.deepEqual(m.qty, { [ana]: { item01: 2 } });
  assert.deepEqual(m.items[1].among, [ana]);
  assert.deepEqual(m.none, { [ben]: true });
  r = await call('GET', `/api/trips/${t.id}`);
  assert.equal(r.json.version, 4);
  assert.deepEqual(r.json.state.meals[0], m);
});

test('a friend (or wrong key) sending an owner op gets 403 and nothing changes', async () => {
  const t = await newTrip();
  await call('POST', `/api/trips/${t.id}/ops`, { ops: twoRice() }, t.key);
  const before = (await call('GET', `/api/trips/${t.id}`)).json;
  const ana = t.state.people[1].id;
  for (const key of [undefined, 'b'.repeat(24), 'not-a-key']) {
    const r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'qty', meal: 'meal01', pid: ana, item: 'item01', n: 1 }, { type: 'trip', name: 'Mine now' }] }, key);
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'Only the person who pays the bills can change that.');
  }
  assert.deepEqual((await call('GET', `/api/trips/${t.id}`)).json, before);
});

test('invalid ops give 400 and a batch is all-or-nothing', async () => {
  const t = await newTrip();
  await call('POST', `/api/trips/${t.id}/ops`, { ops: twoRice() }, t.key);
  const ana = t.state.people[1].id;
  const before = (await call('GET', `/api/trips/${t.id}`)).json;
  let r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [
    { type: 'qty', meal: 'meal01', pid: ana, item: 'item01', n: 3 },
    { type: 'trip', name: 'Renamed' },
    { type: 'qty', meal: 'meal01', pid: ana, item: 'item01', n: 500 },
  ] }, t.key);
  assert.equal(r.status, 400);
  assert.equal(typeof r.json.error, 'string');
  assert.deepEqual((await call('GET', `/api/trips/${t.id}`)).json, before);
  for (const body of [{ ops: [] }, { ops: Array(21).fill({ type: 'none', meal: 'meal01', pid: ana, on: true }) }, { ops: 'x' }, {}, [1]]) {
    r = await call('POST', `/api/trips/${t.id}/ops`, body, t.key);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
  }
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'bogus' }] }, t.key);
  assert.equal(r.status, 400);
  assert.equal((await call('GET', `/api/trips/${t.id}`)).json.version, before.version);
});

test('oversized bodies are rejected with 413', async () => {
  const t = await newTrip();
  const big = JSON.stringify({ ops: [{ type: 'gcash', qr: 'data:image/png;base64,' + 'A'.repeat(420 * 1024) }] });
  const r = await call('POST', `/api/trips/${t.id}/ops`, big, t.key);
  assert.equal(r.status, 413);
  assert.equal(r.json.error, 'That is too much data for one request.');
  assert.equal((await call('GET', `/api/trips/${t.id}`)).json.version, 1);
});

test('DELETE needs the owner key', async () => {
  const t = await newTrip();
  let r = await call('DELETE', `/api/trips/${t.id}`);
  assert.equal(r.status, 403);
  r = await call('DELETE', `/api/trips/${t.id}`, undefined, 'c'.repeat(24));
  assert.equal(r.status, 403);
  assert.equal((await call('GET', `/api/trips/${t.id}`)).status, 200);
  r = await call('DELETE', `/api/trips/${t.id}`, undefined, t.key);
  assert.equal(r.status, 204);
  assert.equal((await call('GET', `/api/trips/${t.id}`)).status, 404);
});

test('SSE sends the state at once, after every change, and gone on delete', async () => {
  const t = await newTrip();
  const es = await openEvents(t.id);
  assert.equal(es.status, 200);
  assert.match(es.headers['content-type'], /^text\/event-stream/);
  const first = await es.next();
  assert.equal(first.json.version, 1);
  assert.deepEqual(first.json.state, t.state);
  await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'trip', name: 'Bohol' }] }, t.key);
  const second = await es.next();
  assert.equal(second.json.version, 2);
  assert.equal(second.json.state.name, 'Bohol');
  await call('DELETE', `/api/trips/${t.id}`, undefined, t.key);
  const gone = await es.next();
  assert.equal(gone.event, 'gone');
  assert.ok(!es.raw().includes(t.key));
  es.close();
});

test('SSE sends pings', async () => {
  const s = createServer({ dataDir: path.join(tmp, 'ping'), publicDir, pingMs: 50 });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  const created = await (await fetch(`http://127.0.0.1:${port}/api/trips`, { method: 'POST', body: JSON.stringify({ name: 'T', me: 'Me' }) })).json();
  const text = await new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/api/trips/${created.id}/events`, res => {
      let raw = '';
      res.on('data', c => { raw += c; if (raw.includes(': ping')) { req.destroy(); resolve(raw); } });
    });
    req.on('error', e => e.code === 'ECONNRESET' || reject(e));
  });
  assert.match(text, /^data: /);
  assert.ok(text.includes(': ping\n\n'));
  await s.stop();
});

test('a trip allows at most 50 open SSE connections', async () => {
  const t = await newTrip();
  const open = [];
  for (let i = 0; i < 50; i++) open.push(await openEvents(t.id));
  assert.ok(open.every(es => es.status === 200));
  const r = await call('GET', `/api/trips/${t.id}/events`);
  assert.equal(r.status, 429);
  open.pop().close();
  await new Promise(r => setTimeout(r, 50));
  const again = await openEvents(t.id);
  assert.equal(again.status, 200);
  open.push(again);
  open.forEach(es => es.close());
});

test('the owner key never appears in GET, ops or SSE payloads', async () => {
  const t = await newTrip();
  const es = await openEvents(t.id);
  await es.next();
  const responses = [
    await call('GET', `/api/trips/${t.id}`, undefined, t.key),
    await call('GET', `/api/trips/${t.id}`),
    await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'trip', name: 'Bohol' }] }, t.key),
  ];
  await es.next();
  for (const r of responses) assert.ok(!r.text.includes(t.key));
  assert.ok(!es.raw().includes(t.key));
  es.close();
});

test('creation and op rate limits use the first x-forwarded-for hop behind a proxy', async () => {
  const s = createServer({ dataDir: path.join(tmp, 'rate'), publicDir, trustProxy: true, rate: { create: [3, 60e3], ops: [2, 60e3] } });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}`;
  const post = (p, body, ip) => fetch(url + p, { method: 'POST', headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` }, body: JSON.stringify(body) });
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await post('/api/trips', { name: 'T', me: 'Me' }, '1.1.1.1')).status);
  assert.deepEqual(statuses, [201, 201, 201, 429]);
  const other = await post('/api/trips', { name: 'T', me: 'Me' }, '2.2.2.2');
  assert.equal(other.status, 201);
  const { id } = await other.json();
  const op = { ops: [{ type: 'none', meal: 'x', pid: 'y', on: true }] };
  const opStatuses = [];
  for (let i = 0; i < 3; i++) opStatuses.push((await post(`/api/trips/${id}/ops`, op, '3.3.3.3')).status);
  assert.deepEqual(opStatuses, [400, 400, 429]);
  const limited = await post(`/api/trips/${id}/ops`, op, '3.3.3.3');
  assert.match((await limited.json()).error, /Too many changes/);
  await s.stop();
});

test('static files: index for / and /t/:id, shared.js from the root, no traversal', async () => {
  let r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.text, /fixture/);
  assert.match(r.headers.get('content-type'), /text\/html/);
  r = await call('GET', '/t/abcdefgh12345678');
  assert.equal(r.status, 200);
  assert.match(r.text, /fixture/);
  r = await call('GET', '/shared.js');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /javascript/);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.match(r.text, /applyOp/);
  assert.equal((await call('GET', '/app.js')).status, 404, 'missing public file is a clean 404');
  assert.equal((await call('GET', '/nope')).status, 404);
  assert.equal((await call('POST', '/')).status, 405);
  r = await call('GET', '/healthz');
  assert.equal(r.status, 200);
  assert.equal(r.text, 'ok');

  const attempts = ['/../server.js', '/%2e%2e/server.js', '/%2e%2e%2fserver.js', '/t/../../server.js', '/public/../server.js',
    '//server.js', '/server.js', '/package.json', '/shared.js/../server.js', '/app.js%00.js', '/..%5cserver.js', '/t/x/../../server.js',
    '/data/alip.db', '/.%2e/.%2e/etc/passwd', '/../../../../etc/passwd'];
  for (const p of attempts) {
    const res = await rawGet(p);
    assert.equal(res.status, 404, p);
    assert.ok(!res.text.includes('createServer') && !res.text.includes('root:'), p);
  }
});

test('errors are JSON sentences without stack traces', async () => {
  const r = await call('PUT', '/api/trips');
  assert.equal(r.status, 405);
  assert.deepEqual(Object.keys(r.json), ['error']);
  assert.ok(!/at .*\.js:\d+/.test(r.text));
});

test('static files from subfolders get the right type and cache rules', async () => {
  const immutable = 'public, max-age=31536000, immutable';
  const cases = [
    ['/fonts/face.woff2', 'font/woff2', immutable, 'wOF2fixture'],
    ['/icons/icon-192.png', 'image/png', immutable, 'PNGfixture'],
    ['/fonts/LICENSE.txt', 'text/plain; charset=utf-8', immutable, 'font licence'],
    ['/manifest.webmanifest', 'application/manifest+json', 'no-cache', '{"name":"Alip"}'],
    ['/sw.js', 'text/javascript; charset=utf-8', 'no-cache', '// sw fixture'],
    ['/index.html', 'text/html; charset=utf-8', 'no-cache', '<!doctype html><title>fixture</title>'],
  ];
  for (const [p, type, cache, body] of cases) {
    const r = await call('GET', p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get('content-type'), type, p);
    assert.equal(r.headers.get('cache-control'), cache, p);
    assert.equal(r.text, body, p);
    assert.equal(r.headers.get('content-security-policy'), CSP, p);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p);
  }
  for (const p of ['/', '/t/abcdefgh12345678', '/shared.js']) assert.equal((await call('GET', p)).headers.get('cache-control'), 'no-cache', p);
  const head = await fetch(base + '/icons/icon-192.png', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String('PNGfixture'.length));
  const etag = head.headers.get('etag');
  const again = await fetch(base + '/icons/icon-192.png', { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
});

test('dotfiles, unknown file types, folders and traversal into subfolders are 404', async () => {
  const attempts = ['/.env', '/notes.md', '/fonts', '/fonts/', '/icons/', '/fonts/../server.js', '/fonts/%2e%2e/%2e%2e/server.js',
    '/icons/..%2f..%2fserver.js', '/fonts//face.woff2', '/FONTS/face.woff2', '/fonts/face.woff2/', '/fonts/face.woff2%00',
    '/icons/../../package.json', '/%66onts/face.woff2', '/t/../fonts/face.woff2', '/../public/sw.js'];
  for (const p of attempts) {
    const res = await rawGet(p);
    assert.equal(res.status, 404, p);
    assert.ok(!res.text.includes('SECRET') && !res.text.includes('private notes') && !res.text.includes('createServer'), p);
  }
});

test('the CSP header allows only this site, including fonts, the manifest and the service worker', async () => {
  for (const p of ['/', '/api/trips/zzzzzzzzzzzzzzzz', '/healthz', '/nope']) {
    const r = await call('GET', p);
    assert.equal(r.headers.get('content-security-policy'), CSP, p);
  }
});

test('the shipped manifest, service worker and icons are in place', async () => {
  const real = path.join(__dirname, '..', 'public');
  const s = createServer({ dataDir: path.join(tmp, 'real'), publicDir: real });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}`;
  try {
    let r = await fetch(url + '/manifest.webmanifest');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/manifest+json');
    const m = await r.json();
    assert.equal(m.name, 'Alip');
    assert.equal(m.display, 'standalone');
    assert.ok(!('start_url' in m) && !('scope' in m), 'no start_url or scope');
    assert.deepEqual(m.icons.map(i => [i.src, i.sizes, i.purpose]), [
      ['/icons/icon-192.png', '192x192', 'any'], ['/icons/icon-512.png', '512x512', 'any'], ['/icons/icon-maskable-512.png', '512x512', 'maskable']]);
    for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable-512.png', 512], ['apple-touch-icon.png', 180]]) {
      r = await fetch(url + '/icons/' + file);
      assert.equal(r.status, 200, file);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      const png = Buffer.from(await r.arrayBuffer());
      assert.equal(png.subarray(1, 4).toString(), 'PNG', file);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size], file);
    }
    r = await fetch(url + '/sw.js');
    assert.equal(r.headers.get('cache-control'), 'no-cache');
    const sw = await r.text();
    for (const f of ['/', '/app.css', '/app.js', '/shared.js', '/fonts/bricolage-latin.woff2', '/fonts/bricolage-latin-ext.woff2', '/icons/icon-192.png']) {
      assert.ok(sw.includes(`'${f}'`), `shell lists ${f}`);
    }
    assert.ok(!sw.includes('addAll'), 'one cache.add per file');
    assert.match(sw, /startsWith\('\/api\/'\)/);
    r = await fetch(url + '/fonts/bricolage-latin-ext.woff2');
    assert.equal(r.headers.get('content-type'), 'font/woff2');
  } finally {
    await s.stop();
  }
});

test('a trip saved by the first version is returned normalized and accepts the new ops', async () => {
  const id = 'oldformat0000001', key = 'k'.repeat(24);
  const old = {
    name: 'Old trip', createdAt: '2026-11-01T00:00:00.000Z', bankerId: 'nico0001',
    gcash: { name: 'Nico', number: '0917', qr: '' },
    people: [{ id: 'nico0001', name: 'Nico' }, { id: 'ana00001', name: 'Ana' }],
    meals: [{ id: 'meal0001', name: 'Lunch', at: '2026-11-01', mode: 'even', items: [], qty: {}, none: {}, extra: 0, paid: null, evenTotal: 50000, evenAmong: [] }],
    payments: [{ id: 'pay00001', personId: 'ana00001', amount: 10000, method: 'cash', at: '2026-11-02' }],
  };
  const db = new DatabaseSync(path.join(tmp, 'data', 'alip.db'));
  db.prepare('INSERT INTO trips (id, key_hash, state, version, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, crypto.createHash('sha256').update(key).digest('hex'), JSON.stringify(old), 7, Date.now());
  db.close();

  let r = await call('GET', `/api/trips/${id}`, undefined, key);
  assert.equal(r.status, 200);
  assert.equal(r.json.owner, true);
  assert.equal(r.json.version, 7);
  assert.deepEqual(r.json.state.claims, []);
  const m = r.json.state.meals[0];
  assert.equal(m.kind, 'dine');
  assert.equal(m.mode, 'even');
  assert.equal(m.headPrice, 0);
  assert.deepEqual(m.custom, {});
  assert.deepEqual(r.json.state, Alip.normalize(structuredClone(old)));

  const es = await openEvents(id);
  const first = await es.next();
  assert.deepEqual(first.json.state.claims, []);
  assert.equal(first.json.state.meals[0].kind, 'dine');
  es.close();

  r = await call('POST', `/api/trips/${id}/ops`, { ops: [{ type: 'claim', id: 'claim001', pid: 'ana00001', amount: 15000, method: 'gcash', at: '2026-11-03' }] });
  assert.equal(r.status, 200, r.text);
  r = await call('POST', `/api/trips/${id}/ops`, { ops: [
    { type: 'mealSet', meal: 'meal0001', kind: 'fare' },
    { type: 'claimConfirm', id: 'claim001' },
  ] }, key);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.version, 9);
  assert.equal(r.json.state.meals[0].kind, 'fare');
  assert.equal(Alip.tripTabs(r.json.state).ana00001.balance, 0);
});

test('friends can claim and cancel a claim but not confirm or dismiss one', async () => {
  const t = await newTrip();
  const ana = t.state.people[1].id;
  const claim = { type: 'claim', id: 'claim001', pid: ana, amount: 12000, method: 'gcash', at: '2026-12-02T10:00:00Z' };
  let r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [claim] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.state.claims, [{ id: 'claim001', pid: ana, amount: 12000, method: 'gcash', at: '2026-12-02T10:00:00Z' }]);
  for (const type of ['claimConfirm', 'claimDismiss']) {
    for (const key of [undefined, 'z'.repeat(24)]) {
      r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type, id: 'claim001' }] }, key);
      assert.equal(r.status, 403, type);
      assert.equal(r.json.error, 'Only the person who pays the bills can change that.');
    }
  }
  r = await call('GET', `/api/trips/${t.id}`);
  assert.equal(r.json.state.claims.length, 1);
  assert.equal(r.json.state.payments.length, 0);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'claimCancel', id: 'claim001' }] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.state.claims, []);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ ...claim, id: 'claim002', method: 'cash' }] });
  assert.equal(r.status, 200, r.text);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'claimDismiss', id: 'claim002' }] }, t.key);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.state.claims, []);
  assert.deepEqual(r.json.state.payments, []);
});

test('the owner confirming a claim turns it into a payment', async () => {
  const t = await newTrip();
  const ana = t.state.people[1].id;
  await call('POST', `/api/trips/${t.id}/ops`, { ops: [
    { type: 'mealAdd', id: 'fare0001', name: 'Van', at: '2026-12-01', kind: 'fare' },
    { type: 'mealSet', meal: 'fare0001', evenTotal: 30000 },
  ] }, t.key);
  let r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'claim', id: 'claim001', pid: ana, amount: 10000, method: 'gcash', at: '2026-12-02' }] });
  assert.equal(r.status, 200, r.text);
  assert.equal(Alip.tripTabs(r.json.state)[ana].claim.amount, 10000);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'claimConfirm', id: 'claim001' }] }, t.key);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.state.claims, []);
  assert.equal(r.json.state.payments.length, 1);
  assert.deepEqual({ ...r.json.state.payments[0] }, { id: 'claim001', personId: ana, amount: 10000, method: 'gcash', at: '2026-12-02' });
  const tab = Alip.tripTabs(r.json.state)[ana];
  assert.equal(tab.paid, 10000);
  assert.equal(tab.balance, 0);
  assert.equal(tab.claim, null);
});

test('mealAdd with each kind gets that kind and its default mode', async () => {
  const t = await newTrip();
  const ops = Alip.KINDS.map((kind, i) => ({ type: 'mealAdd', id: `kind000${i}`, name: kind, at: '2026-12-01', kind }));
  ops.push({ type: 'mealAdd', id: 'kindnone', name: 'No kind', at: '2026-12-01' });
  ops.push({ type: 'mealAdd', id: 'kindmode', name: 'Fare by hand', at: '2026-12-01', kind: 'fare', mode: 'custom' });
  let r = await call('POST', `/api/trips/${t.id}/ops`, { ops }, t.key);
  assert.equal(r.status, 200, r.text);
  const meals = r.json.state.meals;
  Alip.KINDS.forEach((kind, i) => {
    assert.equal(meals[i].kind, kind);
    assert.equal(meals[i].mode, Alip.DEFAULT_MODE[kind], kind);
  });
  assert.deepEqual([meals[6].kind, meals[6].mode], ['dine', 'items']);
  assert.deepEqual([meals[7].kind, meals[7].mode], ['fare', 'custom']);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'mealAdd', id: 'badkind1', name: 'X', at: '2026-12-01', kind: 'boat' }] }, t.key);
  assert.equal(r.status, 400);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'mealAdd', id: 'friend01', name: 'X', at: '2026-12-01', kind: 'fare' }] });
  assert.equal(r.status, 403);
});

test('head and custom modes produce the expected tabs', async () => {
  const t = await newTrip();
  const [nico, ana, ben] = t.state.people.map(p => p.id);
  let r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [
    { type: 'mealAdd', id: 'tix00001', name: 'Tickets', at: '2026-12-01', kind: 'tickets' },
    { type: 'mealSet', meal: 'tix00001', headPrice: 25000, evenAmong: [nico, ana] },
    { type: 'mealAdd', id: 'stay0001', name: 'Stay', at: '2026-12-01', kind: 'stay', mode: 'custom' },
    { type: 'mealSet', meal: 'stay0001', custom: { [nico]: 100000, [ana]: 50000, [ben]: 0 } },
  ] }, t.key);
  assert.equal(r.status, 200, r.text);
  const stay = r.json.state.meals[1];
  assert.deepEqual(stay.custom, { [nico]: 100000, [ana]: 50000 });
  let tabs = Alip.tripTabs(r.json.state);
  assert.deepEqual([tabs[nico].total, tabs[ana].total, tabs[ben].total], [125000, 75000, 0]);
  assert.deepEqual(tabs[ana].meals.map(x => [x.meal.id, x.share.total]), [['tix00001', 25000], ['stay0001', 50000]]);
  // Nobody ticked means everyone went.
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'mealSet', meal: 'tix00001', evenAmong: [] }] }, t.key);
  tabs = Alip.tripTabs(r.json.state);
  assert.equal(tabs[ben].total, 25000);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'mealSet', meal: 'stay0001', custom: { zzzzzzzz: 100 } }] }, t.key);
  assert.equal(r.status, 400);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ type: 'mealSet', meal: 'tix00001', headPrice: -1 }] }, t.key);
  assert.equal(r.status, 400);
});

test('payAdd keeps a note, and a friend cannot add payments', async () => {
  const t = await newTrip();
  const ana = t.state.people[1].id;
  const pay = { type: 'payAdd', id: 'pay00001', pid: ana, amount: 10000, method: 'cash', at: '2026-12-17', note: '  Chipped in for Van  ' };
  let r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [pay] });
  assert.equal(r.status, 403);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [pay, { ...pay, id: 'pay00002', note: undefined }] }, t.key);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.state.payments[0].note, 'Chipped in for Van');
  assert.equal(r.json.state.payments[1].note, '');
  r = await call('GET', `/api/trips/${t.id}`);
  assert.equal(r.json.state.payments[0].note, 'Chipped in for Van');
  assert.equal(Alip.tripTabs(r.json.state)[ana].balance, -20000);
  r = await call('POST', `/api/trips/${t.id}/ops`, { ops: [{ ...pay, id: 'pay00003', note: 'x'.repeat(81) }] }, t.key);
  assert.equal(r.status, 400);
});

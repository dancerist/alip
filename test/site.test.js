'use strict';
/* Canonical address (PUBLIC_URL / the publicUrl option): /api/me reports it, and page requests that arrive on any
   other Host are redirected to it. API, static files, the live stream and /healthz are never redirected. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alip-site-'));
const publicDir = path.join(tmp, 'public');
fs.mkdirSync(publicDir);
fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>fixture</title>');
fs.writeFileSync(path.join(publicDir, 'app.js'), '// app fixture');

const open = [];
async function start(publicUrl) {
  const server = createServer({ dataDir: path.join(tmp, 'd' + open.length), publicDir, publicUrl, pushSender: async () => ({}) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  open.push(server);
  return server.address().port;
}
test.after(async () => {
  for (const s of open) await s.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/* Sends the path and Host header exactly as given. */
function raw(port, method, p, host) {
  return new Promise((resolve, reject) => {
    const headers = host === undefined ? {} : { host };
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, setHost: host === undefined }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('/api/me has site: the PUBLIC_URL origin, or null when unset or not a valid http(s) URL', async () => {
  const cases = [
    [undefined, null], ['', null], ['https://alip.example.com', 'https://alip.example.com'],
    ['https://Alip.Example.com/some/path/?q=1#x', 'https://alip.example.com'], ['https://alip.example.com:443/', 'https://alip.example.com'],
    ['http://localhost:3000/', 'http://localhost:3000'], ['not a url', null], ['ftp://alip.example.com', null], ['javascript:alert(1)', null],
  ];
  for (const [publicUrl, site] of cases) {
    const port = await start(publicUrl);
    const r = await raw(port, 'GET', '/api/me');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { user: null, trips: [], site, scan: false }, String(publicUrl));
  }
});

test('pages on another Host are redirected to PUBLIC_URL with the path and query kept, and no fragment', async () => {
  const port = await start('https://alip.example.com');
  for (const [method, p] of [['GET', '/'], ['GET', '/t/abcdefgh12345678'], ['HEAD', '/t/abcdefgh12345678'], ['GET', '/t/abcdefgh12345678?x=1&y=2']]) {
    const r = await raw(port, method, p, 'alip.5.223.75.246.sslip.io');
    assert.equal(r.status, 302, `${method} ${p}`);
    assert.equal(r.headers.location, 'https://alip.example.com' + p);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.body, '');
  }
  // The same host is served, whatever its case or a written-out default port.
  for (const host of ['alip.example.com', 'ALIP.example.COM', 'alip.example.com:443']) {
    const r = await raw(port, 'GET', '/t/abcdefgh12345678', host);
    assert.equal(r.status, 200, host);
    assert.match(r.body, /fixture/);
  }
});

test('API, static files, the live stream and /healthz are never redirected', async () => {
  const port = await start('https://alip.example.com');
  const other = 'old.example.net';
  assert.equal((await raw(port, 'GET', '/api/me', other)).status, 200);
  assert.equal((await raw(port, 'GET', '/api/push/key', other)).status, 200);
  assert.equal((await raw(port, 'GET', '/api/trips/zzzzzzzzzzzzzzzz', other)).status, 404);
  assert.equal((await raw(port, 'GET', '/api/trips/zzzzzzzzzzzzzzzz/events', other)).status, 404);
  assert.equal((await raw(port, 'GET', '/healthz', other)).status, 200);
  const app = await raw(port, 'GET', '/app.js', other);
  assert.deepEqual([app.status, app.body], [200, '// app fixture']);
  assert.equal((await raw(port, 'GET', '/nope', other)).status, 404);
  assert.equal((await raw(port, 'POST', '/', other)).status, 405, 'only GET and HEAD pages move');
});

test('without PUBLIC_URL nothing is redirected; a malformed or missing Host does not crash', async () => {
  const plain = await start(undefined);
  assert.equal((await raw(plain, 'GET', '/t/abcdefgh12345678', 'anything.example')).status, 200);
  const port = await start('https://alip.example.com');
  for (const host of ['', 'bad host', 'a/b', '[::1', 'x'.repeat(300), 'alip.example.com:99999x']) {
    const r = await raw(port, 'GET', '/t/abcdefgh12345678', host);
    assert.equal(r.status, 302, JSON.stringify(host));
    assert.equal(r.headers.location, 'https://alip.example.com/t/abcdefgh12345678');
  }
  // HTTP/1.0 with no Host at all.
  const reply = await new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.end('GET / HTTP/1.0\r\n\r\n'));
    let data = '';
    sock.on('data', c => data += c);
    sock.on('end', () => resolve(data));
    sock.on('error', reject);
  });
  assert.match(reply, /^HTTP\/1\.[01] 302/);
  assert.match(reply, /\r\nlocation: https:\/\/alip\.example\.com\/\r\n/i);
  assert.equal((await raw(port, 'GET', '/healthz', 'alip.example.com')).status, 200, 'still serving');
});

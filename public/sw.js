'use strict';
/* Alip service worker: keeps the app shell so Alip opens without a connection.
   Bump VERSION whenever a file in SHELL changes name or is added or removed; old caches are deleted on activate.
   Trip data (/api/) is never cached or intercepted: it always goes straight to the network. */
const VERSION = 'alip-v3';
const SHELL = [
  '/',
  '/app.css',
  '/app.js',
  '/shared.js',
  '/fonts/bricolage-latin.woff2',
  '/fonts/bricolage-latin-ext.woff2',
  '/icons/icon-192.png',
];
const LONG_LIVED = /^\/(fonts|icons)\//;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // One by one, so a missing file does not stop the rest from being cached.
    await Promise.all(SHELL.map(url => cache.add(new Request(url, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith('alip-') && n !== VERSION).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

async function cacheFirst(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) (await caches.open(VERSION)).put(request, res.clone()).catch(() => {});
  return res;
}

/* Network first, saving each good answer under `key`; the cache only answers when the network fails. */
async function networkFirst(request, key) {
  try {
    const res = await fetch(request);
    if (res.ok) (await caches.open(VERSION)).put(key, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await caches.match(key);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz' || url.pathname === '/sw.js') return;
  if (request.mode === 'navigate') {
    // "/" and "/t/<id>" both serve the same page, so any navigation can fall back to the cached "/".
    if (url.pathname === '/' || /^\/t\/[a-z0-9]{1,32}\/?$/.test(url.pathname)) event.respondWith(networkFirst(request, '/'));
    return;
  }
  if (LONG_LIVED.test(url.pathname)) return event.respondWith(cacheFirst(request));
  if (SHELL.includes(url.pathname)) event.respondWith(networkFirst(request, url.pathname));
});

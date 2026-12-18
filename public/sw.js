'use strict';
/* Alip service worker: keeps the app shell so Alip opens without a connection, and shows push notifications.
   Bump VERSION whenever a file in SHELL changes name or is added or removed, or this file changes; old caches are
   deleted on activate. Trip data (/api/) is never cached or intercepted: it always goes straight to the network. */
const VERSION = 'alip-v6';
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

/* ---------- notifications ----------
   The server sends {title, body, tag, url}. A tag lets a newer note replace an older one about the same thing,
   and renotify makes the replacement buzz again. Something is always shown: a push with nothing usable in it
   still gets a plain note, because a browser may block pushes for a site that receives them silently. */
const TRIP_URL = /^\/t\/[a-z0-9]{6,32}\/?$/;
/* Only addresses on this worker's own origin are ever opened. A trip address from another origin (the server's
   public address differs from this one, say) keeps its trip path on this origin; anything else opens the start page. */
function ownUrl(raw){
  const home = self.location.origin + '/';
  if (typeof raw !== 'string' || !raw) return home;
  let u;
  try { u = new URL(raw, self.location.origin); } catch (e) { return home; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return home;
  if (u.origin === self.location.origin) return u.href;
  return TRIP_URL.test(u.pathname) ? self.location.origin + u.pathname : home;
}
function noteFrom(data){
  let d = {};
  try { d = data ? data.json() : {}; } catch (e) { try { d = { body: data.text() }; } catch (err) { d = {}; } }
  if (!d || typeof d !== 'object') d = {};
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const title = str(d.title, 120) || 'Alip';
  const options = {
    body: str(d.body, 300) || (str(d.title, 120) ? '' : 'Something changed on your trip.'),
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: ownUrl(d.url) },
  };
  const tag = str(d.tag, 120);
  if (tag){ options.tag = tag; options.renotify = true; }
  return { title, options };
}
self.addEventListener('push', event => {
  const n = noteFrom(event.data);
  event.waitUntil(self.registration.showNotification(n.title, n.options));
});

/* A tap on a note: an Alip window already on that trip comes to the front (it is live, so it is not reloaded);
   otherwise an open Alip window goes to the trip; otherwise a new window opens on it. */
async function openFromNote(url){
  const target = new URL(ownUrl(url));
  const wins = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(c => { try { return new URL(c.url).origin === self.location.origin; } catch (e) { return false; } });
  const path = u => new URL(u).pathname.replace(/\/$/, '') || '/';
  const same = wins.find(c => path(c.url) === path(target.href));
  if (same){ try { await same.focus(); } catch (e) {} return same; }
  for (const c of wins){
    if (typeof c.navigate !== 'function') continue;
    try {
      const moved = await c.navigate(target.href);
      if (moved){ try { await moved.focus(); } catch (e) {} return moved; }
    } catch (e) {}
  }
  return self.clients.openWindow ? self.clients.openWindow(target.href) : null;
}
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;
  event.waitUntil(openFromNote(url).catch(() => {}));
});

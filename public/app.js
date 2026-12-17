/* Alip browser client. Vanilla JS, no build step. Needs /shared.js (window.Alip) loaded first.
   The view is rebuilt with innerHTML on every render; events are delegated through data-act (click),
   data-ch (change) and data-enter (Enter key). Every piece of data goes through esc() before it enters HTML.
   No inline styles: sizes that depend on data (progress bars) are set from JS after render via data-w. */
(function () {
'use strict';
const A = window.Alip;

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => ABC[b % 36]).join('');
const clone = o => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
const peso = c => (c < 0 ? '-' : '') + '₱' + (Math.abs(c) / 100).toLocaleString('en-PH', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
const plain = c => c ? (c / 100).toLocaleString('en-PH', { maximumFractionDigits: 2 }) : '';
const parseMoney = s => { const n = parseFloat(String(s).replace(/[^0-9.]/g, '')); return isFinite(n) ? Math.min(A.LIMITS.money, Math.round(n * 100)) : 0; };
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const day = s => { if (!s) return ''; const d = new Date(s.length === 10 ? s + 'T12:00:00' : s); return isNaN(d) ? '' : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }); };
const NUM = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const numWord = n => NUM[n] || String(n);
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const initial = name => (Array.from(String(name || '').trim())[0] || '?').toUpperCase();
const names = list => list.length <= 1 ? (list[0] || '') : list.length === 2 ? list[0] + ' and ' + list[1]
  : list.length === 3 ? list[0] + ', ' + list[1] + ' and ' + list[2] : list[0] + ', ' + list[1] + ' and ' + (list.length - 2) + ' more';
/* Every name, however many: "Dine, Fare and Pier to hotel". */
const allNames = list => list.length <= 1 ? (list[0] || '') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
const QR_OK = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const KEY_OK = /^[a-z0-9]{16,64}$/;
const ID_OK = /^[a-z0-9]{6,32}$/;
const TRIP_PATH = /^\/t\/([a-z0-9]{6,32})\/?$/;
const NET_ERR = 'Could not reach Alip. Check your connection, then try again.';
const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
/* A short buzz where the phone allows it. Only for taps that change something, never for plain navigation. */
function buzz(ms){ try { if (typeof navigator.vibrate === 'function') navigator.vibrate(ms); } catch (e) {} }
/* Big amounts show their centavos smaller, like a price tag. The input is HTML made by peso(), so only digits are wrapped. */
const cents = html => String(html).replace(/(₱[\d,]+)(\.\d{2})(?!\d)/g, '$1<span class="cents">$2</span>');
const bigPeso = c => cents(peso(c));
const CHECK_DRAW = '<svg class="drawcheck" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path pathLength="1" d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
/* The small check by "Paid" on an expense row. It draws in once when that row was just marked paid on this device. */
const paidCheck = draw => `<svg class="ic pcheck${draw ? ' drawcheck' : ''}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path pathLength="1" d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

/* ---------- icons (paths from the approved design) ---------- */
const I = {
  dine: '<path d="M6 3v7a3 3 0 0 0 6 0V3M9 3v18M17 3c-1.7 1.5-2.5 3.8-2.5 7H17v11"/>',
  fare: '<rect x="3" y="6" width="18" height="10" rx="3"/><path d="M3 11h18M8 6v5M14 6v5"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/>',
  tickets: '<path d="M4 7h16v3.5a1.5 1.5 0 0 0 0 3V17H4v-3.5a1.5 1.5 0 0 0 0-3z"/><path d="M14 8v8" stroke-dasharray="1.5 2.5"/>',
  stay: '<path d="M3 18V7M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="1.8"/>',
  groceries: '<path d="M4 9h16l-1.6 9a2 2 0 0 1-2 1.7H7.6a2 2 0 0 1-2-1.7z"/><path d="M8.5 9l3-5M15.5 9l-3-5M9.5 13v3M14.5 13v3"/>',
  other: '<circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 4.5v15M4.5 12h15"/>',
  minus: '<path d="M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chev: '<path d="M9 5l7 7-7 7"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.4c2.2.8 3.5 2.8 3.5 5.6"/>',
  expenses: '<rect x="4" y="4" width="13" height="13" rx="3"/><path d="M8 20.5h9.5a3 3 0 0 0 3-3V8"/>',
  trip: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  mytab: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  hand: '<path d="M3 15h3l4 2h4a2 2 0 0 0 0-4h-3"/><path d="M6 15v5H3M14 15l5-2.5a1.8 1.8 0 0 1 2 3L15 20H8"/><circle cx="15" cy="6" r="3"/>',
  share: '<path d="M12 3v12M7.5 7.5L12 3l4.5 4.5"/><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  phone: '<rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M10.5 18.5h3"/>',
};
const icon = (name, size, cls) => `<svg class="ic${cls ? ' ' + cls : ''}" width="${size || 24}" height="${size || 24}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${I[name] || ''}</svg>`;
const wordmark = (tag) => `<${tag} class="wm" ${tag === 'a' ? 'href="/" data-link aria-label="Alip, start page"' : 'aria-label="Alip"'}><span aria-hidden="true">ali<span class="wm-p">p<span class="b1"></span><span class="b2"></span></span></span></${tag}>`;

/* ---------- expense kinds ---------- */
const KIND = {
  dine: { label: 'Dine', blurb: 'Tally who had what, or split the bill', modes: ['items', 'even'], q: 'Who shares it?' },
  fare: { label: 'Fare', blurb: 'Split between whoever rode', modes: ['even', 'custom'], q: 'Who rode?' },
  tickets: { label: 'Tickets', blurb: 'One price a head, tick who went', modes: ['head', 'custom'], q: 'Who went?' },
  stay: { label: 'Stay', blurb: 'Split the room or the whole place', modes: ['even', 'custom'], q: 'Who stayed?' },
  groceries: { label: 'Groceries', blurb: 'Split evenly, or by who wanted what', modes: ['items', 'even'], q: 'Who shares it?' },
  other: { label: 'Something else', name: 'Expense', blurb: 'Name it, then choose who shares it', modes: ['even', 'custom'], q: 'Who shares it?' },
};
const KIND_ORDER = ['dine', 'fare', 'tickets', 'stay', 'groceries', 'other'];
const MODE_LABEL = { items: 'Tally items', even: 'Split evenly', head: 'Price a head', custom: 'Set amounts' };
const MODE_DESC = { items: 'pay your own', even: 'split evenly', head: 'price a head', custom: 'set amounts' };
const kindOf = m => KIND[m.kind] ? m.kind : 'dine';
const kicon = (m, size) => `<span class="kicon k-${kindOf(m)}${size ? ' ' + size : ''}" aria-hidden="true">${icon(kindOf(m), size === 'lg' ? 28 : 22)}</span>`;
const modesFor = m => { const ms = KIND[kindOf(m)].modes.slice(); if (!ms.includes(m.mode)) ms.unshift(m.mode); return ms; };
const amongOf = (m, s) => (m.evenAmong && m.evenAmong.length ? m.evenAmong : s.people.map(p => p.id)).filter(id => s.people.some(p => p.id === id));

/* ---------- people tints ---------- */
function tint(s, pid){
  if (pid === s.bankerId) return 'tp';
  const i = s.people.filter(p => p.id !== s.bankerId).findIndex(p => p.id === pid);
  return 't' + ((i < 0 ? 0 : i) % 6);
}
const av = (s, p, size) => `<span class="av ${tint(s, p.id)}${size ? ' ' + size : ''}" aria-hidden="true">${esc(initial(p.name))}</span>`;
const payerOf = s => s.people.find(p => p.id === s.bankerId);
const payerName = s => { const p = payerOf(s); return p ? p.name : 'The payer'; };

/* ---------- this browser's memory ---------- */
function loadTrips(){
  try { const a = JSON.parse(localStorage.getItem('alip-trips') || '[]'); return Array.isArray(a) ? a.filter(t => t && ID_OK.test(t.id)) : []; } catch (e) { return []; }
}
function saveTrips(a){ try { localStorage.setItem('alip-trips', JSON.stringify(a)); } catch (e) {} }
function rememberTrip(id, patch){
  const a = loadTrips(), i = a.findIndex(t => t.id === id);
  if (i >= 0){ const next = Object.assign({}, a[i], patch); if (JSON.stringify(next) === JSON.stringify(a[i])) return; a[i] = next; }
  else a.unshift(Object.assign({ id }, patch));
  saveTrips(a);
}
function forgetTrip(id){ saveTrips(loadTrips().filter(t => t.id !== id)); }
function storedKey(id){ const t = loadTrips().find(x => x.id === id); return t && KEY_OK.test(t.key || '') ? t.key : ''; }
function getMe(id){ try { return localStorage.getItem('alip-me-' + id) || ''; } catch (e) { return ''; } }
function setMe(id, pid){ try { if (pid) localStorage.setItem('alip-me-' + id, pid); else localStorage.removeItem('alip-me-' + id); } catch (e) {} }
function flag(k, v){ try { if (v === undefined) return localStorage.getItem(k) === '1'; if (v) localStorage.setItem(k, '1'); else localStorage.removeItem(k); } catch (e) {} return false; }

/* ---------- the payer's account ----------
   Only the email and the account's trip list are kept, in memory. The session is an HttpOnly cookie the
   browser sends by itself. Passwords never go to localStorage, the address, data-keep snapshots or the console:
   while a password field is on screen its text lives in `pw` (so a re-render does not wipe it) and is cleared
   after a successful submit or when the screen goes. */
let account = null;          // {email} when signed in
let acctTrips = [];          // [{id, name, updatedAt}] owned by the account, newest first
let meStatus = 'loading';    // 'loading' | 'ok' | 'error'
let meSeq = 0;
let authEpoch = 0;           // goes up on every sign in and sign out, so an open trip reloads its owner flag
let acctUi = { mode: 'signin', busy: false, err: '' };
let pwUi = { open: false, busy: false, err: '' };
let showPw = false, acctPushed = false;
const pw = { acct: '', cur: '', next: '' };
const PW_FIELDS = { 'acct-pass': 'acct', 'pw-cur': 'cur', 'pw-new': 'next' };
function clearAcctPw(){ pw.acct = ''; acctUi.err = ''; acctUi.busy = false; showPw = false; }
function clearChangePw(){ pw.cur = ''; pw.next = ''; pwUi = { open: false, busy: false, err: '' }; showPw = false; }
async function postJson(url, body, headers){
  let res = null, d = {};
  try {
    res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: Object.assign({ 'content-type': 'application/json' }, headers || {}), body: JSON.stringify(body || {}) });
    d = res.status === 204 ? {} : (await res.json().catch(() => ({})) || {});
  } catch (e) { res = null; }
  return { res, d };
}
async function loadMe(){
  const seq = ++meSeq;
  let res = null, d = null;
  try { res = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' }); d = await res.json().catch(() => null); } catch (e) { res = null; }
  if (seq !== meSeq) return account;
  if (res && res.ok && d && typeof d === 'object'){
    account = d.user && typeof d.user.email === 'string' ? { email: d.user.email } : null;
    acctTrips = account && Array.isArray(d.trips) ? d.trips.filter(t => t && ID_OK.test(t.id)).map(t => ({ id: t.id, name: String(t.name || ''), updatedAt: t.updatedAt })) : [];
    meStatus = 'ok';
  } else if (meStatus === 'loading') meStatus = 'error';
  scheduleRender();
  if (cur) maybeClaim(cur);
  return account;
}
/* Trips for "Your trips": the account's first, then the ones this browser remembers, no duplicates. */
function tripList(){
  const seen = new Set(), out = [];
  if (account) acctTrips.forEach(t => { if (seen.has(t.id)) return; seen.add(t.id); out.push({ id: t.id, name: t.name, sub: 'In your account' }); });
  loadTrips().forEach(t => {
    if (seen.has(t.id)) return; seen.add(t.id);
    out.push({ id: t.id, name: t.name, sub: t.key ? 'You started this' : t.acct ? 'In your account' : 'A friend\'s trip' });
  });
  return out;
}
const tripRow = (t, idp) => `<li><a class="xrow" id="${idp}-${esc(t.id)}" href="/t/${esc(t.id)}" data-link>
  <span class="kicon k-trip" aria-hidden="true">${esc(initial(t.name || 'Trip'))}</span>
  <span class="xrow-t"><span class="xrow-n">${esc(t.name || 'Trip')}</span><span class="xrow-s">${esc(t.sub)}</span></span>${icon('chev', 20, 'chev')}</a></li>`;
/* A trip this browser owns by key, opened while signed in and not in any account yet, joins the account quietly. */
async function maybeClaim(T){
  if (!T || T.claimTried || T.closed || T.dead || T.status !== 'ok' || !account || !T.owner || !T.key || T.account !== 'none') return;
  T.claimTried = true;
  const { res } = await postJson(api(T) + '/claim', {}, { 'x-alip-key': T.key });
  if (res && res.ok){ T.account = 'mine'; loadMe(); paint(T); }
}

/* ---------- app state ---------- */
const app = document.getElementById('app');
const toastEl = document.getElementById('toast');
let page = 'home';      // 'home' or 'trip'
let cur = null;         // the open trip's sync session
let ui = freshUi();
let qrState = { msg: '', bad: false, busy: false };
let toastTimer = 0, toastClear = 0, copyText = '', creating = false, newFriends = [];
const liveEl = document.getElementById('live');

/* ---------- small moments ----------
   The view is rebuilt on every render, so short effects are kept here with the time they started and put back
   on the new elements after each render (with a negative delay, so an animation carries on instead of restarting).
   copied: button id -> time it copied, so the button reads "Copied" for two seconds through any re-render.
   marks: check marks that drew in once for an event and stay until the screen changes. */
const fx = new Map();
const copied = new Map();
const marks = new Set();
const COPIED_MS = 2000;
function fxAdd(key, sel, cls, dur){ if (!reduced()) fx.set(key, { sel, cls, dur, ts: performance.now() }); }
function fxApply(){
  const now = performance.now();
  fx.forEach((f, k) => {
    const age = now - f.ts;
    if (age >= f.dur){ fx.delete(k); return; }
    let els = []; try { els = app.querySelectorAll(f.sel); } catch (e) {}
    els.forEach(el => { el.classList.add(f.cls); if (age > 16) el.style.animationDelay = -Math.round(age) + 'ms'; });
  });
}
const isCopied = id => { const t = copied.get(id); return !!t && Date.now() - t < COPIED_MS; };
const copyLab = (id, html) => isCopied(id) ? `${icon('check', 20)}<span>Copied</span>` : html;
const copyCls = id => isCopied(id) ? ' is-copied' : '';
function markCopied(id){
  const t = Date.now(); copied.set(id, t);
  setTimeout(() => { if (copied.get(id) === t){ copied.delete(id); scheduleRender(); } }, COPIED_MS + 20);
}
function announce(msg){ if (!liveEl) return; liveEl.textContent = ''; setTimeout(() => { liveEl.textContent = msg; }, 60); }
/* A person's balance and every expense total, to tell what a live update from someone else changed. */
function liveSnap(s){
  const tabs = A.tripTabs(s), out = { p: {}, m: {} };
  s.people.forEach(p => { out.p[p.id] = { b: tabs[p.id].balance, t: tabs[p.id].total, c: !!tabs[p.id].claim }; });
  s.meals.forEach(m => { out.m[m.id] = A.mealShares(m, s.people).total; });
  return out;
}
function liveDiff(T, a, b){
  if (T !== cur) return;
  for (const pid in b.p){ const x = a.p[pid], y = b.p[pid]; if (x && x.b !== y.b) fxAdd('hl:p' + pid, '#row-' + pid, 'flash', 900); }
  for (const mid in b.m){ if (mid in a.m && a.m[mid] !== b.m[mid]) fxAdd('hl:m' + mid, '#meal-' + mid + ',#mine-' + mid, 'flash', 900); }
  // A friend whose tab just became all square gets the check mark once.
  const me = !T.owner && getMe(T.id), x = me && a.p[me], y = me && b.p[me];
  if (x && y && (x.b > 0 || x.c) && y.b === 0 && y.t > 0){ marks.add('sq:' + me); fxAdd('chk', '.drawcheck path', 'draw', 350); }
}
/* After the owner confirms a claim or records a payment: a check mark when that person is now at zero. */
function squareMark(pid){
  const t = A.tripTabs(S())[pid];
  if (t && t.balance === 0 && t.total > 0){ marks.add('sq:' + pid); fxAdd('chk', '.drawcheck path', 'draw', 350); }
}
function freshUi(){
  return { view: 'people', person: null, mealId: null, pid: null, edit: false, adding: false, chip: false, chipPid: null,
    confirm: null, mark: null, sqOpen: false, installOpen: false, qrBig: false, pushed: false, backY: 0 };
}

/* ---------- sync with the server ----------
   server = last state the server confirmed. view = queued ops applied over a clone of it.
   Ops are absolute (qty n, among on/off, mealSet values), so applying one twice is harmless. */
function session(id){
  return { id, key: storedKey(id), status: 'loading', owner: false, account: '', epoch: authEpoch, claimTried: false, server: null, version: -1, queue: [], inflight: false,
    retryDelay: 0, retryTimer: 0, saveErr: false, liveDown: false, es: null, esTimer: 0, view: null, closed: false, dead: false };
}
/* The server's `owner` flag is the only test for the owner view: a saved key alone is not enough (the banner
   below says so) and a signed-in account that owns the trip is enough without a key. */
function setAccess(T, d){
  T.owner = !!d.owner;
  T.account = ['mine', 'other', 'none'].includes(d.account) ? d.account : '';
  if (T.owner && !T.key) rememberTrip(T.id, { acct: true });
}
const api = T => '/api/trips/' + encodeURIComponent(T.id);
function hdr(T, json){ const h = {}; if (json) h['content-type'] = 'application/json'; if (T.key) h['x-alip-key'] = T.key; return h; }
function paint(T){ if (T === cur) scheduleRender(); }
function viewState(T){
  if (!T.view){ const s = clone(T.server); T.queue.forEach(op => A.applyOp(s, op, T.owner)); T.view = s; }
  return T.view;
}
function setServer(T, version, state){
  if (!state || typeof state !== 'object' || !Array.isArray(state.people) || !Number.isInteger(version) || version < T.version) return;
  T.version = version; T.server = A.normalize(state); T.view = null;
  if (state.name) rememberTrip(T.id, { name: state.name });
}
async function load(T){
  T.status = 'loading'; T.loadAt = Date.now(); paint(T);
  // The skeleton only shows when opening takes longer than a moment.
  setTimeout(() => { if (T === cur && T.status === 'loading') scheduleRender(); }, 160);
  let res, d;
  try { res = await fetch(api(T), { headers: hdr(T), cache: 'no-store' }); d = await res.json().catch(() => null); } catch (e) { res = null; }
  if (T.closed) return;
  if (res && res.status === 404){ T.status = 'missing'; return paint(T); }
  if (!res || !res.ok || !d || !d.state){ T.status = 'error'; return paint(T); }
  setAccess(T, d);
  setServer(T, d.version, d.state);
  T.status = 'ok';
  readHash(T);
  listen(T); paint(T);
  maybeClaim(T);
}
function listen(T){
  if (T.closed || T.dead || !window.EventSource) return;
  const es = new EventSource(api(T) + '/events'); T.es = es;
  es.onopen = () => { if (T.liveDown){ T.liveDown = false; paint(T); } };
  es.onmessage = e => {
    let d = null; try { d = JSON.parse(e.data); } catch (err) { return; }
    if (!d || !d.state) return;
    // Compare what this device showed with what it shows now: only someone else's change differs (this device's own
    // ops were already in the view).
    let before = null; try { if (T.server && T === cur) before = liveSnap(viewState(T)); } catch (err) {}
    T.liveDown = false; setServer(T, d.version, d.state);
    if (before) try { liveDiff(T, before, liveSnap(viewState(T))); } catch (err) {}
    paint(T);
  };
  es.addEventListener('gone', () => gone(T));
  es.onerror = () => {
    if (T.closed || T.dead) return;
    if (!T.liveDown){ T.liveDown = true; paint(T); }
    if (es.readyState === 2){ es.close(); clearTimeout(T.esTimer); T.esTimer = setTimeout(() => recheck(T), 5000); }
  };
}
async function recheck(T){
  if (T.closed || T.dead) return;
  try {
    const res = await fetch(api(T), { headers: hdr(T), cache: 'no-store' });
    if (res.status === 404) return gone(T);
    if (res.ok){ const d = await res.json(); if (T.closed || T.dead) return; setAccess(T, d); T.view = null; setServer(T, d.version, d.state); paint(T); }
  } catch (e) {}
  listen(T);
}
function gone(T){
  T.dead = true; T.status = 'gone'; T.queue = []; T.view = null;
  if (T.es) T.es.close(); clearTimeout(T.esTimer); clearTimeout(T.retryTimer);
  forgetTrip(T.id); paint(T);
}
function closeTrip(){
  const T = cur; if (!T) return;
  T.closed = true; if (T.es) T.es.close(); clearTimeout(T.esTimer);
  cur = null; // a session with unsaved ops keeps sending them in the background
  clearChangePw();
}
function dispatch(ops){
  const T = cur; if (!T || T.status !== 'ok') return false;
  ops = [].concat(ops);
  const next = clone(viewState(T));
  for (const op of ops){ const err = A.applyOp(next, op, T.owner); if (err){ toast(err.message); return false; } }
  T.queue.push(...ops); T.view = next;
  pump(T);
  return true;
}
async function pump(T){
  if (T.inflight || T.retryTimer || T.dead || !T.queue.length) return;
  const batch = T.queue.slice(0, 20);
  T.inflight = true;
  let res = null, d = {};
  try {
    res = await fetch(api(T) + '/ops', { method: 'POST', headers: hdr(T, true), body: JSON.stringify({ ops: batch }) });
    d = await res.json().catch(() => ({})) || {};
  } catch (e) { res = null; }
  T.inflight = false;
  if (T.dead) return;
  if (res && res.ok){
    T.queue.splice(0, batch.length); T.view = null; T.retryDelay = 0; T.saveErr = false;
    setServer(T, d.version, d.state); paint(T);
    return pump(T);
  }
  if (res && res.status === 404) return gone(T);
  if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429){
    T.queue.splice(0, batch.length); T.view = null; T.saveErr = false;
    if (T === cur) toast(d.error || 'That change could not be saved.');
    paint(T);
    return pump(T);
  }
  T.saveErr = true;
  T.retryDelay = Math.min(30000, T.retryDelay ? T.retryDelay * 2 : 1000);
  T.retryTimer = setTimeout(() => { T.retryTimer = 0; pump(T); }, T.retryDelay);
  paint(T);
}
addEventListener('online', () => { const T = cur; if (T && T.retryTimer){ clearTimeout(T.retryTimer); T.retryTimer = 0; pump(T); } scheduleRender(); });
addEventListener('offline', () => scheduleRender());
addEventListener('beforeunload', e => { if (cur && cur.queue.length){ e.preventDefault(); e.returnValue = ''; } });

/* ---------- routing ----------
   Path: "/" home, "/t/:id" trip. Hash: the screen inside a trip ("#people", "#people/<pid>", "#expenses",
   "#expenses/<mealId>", "#add", "#trip", "#mine"). Tabs replace the history entry; sub-screens push one,
   so the phone's back button closes them. "#k=<key>" and "#me=<pid>" are read once and removed. */
const views = T => T && T.owner ? ['people', 'expenses', 'add', 'trip'] : ['mine', 'expenses'];
const isSub = () => !!(ui.person || ui.mealId || ui.view === 'add');
function hashFor(){
  let h = ui.view;
  if (ui.view === 'people' && ui.person) h += '/' + ui.person;
  if (ui.view === 'expenses' && ui.mealId) h += '/' + ui.mealId;
  return '#' + h;
}
function readHash(T){
  const raw = location.hash.slice(1);
  if (/^(k|me)=/.test(raw) || raw === 'account') return;
  let [v, sub] = raw.split('/');
  v = { who: 'people', meals: 'expenses' }[v] || v;
  const vs = views(T);
  if (!vs.includes(v)) v = vs[0];
  if (ui.view !== v || (sub || null) !== (ui.person || ui.mealId)){ ui.chip = false; ui.confirm = null; ui.mark = null; ui.edit = false; ui.adding = false; marks.clear(); }
  ui.view = v;
  ui.person = v === 'people' && sub && ID_OK.test(sub) ? sub : null;
  ui.mealId = v === 'expenses' && sub && ID_OK.test(sub) ? sub : null;
}
function takeHash(id){
  const h = location.hash;
  if (h.startsWith('#k=')){
    let k = ''; try { k = decodeURIComponent(h.slice(3)); } catch (e) {}
    if (KEY_OK.test(k)) rememberTrip(id, { key: k });
    history.replaceState(null, '', location.pathname);
    return 'key';
  }
  if (h.startsWith('#me=')){
    let p = ''; try { p = decodeURIComponent(h.slice(4)); } catch (e) {}
    if (ID_OK.test(p)) setMe(id, p);
    history.replaceState(null, '', location.pathname);
  }
  return '';
}
/* "#account" (sign in or create an account) sits on top of whatever path it was opened from: "/" or a trip.
   An open trip stays connected underneath, and closing the screen goes back to it. It is matched exactly, so it
   never meets the "#k=" / "#me=" handling or a section hash. */
const ACCOUNT_HASH = '#account';
function route(){
  const m = location.pathname.match(TRIP_PATH), prevPage = page;
  if (location.hash === ACCOUNT_HASH){
    if (page !== 'account'){ clearAcctPw(); navTo('fwd', 0); }
    if (!m) closeTrip();
    page = 'account'; render(); return;
  }
  if (page === 'account'){ clearAcctPw(); acctPushed = false; navTo('back', 0); }
  if (!m){ closeTrip(); if (!nav && prevPage !== 'home') navTo('fade', 0); page = 'home'; ui = freshUi(); render(); return; }
  const id = m[1];
  const gotKey = takeHash(id);
  page = 'trip';
  if (gotKey && cur && cur.id === id && cur.key !== storedKey(id)) closeTrip();
  if (cur && cur.id === id && cur.epoch !== authEpoch) closeTrip();
  if (!cur || cur.id !== id){ closeTrip(); ui = freshUi(); cur = session(id); if (!nav) navTo('fade', 0); load(cur); render(); return; }
  const wasSub = prevPage === 'trip' && isSub();
  if (cur.status === 'ok') readHash(cur);
  if (!nav && wasSub && !isSub()) navTo('back', ui.backY || 0);
  else if (!nav && !wasSub && isSub()) navTo('fwd', 0);
  render();
}
function go(path){ history.pushState(null, '', path); copyText = ''; navTo('fade', 0); route(); }
addEventListener('popstate', route);
addEventListener('hashchange', () => { if (/^#(k|me)=/.test(location.hash)) route(); });
function setTab(v){
  const same = ui.view === v && !isSub();
  ui.view = v; ui.person = null; ui.mealId = null; ui.pushed = false; resetTransient();
  history.replaceState(null, '', hashFor());
  navTo(same ? '' : 'fade', 0);
}
function openSub(view, id){
  ui.backY = window.scrollY;
  const from = ui.view;
  ui.view = view; ui.person = view === 'people' ? id : null; ui.mealId = view === 'expenses' ? id : null; resetTransient();
  // A new expense replaces the kind picker with the expense list underneath, so back lands on the list.
  if (from === 'add' && ui.pushed) history.replaceState(null, '', '#expenses');
  history.pushState(null, '', hashFor()); ui.pushed = true;
  navTo('fwd', 0);
}
function goBack(){
  if (ui.pushed){ ui.pushed = false; history.back(); return 'async'; }
  const v = ui.view === 'add' ? 'people' : ui.view;
  setTab(v);
  if (nav) nav.kind = 'back';
}
function resetTransient(){ ui.chip = false; ui.chipPid = null; ui.confirm = null; ui.mark = null; ui.edit = false; ui.adding = false; ui.qrBig = false; copyText = ''; clearChangePw(); marks.clear(); copied.clear(); }

/* ---------- shared pieces ---------- */
/* Offline says it all: it stands in for "Not saved yet" and "Live updates stopped", so only one banner shows. */
function banners(T){
  let h = '';
  const off = navigator.onLine === false;
  if (off) h += `<div class="banner offline" id="offline" role="status">You are offline. Changes will send when you are back.</div>`;
  else if (T && T.saveErr) h += `<div class="banner warn" role="alert">Not saved yet. Retrying.</div>`;
  if (T && T.liveDown && !off) h += `<div class="banner">Live updates stopped. Reconnecting.</div>`;
  if (T && T.status === 'ok' && T.key && !T.owner) h += `<div class="banner">The owner link saved on this device no longer works for this trip.</div>`;
  return h ? `<div class="banners">${h}</div>` : '';
}
/* Banners sit under the screen's header. */
function underHeader(html, b){
  if (!b) return html;
  const i = html.indexOf('</header>');
  return i < 0 ? b + html : html.slice(0, i + 9) + b + html.slice(i + 9);
}
function copyBox(){
  return copyText ? `<section class="card pad copybox"><div class="row-between"><h2>Copy this text</h2><button class="icon-btn" id="copy-close" data-act="closeCopy" aria-label="Close">${icon('close')}</button></div>
    <label class="f" for="copy-box">Copying did not work here. Select the text and copy it.<textarea id="copy-box" readonly>${esc(copyText)}</textarea></label></section>` : '';
}
function bar(pct){ return `<div class="prog"><div class="prog-fill" data-w="${Math.max(0, Math.min(100, Math.round(pct)))}"></div></div>`; }
function topOwner(s){
  return `<header class="top">${wordmark('a')}<button class="pill" id="trip-pill" data-act="tab" data-view="trip" ${ui.view === 'trip' ? 'aria-current="page"' : ''}><span class="pill-t">${esc(s.name)}</span>${icon('trip', 18)}<span class="sr">, trip settings</span></button></header>`;
}
function topFriend(s, me){
  return `<header class="top">${wordmark('a')}<button class="pill pill-me" id="me-pill" data-act="notMe">${av(s, me, 'xs')}${esc(me.name)}<span class="sr">. Not you? Pick your name</span></button></header>`;
}
function subTop(backLabel, title, sub, extra, lead){
  return `<header class="subtop"><button class="icon-btn" id="back" data-act="back" aria-label="${esc(backLabel)}">${icon('back')}</button>${lead || ''}
    <div class="subtop-t"><h1>${esc(title)}</h1>${sub ? `<span>${esc(sub)}</span>` : ''}</div>${extra || ''}</header>`;
}
function tabbar(items){
  const cols = items.length === 2 && items[0][0] === 'mine' ? 'two' : 'three';
  const btn = ([v, label, ic]) => `<button class="tab" id="tab-${v}" data-act="tab" data-view="${v}" ${ui.view === v ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></button>`;
  if (cols === 'two') return `<nav class="tabbar two" aria-label="Sections">${items.map(btn).join('')}</nav>`;
  return `<nav class="tabbar three" aria-label="Sections">${btn(items[0])}
    <button class="fab" id="add-expense" data-act="openAdd" aria-label="Add an expense">${icon('plus', 26)}</button>${btn(items[1])}</nav>`;
}
function inkbar(label, amount, button){
  return `<div class="inkbar"><div class="ib-l"><span class="ib-lab">${label}</span><span class="ib-amt">${cents(amount)}</span></div>${button || ''}</div>`;
}
function tallyMarks(n){ return n ? `<span class="marks" aria-hidden="true">${'<span></span>'.repeat(Math.min(n, 5))}</span>` : ''; }
function shareLines(sh){
  return sh.lines.map(l => `<li><span>${l.qty > 1 ? l.qty + ' × ' : ''}${esc(l.name)}${l.share > 1 ? ', split ' + l.share + ' ways' : ''}</span><span class="num">${peso(l.amount)}</span></li>`).join('')
    + (sh.extra ? `<li><span>Share of service charge</span><span class="num">${peso(sh.extra)}</span></li>` : '');
}
function shortLines(m, sh, s){
  if (m.mode === 'even') return 'Split ' + amongOf(m, s).length + ' ways';
  if (m.mode === 'head') return kindOf(m) === 'tickets' ? '1 ticket' : 'One head';
  if (m.mode === 'custom') return 'Set amount';
  const parts = sh.lines.map(l => (l.qty > 1 ? l.qty + ' ' : '') + l.name + (l.share > 1 ? ', split ' + l.share + ' ways' : ''));
  return parts.join(', ') + (sh.extra ? ', service charge' : '');
}
const lowerFirst = t => /^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
const payLabel = p => p.note || (p.method === 'cash' ? 'Cash' : 'GCash');
const sortedMeals = s => s.meals.map((m, i) => [m, i]).sort((a, b) => String(b[0].at || '').localeCompare(String(a[0].at || '')) || b[1] - a[1]).map(x => x[0]);
function mealStatus(s, m, sh){
  const d = day(m.at);
  let st = '', warn = false;
  if (m.mode === 'items'){
    const left = s.people.filter(p => !A.entered(m, sh, p.id)).length;
    if (left) st = left + ' still to fill in';
    else if (m.paid != null && m.paid > sh.total){ st = peso(m.paid - sh.total) + ' not on anyone\'s tab'; warn = true; }
    else if (m.paid != null && m.paid < sh.total){ st = peso(sh.total - m.paid) + ' more than you paid'; warn = true; }
    else st = 'Everyone is in';
    if (!m.items.length) st = 'No items yet';
  } else if (m.mode === 'even') st = 'Split ' + amongOf(m, s).length + ' ways';
  else if (m.mode === 'head') st = peso(m.headPrice || 0) + ' a head, ' + amongOf(m, s).length + ' went';
  else st = 'Set amounts';
  return { text: d ? d + ', ' + lowerFirst(st) : st, warn };
}
/* Where one expense on a person's tab stands (x is an entry of tripTabs()[pid].meals): "Paid" with a check,
   "₱X left of ₱Y" when part of it is paid, or just the amount. */
function owedCell(x, draw){
  if (x.settled) return `<span class="st-paid">${paidCheck(draw)}Paid</span>`;
  if (x.paid > 0) return `<span class="st-left"><span>${peso(x.left)} left</span><small>of ${peso(x.share.total)}</small></span>`;
  return peso(x.share.total);
}
function expenseRow(s, m, amount, sub, subCls, idp){
  return `<li><button class="xrow" id="${idp}-${esc(m.id)}" data-act="openMeal" data-id="${esc(m.id)}">${kicon(m)}
    <span class="xrow-t"><span class="xrow-n">${esc(m.name || 'Expense')}</span><span class="xrow-s ${subCls || ''}">${esc(sub)}</span></span>
    <span class="xrow-a num">${amount}</span></button></li>`;
}

/* ---------- install card ---------- */
let installEvt = null, installIosShown = false;
const standalone = () => { try { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch (e) { return false; } };
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = () => /Android/.test(navigator.userAgent);
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; scheduleRender(); });
addEventListener('appinstalled', () => { installEvt = null; flag('alip-install-closed', true); scheduleRender(); });
/* Appearance: follows the phone unless the person picks light or dark on this device. */
function themePref(){ try { return localStorage.getItem('alip-theme') || ''; } catch (e) { return ''; } }
function applyTheme(){
  const t = themePref(), root = document.documentElement;
  if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t); else root.removeAttribute('data-theme');
  chromeColor = ''; syncChrome();
}
/* The phone's status bar takes the colour of what is under it: the ground, or the surface on screens whose top
   is the surface colour (the owner's people list and every sub-screen header). Read from the theme's own colours. */
let chromeColor = '';
function syncChrome(){
  const surf = document.body.classList.contains('on-surface') || !!app.querySelector('.subtop');
  const c = getComputedStyle(document.documentElement).getPropertyValue(surf ? '--surface' : '--ground').trim();
  if (!c || c === chromeColor) return;
  chromeColor = c;
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => { m.removeAttribute('media'); m.setAttribute('content', c); });
}
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!themePref()) applyTheme(); }); } catch (e) {}
function themeCard(){
  const t = themePref();
  const b = (v, label) => `<button id="theme-${v || 'auto'}" data-act="setTheme" data-theme="${v}" aria-pressed="${t === v}">${label}</button>`;
  return `<section class="card pad"><h2>Appearance</h2><div class="seg" role="group" aria-label="Appearance">${b('', 'Auto')}${b('light', 'Light')}${b('dark', 'Dark')}</div></section>`;
}
function installCard(){
  if (standalone() || flag('alip-install-closed')) return '';
  let body;
  if (installEvt) body = `<p class="muted">Open your trips in one tap, like any other app.</p><button class="btn main" id="install" data-act="install">Install Alip</button>`;
  else if (!ui.installOpen) body = `<p class="muted">Open your trips in one tap, like any other app.</p><button class="btn" id="install-how" data-act="installHow" aria-expanded="false">Show me how</button>`;
  else {
    const ios = isIOS(), android = isAndroid();
    const iosSteps = `<div><h3>On iPhone</h3><ol class="steps"><li>Tap the Share button at the bottom of Safari.</li><li>Choose Add to Home Screen.</li></ol></div>`;
    const andSteps = `<div><h3>On Android</h3><ol class="steps"><li>Open the browser menu, the three dots at the top.</li><li>Choose Install app or Add to Home screen.</li></ol></div>`;
    if (ios) installIosShown = true;
    body = (ios ? iosSteps : android ? andSteps : iosSteps + andSteps)
      + (ios || !android ? `<p class="muted">Keep this page open while you add it.</p>` : '');
  }
  return `<section class="card pad install"><div class="row-between"><div class="install-h"><span class="appicon" aria-hidden="true"><span class="wm-p">p<span class="b1"></span><span class="b2"></span></span></span><h2>Put Alip on your home screen</h2></div>
    <button class="icon-btn" id="install-close" data-act="installClose" aria-label="Close">${icon('close')}</button></div>${body}</section>`;
}
/* iPhone keeps home-screen apps in their own storage: while the steps show, the address carries the owner key
   (or the friend's name) so the installed app starts with it. It is removed again when the card goes. */
function installHash(){
  if (page !== 'trip' || !cur) return;
  const h = location.hash;
  let want = '';
  if (installIosShown){
    if (cur.owner && cur.key) want = '#k=' + cur.key;
    else if (!cur.owner && getMe(cur.id)) want = '#me=' + getMe(cur.id);
  }
  if (want && h !== want) history.replaceState(null, '', location.pathname + want);
  else if (!want && /^#(k|me)=/.test(h)) history.replaceState(null, '', location.pathname + hashFor());
}

/* ---------- home ---------- */
function viewHome(){
  const list = tripList();
  const trips = list.length ? `<section class="sect"><h2 class="sect-h">Your trips</h2><ul class="card list" id="your-trips">${list.map(t => tripRow(t, 'trip')).join('')}</ul></section>` : '';
  const chips = newFriends.map((n, i) => `<li class="fchip"><span>${esc(n)}</span><button class="fchip-x" id="nf-x-${i}" data-act="dropFriend" data-i="${i}" aria-label="Remove ${esc(n)}">${icon('close', 16)}</button></li>`).join('');
  const acctRow = account ? `<section class="acct-row" id="acct-row"><span class="acct-who"><span class="muted">Signed in as</span> <strong id="acct-email-shown">${esc(account.email)}</strong></span>
    <button class="link" id="sign-out" data-act="signOut">Sign out</button></section>` : '';
  const keepCard = !account && meStatus === 'ok' ? `<section class="card pad" id="keep-card"><h2>Keep your trips safe</h2>
    <p class="muted">Your trips live in this browser for now. With an account you get them back after clearing it or on a new phone.</p>
    <div class="btn-row"><button class="btn main" id="home-signup" data-act="openAccount" data-mode="signup">Create an account</button><button class="btn" id="home-signin" data-act="openAccount" data-mode="signin">Sign in</button></div></section>` : '';
  return `<div class="screen">
  <header class="top">${wordmark('span')}</header>
  <main class="stack">
  ${acctRow}
  ${trips}
  <section class="intro">
    <h1 class="h1">${list.length ? 'Start a new list.' : 'Start a list for your outing.'}</h1>
    <p class="muted lead">You pay, your friends pay you back. Alip keeps count of who had what.</p>
  </section>
  <section class="card pad form">
    <label class="f" for="new-trip-name">Name of the trip<input type="text" id="new-trip-name" data-keep data-next="new-trip-me" maxlength="80" placeholder="Weekend in Siargao" autocomplete="off" enterkeyhint="next"></label>
    <label class="f" for="new-trip-me">Your name<input type="text" id="new-trip-me" data-keep data-next="new-friend" maxlength="80" placeholder="You" autocapitalize="words" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="next"></label>
    <div class="f"><label for="new-friend">Your friends</label>
      ${chips ? `<ul class="fchips" aria-label="Friends on the list">${chips}</ul>` : ''}
      <div class="addrow"><input type="text" id="new-friend" data-keep data-enter="addFriend" maxlength="80" placeholder="A friend's name" autocapitalize="words" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done">
      <button class="btn" id="add-friend" data-act="addFriend">Add</button></div>
      <span class="hint">You can add more people later.</span></div>
    <button class="btn main big" id="create-trip" data-act="createTrip" ${creating ? 'disabled' : ''}>${creating ? 'Starting the list' : 'Start the list'}</button>
  </section>
  ${keepCard}
  </main></div>`;
}

/* ---------- owner: people ---------- */
function viewPeople(s){
  const tabs = A.tripTabs(s), payer = payerOf(s);
  const others = s.people.filter(p => p.id !== s.bankerId);
  const owing = others.filter(p => tabs[p.id].balance > 0).sort((a, b) => tabs[b.id].balance - tabs[a.id].balance);
  const neg = others.filter(p => tabs[p.id].balance < 0);
  const square = others.filter(p => tabs[p.id].balance === 0);
  const owed = owing.reduce((a, p) => a + tabs[p.id].balance, 0);
  const billed = others.reduce((a, p) => a + tabs[p.id].total, 0);
  const back = others.reduce((a, p) => a + Math.min(tabs[p.id].paid, tabs[p.id].total), 0);
  let hero;
  if (!billed && !owed){
    hero = `<section class="hero"><div class="hero-lab">Nobody owes you yet</div><div class="hero-amt" id="hero-amt">${peso(0)}</div>
      <p class="hero-sub">Add what you paid for. Alip works out each person's part.</p>
      <div class="hero-btns"><button class="btn ink" id="hero-add" data-act="openAdd">Add an expense</button><button class="btn line${copyCls('hero-link')}" id="hero-link" data-act="shareLink">${copyLab('hero-link', 'Share the link')}</button></div></section>`;
  } else {
    const lab = owed ? (owing.length === 1 ? esc(owing[0].name) + ' owes you' : numWord(owing.length) + ' friends owe you') : 'Nobody owes you now';
    hero = `<section class="hero"><div class="hero-lab">${lab}</div><div class="hero-amt" id="hero-amt">${bigPeso(owed)}</div>
      <div class="hero-prog">${bar(billed ? back / billed * 100 : 0)}<div class="hero-sub">${peso(back)} back so far, out of ${peso(billed)}</div></div>
      <div class="hero-btns">${owed ? `<button class="btn ink${copyCls('remind-all')}" id="remind-all" data-act="remindAll">${copyLab('remind-all', 'Remind everyone')}</button>` : ''}<button class="btn ${owed ? 'line' : 'ink'}${copyCls('share-summary')}" id="share-summary" data-act="shareSummary">${copyLab('share-summary', 'Share summary')}</button></div></section>`;
  }
  const row = p => {
    const t = tabs[p.id];
    let sub = `<span class="prow-s">${t.meals.length ? plural(t.meals.length, 'expense', 'expenses') : 'Nothing yet'}</span>`;
    if (t.claim) sub = `<span class="prow-s pen">${t.claim.method === 'cash' ? `Says they paid ${peso(t.claim.amount)} in cash. Check it.` : `Says they sent ${peso(t.claim.amount)}. Check GCash.`}</span>`;
    else if (t.balance < 0) sub = `<span class="prow-s pen">You owe ${esc(p.name)} ${peso(-t.balance)}</span>`;
    else if (t.paid > 0 && t.balance > 0) sub = `<span class="prow-s">Paid ${peso(t.paid)} of ${peso(t.total)}</span>`;
    else if (t.balance === 0) sub = `<span class="prow-s">${t.total ? 'All square' : 'Nothing on their tab yet'}</span>`;
    const cls = t.balance > 0 ? 'owes' : t.balance < 0 ? 'pen' : 'paid';
    return `<li><button class="prow" id="row-${esc(p.id)}" data-act="openPerson" data-pid="${esc(p.id)}">${av(s, p)}
      <span class="prow-t"><span class="prow-n">${esc(p.name)}</span>${sub}</span><span class="prow-a num ${cls}">${peso(Math.abs(t.balance))}</span></button></li>`;
  };
  let list = '';
  if (owing.length) list += `<h2 class="list-h">Still owes</h2><ul class="plist">${owing.map(row).join('')}</ul>`;
  if (neg.length) list += `<h2 class="list-h">You owe</h2><ul class="plist">${neg.map(row).join('')}</ul>`;
  if (square.length){
    const allPaid = square.every(p => tabs[p.id].total > 0);
    const paid = square.reduce((a, p) => a + tabs[p.id].paid, 0);
    const verb = square.length === 1 ? (allPaid ? ' has paid' : ' is square') : (allPaid ? ' have paid' : ' are square');
    list += `<ul class="plist"><li><button class="prow sq" id="square-row" data-act="toggleSquare" aria-expanded="${ui.sqOpen}">
      <span class="stackav">${square.slice(0, 3).map(p => av(s, p, 'sm')).join('')}</span>
      <span class="prow-t"><span class="prow-n paid">${esc(names(square.map(p => p.name)))}${verb}</span></span>
      ${paid ? `<span class="prow-a num paid sm">${peso(paid)}</span>` : ''}${icon('chev', 18, 'chev' + (ui.sqOpen ? ' open' : ''))}</button></li>
      ${ui.sqOpen ? square.map(row).join('') : ''}</ul>`;
  }
  if (others.length && !billed && !owed) list += `<div class="empty" id="people-empty"><p class="muted">Nothing is owed yet. Send your friends the link so they can see their tab.</p>
    <button class="btn${copyCls('empty-link')}" id="empty-link" data-act="copyLink">${copyLab('empty-link', icon('copy', 20) + 'Copy the link for your friends')}</button></div>`;
  if (!others.length) list += `<div class="empty"><p class="muted">Nobody else is on this trip yet. Add your friends in Trip.</p><button class="btn" id="go-trip" data-act="tab" data-view="trip">Add friends</button></div>`;
  const mine = payer && tabs[payer.id].total ? `<p class="mine muted">Your own share so far is ${peso(tabs[payer.id].total)}. Nobody owes that.</p>` : '';
  return { cls: 'on-surface', html: `${topOwner(s)}<main class="stack flush">${copyBox()}${hero}${list}${mine}</main>`, tabs: true };
}
function viewPerson(s, p){
  const tabs = A.tripTabs(s), t = tabs[p.id], pn = esc(p.name), payer = p.id === s.bankerId;
  let claim = '';
  if (t.claim){
    const c = t.claim;
    const forList = (Array.isArray(c.parts) ? c.parts : []).map(x => s.meals.find(m => m.id === x.meal)).filter(Boolean).map(m => m.name || 'Expense');
    claim = `<section class="card pad claim"><div class="claim-h">${icon('hand', 22)}<h2>${pn} says they ${c.method === 'cash' ? 'paid ' + peso(c.amount) + ' in cash' : 'sent ' + peso(c.amount) + ' by GCash'}</h2></div>
      ${forList.length ? `<p class="claim-for" id="claim-for">For ${esc(allNames(forList))}.</p>` : ''}
      <p class="muted">${c.method === 'cash' ? 'Confirm once you have the cash.' : 'Check your GCash before you confirm.'}${day(c.at) ? ' Sent ' + esc(day(c.at)) + '.' : ''}</p>
      <div class="btn-row"><button class="btn main" id="claim-ok" data-act="claimConfirm" data-id="${esc(c.id)}">Confirm, I got it</button><button class="btn" id="claim-no" data-act="claimDismiss" data-id="${esc(c.id)}">Not received</button></div></section>`;
  }
  let lab;
  if (payer) lab = 'Your own share';
  else if (t.balance > 0) lab = `${pn} owes you`;
  else if (t.balance < 0) lab = `You owe ${pn}`;
  else lab = t.total ? `${pn} is all square` : `Nothing on ${pn}'s tab yet`;
  const amt = payer ? t.total : Math.abs(t.balance);
  const done = !payer && t.balance === 0 && t.total > 0 && marks.has('sq:' + p.id);
  const hero = `<section class="card pad phero"><div class="phero-lab ${t.balance < 0 && !payer ? 'pen' : ''}${done ? ' paid' : ''}">${done ? CHECK_DRAW : ''}${lab}</div>
    <div class="phero-amt ${!payer && t.balance > 0 ? '' : t.balance < 0 && !payer ? 'pen' : 'zero'}" id="person-amt">${peso(amt)}</div>
    ${!payer && t.credit > 0 ? `<div class="pen strong" id="person-credit">${pn} has paid ${peso(t.credit)} more than they owe.</div>`
      : !payer && t.total ? `<div class="muted">${t.paid ? `Paid ${peso(t.paid)} of ${peso(t.total)}` : `${peso(t.total)} in all, nothing paid yet`}</div>` : ''}
    ${!payer && t.balance > 0 ? `<button class="btn line-pen${copyCls('remind-one')}" id="remind-one" data-act="remindOne" data-pid="${esc(p.id)}">${copyLab('remind-one', 'Remind ' + pn)}</button>` : ''}</section>`;
  const record = !payer && t.balance > 0 ? `<section class="card pad"><h2>Record a payment</h2>
    <label class="f" for="pay-${esc(p.id)}">Amount you got from ${pn}<span class="money-in"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="pay-${esc(p.id)}" data-keep data-def="${plain(t.balance)}" data-enter="pay" data-method="gcash" data-pid="${esc(p.id)}" value="${plain(t.balance)}" autocomplete="off" enterkeyhint="done" aria-describedby="pay-hint"></span></label>
    <p class="hint" id="pay-hint">It pays the oldest expenses first.</p>
    <div class="btn-row"><button class="btn main" id="gc-${esc(p.id)}" data-act="pay" data-method="gcash" data-pid="${esc(p.id)}">Got it by GCash</button><button class="btn" id="cash-${esc(p.id)}" data-act="pay" data-method="cash" data-pid="${esc(p.id)}">Got it in cash</button></div></section>` : '';
  const markRow = x => {
    if (payer || x.settled || x.left <= 0) return '';
    const id = esc(x.meal.id), dd = `data-id="${id}" data-pid="${esc(p.id)}"`;
    if (ui.mark !== x.meal.id) return `<div class="mk"><button class="btn soft sm" id="mark-${id}" data-act="markOpen" ${dd}>Mark paid</button></div>`;
    return `<div class="mk open" role="group" aria-label="How ${pn} paid ${esc(peso(x.left))} for ${esc(x.meal.name || 'Expense')}"><span class="mk-q">How did ${pn} pay ${esc(peso(x.left))}?</span>
      <button class="btn main sm" id="mark-gc-${id}" data-act="markPaid" data-method="gcash" ${dd}>GCash</button><button class="btn sm" id="mark-cash-${id}" data-act="markPaid" data-method="cash" ${dd}>Cash</button>
      <button class="link" id="mark-no-${id}" data-act="markCancel">Cancel</button></div>`;
  };
  const lines = t.meals.length ? `<section class="card pad"><h2>${payer ? 'What you had' : 'What it is for'}</h2><ul class="blist">${t.meals.map(x => `<li id="pe-${esc(x.meal.id)}" tabindex="-1"><div class="bl-h">${kicon(x.meal)}<span class="bl-n">${esc(x.meal.name)}<small>${esc(day(x.meal.at))}</small></span><span class="num bl-a${!payer && x.settled ? ' paid' : ''}">${payer ? peso(x.share.total) : owedCell(x, marks.has('pd:' + x.meal.id))}</span></div>
      <ul class="lines">${shareLines(x.share)}</ul>${markRow(x)}</li>`).join('')}</ul>
      <div class="total-row"><span>Total</span><span class="num">${peso(t.total)}</span></div></section>`
    : `<section class="card pad"><p class="muted">Nothing on ${pn}'s tab yet.</p></section>`;
  const pays = t.payments.length ? `<section class="card pad"><h2>Paid back</h2><ul class="paylist">${t.payments.map(pay => {
      const ask = ui.confirm === 'pay:' + pay.id;
      const pm = pay.meal && s.meals.find(m => m.id === pay.meal);
      const when = [day(pay.at), pay.note ? 'cash' : '', pm ? 'for ' + (pm.name || 'Expense') : ''].filter(Boolean).join(', ');
      return `<li><span class="pl-t"><span>${esc(payLabel(pay))}</span><small>${esc(when)}</small></span><span class="num paid">${peso(pay.amount)}</span>
      ${ask ? `<span class="pl-ask"><button class="btn danger sm" id="unpay-yes-${esc(pay.id)}" data-act="delPay" data-id="${esc(pay.id)}">Remove</button><button class="btn sm" id="unpay-no-${esc(pay.id)}" data-act="cancelConfirm">Keep</button></span>`
        : `<button class="icon-btn" id="unpay-${esc(pay.id)}" data-act="askConfirm" data-what="pay:${esc(pay.id)}" aria-label="Remove the ${esc(peso(pay.amount))} payment">${icon('trash', 20)}</button>`}</li>`;
    }).join('')}</ul></section>` : '';
  return { cls: '', html: `${subTop('Back', p.name, payer ? 'Pays the bills' : (t.meals.length ? plural(t.meals.length, 'expense', 'expenses') : 'No expenses yet'), '', av(s, p))}
    <main class="stack">${copyBox()}${claim}${hero}${record}${lines}${pays}</main>`, tabs: true };
}

/* ---------- owner: expenses ---------- */
function viewExpenses(s){
  const meals = sortedMeals(s);
  const total = s.meals.reduce((a, m) => a + A.mealShares(m, s.people).total, 0);
  const rows = meals.map(m => { const sh = A.mealShares(m, s.people), st = mealStatus(s, m, sh); return expenseRow(s, m, peso(sh.total), st.text, st.warn ? 'owes' : '', 'meal'); }).join('');
  return { cls: '', html: `${topOwner(s)}<main class="stack">
    <section class="intro"><h1 class="h1">Expenses</h1><p class="muted lead">${meals.length ? `${plural(meals.length, 'expense', 'expenses')}, ${peso(total)} in all` : 'Everything you paid for on this trip.'}</p></section>
    ${meals.length ? `<ul class="card list">${rows}</ul>` : `<div class="empty card pad"><p>No expenses yet.</p><p class="muted">Tap the plus button whenever you pay for the group.</p><button class="btn main" id="first-expense" data-act="openAdd">Add an expense</button></div>`}
    </main>`, tabs: true };
}
function viewAdd(s){
  const cards = KIND_ORDER.map(k => `<button class="kcard" id="kind-${k}" data-act="addKind" data-kind="${k}"><span class="kicon k-${k} lg" aria-hidden="true">${icon(k, 28)}</span>
    <span class="kcard-n">${KIND[k].label}</span><span class="kcard-s">${KIND[k].blurb}</span></button>`).join('');
  return { cls: '', html: `<header class="addtop"><span class="muted strong">${esc(s.name)}</span><button class="icon-btn" id="add-close" data-act="back" aria-label="Close">${icon('close')}</button></header>
    <main class="stack"><section class="intro"><h1 class="h1">What did you pay for?</h1><p class="muted lead">Pick one. Alip sets up the split that usually fits.</p></section>
    <div class="kgrid">${cards}</div></main>` };
}
function modeSeg(m){
  const ms = modesFor(m);
  return `<div class="seg" role="group" aria-label="How to split it">${ms.map(md => `<button id="mode-${md}" data-act="setMode" data-mode="${md}" aria-pressed="${m.mode === md}">${MODE_LABEL[md]}</button>`).join('')}</div>`;
}
function detailsCard(m, amountField){
  return `<section class="card pad details">
    <label class="f" for="meal-name">What was it for<input type="text" class="title-in" id="meal-name" data-ch="mealName" maxlength="80" value="${esc(m.name)}" autocomplete="off" enterkeyhint="done"></label>
    <label class="f" for="meal-date">Date<input type="date" class="date-in" id="meal-date" data-ch="mealDate" value="${esc(m.at || '')}"></label>
    ${amountField || ''}</section>`;
}
function bigMoney(id, label, value, ch){
  return `<label class="f big-money" for="${id}">${label}<span class="money-in xl"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="${id}" data-ch="${ch}" value="${plain(value)}" placeholder="0" autocomplete="off" enterkeyhint="done"></span></label>`;
}
function chipCard(s, m){
  const others = s.people.filter(p => p.id !== s.bankerId);
  if (!others.length) return '';
  if (!ui.chip) return `<section class="card"><button class="rowbtn" id="chip-open" data-act="chipOpen"><span class="kicon k-other" aria-hidden="true">${icon('hand', 22)}</span>
    <span class="xrow-t"><span class="xrow-n">Someone chipped in</span><span class="xrow-s">A friend covered part of this? Take it off their tab.</span></span>${icon('chev', 20, 'chev')}</button></section>`;
  const who = others.find(p => p.id === ui.chipPid);
  return `<section class="card pad chip-card" id="chip-card"><div class="row-between"><h2>Who chipped in?</h2><button class="icon-btn" id="chip-close" data-act="chipClose" aria-label="Close">${icon('close')}</button></div>
    <div class="wchips">${others.map(p => `<button class="wchip" id="chip-${esc(p.id)}" data-act="chipWho" data-pid="${esc(p.id)}" aria-pressed="${p.id === ui.chipPid}">${av(s, p, 'xs')}${esc(p.name)}</button>`).join('')}</div>
    <label class="f" for="chip-amt">How much did ${who ? esc(who.name) : 'they'} put in?<span class="money-in"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="chip-amt" data-keep data-enter="chipSave" placeholder="0" autocomplete="off" enterkeyhint="done"></span></label>
    <p class="muted small">It counts as a payment from them, so it comes off their tab.</p>
    <button class="btn main" id="chip-save" data-act="chipSave">${who ? `Take it off ${esc(who.name)}'s tab` : 'Take it off their tab'}</button></section>`;
}
/* Owner only: how many of the people with a part in this expense have paid it (the payer is not counted). */
function paidSoFar(s, m){
  const tabs = A.tripTabs(s);
  let n = 0, of = 0;
  s.people.forEach(p => {
    if (p.id === s.bankerId) return;
    const x = tabs[p.id].meals.find(y => y.meal.id === m.id);
    if (x){ of++; if (x.settled) n++; }
  });
  if (!of) return '';
  return `<p class="paidso${n === of ? ' all' : ''}" id="paid-so-far"><span class="muted">Paid so far</span><span class="strong">${n} of ${of} ${n === 1 ? 'has' : 'have'} paid this</span></p>`;
}
function deleteMeal(){
  return ui.confirm === 'meal'
    ? `<div class="btn-row center"><button class="btn danger" id="del-meal-yes" data-act="delMeal">Delete this expense for good</button><button class="btn" id="del-meal-no" data-act="cancelConfirm">Keep it</button></div>`
    : `<div class="center"><button class="btn quiet danger" id="del-meal" data-act="askConfirm" data-what="meal">Delete this expense</button></div>`;
}
function viewMeal(s, m){
  const sh = A.mealShares(m, s.people), k = KIND[kindOf(m)];
  const sub = (day(m.at) ? day(m.at) + ', ' : '') + MODE_DESC[m.mode];
  if (m.mode === 'items') return viewMealItems(s, m, sh, sub);
  const head = subTop('Back', m.name, sub, '', kicon(m));
  let body = '', ib = '';
  if (m.mode === 'even' || m.mode === 'head'){
    const among = amongOf(m, s), isHead = m.mode === 'head';
    const field = isHead ? bigMoney('head-price', 'Price a head', m.headPrice || 0, 'headPrice') : bigMoney('even-total', 'You paid', m.evenTotal || 0, 'evenTotal');
    const all = !m.evenAmong.length || s.people.every(p => among.includes(p.id));
    body = detailsCard(m, field) + modeSeg(m)
      + `<div class="q-row"><h2 class="q">${k.q}</h2>${all ? '' : `<button class="link" id="everyone" data-act="everyone">Everyone</button>`}</div>
      <div class="pgrid">${s.people.map(p => { const on = among.includes(p.id); return `<button class="pcard${on ? ' on' : ''}" id="ev-${esc(p.id)}" data-act="evenToggle" data-pid="${esc(p.id)}" aria-pressed="${on}">${av(s, p)}<span class="pcard-n">${esc(p.name)}</span><span class="pcard-s num">${on ? peso(sh.per[p.id].total) : 'Not in'}</span></button>`; }).join('')}</div>${paidSoFar(s, m)}`;
    const n = among.length;
    if (isHead) ib = inkbar(esc(`${n} went, ${peso(m.headPrice || 0)} a head`), peso((m.headPrice || 0) * n), `<button class="btn yellow" id="done" data-act="back">Done</button>`);
    else {
      const vals = among.map(i => sh.per[i].total), lo = Math.min(...vals), hi = Math.max(...vals);
      const lab = kindOf(m) === 'fare' ? plural(n, 'rider', 'riders') : kindOf(m) === 'stay' ? n + ' staying' : 'Split ' + plural(n, 'way', 'ways');
      ib = inkbar(esc(lab), n ? (lo === hi ? peso(hi) + ' each' : 'About ' + peso(hi) + ' each') : 'Nobody yet', `<button class="btn yellow" id="done" data-act="back">Done</button>`);
    }
  } else {
    const total = Object.values(m.custom || {}).reduce((a, v) => a + v, 0);
    body = detailsCard(m) + modeSeg(m)
      + `<div class="q-row"><h2 class="q">How much is each part?</h2></div>
      <section class="card pad clist">${s.people.map(p => `<label class="crow" for="cu-${esc(p.id)}">${av(s, p, 'sm')}<span class="crow-n">${esc(p.name)}</span>
        <span class="money-in"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="cu-${esc(p.id)}" data-ch="customAmt" data-pid="${esc(p.id)}" value="${plain((m.custom || {})[p.id] || 0)}" placeholder="0" autocomplete="off" enterkeyhint="done"></span></label>`).join('')}</section>${paidSoFar(s, m)}`;
    ib = inkbar('Total of the set amounts', peso(total), `<button class="btn yellow" id="done" data-act="back">Done</button>`);
  }
  return { cls: '', html: `${head}<main class="stack">${copyBox()}${body}${chipCard(s, m)}${deleteMeal()}</main>${ib}`, bar: true };
}
function viewMealItems(s, m, sh, sub){
  const people = s.people, items = m.items;
  const setup = ui.edit || !items.length;
  const editBtn = items.length && !setup ? `<button class="pill" id="edit-menu" data-act="toggleEdit" aria-pressed="${!!ui.edit}">${icon(ui.edit ? 'check' : 'edit', 18)}${ui.edit ? 'Done' : 'Edit'}</button>` : '';
  const head = subTop('Back', m.name, sub, editBtn);
  if (setup){
    const menuTotal = items.reduce((a, it) => a + (it.price || 0), 0);
    const rows = items.map(it => `<li class="mrow"><div class="mrow-1"><input type="text" id="it-${esc(it.id)}-n" aria-label="Item name" data-ch="itemName" data-id="${esc(it.id)}" maxlength="80" value="${esc(it.name)}" autocomplete="off" enterkeyhint="done">
        <button class="icon-btn" id="it-${esc(it.id)}-x" data-act="delItem" data-id="${esc(it.id)}" aria-label="Remove ${esc(it.name)}">${icon('trash', 20)}</button></div>
        <div class="mrow-2"><span class="money-in"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="it-${esc(it.id)}-p" aria-label="Price of ${esc(it.name)}" data-ch="itemPrice" data-id="${esc(it.id)}" value="${plain(it.price)}" placeholder="Price" autocomplete="off" enterkeyhint="done"></span>
        <button class="tog" id="it-${esc(it.id)}-s" data-act="toggleShared" data-id="${esc(it.id)}" aria-pressed="${!!it.shared}">${it.shared ? icon('check', 18) : ''}Shared</button></div></li>`).join('');
    const body = detailsCard(m) + modeSeg(m) + `<section class="card pad"><h2>What was on the table</h2>
      <p class="muted small">Shared items are split between whoever had some.</p>
      ${rows ? `<ul class="menu">${rows}</ul>` : ''}
      <div class="additem"><input type="text" id="new-item-name" data-keep data-enter="addItem" data-next="new-item-price" maxlength="80" aria-label="New item name" placeholder="Add an item" autocomplete="off" enterkeyhint="next">
        <span class="money-in"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="new-item-price" data-keep data-enter="addItem" aria-label="New item price" placeholder="Price" autocomplete="off" enterkeyhint="done"></span>
        <label class="check" for="new-item-shared"><input type="checkbox" id="new-item-shared" data-keep-check> Shared</label>
        <button class="btn main" id="add-item" data-act="addItem">Add</button></div></section>${paidSoFar(s, m)}`;
    const ib = items.length ? inkbar(plural(items.length, 'item', 'items') + ' on the menu', peso(menuTotal), `<button class="btn yellow" id="start-tally" data-act="doneEdit">Start tallying</button>`)
      : inkbar('Menu so far', peso(0), '');
    return { cls: '', html: `${head}<main class="stack">${copyBox()}${body}${chipCard(s, m)}${deleteMeal()}</main>${ib}`, bar: true };
  }
  if (!people.find(p => p.id === ui.pid)){ const firstLeft = people.find(p => !A.entered(m, sh, p.id)); ui.pid = (firstLeft || people[0] || {}).id || null; }
  const who = people.find(p => p.id === ui.pid);
  const strip = `<div class="strip" role="group" aria-label="Whose tally">${people.map(p => {
    const sp = sh.per[p.id], isIn = A.entered(m, sh, p.id), sel = p.id === ui.pid;
    const st = sel ? `<span class="st pen">Tallying</span>` : sp.lines.length ? `<span class="st paid num">${peso(sp.total)}</span>` : isIn ? `<span class="st">Had nothing</span>` : `<span class="st">Not yet</span>`;
    return `<button class="sp${sel ? ' sel' : ''}" id="pc-${esc(p.id)}" data-act="pick" data-pid="${esc(p.id)}" aria-pressed="${sel}">${av(s, p, 'md')}<span class="sp-n">${esc(p.name)}</span>${st}</button>`;
  }).join('')}</div>`;
  const inCount = people.filter(p => A.entered(m, sh, p.id)).length;
  const nonePressed = !!(m.none && m.none[who.id]);
  const grid = `<div class="q-row"><h2 class="q">What did ${esc(who.name)} have?</h2><span class="muted small">Tap to add</span></div>
    <div class="igrid">${itemCards(m, sh, who.id)}
      ${sh.per[who.id].lines.length ? '' : `<button class="dash" id="had-none" data-act="none" aria-pressed="${nonePressed}">${nonePressed ? icon('check', 20) : ''}${esc(who.name)} had nothing</button>`}
      <button class="dash" id="add-more" data-act="toggleEdit" aria-pressed="false">${icon('plus', 22)}Add an item</button></div>${paidSoFar(s, m)}`;
  let verdict = '';
  if (m.paid != null){
    if (m.paid === sh.total) verdict = `<p class="ok">The tally matches what you paid.</p>`;
    else if (m.paid > sh.total) verdict = `<p class="bad">${peso(m.paid - sh.total)} of what you paid is not on anyone's tab yet.</p>
      ${sh.total > 0 && inCount === people.length ? `<p class="muted small">If it is a service charge or tax, add it and everyone pays in proportion.</p><button class="btn" id="spread-diff" data-act="spreadDiff">Add ${peso(m.paid - sh.total)} as a service charge</button>` : ''}`;
    else verdict = `<p class="bad">The tally is ${peso(sh.total - m.paid)} more than you paid. Check the prices and the counts.</p>`;
  }
  const check = `<section class="card pad check-card">
    <div class="row-between base"><span class="strong">${inCount} of ${people.length} people in</span><span class="muted small">${m.paid != null ? `${peso(sh.total)} of the ${peso(m.paid)} you paid` : `${peso(sh.total)} tallied`}</span></div>
    ${bar(people.length ? inCount / people.length * 100 : 0)}
    ${sh.unassigned ? `<p class="bad">${peso(sh.unassigned)} of shared items has nobody on it yet.</p>` : ''}
    <div class="grid2"><label class="f" for="meal-paid">What you paid<span class="money-in"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="meal-paid" data-ch="paid" value="${m.paid == null ? '' : plain(m.paid) || '0'}" placeholder="0" autocomplete="off" enterkeyhint="done"></span></label>
    <label class="f" for="meal-extra">Service charge or tax<span class="money-in"><span aria-hidden="true">₱</span><input type="text" inputmode="decimal" id="meal-extra" data-ch="extra" value="${plain(m.extra || 0)}" placeholder="0" autocomplete="off" enterkeyhint="done"></span></label></div>
    ${verdict}</section>`;
  let nxt = null;
  const idx = people.indexOf(who);
  for (let k = 1; k < people.length; k++){ const p = people[(idx + k) % people.length]; if (!A.entered(m, sh, p.id)){ nxt = p; break; } }
  const btn = nxt ? `<button class="btn yellow" id="next-person" data-act="pick" data-pid="${esc(nxt.id)}">Next, ${esc(nxt.name)}</button>` : `<button class="btn yellow" id="done" data-act="back">Done</button>`;
  const ib = inkbar(`${esc(who.name)}'s part`, peso(sh.per[who.id].total), btn);
  return { cls: '', html: `${head}${strip}<main class="stack">${copyBox()}${grid}${check}${chipCard(s, m)}</main>${ib}`, bar: true };
}
function itemCards(m, sh, pid){
  const q = (m.qty && m.qty[pid]) || {};
  return m.items.map(it => {
    if (it.shared){
      const among = (it.among || []).filter(i => sh.per[i]), on = among.includes(pid);
      return `<button class="icard shared${on ? ' on' : ''}" id="sh-${esc(it.id)}" data-act="toggleAmong" data-id="${esc(it.id)}" aria-pressed="${on}">
        <span class="icard-n">${esc(it.name)}</span><span class="icard-p">${peso(it.price || 0)} shared${among.length ? ', ' + plural(among.length, 'person', 'people') : ''}</span>
        <span class="had">${on ? icon('check', 20) + 'Had some' : 'Had none'}</span></button>`;
    }
    const n = q[it.id] || 0;
    return `<div class="icard${n ? ' on' : ''}"><button class="icard-b" id="inc-${esc(it.id)}" data-act="inc" data-id="${esc(it.id)}" aria-label="${esc(it.name)}, ${esc(it.price ? peso(it.price) + ' each' : 'no price yet')}. ${n} so far. Add one">
      <span class="icard-n">${esc(it.name)}</span><span class="icard-p">${it.price ? peso(it.price) + ' each' : 'No price yet'}</span>
      <span class="icard-c"><span class="cnt">${n}</span>${tallyMarks(n)}</span></button>
      ${n ? `<button class="minus" id="dec-${esc(it.id)}" data-act="dec" data-id="${esc(it.id)}" aria-label="One less ${esc(it.name)}">${icon('minus', 18)}</button>` : ''}</div>`;
  }).join('');
}

/* ---------- owner: trip ---------- */
function viewTrip(s){
  const T = cur, g = s.gcash || {};
  const people = s.people.map(p => {
    const ask = ui.confirm === 'person:' + p.id, isPayer = s.bankerId === p.id;
    return `<li class="trow">${av(s, p, 'sm')}<input type="text" id="pn-${esc(p.id)}" aria-label="Name of ${esc(p.name)}" data-ch="personName" data-pid="${esc(p.id)}" maxlength="80" value="${esc(p.name)}" autocapitalize="words" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done">
      ${ask ? `<span class="trow-ask"><button class="btn danger sm" id="px-yes-${esc(p.id)}" data-act="delPerson" data-pid="${esc(p.id)}">Remove</button><button class="btn sm" id="px-no-${esc(p.id)}" data-act="cancelConfirm">Keep</button></span>`
      : isPayer ? `<span class="tag">Pays</span>` : `<button class="icon-btn" id="px-${esc(p.id)}" data-act="askConfirm" data-what="person:${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${icon('trash', 20)}</button>`}</li>`;
  }).join('');
  const removing = s.people.find(p => ui.confirm === 'person:' + p.id);
  const qr = g.qr && QR_OK.test(g.qr) ? `<div class="qr-row"><img class="qr" src="${esc(g.qr)}" alt="Your GCash QR code"><button class="btn quiet danger" id="qr-del" data-act="qrDel">Remove the QR code</button></div>` : '';
  const others = tripList().filter(t => t.id !== T.id);
  const ownerLink = T.key ? `<p class="muted small">Your owner link is for your other devices. Anyone with it can change everything.</p>
    <button class="btn${copyCls('copy-owner')}" id="copy-owner" data-act="copyOwnerLink">${copyLab('copy-owner', 'Copy your owner link')}</button>`
    : `<p class="muted small" id="owner-by-account">To change this trip on another phone, sign in there with ${account ? esc(account.email) : 'your account'}.</p>`;
  return { cls: '', html: `${topOwner(s)}<main class="stack">${copyBox()}
  <section class="intro"><h1 class="h1">Trip</h1></section>
  ${accountCard(T)}
  <section class="card pad"><h2>Share this trip</h2><p class="muted">Friends open this link, tap their name and fill in what they had.</p>
    <button class="btn main${copyCls('copy-link')}" id="copy-link" data-act="copyLink">${copyLab('copy-link', icon('copy', 20) + 'Copy the link for your friends')}</button>
    ${ownerLink}</section>
  <section class="card pad"><label class="f" for="trip-name">Name of the trip<input type="text" class="title-in" id="trip-name" data-ch="tripName" maxlength="80" value="${esc(s.name)}" autocomplete="off" enterkeyhint="done"></label></section>
  <section class="card pad"><h2>Who is on the trip</h2>${removing ? `<p class="bad small">Removing ${esc(removing.name)} also removes what they had and their payments.</p>` : ''}
    <ul class="tlist">${people}</ul>
    <div class="addrow"><input type="text" id="new-person" data-keep data-enter="addPerson" maxlength="80" aria-label="New person's name" placeholder="Add a friend" autocapitalize="words" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done"><button class="btn main" id="add-person" data-act="addPerson">Add</button></div>
    <label class="f" for="banker">Who pays the bills<select id="banker" data-ch="banker">${s.people.map(p => `<option value="${esc(p.id)}"${p.id === s.bankerId ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></section>
  <section class="card pad"><h2>Where friends send money</h2><p class="muted small">Friends see these on their tab, and they go into your reminders.</p>
    <div class="grid2"><label class="f" for="gc-name">GCash name<input type="text" id="gc-name" data-ch="gcashName" maxlength="80" value="${esc(g.name || '')}" autocapitalize="words" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done"></label>
    <label class="f" for="gc-num">GCash number<input type="text" inputmode="tel" id="gc-num" data-ch="gcashNumber" maxlength="80" value="${esc(g.number || '')}" autocomplete="tel" enterkeyhint="done"></label></div>
    ${qr}${qrState.msg ? `<p class="small ${qrState.bad ? 'bad' : (qrState.busy ? 'muted' : 'ok')}" id="qr-status" role="status">${esc(qrState.msg)}</p>` : ''}
    <label class="btn file-btn" for="gc-qr">${qrState.busy ? 'Reading the picture' : qr ? 'Replace the GCash QR code' : 'Add your GCash QR code'}<input type="file" class="sr" id="gc-qr" accept="image/*" data-ch="qrFile"></label></section>
  ${themeCard()}
  ${installCard()}
  <section class="card pad"><h2>Other trips</h2>
    ${others.length ? `<ul class="list inset">${others.map(t => tripRow(t, 'sw')).join('')}</ul>` : ''}
    <a class="btn" id="new-trip" href="/" data-link>Start a new trip</a></section>
  <div class="center">${ui.confirm === 'trip' ? `<div class="btn-row center"><button class="btn danger" id="del-trip-yes" data-act="delTrip">Delete ${esc(s.name)} for good</button><button class="btn" id="del-trip-no" data-act="cancelConfirm">Keep it</button></div>`
    : `<button class="btn quiet danger" id="del-trip" data-act="askConfirm" data-what="trip">Delete this trip</button>`}</div>
  </main>`, tabs: true };
}

/* ---------- account: trip settings card and the #account screen ---------- */
function pwInput(id, label, ac, hint, enter, next){
  return `<div class="f"><label for="${id}">${label}</label><input type="${showPw ? 'text' : 'password'}" id="${id}" name="${ac}" autocomplete="${ac}" maxlength="200" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="${enter || 'done'}"${next ? ` data-next="${next}"` : ''}${hint ? ` aria-describedby="${id}-hint"` : ''}>
    ${hint ? `<span class="hint" id="${id}-hint">${hint}</span>` : ''}</div>`;
}
const showToggle = id => `<label class="check" for="${id}"><input type="checkbox" id="${id}" data-ch="showPass"${showPw ? ' checked' : ''}> Show password</label>`;
/* Owner only (viewTrip is never shown to a friend). */
function accountCard(T){
  if (!account){
    if (meStatus !== 'ok' || !T.key) return '';
    return `<section class="card pad" id="keep-trip"><h2>Sign in so you never lose this trip</h2>
      <p class="muted">Right now this trip is yours only in this browser. With an account you can open it as the owner on any phone, even after clearing the browser.</p>
      <div class="btn-row"><button class="btn main" id="keep-signup" data-act="openAccount" data-mode="signup">Create an account</button><button class="btn" id="keep-signin" data-act="openAccount" data-mode="signin">Sign in</button></div></section>`;
  }
  const email = esc(account.email);
  let head;
  if (T.account === 'mine') head = `<h2 class="wrap" id="saved-to">Saved to ${email}</h2><p class="muted">Sign in with this email on any phone to open this trip as the owner.</p>`;
  else if (T.account === 'other') head = `<h2>Saved to another account</h2><p class="muted wrap">You are signed in as ${email}. This trip belongs to a different account, so it is not in your list.</p>`;
  else head = `<h2 class="wrap">Signed in as ${email}</h2>`;
  const form = pwUi.open ? `<form class="pwform" id="pw-form" novalidate>
      <input type="email" name="username" autocomplete="username" value="${email}" hidden>
      <h3>Change password</h3>
      ${pwInput('pw-cur', 'Current password', 'current-password', '', 'next', 'pw-new')}
      ${pwInput('pw-new', 'New password', 'new-password', 'At least 8 characters.', 'done')}
      ${showToggle('pw-show')}
      <div class="btn-row"><button type="submit" class="btn main" id="pw-save"${pwUi.busy ? ' disabled' : ''}>${pwUi.busy ? 'Changing your password' : 'Change password'}</button><button type="button" class="btn" id="pw-cancel" data-act="pwClose">Cancel</button></div>
      ${pwUi.err ? `<p class="bad small" id="pw-err" role="alert">${esc(pwUi.err)}</p>` : ''}</form>` : '';
  return `<section class="card pad" id="acct-card">${head}${form}
    <div class="btn-row">${pwUi.open ? '' : `<button class="btn" id="pw-open" data-act="pwOpen">Change password</button>`}<button class="btn" id="trip-sign-out" data-act="signOut">Sign out</button></div></section>`;
}
function viewAccount(){
  const fromTrip = TRIP_PATH.test(location.pathname);
  const top = `<header class="top">${wordmark('a')}<button class="pill" id="acct-back" data-act="acctBack">${icon('back', 18)}${fromTrip ? 'Back to the trip' : 'Back'}</button></header>`;
  if (account) return { cls: '', html: `${top}<main class="stack"><section class="intro"><h1 class="h1">You are signed in.</h1><p class="muted lead wrap">As ${esc(account.email)}.</p></section>
    <div class="btn-row"><button class="btn main" id="acct-done" data-act="acctBack">Done</button><button class="btn" id="acct-sign-out" data-act="signOut">Sign out</button></div></main>` };
  const up = acctUi.mode === 'signup', busy = acctUi.busy;
  return { cls: '', html: `${top}<main class="stack">
    <section class="intro"><h1 class="h1">${up ? 'Create your account.' : 'Welcome back.'}</h1>
      <p class="muted lead">${up ? 'Your trips stay yours after you clear this browser or change phones.' : 'Sign in to get your trips back on this phone.'}</p></section>
    <div class="seg" role="group" aria-label="Sign in or create an account">
      <button type="button" id="acct-mode-signin" data-act="acctMode" data-mode="signin" aria-pressed="${!up}">Sign in</button>
      <button type="button" id="acct-mode-signup" data-act="acctMode" data-mode="signup" aria-pressed="${up}">Create an account</button></div>
    <form class="card pad form" id="acct-form" novalidate>
      <label class="f" for="acct-email">Email<input type="email" id="acct-email" name="email" data-keep data-next="acct-pass" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="254" placeholder="you@example.com" enterkeyhint="next"></label>
      ${pwInput('acct-pass', 'Password', up ? 'new-password' : 'current-password', up ? 'At least 8 characters.' : '', 'go')}
      ${showToggle('acct-show')}
      <button type="submit" class="btn main big" id="acct-submit"${busy ? ' disabled' : ''}>${busy ? (up ? 'Creating your account' : 'Signing in') : (up ? 'Create account' : 'Sign in')}</button>
      ${acctUi.err ? `<p class="bad small" id="acct-err" role="alert">${esc(acctUi.err)}</p>` : ''}
    </form>
    <p class="muted small center-t">Friends never need an account. They open your trips from the link.</p>
    </main>` };
}
function focusId(id){ const el = document.getElementById(id); if (el) el.focus(); }
/* Back to where #account was opened from: the trip or the start page. */
function leaveAccount(){
  if (acctPushed){ acctPushed = false; history.back(); return; }
  history.replaceState(null, '', TRIP_PATH.test(location.pathname) ? location.pathname + '#trip' : '/');
  route();
}
/* After signing in or creating an account: every trip this browser owns by key joins the account. */
async function claimSaved(){
  await loadMe();
  const have = new Set(acctTrips.map(t => t.id));
  let n = 0;
  for (const t of loadTrips()){
    if (!KEY_OK.test(t.key || '') || have.has(t.id)) continue;
    const { res } = await postJson('/api/trips/' + encodeURIComponent(t.id) + '/claim', {}, { 'x-alip-key': t.key });
    if (res && res.ok) n++;   // 404 (deleted) and 409 (another account's) are skipped
  }
  await loadMe();
  return n;
}
async function submitAccount(){
  if (acctUi.busy || account) return;
  const up = acctUi.mode === 'signup';
  const emailEl = document.getElementById('acct-email'), passEl = document.getElementById('acct-pass');
  const email = emailEl ? emailEl.value.trim() : '';
  if (passEl) pw.acct = passEl.value;
  if (!email){ acctUi.err = 'Enter your email.'; render(); return focusId('acct-email'); }
  if (!pw.acct){ acctUi.err = 'Enter your password.'; render(); return focusId('acct-pass'); }
  acctUi.busy = true; acctUi.err = ''; render();
  const { res, d } = await postJson('/api/auth/' + (up ? 'signup' : 'login'), { email, password: pw.acct });
  if (!res || !res.ok || !d.user){
    acctUi.busy = false;
    acctUi.err = !res ? NET_ERR : (d.error || (up ? 'The account could not be created. Try again.' : 'That did not work. Try again.'));
    if (page === 'account'){ render(); focusId('acct-pass'); }
    return;
  }
  pw.acct = ''; const p2 = document.getElementById('acct-pass'); if (p2) p2.value = '';
  account = { email: String(d.user.email || email) }; authEpoch++;
  const n = await claimSaved();
  acctUi.busy = false;
  if (page === 'account') leaveAccount(); else route();
  if (n) toast(`Saved ${plural(n, 'trip', 'trips')} to your account.`);
}
async function submitPassword(){
  if (pwUi.busy || !account) return;
  const c = document.getElementById('pw-cur'), n = document.getElementById('pw-new');
  if (c) pw.cur = c.value; if (n) pw.next = n.value;
  if (!pw.cur){ pwUi.err = 'Enter your current password.'; render(); return focusId('pw-cur'); }
  if (!pw.next){ pwUi.err = 'Enter a new password.'; render(); return focusId('pw-new'); }
  pwUi.busy = true; pwUi.err = ''; render();
  const { res, d } = await postJson('/api/auth/password', { current: pw.cur, password: pw.next });
  pwUi.busy = false;
  if (!res || !res.ok){ pwUi.err = !res ? NET_ERR : (d.error || 'The password could not be changed. Try again.'); render(); return; }
  clearChangePw(); render(); toast('Changed your password.');
}
let signingOut = false;
async function signOut(){
  if (signingOut) return;
  signingOut = true;
  const { res } = await postJson('/api/auth/logout', {});
  signingOut = false;
  if (!res || !res.ok){ toast(!res ? NET_ERR : 'Could not sign out. Try again.'); return; }
  account = null; acctTrips = []; authEpoch++; clearChangePw();
  // Trips listed here only because the account owned them leave with it; trips this browser holds a key for stay.
  saveTrips(loadTrips().filter(t => t.key || !t.acct));
  if (page === 'account') leaveAccount(); else route();
  toast('Signed out.');
  loadMe();
}

/* ---------- friend ---------- */
/* What a friend is paying for. View state only, per trip and person: `on` holds the ticked expense ids and `seen`
   the unpaid ids of the last look, so an expense that turns up unpaid (new, or unpaid again) starts ticked, one
   that gets paid or goes away drops out, and one the friend unticked stays unticked. Expenses inside an open
   claim are not pickable; when the claim goes they come back ticked. */
const picks = new Map();
function pickState(pid, t){
  const k = cur.id + '/' + pid;
  let p = picks.get(k); if (!p){ p = { on: new Set(), seen: new Set() }; picks.set(k, p); }
  const held = new Set(t.claim && Array.isArray(t.claim.parts) ? t.claim.parts.map(x => x.meal) : []);
  const open = t.meals.filter(x => !x.settled && x.left > 0 && !held.has(x.meal.id));
  const ids = new Set(open.map(x => x.meal.id));
  ids.forEach(id => { if (!p.seen.has(id)) p.on.add(id); });
  Array.from(p.on).forEach(id => { if (!ids.has(id)) p.on.delete(id); });
  p.seen = ids;
  const chosen = open.filter(x => p.on.has(x.meal.id));
  return { p, open, chosen, held, amount: chosen.reduce((a, x) => a + x.left, 0), all: open.reduce((a, x) => a + x.left, 0) };
}
/* One expense on the friend's own tab. While they are picking what to pay, an unpaid row has a checkbox at its
   left (paid rows keep the space so the icons line up); the rest of the row opens the expense as before. */
function mineRow(s, x, picking, on, waitFor){
  const m = x.meal, id = esc(m.id);
  const sub = waitFor ? 'Waiting for ' + waitFor : shortLines(m, x.share, s);
  const btn = `<button class="xrow" id="mine-${id}" data-act="openMeal" data-id="${id}">${kicon(m)}
    <span class="xrow-t"><span class="xrow-n">${esc(m.name || 'Expense')}</span><span class="xrow-s${waitFor ? ' pen' : ''}">${esc(sub)}</span></span>
    <span class="xrow-a num${x.settled ? ' paid' : ''}">${owedCell(x)}</span></button>`;
  if (!picking) return `<li>${btn}</li>`;
  const lead = x.settled || x.left <= 0 ? `<span class="tick" aria-hidden="true"></span>`
    : `<label class="tick" for="pick-${id}"><input type="checkbox" id="pick-${id}" data-ch="pickMeal" data-id="${id}"${on ? ' checked' : ''}><span class="sr">Pay for ${esc(m.name || 'Expense')}, ${esc(peso(x.left))}</span></label>`;
  return `<li class="pk">${lead}${btn}</li>`;
}
function friendMe(s){ const id = getMe(cur.id); return s.people.find(p => p.id === id && p.id !== s.bankerId) || null; }
function viewPickMe(s){
  const others = s.people.filter(p => p.id !== s.bankerId);
  return { cls: '', html: `<header class="top">${wordmark('a')}<span class="pill static">${esc(s.name)}</span></header><main class="stack">
  <section class="intro"><h1 class="h1">Who are you?</h1><p class="muted lead">Tap your name to see what you owe ${esc(payerName(s))} and to fill in what you had.</p></section>
  ${others.length ? `<div class="pgrid">${others.map(p => `<button class="pcard on" id="iam-${esc(p.id)}" data-act="pickMe" data-pid="${esc(p.id)}">${av(s, p)}<span class="pcard-n">${esc(p.name)}</span></button>`).join('')}</div>`
    : `<p class="muted">Nobody else is on this trip yet.</p>`}</main>` };
}
function viewMine(s, me){
  const tabs = A.tripTabs(s), t = tabs[me.id], pn = esc(payerName(s)), g = s.gcash || {};
  let hero;
  if (t.balance > 0) hero = `<section class="hero"><div class="hero-lab">You owe ${pn}</div><div class="hero-amt xl" id="hero-amt">${bigPeso(t.balance)}</div>
    <div class="hero-sub">${t.paid ? `${peso(t.paid)} paid of ${peso(t.total)}` : `${numWord(t.meals.length)} ${t.meals.length === 1 ? 'expense' : 'expenses'} on ${esc(s.name)}`}</div></section>`;
  else if (t.balance < 0) hero = `<section class="hero pen-hero"><div class="hero-lab">${pn} owes you</div><div class="hero-amt xl" id="hero-amt">${bigPeso(-t.balance)}</div><div class="hero-sub">You paid more than your share.</div></section>`;
  else if (t.total > 0) hero = `<section class="hero paid-hero" id="square-hero"><div class="hero-amt md">${marks.has('sq:' + me.id) ? CHECK_DRAW : ''}You are all square with ${pn}.</div><div class="hero-sub">${peso(t.paid)} paid. Thank you.</div></section>`;
  else hero = `<section class="hero plain-hero"><div class="hero-lab">Nothing on your tab yet</div><div class="hero-amt zero" id="hero-amt">${peso(0)}</div><div class="hero-sub">Open an expense and tap what you had.</div></section>`;
  const qrOk = g.qr && QR_OK.test(g.qr);
  const pk = pickState(me.id, t);
  // Checkboxes only while there is something to pay and no note is waiting (a new note would replace it).
  const picking = !t.claim && t.balance > 0 && pk.open.length > 0;
  let pay = '';
  if (t.claim){
    const parts = (Array.isArray(t.claim.parts) ? t.claim.parts : []).map(x => s.meals.find(m => m.id === x.meal)).filter(Boolean);
    const what = parts.length ? ` for ${parts[0].name || 'Expense'}${parts.length > 1 ? ` and ${parts.length - 1} more` : ''}` : '';
    pay = `<section class="card pad waiting" id="waiting"><div class="claim-h">${icon('hand', 22)}<h2>Waiting for ${pn} to confirm ${peso(t.claim.amount)}${esc(what)}</h2></div>
      <p class="muted">You said you ${t.claim.method === 'cash' ? 'are paying in cash' : 'sent it by GCash'}. ${parts.length && t.claim.amount < t.balance ? 'Those expenses clear' : 'Your tab clears'} when ${pn} confirms.</p>
      <button class="btn" id="claim-undo" data-act="claimCancel" data-id="${esc(t.claim.id)}">Undo</button></section>`;
  } else if (t.balance > 0){
    const gc = (g.name || g.number || qrOk) ? `<div class="paybox">${qrOk ? `<button class="qr-btn${ui.qrBig ? ' big' : ''}" id="qr-big" data-act="qrBig" aria-expanded="${ui.qrBig}" aria-label="${ui.qrBig ? 'Show the QR code smaller' : 'Show the QR code larger'}"><img class="qr" src="${esc(g.qr)}" alt="GCash QR code for ${pn}"></button>` : ''}
      <div class="paybox-t"><h2>Send by GCash</h2>${g.name ? `<div class="muted">${esc(g.name)}</div>` : ''}${g.number ? `<div class="gnum num">${esc(g.number)}</div><button class="btn soft sm${copyCls('copy-number')}" id="copy-number" data-act="copyNumber">${copyLab('copy-number', 'Copy number')}</button>` : ''}</div></div>` : `<h2>Pay ${pn}</h2>`;
    const none = !pk.chosen.length, rest = pk.all - pk.amount, dis = none ? ' disabled' : '';
    const note = none ? `<p class="small pen strong" id="pick-none">Tick what you are paying for.</p>`
      : rest > 0 ? `<p class="small" id="pick-rest"><strong>${peso(rest)} stays on your tab.</strong> <span class="muted">${pn} gets a note to check.</span></p>`
      : `<p class="muted small">${pn} gets a note to check. Your tab clears when ${pn} confirms.</p>`;
    pay = `<section class="card pad paycard">${gc}
      <div class="btn-row"><button class="btn main grow" id="claim-gcash" data-act="claim" data-method="gcash"${dis}>I have sent ${peso(pk.amount)}</button><button class="btn line" id="claim-cash" data-act="claim" data-method="cash"${dis}>Paying cash</button></div>
      ${note}</section>`;
  }
  const todo = s.meals.filter(m => m.mode === 'items' && m.items.length && !A.entered(m, A.mealShares(m, s.people), me.id));
  const needs = todo.length ? `<button class="needs" id="needs-you" data-act="openMeal" data-id="${esc(todo[0].id)}">${icon('edit', 20)}<span>${todo.length === 1 ? `Tap what you had at ${esc(todo[0].name)}.` : `${numWord(todo.length)} expenses need you. Tap what you had.`}</span>${icon('chev', 18, 'chev')}</button>` : '';
  const rows = t.meals.map(x => mineRow(s, x, picking, pk.p.on.has(x.meal.id), pk.held.has(x.meal.id) && !x.settled ? payerName(s) : '')).join('');
  const allOn = pk.chosen.length === pk.open.length;
  const pickHead = picking && pk.open.length >= 2 ? `<div class="pick-h"><span class="muted small" id="pick-count">${pk.chosen.length} of ${pk.open.length} ticked</span>
    <button class="link" id="pick-all" data-act="pickAll">${allOn ? 'Clear' : 'Select all'}</button></div>` : '';
  const pays = t.payments.map(p => { const pm = p.meal && s.meals.find(m => m.id === p.meal), when = [day(p.at), pm ? 'for ' + (pm.name || 'Expense') : ''].filter(Boolean).join(', ');
    return `<li class="payline"><span>${esc(payLabel(p))}${when ? `<small>${esc(when)}</small>` : ''}</span><span class="num paid">${peso(-p.amount)}</span></li>`; }).join('');
  const list = t.meals.length ? `<section class="card list-card">${pickHead}<ul class="list">${rows}</ul>${pays ? `<ul class="paylines">${pays}</ul>` : ''}
    <div class="total-row"><span>${t.paid ? 'Still to pay' : 'Total'}</span><span class="num">${peso(t.paid ? Math.max(0, t.balance) : t.total)}</span></div></section>` : '';
  return { cls: '', html: `${topFriend(s, me)}<main class="stack">${copyBox()}${hero}${needs}${pay}${list}${themeCard()}${installCard()}</main>`, tabs: true };
}
function viewFriendExpenses(s, me){
  const meals = sortedMeals(s), pn = esc(payerName(s));
  const rows = meals.map(m => {
    const sh = A.mealShares(m, s.people), mine = sh.per[me.id];
    let st, cls = '';
    if (m.mode === 'items'){
      if (!m.items.length) st = `${payerName(s)} is still adding the items`;
      else if (A.entered(m, sh, me.id)) st = mine.lines.length ? 'Filled in' : 'You had nothing';
      else { st = 'Tap what you had'; cls = 'pen'; }
    } else st = mine.total ? shortLines(m, mine, s) : 'Not part of this';
    // Lower-case only the fixed phrases after the date, never a name the payer typed.
    const fixed = m.mode !== 'items' || m.items.length;
    const sub = day(m.at) ? day(m.at) + ', ' + (fixed ? lowerFirst(st) : st) : st;
    return expenseRow(s, m, mine.total ? peso(mine.total) : '<span class="zero">' + peso(0) + '</span>', sub, cls, 'meal');
  }).join('');
  return { cls: '', html: `${topFriend(s, me)}<main class="stack">
    <section class="intro"><h1 class="h1">Expenses</h1><p class="muted lead">${meals.length ? `What ${pn} paid for. Tap one to see your part.` : `${pn} has not added anything yet.`}</p></section>
    ${meals.length ? `<ul class="card list">${rows}</ul>` : ''}</main>`, tabs: true };
}
function viewFriendMeal(s, m, me){
  const sh = A.mealShares(m, s.people), mine = sh.per[me.id], pn = esc(payerName(s));
  const sub = (day(m.at) ? day(m.at) + ', ' : '') + (m.mode === 'items' ? 'you pay for what you had' : MODE_DESC[m.mode]);
  const head = subTop('Back', m.name, sub, `<span class="pill static">${pn} paid</span>`);
  const done = `<button class="btn yellow" id="done" data-act="back">Done</button>`;
  if (m.mode === 'items'){
    if (!m.items.length) return { cls: '', html: `${head}<main class="stack"><section class="card pad"><p class="muted">${pn} has not listed what was on the table yet. Check back soon.</p></section></main>` };
    const nonePressed = !!(m.none && m.none[me.id]);
    return { cls: '', html: `${head}<main class="stack">
      <section class="intro"><h2 class="h2">What did you have, ${esc(me.name)}?</h2><p class="muted">Tap once for each one. ${pn} sees it straight away.</p></section>
      <div class="igrid">${itemCards(m, sh, me.id)}${mine.lines.length ? '' : `<button class="dash" id="had-none" data-act="none" aria-pressed="${nonePressed}">${nonePressed ? icon('check', 20) : ''}I had nothing</button>`}</div>
      ${mine.extra ? `<p class="muted small center-t">Includes ${peso(mine.extra)} as your share of the service charge.</p>` : ''}</main>
      ${inkbar('Your part', peso(mine.total), done)}`, bar: true };
  }
  const among = amongOf(m, s);
  let explain;
  if (m.mode === 'even') explain = `${peso(m.evenTotal || 0)} split ${plural(among.length, 'way', 'ways')}.`;
  else if (m.mode === 'head') explain = `${peso(m.headPrice || 0)} a head, ${among.length} went.`;
  else explain = `${pn} set an amount for each person.`;
  const inIt = m.mode === 'custom' ? s.people.filter(p => (m.custom || {})[p.id]) : s.people.filter(p => among.includes(p.id));
  return { cls: '', html: `${head}<main class="stack">
    <section class="card pad phero"><div class="phero-lab">${mine.total ? 'Your share' : 'You are not part of this'}</div><div class="phero-amt ${mine.total ? '' : 'zero'}">${peso(mine.total)}</div><p class="muted">${explain}</p></section>
    ${inIt.length ? `<section class="card pad"><h2>${m.mode === 'custom' ? 'Who pays what' : esc(KIND[kindOf(m)].q.replace('Who shares it?', 'Who shares it'))}</h2><ul class="wholist">${inIt.map(p => `<li>${av(s, p, 'sm')}<span>${esc(p.name)}${p.id === me.id ? ' (you)' : ''}</span><span class="num">${peso(sh.per[p.id].total)}</span></li>`).join('')}</ul></section>` : ''}
    </main>${inkbar('Your part', peso(mine.total), done)}`, bar: true };
}

/* ---------- render ---------- */
function screen(){
  const out = screenOf();
  out.html = underHeader(out.html, banners(page === 'trip' ? cur : null));
  return out;
}
/* Placeholder shaped like the hero card and three list rows, shown while a trip opens slowly. */
function skeleton(){
  const row = `<li><span class="sk sk-av"></span><span class="sk-t"><span class="sk sk-l1"></span><span class="sk sk-l2"></span></span><span class="sk sk-a"></span></li>`;
  return `<div class="skel" id="skeleton" aria-hidden="true"><div class="sk sk-hero"><span class="sk-in sk-l1"></span><span class="sk-in sk-big"></span><span class="sk-in sk-l2"></span></div>
    <ul class="sk-list card">${row.repeat(3)}</ul></div>`;
}
function screenOf(){
  if (page === 'account') return Object.assign(viewAccount(), { title: 'Alip' });
  if (page !== 'trip') return { cls: 'on-ground', html: viewHome(), title: 'Alip' };
  const T = cur, home = `<a class="btn main" id="go-home" href="/" data-link>Go to the start page</a>`;
  const msg = (h, p, extra) => ({ cls: '', title: 'Alip', html: `<header class="top">${wordmark('a')}</header><main class="stack"><section class="intro"><h1 class="h1">${h}</h1>${p ? `<p class="muted lead">${p}</p>` : ''}</section>${extra || ''}</main>` });
  if (!T || T.status === 'loading'){
    const slow = T && Date.now() - (T.loadAt || 0) >= 150;
    return { cls: '', title: 'Alip', html: `<header class="top">${wordmark('a')}</header><main class="stack" aria-busy="true"><p class="sr" role="status">Opening your trip.</p>${slow ? skeleton() : ''}</main>` };
  }
  if (T.status === 'missing') return msg('This trip was not found.', 'The link may be wrong, or the trip was deleted.', home);
  if (T.status === 'gone') return msg('This trip was deleted.', 'The person who pays the bills deleted it.', home);
  if (T.status === 'error') return msg('This trip could not be opened.', 'Check your connection, then try again.',
    `<div class="btn-row"><button class="btn main" id="retry-load" data-act="retryLoad">Try again</button><a class="btn" href="/" data-link>Go to the start page</a></div>`);
  const s = viewState(T);
  let out, open = null;
  if (T.owner){
    if (!views(T).includes(ui.view)) ui.view = 'people';
    const meal = ui.mealId && s.meals.find(m => m.id === ui.mealId);
    const person = ui.person && s.people.find(p => p.id === ui.person);
    open = ui.view === 'expenses' && meal;
    if (ui.view === 'add') out = viewAdd(s);
    else if (ui.view === 'expenses') out = meal ? viewMeal(s, meal) : viewExpenses(s);
    else if (ui.view === 'trip') out = viewTrip(s);
    else out = person ? viewPerson(s, person) : viewPeople(s);
    if (out.tabs) out.html += tabbar([['people', 'People', 'people'], ['expenses', 'Expenses', 'expenses']]);
  } else {
    const me = friendMe(s);
    if (!me) out = viewPickMe(s);
    else {
      if (!views(T).includes(ui.view)) ui.view = 'mine';
      const meal = ui.mealId && s.meals.find(m => m.id === ui.mealId);
      open = ui.view === 'expenses' && meal;
      out = ui.view === 'expenses' ? (meal ? viewFriendMeal(s, meal, me) : viewFriendExpenses(s, me)) : viewMine(s, me);
      if (out.tabs) out.html += tabbar([['mine', 'My tab', 'mytab'], ['expenses', 'Expenses', 'expenses']]);
    }
  }
  out.title = open ? `${open.name || 'Expense'}, ${s.name}` : `${s.name}, Alip`;
  return out;
}
let needsRender = false, forceRender = false, pointerDown = false;
function typing(){ const a = document.activeElement; return !!(a && app.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'file' && a.type !== 'checkbox'))); }
function scheduleRender(){ if (pointerDown || typing()) needsRender = true; else render(); }
/* Navigation (a tab, a sub-screen, back, another page) sets `nav` just before its render; only that render runs as a
   view transition, never an ordinary re-render (typing, tallying, live updates). `y` is where the new screen scrolls to,
   set inside the transition so the old screen is captured where it was. */
let nav = null, booted = false, vtToken = 0, restoring = false;
function navTo(kind, y){ if (booted) nav = { kind: kind || '', y: y || 0 }; }
const canVT = () => typeof document.startViewTransition === 'function' && !reduced() && document.visibilityState === 'visible';
/* A header scrolled out of view does not keep its own layer, or it would slide in from above. */
function vtTop(){ app.querySelectorAll('.top').forEach(t => t.classList.toggle('vt-off', t.getBoundingClientRect().bottom <= 0)); }
function render(){
  const n = nav; nav = null;
  if (n && n.kind && canVT()){
    const tok = ++vtToken, root = document.documentElement;
    root.setAttribute('data-nav', n.kind); vtTop();
    let vt = null;
    try { vt = document.startViewTransition(() => { draw(n); vtTop(); }); } catch (e) { vt = null; }
    if (!vt){ root.removeAttribute('data-nav'); draw(n); return; }
    vt.updateCallbackDone.catch(e => setTimeout(() => { throw e; }, 0));
    vt.ready.catch(() => {});
    vt.finished.catch(() => {}).then(() => { if (tok === vtToken) root.removeAttribute('data-nav'); });
    return;
  }
  draw(n);
}
function draw(n){
  needsRender = false; forceRender = false;
  const a = document.activeElement, fid = a && app.contains(a) ? a.id : '';
  let sel = null; try { if (fid && a.selectionStart != null) sel = [a.selectionStart, a.selectionEnd]; } catch (e) {}
  const keep = {};
  app.querySelectorAll('[data-keep]').forEach(el => { if (el.id) keep[el.id] = { v: el.value, def: el.dataset.def }; });
  app.querySelectorAll('[data-keep-check]').forEach(el => { if (el.id) keep[el.id] = { c: el.checked }; });
  const y = window.scrollY;
  installIosShown = false;
  const out = screen();
  app.innerHTML = out.html;
  document.body.className = [out.cls || '', out.tabs ? 'has-tabs' : '', out.bar ? 'has-bar' : ''].join(' ').trim();
  for (const id in keep){
    const el = document.getElementById(id), k = keep[id]; if (!el) continue;
    if ('c' in k){ el.checked = k.c; continue; }
    if (!el.hasAttribute('data-keep')) continue;
    // A prefilled field (data-def) follows its new default unless the person had typed something else.
    if (el.dataset.def != null && k.v === k.def) continue;
    el.value = k.v;
  }
  // Password fields are rebuilt from memory, never from a snapshot of the page.
  for (const id in PW_FIELDS){ const el = document.getElementById(id); if (el) el.value = pw[PW_FIELDS[id]]; }
  app.querySelectorAll('[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
  if (fid){ const el = document.getElementById(fid); if (el){ restoring = true; el.focus({ preventScroll: true }); restoring = false; if (sel) try { el.setSelectionRange(sel[0], sel[1]); } catch (e) {} } }
  if (n) window.scrollTo(0, n.y);
  else if (window.scrollY !== y) window.scrollTo(0, y);
  if (out.title && document.title !== out.title) document.title = out.title;
  fxApply();
  measureBars();
  syncScrolled();
  syncChrome();
  installHash();
}
/* The real height of the tab bar or ink bar (with the plus button and the safe area), so the page can always scroll
   clear of it and the toast sits just above it. */
let barH = -1;
function measureBars(){
  const b = app.querySelector('.tabbar, .inkbar');
  let h = 0;
  if (b){
    let top = b.getBoundingClientRect().top;
    const f = b.querySelector('.fab'); if (f) top = Math.min(top, f.getBoundingClientRect().top);
    h = Math.max(0, Math.ceil(window.innerHeight - top));
  }
  if (h === barH) return;
  barH = h;
  if (h) document.body.style.setProperty('--bottom-h', h + 'px'); else document.body.style.removeProperty('--bottom-h');
}
/* A hairline under the sticky sub-screen header once the page has scrolled under it. */
function syncScrolled(){ const h = app.querySelector('.subtop'); if (h) h.classList.toggle('scrolled', window.scrollY > 2); }
let scrollTick = false;
addEventListener('scroll', () => { if (scrollTick) return; scrollTick = true; requestAnimationFrame(() => { scrollTick = false; syncScrolled(); }); }, { passive: true });
addEventListener('resize', () => { barH = -1; measureBars(); }, { passive: true });
/* The toast lives outside the app, so showing or hiding it never re-renders the screen. Its text is cleared only
   after it has faded out. */
function toast(msg){
  clearTimeout(toastTimer); clearTimeout(toastClear);
  toastEl.textContent = msg; toastEl.classList.add('show');
  toastTimer = setTimeout(() => { toastEl.classList.remove('show'); toastClear = setTimeout(() => { toastEl.textContent = ''; }, 220); }, 2800);
}
function val(id){ const el = document.getElementById(id); return el ? el.value.trim() : ''; }
function clear(id){ const el = document.getElementById(id); if (el) el.value = ''; }

/* ---------- text for reminders and the group chat ---------- */
const friendLink = () => location.origin + '/t/' + cur.id;
function payTo(s){ const g = s.gcash || {}; return g.number ? `Send by GCash to ${g.name ? g.name + ', ' : ''}${g.number}` : ''; }
/* Only what is still unpaid, each with what is left on it: "Dine: ₱150 left of ₱350", "Fare: ₱300". */
function unpaidLines(t){
  return t.meals.filter(x => !x.settled && x.left > 0).map(x => `${x.meal.name || 'Expense'}: ${peso(x.left)}${x.paid > 0 ? ` left of ${peso(x.share.total)}` : ''}`);
}
function remindAllText(s){
  const tabs = A.tripTabs(s), payer = payerName(s);
  const owing = s.people.filter(p => p.id !== s.bankerId && tabs[p.id].balance > 0).sort((a, b) => tabs[b.id].balance - tabs[a.id].balance);
  const lines = [`${s.name}: still to pay ${payer}`, ''];
  owing.forEach(p => { lines.push(`${p.name}: ${peso(tabs[p.id].balance)}`); unpaidLines(tabs[p.id]).forEach(l => lines.push('- ' + l)); lines.push(''); });
  if (payTo(s)) lines.push(payTo(s));
  lines.push(`See your tab and tell ${payer} when you have paid: ${friendLink()}`);
  return lines.join('\n');
}
function remindOneText(s, p){
  const t = A.tripTabs(s)[p.id], payer = payerName(s);
  const lines = [`Hi ${p.name}, here is what is left on your tab for ${s.name}.`, ''];
  unpaidLines(t).forEach(l => lines.push(l));
  lines.push('', `Total left: ${peso(Math.max(0, t.balance))}`);
  if (payTo(s)) lines.push(payTo(s));
  lines.push(`See the details and tell ${payer} when you have paid: ${friendLink()}`);
  return lines.join('\n');
}
function summaryText(s){
  const tabs = A.tripTabs(s), payer = payerName(s);
  const others = s.people.filter(p => p.id !== s.bankerId);
  const lines = [`${s.name}: who owes ${payer}`, ''];
  others.forEach(p => {
    const t = tabs[p.id];
    if (t.balance > 0) lines.push(`${p.name}: ${peso(t.balance)} left${t.paid ? ` (paid ${peso(t.paid)} of ${peso(t.total)})` : ''}`);
    else if (t.balance < 0) lines.push(`${p.name}: ${payer} owes them ${peso(-t.balance)}`);
    else if (t.total) lines.push(`${p.name}: paid`);
    else lines.push(`${p.name}: nothing yet`);
  });
  const owed = others.reduce((a, p) => a + Math.max(0, tabs[p.id].balance), 0);
  lines.push('', `Still to pay: ${peso(owed)}`);
  if (payTo(s)) lines.push(payTo(s));
  lines.push(friendLink());
  return lines.join('\n');
}
/* A copy button says "Copied" in place for two seconds (no toast as well); screen readers hear `done`. */
async function copy(text, done, id){
  copyText = '';
  let ok = false;
  try { if (navigator.clipboard && window.isSecureContext){ await navigator.clipboard.writeText(text); ok = true; } } catch (e) {}
  if (ok){ buzz(15); if (id){ markCopied(id); announce(done); } else toast(done); }
  else { copyText = text; window.scrollTo(0, 0); }
  render();
  if (!ok){ const box = document.getElementById('copy-box'); if (box){ box.focus(); box.select(); } }
}
async function share(text, done, id){
  if (navigator.share){
    try { await navigator.share({ text }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  return copy(text, done, id);
}

/* ---------- GCash QR picture ---------- */
/* Read a picked picture into something a canvas can draw. Tries the modern decoder first (it also turns photos
   the right way up), then an <img> from a blob address, then an <img> from a data address. */
function imgFrom(src){ return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error('decode')); img.src = src; }); }
async function readImage(file){
  if (window.createImageBitmap){ try { const b = await createImageBitmap(file); if (b && b.width) return { src: b, w: b.width, h: b.height }; } catch (e) {} }
  if (window.URL && URL.createObjectURL){
    const u = URL.createObjectURL(file);
    try { const img = await imgFrom(u); return { src: img, w: img.naturalWidth, h: img.naturalHeight }; } catch (e) {} finally { setTimeout(() => URL.revokeObjectURL(u), 4000); }
  }
  const data = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onerror = reject; fr.onload = () => resolve(fr.result); fr.readAsDataURL(file); });
  const img = await imgFrom(data); return { src: img, w: img.naturalWidth, h: img.naturalHeight };
}
async function qrFromFile(file){
  const img = await readImage(file);
  for (const [size, q] of [[640, 0.8], [480, 0.7], [360, 0.6]]){
    const k = Math.min(1, size / Math.max(img.w, img.h));
    const w = Math.max(1, Math.round(img.w * k)), h = Math.max(1, Math.round(img.h * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img.src, 0, 0, w, h);
    const url = c.toDataURL('image/jpeg', q);
    if (url.length <= A.LIMITS.qr && QR_OK.test(url)) return url;
  }
  return '';
}

/* ---------- actions ---------- */
const S = () => viewState(cur);
const meal = () => cur && ui.mealId ? S().meals.find(m => m.id === ui.mealId) : null;
const actor = () => cur.owner ? ui.pid : getMe(cur.id);
/* A tally count changed: a short tick and the number pops on that card only. */
function tallied(id){ buzz(8); fxAdd('pop', '#inc-' + id + ' .cnt', 'pop', 180); }
function addFriendNames(){
  const el = document.getElementById('new-friend'); if (!el) return;
  const add = el.value.split(/[\n,]+/).map(x => x.trim()).filter(Boolean);
  if (!add.length){ el.focus(); return; }
  newFriends = newFriends.concat(add).slice(0, A.LIMITS.people - 1);
  el.value = ''; el.focus();
}
const acts = {
  tab(d){ setTab(d.view); },
  back(){ return goBack(); },
  openAdd(){ openSub('add'); },
  openPerson(d){ openSub('people', d.pid); },
  openMeal(d){ ui.pid = null; openSub('expenses', d.id); },
  addKind(d){
    const k = KIND[d.kind] ? d.kind : 'other', id = uid();
    if (dispatch({ type: 'mealAdd', id, kind: k, name: KIND[k].name || KIND[k].label, at: today() })){ ui.pid = null; openSub('expenses', id); }
  },
  addFriend(){ addFriendNames(); },
  dropFriend(d){ newFriends.splice(+d.i, 1); },
  async createTrip(){
    if (creating) return 'async';
    addFriendNames();
    const name = val('new-trip-name') || 'Our outing', me = val('new-trip-me') || 'Me';
    const friends = newFriends.slice();
    creating = true; render();
    let res = null, d = {};
    try { res = await fetch('/api/trips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, me, friends }) }); d = await res.json().catch(() => ({})) || {}; } catch (e) { res = null; }
    creating = false;
    if (!res){ toast(NET_ERR); render(); return 'async'; }
    if (!res.ok || !d.id || !d.state){ toast(d.error || 'The list could not be started. Try again.'); render(); return 'async'; }
    ['new-trip-name', 'new-trip-me', 'new-friend'].forEach(clear); newFriends = [];
    rememberTrip(d.id, { name: d.state.name, key: d.key });
    history.pushState(null, '', '/t/' + d.id + '#people');
    closeTrip(); ui = freshUi(); page = 'trip';
    const T = cur = session(d.id);
    T.key = d.key; T.owner = true; T.status = 'ok'; setServer(T, d.version, d.state); listen(T);
    // Signed in: the server already put the new trip in the account.
    T.account = account ? 'mine' : 'none'; if (account) loadMe();
    navTo('fade', 0); render();
    return 'async';
  },
  retryLoad(){ if (cur) load(cur); },
  askConfirm(d){ ui.confirm = d.what; },
  cancelConfirm(){ ui.confirm = null; },
  closeCopy(){ copyText = ''; },
  async delTrip(){
    const T = cur; if (!T || !T.owner) return 'async';
    const name = S().name;
    let res = null; try { res = await fetch(api(T), { method: 'DELETE', headers: hdr(T) }); } catch (e) { res = null; }
    if (!res){ toast(NET_ERR); render(); return 'async'; }
    if (res.status === 204 || res.status === 404){
      T.dead = true; T.queue = []; clearTimeout(T.retryTimer); forgetTrip(T.id); setMe(T.id, '');
      go('/'); toast(`Deleted ${name}.`); return 'async';
    }
    const d = await res.json().catch(() => ({})) || {};
    toast(d.error || 'The trip could not be deleted.'); render(); return 'async';
  },
  addPerson(){ const n = val('new-person'); if (!n) return; if (dispatch({ type: 'personAdd', id: uid(), name: n })){ clear('new-person'); const el = document.getElementById('new-person'); if (el) el.focus(); } },
  delPerson(d){ const p = S().people.find(x => x.id === d.pid); if (dispatch({ type: 'personDel', pid: d.pid })){ ui.confirm = null; if (p) toast(`Removed ${p.name}.`); } },
  delMeal(){ const m = meal(); if (m && dispatch({ type: 'mealDel', meal: m.id })){ toast(`Deleted ${m.name}.`); ui.confirm = null; return goBack(); } },
  setMode(d){
    const m = meal(); if (!m || m.mode === d.mode) return;
    const s = S(), op = { type: 'mealSet', meal: m.id, mode: d.mode };
    // Carry the money over so switching does not start from nothing.
    const sh = A.mealShares(m, s.people);
    if (d.mode === 'custom' && !Object.keys(m.custom || {}).length && sh.total){ op.custom = {}; s.people.forEach(p => { if (sh.per[p.id].total) op.custom[p.id] = sh.per[p.id].total; }); }
    if (d.mode === 'even' && !m.evenTotal && sh.total) op.evenTotal = sh.total;
    dispatch(op);
  },
  toggleEdit(){ ui.edit = !ui.edit; window.scrollTo(0, 0); },
  doneEdit(){ ui.edit = false; window.scrollTo(0, 0); },
  addItem(){
    const n = val('new-item-name'); if (!n){ const el = document.getElementById('new-item-name'); if (el) el.focus(); return; }
    const price = parseMoney(val('new-item-price')), id = uid(), sh = document.getElementById('new-item-shared');
    const ops = [{ type: 'itemAdd', meal: ui.mealId, id, name: n, price }];
    if (sh && sh.checked) ops.push({ type: 'itemSet', meal: ui.mealId, item: id, shared: true });
    if (!dispatch(ops)) return;
    clear('new-item-name'); clear('new-item-price'); if (sh) sh.checked = false;
    ui.edit = true;
    render();
    const el = document.getElementById('new-item-name'); if (el) el.focus();
    return 'async';
  },
  delItem(d){ dispatch({ type: 'itemDel', meal: ui.mealId, item: d.id }); },
  toggleShared(d){ const m = meal(), it = m && m.items.find(i => i.id === d.id); if (it && dispatch({ type: 'itemSet', meal: m.id, item: it.id, shared: !it.shared })) buzz(8); },
  toggleAmong(d){
    const m = meal(), pid = actor(), it = m && m.items.find(i => i.id === d.id); if (!it || !pid) return;
    if (dispatch({ type: 'among', meal: m.id, item: it.id, pid, on: !(it.among || []).includes(pid) })) buzz(8);
  },
  pick(d){ ui.pid = d.pid; window.scrollTo(0, 0); },
  inc(d){ const m = meal(), pid = actor(); if (!m || !pid) return; const was = (m.qty[pid] || {})[d.id] || 0, n = Math.min(A.LIMITS.qty, was + 1); if (n !== was && dispatch({ type: 'qty', meal: m.id, pid, item: d.id, n })) tallied(d.id); },
  dec(d){ const m = meal(), pid = actor(); if (!m || !pid) return; const n = (m.qty[pid] || {})[d.id] || 0; if (n && dispatch({ type: 'qty', meal: m.id, pid, item: d.id, n: n - 1 })) tallied(d.id); },
  none(){ const m = meal(), pid = actor(); if (!m || !pid) return; if (dispatch({ type: 'none', meal: m.id, pid, on: !(m.none && m.none[pid]) })) buzz(8); },
  evenToggle(d){
    const m = meal(); if (!m) return;
    let a = amongOf(m, S());
    a = a.includes(d.pid) ? a.filter(i => i !== d.pid) : a.concat(d.pid);
    if (!a.length){ toast('At least one person has to be in.'); return; }
    if (a.length === S().people.length) a = [];
    if (dispatch({ type: 'mealSet', meal: m.id, evenAmong: a })) buzz(8);
  },
  everyone(){ const m = meal(); if (m) dispatch({ type: 'mealSet', meal: m.id, evenAmong: [] }); },
  spreadDiff(){
    const m = meal(); if (!m) return;
    const sh = A.mealShares(m, S().people);
    if (m.paid != null && m.paid > sh.total) dispatch({ type: 'mealSet', meal: m.id, extra: (m.extra || 0) + (m.paid - sh.total) });
  },
  chipOpen(){ ui.chip = true; ui.chipPid = null; },
  chipClose(){ ui.chip = false; ui.chipPid = null; },
  chipWho(d){ ui.chipPid = d.pid; setTimeout(() => { const el = document.getElementById('chip-amt'); if (el) el.focus(); }, 0); },
  chipSave(){
    const m = meal(), s = S(), p = s.people.find(x => x.id === ui.chipPid);
    if (!m) return;
    if (!p){ toast('Pick who chipped in.'); return; }
    const amount = parseMoney(val('chip-amt'));
    if (amount <= 0){ toast('Enter how much they put in.'); const el = document.getElementById('chip-amt'); if (el) el.focus(); return; }
    const note = ('Chipped in for ' + m.name).slice(0, A.LIMITS.text);
    if (dispatch({ type: 'payAdd', id: uid(), pid: p.id, amount, method: 'cash', at: new Date().toISOString(), note })){
      clear('chip-amt'); ui.chip = false; ui.chipPid = null; buzz(15); toast(`Took ${peso(amount)} off ${p.name}'s tab.`);
    }
  },
  toggleSquare(){ ui.sqOpen = !ui.sqOpen; },
  pay(d){
    const s = S(), amount = parseMoney(val('pay-' + d.pid)); if (amount <= 0){ toast('Enter the amount you got.'); return; }
    const p = s.people.find(x => x.id === d.pid);
    if (dispatch({ type: 'payAdd', id: uid(), pid: d.pid, amount, method: d.method === 'cash' ? 'cash' : 'gcash', at: new Date().toISOString() })){ clear('pay-' + d.pid); buzz(15); squareMark(d.pid); toast(`Recorded ${peso(amount)} from ${p ? p.name : 'them'}.`); }
  },
  delPay(d){ if (dispatch({ type: 'payDel', id: d.id })){ ui.confirm = null; toast('Removed the payment.'); } },
  claimConfirm(d){ const s = S(), c = s.claims.find(x => x.id === d.id), p = c && s.people.find(x => x.id === c.pid); if (dispatch({ type: 'claimConfirm', id: d.id }) && c){ buzz(15); squareMark(c.pid); toast(`Recorded ${peso(c.amount)} from ${p ? p.name : 'them'}.`); } },
  claimDismiss(d){ if (dispatch({ type: 'claimDismiss', id: d.id })) toast('Took the note away.'); },
  claim(d){
    const s = S(), me = getMe(cur.id), t = A.tripTabs(s)[me]; if (!t || t.balance <= 0 || t.claim) return;
    // Exactly what is ticked, each expense with what is left on it, so the parts always add up to the amount.
    const parts = pickState(me, t).chosen.map(x => ({ meal: x.meal.id, amount: x.left }));
    const amount = parts.reduce((a, x) => a + x.amount, 0);
    if (!amount){ toast('Tick what you are paying for.'); return; }
    if (dispatch({ type: 'claim', id: uid(), pid: me, amount, parts, method: d.method === 'cash' ? 'cash' : 'gcash', at: new Date().toISOString() })){ buzz(15); toast(`${payerName(s)} gets a note to check.`); }
  },
  pickAll(){
    const me = getMe(cur.id), t = A.tripTabs(S())[me]; if (!t) return;
    const pk = pickState(me, t);
    if (pk.chosen.length === pk.open.length) pk.p.on.clear(); else pk.open.forEach(x => pk.p.on.add(x.meal.id));
    buzz(8);
  },
  markOpen(d){ ui.mark = d.id; setTimeout(() => focusId('mark-gc-' + d.id), 0); },
  markCancel(){ const id = ui.mark; ui.mark = null; setTimeout(() => focusId('mark-' + id), 0); },
  markPaid(d){
    const s = S(), t = A.tripTabs(s)[d.pid], x = t && t.meals.find(y => y.meal.id === d.id), p = s.people.find(y => y.id === d.pid);
    ui.mark = null;
    if (!x || x.settled || x.left <= 0 || d.pid === s.bankerId) return;
    const op = { type: 'payAdd', id: uid(), pid: d.pid, amount: x.left, method: d.method === 'cash' ? 'cash' : 'gcash', at: new Date().toISOString(), meal: x.meal.id };
    if (dispatch(op)){
      buzz(15); marks.add('pd:' + x.meal.id); fxAdd('chk', '.drawcheck path', 'draw', 350); squareMark(d.pid);
      toast(`Recorded ${peso(op.amount)} from ${p ? p.name : 'them'} for ${x.meal.name || 'the expense'}.`);
      setTimeout(() => focusId('pe-' + x.meal.id), 0);
    }
  },
  claimCancel(d){ dispatch({ type: 'claimCancel', id: d.id }); },
  qrDel(){ qrState = { msg: '', bad: false, busy: false }; dispatch({ type: 'gcash', qr: '' }); },
  qrBig(){ ui.qrBig = !ui.qrBig; },
  remindAll(d, el){ share(remindAllText(S()), 'Copied the reminder.', el.id); return 'async'; },
  remindOne(d, el){ const p = S().people.find(x => x.id === d.pid); if (p) share(remindOneText(S(), p), `Copied the reminder for ${p.name}.`, el.id); return 'async'; },
  shareSummary(d, el){ share(summaryText(S()), 'Copied the summary.', el.id); return 'async'; },
  shareLink(d, el){ share(friendLink(), 'Copied the link for your friends.', el.id); return 'async'; },
  copyLink(d, el){ copy(friendLink(), 'Copied the link for your friends.', el.id); return 'async'; },
  copyOwnerLink(d, el){ if (!cur.key) return; copy(location.origin + '/t/' + cur.id + '#k=' + cur.key, 'Copied your owner link.', el.id); return 'async'; },
  copyNumber(d, el){ const g = S().gcash || {}; if (g.number) copy(g.number, 'Copied the number.', el.id); return 'async'; },
  pickMe(d){ setMe(cur.id, d.pid); ui.view = 'mine'; ui.mealId = null; history.replaceState(null, '', '#mine'); navTo('fade', 0); },
  notMe(){ setMe(cur.id, ''); ui.mealId = null; copyText = ''; navTo('fade', 0); },
  async install(){ const e = installEvt; if (!e) return 'async'; installEvt = null; try { await e.prompt(); await e.userChoice; } catch (err) {} render(); return 'async'; },
  setTheme(d){ try { if (d.theme) localStorage.setItem('alip-theme', d.theme); else localStorage.removeItem('alip-theme'); } catch (e) {} applyTheme(); },
  installHow(){ ui.installOpen = true; },
  installClose(){ flag('alip-install-closed', true); ui.installOpen = false; },
  openAccount(d){
    acctUi.mode = d.mode === 'signup' ? 'signup' : 'signin';
    history.pushState(null, '', location.pathname + ACCOUNT_HASH); acctPushed = true;
    route(); return 'async';
  },
  acctMode(d){ acctUi.mode = d.mode === 'signup' ? 'signup' : 'signin'; acctUi.err = ''; },
  acctBack(){ leaveAccount(); return 'async'; },
  signOut(){ signOut(); return 'async'; },
  pwOpen(){ pwUi = { open: true, busy: false, err: '' }; setTimeout(() => focusId('pw-cur'), 0); },
  pwClose(){ clearChangePw(); },
};
const changes = {
  mealName(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, name: v.trim() || 'Expense' }); },
  mealDate(d, v){ if (/^\d{4}-\d{2}-\d{2}$/.test(v)) dispatch({ type: 'mealSet', meal: ui.mealId, at: v }); },
  itemName(d, v){ if (v.trim()) dispatch({ type: 'itemSet', meal: ui.mealId, item: d.id, name: v.trim() }); },
  itemPrice(d, v){ dispatch({ type: 'itemSet', meal: ui.mealId, item: d.id, price: parseMoney(v) }); },
  paid(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, paid: v.trim() === '' ? null : parseMoney(v) }); },
  extra(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, extra: parseMoney(v) }); },
  evenTotal(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, evenTotal: parseMoney(v) }); },
  headPrice(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, headPrice: parseMoney(v) }); },
  customAmt(d, v){
    const m = meal(); if (!m) return;
    const c = Object.assign({}, m.custom || {}), a = parseMoney(v);
    if (a) c[d.pid] = a; else delete c[d.pid];
    dispatch({ type: 'mealSet', meal: m.id, custom: c });
  },
  banker(d, v){ if (v) dispatch({ type: 'banker', pid: v }); },
  showPass(d, v, el){ showPw = !!el.checked; },
  pickMeal(d, v, el){
    const me = cur && getMe(cur.id), t = me && A.tripTabs(S())[me]; if (!t) return;
    const pk = pickState(me, t);
    if (el.checked) pk.p.on.add(d.id); else pk.p.on.delete(d.id);
    buzz(8);
  },
  tripName(d, v){ if (v.trim()) dispatch({ type: 'trip', name: v.trim() }); },
  personName(d, v){ if (v.trim()) dispatch({ type: 'personName', pid: d.pid, name: v.trim() }); },
  gcashName(d, v){ dispatch({ type: 'gcash', name: v.trim() }); },
  gcashNumber(d, v){ dispatch({ type: 'gcash', number: v.trim() }); },
  async qrFile(d, v, el){
    pointerDown = false;   // a phone's photo picker can swallow the finger-up event
    const f = el.files && el.files[0]; if (!f) return;
    const say = (msg, bad, busy) => { qrState = { msg, bad: !!bad, busy: !!busy }; render(); };
    if (f.type && !/^image\//.test(f.type)) return say('That file is not a picture. Choose a screenshot or photo of your QR code.', true);
    say('Reading the picture.', false, true);
    let url = '';
    try { url = await qrFromFile(f); } catch (e) { return say('That picture could not be opened. Take a screenshot of your QR code and choose that.', true); }
    if (!url) return say('That picture is too large to save. Crop it to just the QR code and try again.', true);
    if (dispatch({ type: 'gcash', qr: url })) say('Saved. Friends now see this on their tab.', false);
    else say('That picture could not be saved. Try again.', true);
  },
};

/* ---------- events ---------- */
app.addEventListener('click', e => {
  const a = e.target.closest('a[data-link]');
  if (a){ if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return; e.preventDefault(); go(a.getAttribute('href')); return; }
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  const fn = acts[el.dataset.act]; if (!fn) return;
  if (fn(el.dataset, el) !== 'async') render();
});
app.addEventListener('change', e => {
  const el = e.target.closest('[data-ch]'); if (!el) return;
  const fn = changes[el.dataset.ch]; if (!fn) return;
  fn(el.dataset, el.value, el);
  setTimeout(() => { if (pointerDown) forceRender = true; else render(); }, 0);
});
app.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  // A field with a next field moves on to it while that one is empty; once it is filled, Enter submits.
  const nx = e.target.closest('[data-next]');
  if (nx){ const t = document.getElementById(nx.dataset.next); if (t && !t.value){ e.preventDefault(); t.focus(); return; } }
  const el = e.target.closest('[data-enter]');
  if (el){ e.preventDefault(); if (acts[el.dataset.enter](el.dataset, el) !== 'async') render(); return; }
  // Enter in a field that saves on change commits it, the same as leaving the field.
  if (e.target.matches('input[data-ch]:not([type=file])')){ e.preventDefault(); e.target.blur(); }
});
app.addEventListener('input', e => { const k = PW_FIELDS[e.target.id]; if (k) pw[k] = e.target.value; });
app.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'acct-form') submitAccount();
  else if (e.target.id === 'pw-form') submitPassword();
});
/* Amount fields select all their text on focus, so a new amount replaces the old one. Not when render puts the
   focus back while someone types. */
app.addEventListener('focusin', e => {
  const t = e.target;
  if (restoring || !t.matches || !t.matches('input[inputmode="decimal"]')) return;
  t.addEventListener('mouseup', ev => ev.preventDefault(), { once: true });
  setTimeout(() => { if (document.activeElement === t) try { t.select(); } catch (err) {} }, 0);
});
// iOS Safari shows :active only when the page listens for touches.
document.addEventListener('touchstart', () => {}, { passive: true });
app.addEventListener('focusout', () => setTimeout(() => { if (needsRender && !pointerDown && !typing()) render(); }, 0));
addEventListener('pointerdown', () => { pointerDown = true; }, true);
const up = () => setTimeout(() => { pointerDown = false; if (forceRender || (needsRender && !typing())) render(); }, 0);
addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
const unstick = () => { if (pointerDown){ pointerDown = false; if (forceRender || needsRender) render(); } };
document.addEventListener('visibilitychange', unstick); addEventListener('focus', unstick); addEventListener('pageshow', unstick);

/* ---------- offline shell ---------- */
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')){
  addEventListener('load', () => { try { navigator.serviceWorker.register('/sw.js').catch(() => {}); } catch (e) {} });
}

applyTheme();
loadMe();
route();
booted = true;
})();

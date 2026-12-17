/* Alip browser client. Vanilla JS, no build step. Needs /shared.js (window.Alip) loaded first.
   The view is rebuilt with innerHTML on every render; events are delegated through data-act (click),
   data-ch (change) and data-enter (Enter key). Every piece of data goes through esc() before it enters HTML. */
(function () {
'use strict';
const A = window.Alip;

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => ABC[b % 36]).join('');
const clone = o => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
const peso = c => '₱' + (c / 100).toLocaleString('en-PH', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
// The handwriting font has no peso sign, so headline amounts set the sign in the body font.
const pesoH = c => '<span class="ps">₱</span>' + peso(c).slice(1);
const plain = c => c ? String(c / 100) : '';
const parseMoney = s => { const n = parseFloat(String(s).replace(/[^0-9.]/g, '')); return isFinite(n) ? Math.round(n * 100) : 0; };
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const day = s => { if (!s) return ''; const d = new Date(s.length === 10 ? s + 'T12:00:00' : s); return isNaN(d) ? '' : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }); };
const numWord = n => ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'][n] || String(n);
const QR_OK = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const KEY_OK = /^[a-z0-9]{16,64}$/;
const ID_OK = /^[a-z0-9]{6,32}$/;
const TRIP_PATH = /^\/t\/([a-z0-9]{6,32})\/?$/;
const NET_ERR = 'Could not reach Alip. Check your connection, then try again.';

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

/* ---------- app state ---------- */
const app = document.getElementById('app');
let page = 'home';      // 'home' or 'trip'
let cur = null;         // the open trip's sync session
let ui = freshUi();
let toastMsg = '', toastTimer = 0, copyText = '', creating = false;
function freshUi(){ return { view: 'who', mealId: null, pid: null, open: null, confirm: null }; }

/* ---------- sync with the server ----------
   server = last state the server confirmed. view = queued ops applied over a clone of it.
   Ops are absolute (qty n, among on/off, mealSet values), so applying one twice is harmless. */
function session(id){
  return { id, key: storedKey(id), status: 'loading', owner: false, server: null, version: -1, queue: [], inflight: false,
    retryDelay: 0, retryTimer: 0, saveErr: false, liveDown: false, es: null, esTimer: 0, view: null, closed: false, dead: false };
}
const api = T => '/api/trips/' + encodeURIComponent(T.id);
function hdr(T, json){ const h = {}; if (json) h['content-type'] = 'application/json'; if (T.key) h['x-alip-key'] = T.key; return h; }
function paint(T){ if (T === cur) scheduleRender(); }
function viewState(T){
  if (!T.view){ const s = clone(T.server); T.queue.forEach(op => A.applyOp(s, op, T.owner)); T.view = s; }
  return T.view;
}
function setServer(T, version, state){
  if (!state || !Number.isInteger(version) || version < T.version) return;
  T.version = version; T.server = state; T.view = null;
  if (state.name) rememberTrip(T.id, { name: state.name });
}
async function load(T){
  T.status = 'loading'; paint(T);
  let res, d;
  try { res = await fetch(api(T), { headers: hdr(T), cache: 'no-store' }); d = await res.json().catch(() => null); } catch (e) { res = null; }
  if (T.closed) return;
  if (res && res.status === 404){ T.status = 'missing'; return paint(T); }
  if (!res || !res.ok || !d || !d.state){ T.status = 'error'; return paint(T); }
  T.owner = !!d.owner;
  setServer(T, d.version, d.state);
  T.status = 'ok';
  const h = location.hash.slice(1);
  ui.view = views(T).includes(h) ? h : views(T)[0];
  listen(T); paint(T);
}
function listen(T){
  if (T.closed || T.dead || !window.EventSource) return;
  const es = new EventSource(api(T) + '/events'); T.es = es;
  es.onopen = () => { if (T.liveDown){ T.liveDown = false; paint(T); } };
  es.onmessage = e => {
    let d = null; try { d = JSON.parse(e.data); } catch (err) { return; }
    if (!d || !d.state) return;
    T.liveDown = false; setServer(T, d.version, d.state); paint(T);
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
    if (res.ok){ const d = await res.json(); setServer(T, d.version, d.state); paint(T); }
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
addEventListener('online', () => { const T = cur; if (T && T.retryTimer){ clearTimeout(T.retryTimer); T.retryTimer = 0; pump(T); } });
addEventListener('beforeunload', e => { if (cur && cur.queue.length){ e.preventDefault(); e.returnValue = ''; } });

/* ---------- routing ---------- */
const views = T => T && T.owner ? ['who', 'meals', 'trip'] : ['mine', 'meals'];
function takeKey(id){
  if (!location.hash.startsWith('#k=')) return;
  let k = ''; try { k = decodeURIComponent(location.hash.slice(3)); } catch (e) {}
  if (KEY_OK.test(k)) rememberTrip(id, { key: k });
  history.replaceState(null, '', location.pathname);
}
function route(){
  const m = location.pathname.match(TRIP_PATH);
  if (!m){ closeTrip(); page = 'home'; ui = freshUi(); render(); return; }
  const id = m[1];
  takeKey(id);
  page = 'trip';
  if (!cur || cur.id !== id){ closeTrip(); ui = freshUi(); cur = session(id); load(cur); }
  render();
}
function go(path){ history.pushState(null, '', path); copyText = ''; route(); window.scrollTo(0, 0); }
addEventListener('popstate', route);
addEventListener('hashchange', () => {
  if (location.hash.startsWith('#k=')){ closeTrip(); route(); return; }
  const v = location.hash.slice(1);
  if (cur && cur.status === 'ok' && views(cur).includes(v) && v !== ui.view){ ui.view = v; ui.mealId = null; render(); }
});

/* ---------- views: shared pieces ---------- */
function marks(n){
  if (!n) return '';
  const k = Math.min(n, 20), w = Math.ceil(k / 5) * 30;
  let s = '';
  for (let i = 0; i < k; i++){
    const g = Math.floor(i / 5) * 30, j = i % 5;
    s += j < 4 ? `<line x1="${g + 4 + j * 5.5}" y1="3" x2="${g + 3 + j * 5.5}" y2="17"/>` : `<line x1="${g}" y1="15" x2="${g + 24}" y2="5"/>`;
  }
  return `<svg class="marks" width="${w}" height="20" viewBox="0 0 ${w} 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${s}</svg>`;
}
function banners(T){
  let h = '';
  if (T.saveErr) h += `<div class="banner warn">Not saved yet. Retrying.</div>`;
  if (T.liveDown) h += `<div class="banner">Live updates stopped. Reconnecting.</div>`;
  if (T.key && !T.owner) h += `<div class="banner">The owner link saved on this device no longer works for this trip.</div>`;
  return h;
}
function copyBox(){ return copyText ? `<label class="f" for="copy-box">Copying didn't work here. Select this text and copy it.<textarea id="copy-box" readonly>${esc(copyText)}</textarea></label>` : ''; }
function shareLines(s){
  return s.lines.map(l => `<li><span>${l.qty ? l.qty + ' × ' : ''}${esc(l.name)}${l.share > 1 ? ', split ' + l.share + ' ways' : ''}</span><span class="amt">${peso(l.amount)}</span></li>`).join('')
    + (s.extra ? `<li class="soft"><span>Share of service charge</span><span class="amt">${peso(s.extra)}</span></li>` : '');
}
function mealLines(t){
  return t.meals.map(x => `<li class="head"><span>${esc(x.meal.name)}${day(x.meal.at) ? ', ' + esc(day(x.meal.at)) : ''}</span><span class="amt">${peso(x.share.total)}</span></li>${shareLines(x.share)}`).join('');
}
const sortedMeals = s => s.meals.slice().sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
const payerOf = s => s.people.find(p => p.id === s.bankerId);
function tallyRows(m, sh, pid){
  const q = (m.qty && m.qty[pid]) || {};
  return `<div class="tally">${(m.items || []).map(it => {
    if (it.shared){
      const among = (it.among || []).filter(i => sh.per[i]), on = among.includes(pid);
      return `<div class="trow"><div><div class="nm">${esc(it.name)}</div><div class="pr">${peso(it.price || 0)}${among.length ? ', split ' + among.length + (among.length === 1 ? ' way' : ' ways') : ', nobody on it yet'}</div></div>
        <button class="btn" id="sh-${esc(it.id)}" data-act="toggleAmong" data-id="${esc(it.id)}" aria-pressed="${on}">${on ? 'Had some' : 'Had none'}</button></div>`;
    }
    const n = q[it.id] || 0;
    return `<div class="trow"><div><div class="nm">${esc(it.name)}</div><div class="pr">${it.price ? peso(it.price) + ' each' : 'No price yet'}</div>${marks(n)}</div>
      <div class="step"><button id="dec-${esc(it.id)}" data-act="dec" data-id="${esc(it.id)}" aria-label="One less ${esc(it.name)}" ${n ? '' : 'disabled'}>−</button><output aria-live="polite">${n}</output><button class="plus" id="inc-${esc(it.id)}" data-act="inc" data-id="${esc(it.id)}" aria-label="One more ${esc(it.name)}">+</button></div></div>`;
  }).join('')}</div>`;
}

/* ---------- views: home ---------- */
function viewHome(){
  const list = loadTrips();
  const trips = list.length ? `<h2>Your trips</h2><div class="sheet"><ul class="ledger">${list.map(t => `<li><a class="row" id="trip-${esc(t.id)}" href="/t/${esc(t.id)}" data-link><span class="who">${esc(t.name || 'Trip')}<span class="note">${t.key ? 'You started this' : "A friend's trip"}</span></span><span></span><span class="amt zero">Open</span></a></li>`).join('')}</ul></div>` : '';
  return `<p class="say">Start a list for your outing.</p>
  <p class="sub">You pay, your friends pay you back. Alip keeps count of who had what.</p>
  <div class="sheet pad">
    <label class="f" for="new-trip-name">Name of the trip<input type="text" id="new-trip-name" data-keep placeholder="Weekend in Siargao"></label>
    <label class="f" for="new-trip-me">Your name<input type="text" id="new-trip-me" data-keep placeholder="You"></label>
    <label class="f" for="new-trip-friends">Your friends, one name per line<textarea id="new-trip-friends" data-keep></textarea></label>
    <div class="btns"><button class="btn main" id="create-trip" data-act="createTrip" ${creating ? 'disabled' : ''}>${creating ? 'Starting the list' : 'Start the list'}</button></div>
  </div>${trips}`;
}

/* ---------- views: owner ---------- */
function viewWho(s){
  const tabs = A.tripTabs(s);
  const others = s.people.filter(p => p.id !== s.bankerId);
  const owing = others.filter(p => tabs[p.id].balance > 0);
  const owed = owing.reduce((a, p) => a + tabs[p.id].balance, 0);
  const billed = others.reduce((a, p) => a + tabs[p.id].total, 0);
  const back = others.reduce((a, p) => a + tabs[p.id].paid, 0);
  let say;
  if (!billed) say = `Nothing is on the list yet.`;
  else if (!owed) say = `Everyone has paid you back.`;
  else say = `${owing.length === 1 ? esc(owing[0].name) + ' owes' : numWord(owing.length) + ' friends owe'} you <mark>${pesoH(owed)}</mark>.`;
  const sub = billed ? `${peso(back)} paid back so far, out of ${peso(billed)}.` : `Add a meal, then tally what each person had.`;
  const sorted = others.slice().sort((a, b) => tabs[b.id].balance - tabs[a.id].balance);
  const rows = sorted.map(p => {
    const t = tabs[p.id], open = ui.open === p.id;
    let chip = `<span class="chip wait">Nothing yet</span>`, cls = 'zero';
    if (t.total > 0 && t.balance <= 0){ chip = `<span class="chip paid">Paid</span>`; }
    else if (t.balance > 0 && t.paid > 0){ chip = `<span class="chip part">Part paid</span>`; cls = 'owes'; }
    else if (t.balance > 0){ chip = `<span class="chip wait">Owes</span>`; cls = 'owes'; }
    return `<li><button class="row" id="row-${esc(p.id)}" data-act="expand" data-pid="${esc(p.id)}" aria-expanded="${open}">
      <span class="who">${esc(p.name)}<span class="note">${t.meals.length ? t.meals.length + (t.meals.length === 1 ? ' meal' : ' meals') : 'No meals yet'}</span></span>${chip}
      <span class="amt ${cls}">${peso(Math.max(0, t.balance))}</span></button>${open ? personDetail(p, t) : ''}</li>`;
  }).join('');
  const me = payerOf(s);
  const mine = me ? `<li><div class="row"><span class="who">${esc(me.name)}<span class="note">Your own share, not owed to anyone</span></span><span></span><span class="amt zero">${peso(tabs[me.id].total)}</span></div></li>` : '';
  return `<p class="say">${say}</p><p class="sub">${sub}</p>
  <div class="sheet"><ul class="ledger">${rows}${mine}</ul></div>
  <div class="btns"><button class="btn" id="copy-all" data-act="copyAll">Copy the summary for the group chat</button></div>${copyBox()}`;
}
function personDetail(p, t){
  const paysH = t.payments.map(pay => `<li><span>${pay.method === 'cash' ? 'Cash' : 'GCash'}${day(pay.at) ? ', ' + esc(day(pay.at)) : ''}</span><span><span class="amt">${peso(pay.amount)}</span> <button class="btn quiet" id="unpay-${esc(pay.id)}" data-act="delPay" data-id="${esc(pay.id)}">Remove</button></span></li>`).join('');
  let pay = '';
  if (t.balance > 0) pay = `<label class="f" for="pay-${esc(p.id)}">Amount received from ${esc(p.name)}<input type="text" inputmode="decimal" id="pay-${esc(p.id)}" data-keep value="${plain(t.balance)}"></label>
    <div class="btns"><button class="btn main" id="gc-${esc(p.id)}" data-act="pay" data-method="gcash" data-pid="${esc(p.id)}">Received by GCash</button><button class="btn" id="cash-${esc(p.id)}" data-act="pay" data-method="cash" data-pid="${esc(p.id)}">Received in cash</button></div>`;
  else if (t.balance < 0) pay = `<p class="sub">${esc(p.name)} paid ${peso(-t.balance)} more than their tab.</p>`;
  return `<div class="detail">
    ${t.meals.length ? `<ul class="lines">${mealLines(t)}</ul>` : `<p class="sub">Nothing tallied for ${esc(p.name)} yet.</p>`}
    ${paysH ? `<div><h3>Paid back</h3><ul class="lines">${paysH}</ul></div>` : ''}
    ${pay}
    <div class="btns"><button class="btn" id="copy-${esc(p.id)}" data-act="copyTab" data-pid="${esc(p.id)}">Copy ${esc(p.name)}'s tab</button></div>
  </div>`;
}
function viewMeals(s){
  const open = ui.mealId && s.meals.find(m => m.id === ui.mealId);
  if (open) return viewMeal(s, open);
  const meals = sortedMeals(s);
  const rows = meals.map(m => {
    const sh = A.mealShares(m, s.people), done = s.people.filter(p => A.entered(m, sh, p.id)).length;
    let chip;
    if (m.mode !== 'even'){
      if (m.paid != null && m.paid !== sh.total) chip = `<span class="chip warn">${peso(Math.abs(m.paid - sh.total))} ${m.paid > sh.total ? 'missing' : 'over'}</span>`;
      else if (done < s.people.length) chip = `<span class="chip wait">${s.people.length - done} to go</span>`;
      else chip = `<span class="chip paid">All in</span>`;
    } else chip = `<span class="chip part">Even split</span>`;
    return `<li><button class="row" id="meal-${esc(m.id)}" data-act="openMeal" data-id="${esc(m.id)}"><span class="who">${esc(m.name || 'Meal')}<span class="note">${esc(day(m.at))}</span></span>${chip}<span class="amt">${peso(sh.total)}</span></button></li>`;
  }).join('');
  return `<p class="say">${meals.length ? 'What you paid for.' : 'No meals yet.'}</p>
  ${meals.length ? `<div class="sheet"><ul class="ledger">${rows}</ul></div>` : `<p class="sub">Add the first meal, list what was on the table, then tally who had what.</p>`}
  <div class="btns"><button class="btn main" id="add-meal" data-act="addMeal">Add a meal</button></div>`;
}
function viewMeal(s, m){
  const people = s.people, sh = A.mealShares(m, people), items = m.items || [];
  const head = `<div class="btns"><button class="btn quiet" id="back-meals" data-act="closeMeal">Back to meals</button></div>
  <div class="sheet pad">
    <div class="grid2"><label class="f" for="meal-name">Meal<input type="text" id="meal-name" data-ch="mealName" value="${esc(m.name)}"></label>
    <label class="f" for="meal-date">Date<input type="date" id="meal-date" data-ch="mealDate" value="${esc(m.at || '')}"></label></div>
    <div class="seg" role="group" aria-label="How to split this meal"><button id="mode-items" data-act="setMode" data-mode="items" aria-pressed="${m.mode !== 'even'}">Each pays their own</button><button id="mode-even" data-act="setMode" data-mode="even" aria-pressed="${m.mode === 'even'}">Split evenly</button></div>
  </div>`;
  const del = ui.confirm === 'meal'
    ? `<div class="btns"><button class="btn danger" id="del-meal-yes" data-act="delMeal">Delete this meal for good</button><button class="btn" id="del-meal-no" data-act="cancelConfirm">Keep it</button></div>`
    : `<div class="btns"><button class="btn quiet danger" id="del-meal" data-act="askConfirm" data-what="meal">Delete this meal</button></div>`;
  if (m.mode === 'even'){
    const among = (m.evenAmong && m.evenAmong.length ? m.evenAmong : people.map(p => p.id));
    return head + `<div class="sheet pad">
      <label class="f" for="even-total">Total you paid<input type="text" inputmode="decimal" id="even-total" data-ch="evenTotal" value="${plain(m.evenTotal || 0)}" placeholder="0"></label>
      <h3>Who is splitting it</h3>
      <div class="people">${people.map(p => `<button class="pchip ${sh.per[p.id].total ? 'done' : ''}" id="ev-${esc(p.id)}" data-act="evenToggle" data-pid="${esc(p.id)}" aria-pressed="${among.includes(p.id)}"><b>${esc(p.name)}</b><span>${among.includes(p.id) ? peso(sh.per[p.id].total) : 'Not in'}</span></button>`).join('')}</div>
    </div>` + del;
  }
  const menu = `<div class="sheet pad"><h2>What was on the table</h2>
    <div class="menu">${items.map(it => `<div class="mrow">
      <input type="text" id="it-${esc(it.id)}-n" aria-label="Item name" data-ch="itemName" data-id="${esc(it.id)}" value="${esc(it.name)}">
      <input type="text" inputmode="decimal" id="it-${esc(it.id)}-p" aria-label="Price of ${esc(it.name)} in pesos" data-ch="itemPrice" data-id="${esc(it.id)}" value="${plain(it.price)}" placeholder="Price">
      <button class="btn" id="it-${esc(it.id)}-s" data-act="toggleShared" data-id="${esc(it.id)}" aria-pressed="${!!it.shared}" title="Shared items are split between the people who had some">Shared</button>
      <button class="x" id="it-${esc(it.id)}-x" data-act="delItem" data-id="${esc(it.id)}" aria-label="Remove ${esc(it.name)}">×</button></div>`).join('')}
      <div class="mrow"><input type="text" id="new-item-name" data-keep data-enter="addItem" aria-label="New item name" placeholder="Add an item">
      <input type="text" inputmode="decimal" id="new-item-price" data-keep data-enter="addItem" aria-label="New item price in pesos" placeholder="Price">
      <button class="btn main span2" id="add-item" data-act="addItem">Add</button></div>
    </div>
    ${items.some(it => !it.price) ? `<p class="sub">Items without a price count as ₱0 until you set one.</p>` : ''}
  </div>`;
  if (!people.find(p => p.id === ui.pid)) ui.pid = people.length ? people[0].id : null;
  const who = people.find(p => p.id === ui.pid);
  const chips = people.map(p => {
    const sp = sh.per[p.id], isIn = A.entered(m, sh, p.id);
    return `<button class="pchip ${isIn ? 'done' : ''}" id="pc-${esc(p.id)}" data-act="pick" data-pid="${esc(p.id)}" aria-pressed="${p.id === ui.pid}"><b>${esc(p.name)}</b><span>${sp.lines.length ? peso(sp.sub) : (isIn ? 'Had nothing' : 'Not yet')}</span></button>`;
  }).join('');
  let tally = '';
  if (who && items.length){
    const idx = people.indexOf(who), nxt = people[(idx + 1) % people.length];
    tally = `<h3>${esc(who.name)} had</h3>${tallyRows(m, sh, who.id)}
    <div class="total"><span>${esc(who.name)}'s part</span><span class="big">${pesoH(sh.per[who.id].total)}</span></div>
    <div class="btns">${people.length > 1 ? `<button class="btn main" id="next-person" data-act="pick" data-pid="${esc(nxt.id)}">Next, ${esc(nxt.name)}</button>` : ''}
    ${sh.per[who.id].lines.length ? '' : `<button class="btn" id="had-none" data-act="none" aria-pressed="${!!(m.none && m.none[who.id])}">${esc(who.name)} had nothing</button>`}</div>`;
  } else if (!items.length) tally = `<p class="sub">Add what was on the table first, then tap a name to count what they had.</p>`;
  const whoH = `<div class="sheet pad"><h2>Who had what</h2><div class="people">${chips}</div>${tally}</div>`;
  let verdict;
  if (m.paid == null) verdict = `<p class="sub">Enter what you paid to check that nothing was missed.</p>`;
  else if (m.paid === sh.total) verdict = `<p class="ok">The tally matches what you paid.</p>`;
  else if (m.paid > sh.total) verdict = `<p class="bad">${peso(m.paid - sh.total)} of what you paid is not on anyone's tab.</p><p class="sub">Someone may have missed an item. If it is a service charge or tax, add it and everyone pays in proportion.</p>
    ${sh.total > 0 ? `<div class="btns"><button class="btn" id="spread-diff" data-act="spreadDiff">Add ${peso(m.paid - sh.total)} as a service charge</button></div>` : ''}`;
  else verdict = `<p class="bad">The tally is ${peso(sh.total - m.paid)} more than you paid.</p><p class="sub">Check the prices and the counts.</p>`;
  const check = `<div class="sheet pad"><h2>Check against the bill</h2>
    <div class="total"><span>Tallied so far</span><span class="big">${pesoH(sh.total)}</span></div>
    ${sh.unassigned ? `<p class="bad">${peso(sh.unassigned)} of shared items has nobody on it yet.</p>` : ''}
    <div class="grid2"><label class="f" for="meal-paid">What you paid<input type="text" inputmode="decimal" id="meal-paid" data-ch="paid" value="${m.paid == null ? '' : String(m.paid / 100)}" placeholder="0"></label>
    <label class="f" for="meal-extra">Service charge or tax<input type="text" inputmode="decimal" id="meal-extra" data-ch="extra" value="${plain(m.extra || 0)}" placeholder="0"></label></div>
    ${verdict}</div>`;
  return head + menu + whoH + check + del;
}
function viewTrip(s){
  const T = cur, g = s.gcash || {};
  const people = s.people.map(p => `<div class="prow"><input type="text" id="pn-${esc(p.id)}" aria-label="Name" data-ch="personName" data-pid="${esc(p.id)}" value="${esc(p.name)}">
    <button class="btn" id="me-${esc(p.id)}" data-act="setBanker" data-pid="${esc(p.id)}" aria-pressed="${s.bankerId === p.id}">${s.bankerId === p.id ? 'Pays the bills' : 'Set as payer'}</button>
    <button class="x" id="px-${esc(p.id)}" data-act="delPerson" data-pid="${esc(p.id)}" aria-label="Remove ${esc(p.name)}" ${s.bankerId === p.id ? 'disabled' : ''}>×</button></div>`).join('');
  const qr = g.qr && QR_OK.test(g.qr)
    ? `<img class="qr" src="${esc(g.qr)}" alt="Your GCash QR code"><div class="btns"><button class="btn quiet danger" id="qr-del" data-act="qrDel">Remove the QR code</button></div>` : '';
  const others = loadTrips().filter(t => t.id !== T.id);
  return `<p class="say">${esc(s.name)}</p>
  <div class="sheet pad"><label class="f" for="trip-name">Name of the trip<input type="text" id="trip-name" data-ch="tripName" value="${esc(s.name)}"></label></div>
  <div class="sheet pad"><h2>Share this trip</h2><p class="sub">Friends open this link, tap their name and tally what they had.</p>
    <div class="btns"><button class="btn main" id="copy-link" data-act="copyLink">Copy the link for your friends</button></div>
    <p class="sub">Open this on your other devices. Anyone with it can change everything.</p>
    <div class="btns"><button class="btn" id="copy-owner" data-act="copyOwnerLink">Copy your owner link</button></div>${copyBox()}</div>
  <div class="sheet pad"><h2>Who is on the trip</h2><div class="menu">${people}
    <div class="prow"><input type="text" id="new-person" data-keep data-enter="addPerson" aria-label="New person's name" placeholder="Add a friend"><button class="btn main span2" id="add-person" data-act="addPerson">Add</button></div></div></div>
  <div class="sheet pad"><h2>Where friends send money</h2><p class="sub">Friends see these on their tab. They also go into the text you copy for the group chat.</p>
    <div class="grid2"><label class="f" for="gc-name">GCash name<input type="text" id="gc-name" data-ch="gcashName" value="${esc(g.name || '')}"></label>
    <label class="f" for="gc-num">GCash number<input type="text" inputmode="tel" id="gc-num" data-ch="gcashNumber" value="${esc(g.number || '')}"></label></div>
    ${qr}
    <label class="f" for="gc-qr">${qr ? 'Replace the GCash QR code' : 'GCash QR code'}<input type="file" class="file" id="gc-qr" accept="image/*" data-ch="qrFile"></label></div>
  <div class="sheet pad"><h2>Other trips</h2>
    ${others.length ? `<div class="btns">${others.map(t => `<a class="btn" id="sw-${esc(t.id)}" href="/t/${esc(t.id)}" data-link>Open ${esc(t.name || 'trip')}</a>`).join('')}</div>` : ''}
    <div class="btns"><a class="btn" id="new-trip" href="/" data-link>Start a new trip</a>
    ${ui.confirm === 'trip' ? `<button class="btn danger" id="del-trip-yes" data-act="delTrip">Delete ${esc(s.name)} and all its meals</button><button class="btn" id="del-trip-no" data-act="cancelConfirm">Keep it</button>` : `<button class="btn quiet danger" id="del-trip" data-act="askConfirm" data-what="trip">Delete this trip</button>`}</div></div>`;
}

/* ---------- views: friend ---------- */
function friendMe(s){ const id = getMe(cur.id); return s.people.find(p => p.id === id) || null; }
function viewPickMe(s){
  const others = s.people.filter(p => p.id !== s.bankerId), payer = payerOf(s);
  return `<p class="say">Who are you?</p>
  <p class="sub">Tap your name to see what you owe ${esc(payer ? payer.name : 'the payer')} and to fill in what you had.</p>
  ${others.length ? `<div class="people">${others.map(p => `<button class="pchip" id="iam-${esc(p.id)}" data-act="pickMe" data-pid="${esc(p.id)}"><b>${esc(p.name)}</b></button>`).join('')}</div>`
    : `<p class="sub">Nobody else is on this trip yet.</p>`}`;
}
function viewMine(s, me){
  const t = A.tripTabs(s)[me.id], payer = payerOf(s), pn = esc(payer ? payer.name : 'the payer'), g = s.gcash || {};
  let say;
  if (t.balance > 0) say = `You owe ${pn} <mark>${pesoH(t.balance)}</mark>.`;
  else if (t.total > 0) say = `You have paid ${pn} back.`;
  else say = `Nothing on your tab yet.`;
  const sub = t.total ? `${peso(t.paid)} paid back so far, out of ${peso(t.total)}.` : `Open a meal and tally what you had.`;
  const paysH = t.payments.map(pay => `<li><span>${pay.method === 'cash' ? 'Cash' : 'GCash'}${day(pay.at) ? ', ' + esc(day(pay.at)) : ''}</span><span class="amt">${peso(pay.amount)}</span></li>`).join('');
  const qr = g.qr && QR_OK.test(g.qr) ? `<img class="qr" src="${esc(g.qr)}" alt="GCash QR code for ${pn}">` : '';
  const send = (g.name || g.number || qr) ? `<div class="sheet pad"><h2>Send money to ${pn}</h2>
    <ul class="lines">${g.name ? `<li><span>GCash name</span><span>${esc(g.name)}</span></li>` : ''}${g.number ? `<li><span>GCash number</span><span class="amt">${esc(g.number)}</span></li>` : ''}</ul>
    ${qr}${g.number ? `<div class="btns"><button class="btn main" id="copy-number" data-act="copyNumber">Copy number</button></div>` : ''}${copyBox()}</div>` : '';
  return `<p class="say">${say}</p><p class="sub">${sub}</p>
  <div class="btns"><button class="btn quiet" id="not-me" data-act="notMe">Not ${esc(me.name)}? Pick your name</button></div>
  <div class="sheet pad"><h2>Your tab</h2>
    ${t.meals.length ? `<ul class="lines">${mealLines(t)}</ul><div class="total"><span>Total</span><span class="big">${pesoH(t.total)}</span></div>` : `<p class="sub">Nothing tallied for you yet.</p>`}
    ${paysH ? `<div><h3>Paid back</h3><ul class="lines">${paysH}</ul></div>` : ''}
    ${t.balance < 0 ? `<p class="sub">You paid ${peso(-t.balance)} more than your tab.</p>` : ''}
  </div>${send}`;
}
function viewFriendMeals(s, me){
  const open = ui.mealId && s.meals.find(m => m.id === ui.mealId);
  if (open) return viewFriendMeal(s, open, me);
  const meals = sortedMeals(s), payer = payerOf(s), pn = esc(payer ? payer.name : 'The payer');
  const rows = meals.map(m => {
    const sh = A.mealShares(m, s.people);
    const chip = m.mode === 'even' ? `<span class="chip part">Even split</span>` : A.entered(m, sh, me.id) ? `<span class="chip paid">Filled in</span>` : `<span class="chip wait">Not yet</span>`;
    return `<li><button class="row" id="meal-${esc(m.id)}" data-act="openMeal" data-id="${esc(m.id)}"><span class="who">${esc(m.name || 'Meal')}<span class="note">${esc(day(m.at))}</span></span>${chip}<span class="amt">${peso(sh.per[me.id].total)}</span></button></li>`;
  }).join('');
  return meals.length
    ? `<p class="say">What ${pn} paid for.</p><p class="sub">Tap a meal to tally what you had.</p><div class="sheet"><ul class="ledger">${rows}</ul></div>`
    : `<p class="say">No meals yet.</p><p class="sub">${pn} has not added a meal yet.</p>`;
}
function viewFriendMeal(s, m, me){
  const sh = A.mealShares(m, s.people), mine = sh.per[me.id], payer = payerOf(s), pn = esc(payer ? payer.name : 'The payer');
  const head = `<div class="btns"><button class="btn quiet" id="back-meals" data-act="closeMeal">Back to meals</button></div>
  <p class="say">${esc(m.name || 'Meal')}</p>${day(m.at) ? `<p class="sub">${esc(day(m.at))}</p>` : ''}`;
  if (m.mode === 'even'){
    const among = (m.evenAmong && m.evenAmong.length ? m.evenAmong : s.people.map(p => p.id)).filter(i => sh.per[i]);
    return head + `<div class="sheet pad"><h2>This meal is split evenly</h2>
      ${among.includes(me.id) ? `<div class="total"><span>Your share</span><span class="big">${pesoH(mine.total)}</span></div><p class="sub">${peso(m.evenTotal || 0)} split ${among.length} ${among.length === 1 ? 'way' : 'ways'}.</p>` : `<p class="sub">You are not part of this split.</p>`}
    </div>`;
  }
  if (!(m.items || []).length) return head + `<div class="sheet pad"><p class="sub">${pn} has not listed what was on the table yet.</p></div>`;
  return head + `<div class="sheet pad"><h2>What you had</h2>${tallyRows(m, sh, me.id)}
    <div class="total"><span>Your part</span><span class="big">${pesoH(mine.total)}</span></div>
    ${mine.extra ? `<p class="sub">Includes ${peso(mine.extra)} as your share of the service charge.</p>` : ''}
    ${mine.lines.length ? '' : `<div class="btns"><button class="btn" id="had-none" data-act="none" aria-pressed="${!!(m.none && m.none[me.id])}">I had nothing</button></div>`}
  </div>`;
}

/* ---------- render ---------- */
function viewTripPage(){
  const T = cur, home = `<div class="btns"><a class="btn main" id="go-home" href="/" data-link>Go to the start page</a></div>`;
  if (!T || T.status === 'loading') return `<p class="say">Opening your list.</p>`;
  if (T.status === 'missing') return `<p class="say">This trip was not found.</p><p class="sub">The link may be wrong, or the trip was deleted.</p>${home}`;
  if (T.status === 'gone') return `<p class="say">This trip was deleted.</p><p class="sub">The person who pays the bills deleted it.</p>${home}`;
  if (T.status === 'error') return `<p class="say">This trip could not be opened.</p><p class="sub">Check your connection, then try again.</p>
    <div class="btns"><button class="btn main" id="retry-load" data-act="retryLoad">Try again</button><a class="btn" href="/" data-link>Go to the start page</a></div>`;
  const s = viewState(T);
  let h = banners(T);
  if (T.owner){
    if (!views(T).includes(ui.view)) ui.view = 'who';
    h += `<nav class="nav" aria-label="Sections">${[['who', 'Who owes'], ['meals', 'Meals'], ['trip', 'Trip']].map(([v, l]) => `<button id="nav-${v}" data-act="nav" data-view="${v}" ${ui.view === v ? 'aria-current="page"' : ''}>${l}</button>`).join('')}</nav>`;
    return h + (ui.view === 'meals' ? viewMeals(s) : ui.view === 'trip' ? viewTrip(s) : viewWho(s));
  }
  const me = friendMe(s);
  if (!me) return h + viewPickMe(s);
  if (!views(T).includes(ui.view)) ui.view = 'mine';
  h += `<nav class="nav two" aria-label="Sections">${[['mine', 'My tab'], ['meals', 'Meals']].map(([v, l]) => `<button id="nav-${v}" data-act="nav" data-view="${v}" ${ui.view === v ? 'aria-current="page"' : ''}>${l}</button>`).join('')}</nav>`;
  return h + (ui.view === 'meals' ? viewFriendMeals(s, me) : viewMine(s, me));
}
let needsRender = false, forceRender = false, pointerDown = false;
function typing(){ const a = document.activeElement; return !!(a && app.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'file'))); }
function scheduleRender(){ if (pointerDown || typing()) needsRender = true; else render(); }
function render(){
  needsRender = false; forceRender = false;
  const a = document.activeElement, fid = a && app.contains(a) ? a.id : '';
  let sel = null; try { if (fid && a.selectionStart != null) sel = [a.selectionStart, a.selectionEnd]; } catch (e) {}
  const keep = {}; app.querySelectorAll('[data-keep]').forEach(el => { if (el.id) keep[el.id] = el.value; });
  const y = window.scrollY;
  const T = page === 'trip' ? cur : null, ok = T && T.status === 'ok', s = ok ? viewState(T) : null;
  const right = !ok ? '' : T.owner ? `<button class="trip-btn" id="trip-btn" data-act="nav" data-view="trip">${esc(s.name)}</button>` : `<span class="trip-name">${esc(s.name)}</span>`;
  let h = `<header class="top"><a class="brand" href="/" data-link>Alip</a>${right}</header>`;
  h += page === 'trip' ? viewTripPage() : viewHome();
  if (toastMsg) h += `<div class="toast" role="status">${esc(toastMsg)}</div>`;
  app.innerHTML = h;
  for (const id in keep){ const el = document.getElementById(id); if (el && el.hasAttribute('data-keep') && !id.startsWith('pay-')) el.value = keep[id]; }
  if (fid){ const el = document.getElementById(fid); if (el){ el.focus({ preventScroll: true }); if (sel) try { el.setSelectionRange(sel[0], sel[1]); } catch (e) {} } }
  if (window.scrollY !== y) window.scrollTo(0, y);
}
function toast(msg){ toastMsg = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastMsg = ''; scheduleRender(); }, 2600); }
function val(id){ const el = document.getElementById(id); return el ? el.value.trim() : ''; }
function clear(id){ const el = document.getElementById(id); if (el) el.value = ''; }

/* ---------- copy text ---------- */
function payTo(s){ const g = s.gcash || {}; return g.number ? `\nSend by GCash to ${g.name ? g.name + ', ' : ''}${g.number}` : ''; }
function tabText(s, p, t){
  let out = `${s.name}\n${p.name}'s tab\n`;
  t.meals.forEach(x => {
    out += `\n${x.meal.name}${day(x.meal.at) ? ' (' + day(x.meal.at) + ')' : ''}: ${peso(x.share.total)}\n`;
    x.share.lines.forEach(l => { out += `  ${l.qty ? l.qty + ' x ' : ''}${l.name}${l.share > 1 ? ' (split ' + l.share + ' ways)' : ''}: ${peso(l.amount)}\n`; });
    if (x.share.extra) out += `  Share of service charge: ${peso(x.share.extra)}\n`;
  });
  out += `\nTotal: ${peso(t.total)}`;
  if (t.paid) out += `\nPaid back: ${peso(t.paid)}`;
  out += `\nStill to pay: ${peso(Math.max(0, t.balance))}` + (t.balance > 0 ? payTo(s) : '');
  return out;
}
function allText(s, tabs){
  const others = s.people.filter(p => p.id !== s.bankerId);
  let out = `${s.name}\nWho still owes\n`;
  others.forEach(p => { const t = tabs[p.id]; if (t.total > 0 || t.paid > 0) out += `\n${p.name}: ${t.balance > 0 ? peso(t.balance) : 'paid'}`; });
  return out + '\n' + payTo(s);
}
async function copy(text, done){
  copyText = '';
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch (e) { copyText = text; }
  render();
}

/* ---------- GCash QR picture ---------- */
function readImage(file){
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = reject;
    fr.onload = () => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = fr.result; };
    fr.readAsDataURL(file);
  });
}
async function qrFromFile(file){
  const img = await readImage(file);
  for (const [size, q] of [[640, 0.8], [480, 0.7], [360, 0.6]]){
    const k = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
    const url = c.toDataURL('image/jpeg', q);
    if (url.length <= A.LIMITS.qr && QR_OK.test(url)) return url;
  }
  return '';
}

/* ---------- actions ---------- */
const S = () => viewState(cur);
const meal = () => cur && ui.mealId ? S().meals.find(m => m.id === ui.mealId) : null;
const actor = () => cur.owner ? ui.pid : getMe(cur.id);
const acts = {
  nav(d){ ui.view = d.view; ui.confirm = null; ui.mealId = null; copyText = ''; try { history.replaceState(null, '', '#' + d.view); } catch (e) { location.hash = d.view; } window.scrollTo(0, 0); },
  async createTrip(){
    if (creating) return 'async';
    const name = val('new-trip-name') || 'Our outing', me = val('new-trip-me') || 'Me';
    const friends = (document.getElementById('new-trip-friends').value || '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
    creating = true; render();
    let res = null, d = {};
    try { res = await fetch('/api/trips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, me, friends }) }); d = await res.json().catch(() => ({})) || {}; } catch (e) { res = null; }
    creating = false;
    if (!res){ toast(NET_ERR); render(); return 'async'; }
    if (!res.ok || !d.id || !d.state){ toast(d.error || 'The list could not be started. Try again.'); render(); return 'async'; }
    ['new-trip-name', 'new-trip-me', 'new-trip-friends'].forEach(clear);
    rememberTrip(d.id, { name: d.state.name, key: d.key });
    history.pushState(null, '', '/t/' + d.id + '#meals');
    closeTrip(); ui = freshUi(); ui.view = 'meals'; page = 'trip';
    const T = cur = session(d.id);
    T.key = d.key; T.owner = true; T.status = 'ok'; setServer(T, d.version, d.state); listen(T);
    render(); window.scrollTo(0, 0);
    return 'async';
  },
  retryLoad(){ if (cur) load(cur); },
  askConfirm(d){ ui.confirm = d.what; },
  cancelConfirm(){ ui.confirm = null; },
  async delTrip(){
    const T = cur; if (!T || !T.owner) return 'async';
    const name = S().name;
    let res = null; try { res = await fetch(api(T), { method: 'DELETE', headers: hdr(T) }); } catch (e) { res = null; }
    if (!res){ toast(NET_ERR); render(); return 'async'; }
    if (res.status === 204 || res.status === 404){
      T.dead = true; T.queue = []; clearTimeout(T.retryTimer); forgetTrip(T.id); setMe(T.id, '');
      go('/'); toast(`Deleted ${name}.`); render(); return 'async';
    }
    const d = await res.json().catch(() => ({})) || {};
    toast(d.error || 'The trip could not be deleted.'); render(); return 'async';
  },
  addPerson(){ const n = val('new-person'); if (!n) return; if (dispatch({ type: 'personAdd', id: uid(), name: n })) clear('new-person'); },
  delPerson(d){ dispatch({ type: 'personDel', pid: d.pid }); },
  setBanker(d){ dispatch({ type: 'banker', pid: d.pid }); },
  addMeal(){
    const hr = new Date().getHours(), id = uid();
    const name = hr < 10 ? 'Breakfast' : hr < 15 ? 'Lunch' : hr < 18 ? 'Snacks' : 'Dinner';
    if (dispatch({ type: 'mealAdd', id, name, at: today() })){ ui.mealId = id; ui.pid = null; window.scrollTo(0, 0); }
  },
  openMeal(d){ ui.mealId = d.id; ui.pid = null; ui.confirm = null; window.scrollTo(0, 0); },
  closeMeal(){ ui.mealId = null; ui.confirm = null; },
  delMeal(){ if (dispatch({ type: 'mealDel', meal: ui.mealId })){ ui.mealId = null; ui.confirm = null; } },
  setMode(d){ dispatch({ type: 'mealSet', meal: ui.mealId, mode: d.mode }); },
  addItem(){
    const n = val('new-item-name'); if (!n){ const el = document.getElementById('new-item-name'); if (el) el.focus(); return; }
    const price = parseMoney(val('new-item-price'));
    if (!dispatch({ type: 'itemAdd', meal: ui.mealId, id: uid(), name: n, price })) return;
    clear('new-item-name'); clear('new-item-price');
    const el = document.getElementById('new-item-name'); if (el) el.focus();
  },
  delItem(d){ dispatch({ type: 'itemDel', meal: ui.mealId, item: d.id }); },
  toggleShared(d){ const m = meal(), it = m && m.items.find(i => i.id === d.id); if (it) dispatch({ type: 'itemSet', meal: m.id, item: it.id, shared: !it.shared }); },
  toggleAmong(d){
    const m = meal(), pid = actor(), it = m && m.items.find(i => i.id === d.id); if (!it || !pid) return;
    dispatch({ type: 'among', meal: m.id, item: it.id, pid, on: !(it.among || []).includes(pid) });
  },
  pick(d){ ui.pid = d.pid; },
  inc(d){ const m = meal(), pid = actor(); if (!m || !pid) return; const n = ((m.qty[pid] || {})[d.id] || 0) + 1; dispatch({ type: 'qty', meal: m.id, pid, item: d.id, n }); },
  dec(d){ const m = meal(), pid = actor(); if (!m || !pid) return; const n = (m.qty[pid] || {})[d.id] || 0; if (n) dispatch({ type: 'qty', meal: m.id, pid, item: d.id, n: n - 1 }); },
  none(){ const m = meal(), pid = actor(); if (!m || !pid) return; dispatch({ type: 'none', meal: m.id, pid, on: !(m.none && m.none[pid]) }); },
  evenToggle(d){
    const m = meal(); if (!m) return;
    let a = m.evenAmong && m.evenAmong.length ? m.evenAmong : S().people.map(p => p.id);
    a = a.includes(d.pid) ? a.filter(i => i !== d.pid) : a.concat(d.pid);
    if (a.length) dispatch({ type: 'mealSet', meal: m.id, evenAmong: a });
  },
  spreadDiff(){
    const m = meal(); if (!m) return;
    const sh = A.mealShares(m, S().people);
    if (m.paid != null && m.paid > sh.total) dispatch({ type: 'mealSet', meal: m.id, extra: (m.extra || 0) + (m.paid - sh.total) });
  },
  expand(d){ ui.open = ui.open === d.pid ? null : d.pid; copyText = ''; },
  pay(d){
    const s = S(), amount = parseMoney(val('pay-' + d.pid)); if (amount <= 0){ toast('Enter the amount you received.'); return; }
    const p = s.people.find(x => x.id === d.pid);
    if (dispatch({ type: 'payAdd', id: uid(), pid: d.pid, amount, method: d.method, at: new Date().toISOString() })){ clear('pay-' + d.pid); toast(`Recorded ${peso(amount)} from ${p ? p.name : 'them'}.`); }
  },
  delPay(d){ dispatch({ type: 'payDel', id: d.id }); },
  qrDel(){ dispatch({ type: 'gcash', qr: '' }); },
  copyTab(d){ const s = S(), p = s.people.find(x => x.id === d.pid); if (!p) return; copy(tabText(s, p, A.tripTabs(s)[p.id]), `Copied ${p.name}'s tab.`); return 'async'; },
  copyAll(){ const s = S(); copy(allText(s, A.tripTabs(s)), 'Copied the summary.'); return 'async'; },
  copyLink(){ copy(location.origin + '/t/' + cur.id, 'Copied the link for your friends.'); return 'async'; },
  copyOwnerLink(){ if (!cur.key) return; copy(location.origin + '/t/' + cur.id + '#k=' + cur.key, 'Copied your owner link.'); return 'async'; },
  copyNumber(){ const g = S().gcash || {}; if (g.number) copy(g.number, 'Copied the number.'); return 'async'; },
  pickMe(d){ setMe(cur.id, d.pid); ui.view = 'mine'; ui.mealId = null; window.scrollTo(0, 0); },
  notMe(){ setMe(cur.id, ''); ui.mealId = null; copyText = ''; },
};
const changes = {
  mealName(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, name: v.trim() || 'Meal' }); },
  mealDate(d, v){ if (/^\d{4}-\d{2}-\d{2}$/.test(v)) dispatch({ type: 'mealSet', meal: ui.mealId, at: v }); },
  itemName(d, v){ if (v.trim()) dispatch({ type: 'itemSet', meal: ui.mealId, item: d.id, name: v.trim() }); },
  itemPrice(d, v){ dispatch({ type: 'itemSet', meal: ui.mealId, item: d.id, price: parseMoney(v) }); },
  paid(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, paid: v.trim() === '' ? null : parseMoney(v) }); },
  extra(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, extra: parseMoney(v) }); },
  evenTotal(d, v){ dispatch({ type: 'mealSet', meal: ui.mealId, evenTotal: parseMoney(v) }); },
  tripName(d, v){ if (v.trim()) dispatch({ type: 'trip', name: v.trim() }); },
  personName(d, v){ if (v.trim()) dispatch({ type: 'personName', pid: d.pid, name: v.trim() }); },
  gcashName(d, v){ dispatch({ type: 'gcash', name: v.trim() }); },
  gcashNumber(d, v){ dispatch({ type: 'gcash', number: v.trim() }); },
  async qrFile(d, v, el){
    const f = el.files && el.files[0]; if (!f) return;
    if (!/^image\//.test(f.type)){ toast('That file is not a picture.'); scheduleRender(); return; }
    let url = '';
    try { url = await qrFromFile(f); } catch (e) { toast('That picture could not be opened.'); scheduleRender(); return; }
    if (!url) toast('That picture is too large. Try a smaller one.');
    else if (dispatch({ type: 'gcash', qr: url })) toast('Saved your GCash QR code.');
    scheduleRender();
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
  if (e.key !== 'Enter') return;
  const el = e.target.closest('[data-enter]'); if (!el) return;
  e.preventDefault(); acts[el.dataset.enter](el.dataset, el); render();
});
app.addEventListener('focusout', () => setTimeout(() => { if (needsRender && !pointerDown && !typing()) render(); }, 0));
addEventListener('pointerdown', () => { pointerDown = true; }, true);
const up = () => setTimeout(() => { pointerDown = false; if (forceRender || (needsRender && !typing())) render(); }, 0);
addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);

route();
})();

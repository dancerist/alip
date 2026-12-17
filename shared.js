/* Alip shared logic: the money maths and the one reducer that both the server and the browser run.
   Loaded by Node (module.exports) and by the browser (window.Alip). Amounts are integer centavos. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Alip = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LIMITS = { people: 40, meals: 200, items: 60, payments: 1000, text: 80, qty: 99, money: 100000000, qr: 280000 };
  const ID = /^[a-z0-9]{6,16}$/;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const FRIEND_OPS = ['qty', 'none', 'among', 'claim', 'claimCancel'];
  const KINDS = ['dine', 'fare', 'tickets', 'stay', 'groceries', 'other'];
  const MODES = ['items', 'even', 'head', 'custom'];
  /* How a new expense of each kind splits unless the owner changes it. */
  const DEFAULT_MODE = { dine: 'items', fare: 'even', tickets: 'head', stay: 'even', groceries: 'even', other: 'even' };

  /* ---------- money ---------- */
  function splitEven(total, ids) {
    const n = ids.length, out = {};
    if (!n) return out;
    const base = Math.floor(total / n);
    let rem = total - base * n;
    ids.forEach(id => { out[id] = base + (rem > 0 ? 1 : 0); rem--; });
    return out;
  }
  function spread(extra, subs) {
    const ids = Object.keys(subs).filter(i => subs[i] > 0);
    const sum = ids.reduce((a, i) => a + subs[i], 0), out = {};
    if (!sum || !extra) return out;
    let used = 0;
    const fr = ids.map(i => { const x = extra * subs[i] / sum, f = Math.floor(x); out[i] = f; used += f; return [i, x - f]; })
      .sort((a, b) => b[1] - a[1]);
    let rem = extra - used;
    for (const [i] of fr) { if (rem <= 0) break; out[i]++; rem--; }
    return out;
  }
  /* What each person owes for one meal. Returns { per: {pid: {lines, sub, extra, total}}, total, unassigned }. */
  function mealShares(meal, people) {
    const ids = people.map(p => p.id), per = {};
    ids.forEach(i => per[i] = { lines: [], sub: 0, extra: 0, total: 0 });
    let unassigned = 0;
    if (meal.mode === 'even') {
      const among = (meal.evenAmong && meal.evenAmong.length ? meal.evenAmong : ids).filter(i => per[i]);
      const s = splitEven(meal.evenTotal || 0, among);
      among.forEach(i => { per[i].sub = s[i]; if (s[i]) per[i].lines.push({ name: 'Even split', share: among.length, amount: s[i] }); });
    } else if (meal.mode === 'head') {
      /* One price a head: everyone ticked pays headPrice. Nobody ticked means everyone went. */
      const among = (meal.evenAmong && meal.evenAmong.length ? meal.evenAmong : ids).filter(i => per[i]);
      const price = meal.headPrice || 0;
      among.forEach(i => { per[i].sub = price; if (price) per[i].lines.push({ name: 'One head', amount: price }); });
    } else if (meal.mode === 'custom') {
      /* Amounts set by hand, one per person. */
      ids.forEach(i => { const a = (meal.custom && meal.custom[i]) || 0; per[i].sub = a; if (a) per[i].lines.push({ name: 'Set amount', amount: a }); });
    } else {
      for (const it of meal.items || []) {
        const price = it.price || 0;
        if (it.shared) {
          const among = (it.among || []).filter(i => per[i]);
          if (!among.length) { unassigned += price; continue; }
          const s = splitEven(price, among);
          among.forEach(i => { per[i].sub += s[i]; per[i].lines.push({ name: it.name, share: among.length, amount: s[i] }); });
        } else {
          ids.forEach(i => {
            const q = (meal.qty && meal.qty[i] && meal.qty[i][it.id]) || 0;
            if (q > 0) { per[i].sub += q * price; per[i].lines.push({ name: it.name, qty: q, amount: q * price }); }
          });
        }
      }
      const ex = spread(Math.max(0, meal.extra || 0), Object.fromEntries(ids.map(i => [i, per[i].sub])));
      ids.forEach(i => per[i].extra = ex[i] || 0);
    }
    let total = 0;
    ids.forEach(i => { per[i].total = per[i].sub + per[i].extra; total += per[i].total; });
    return { per, total, unassigned };
  }
  /* True once a person has filled in a meal: they have at least one line, or said they had nothing. */
  function entered(meal, shares, pid) {
    if (meal.mode !== 'items') return true;
    return shares.per[pid].lines.length > 0 || !!(meal.none && meal.none[pid]);
  }
  /* Running tab per person across the trip: { pid: { meals:[{meal, share}], total, paid, balance, payments } }. */
  function tripTabs(state) {
    const tabs = {};
    state.people.forEach(p => tabs[p.id] = { meals: [], total: 0, paid: 0, balance: 0, payments: [], claim: null });
    (state.claims || []).forEach(c => { if (tabs[c.pid]) tabs[c.pid].claim = c; });
    state.meals.forEach(m => {
      const sh = mealShares(m, state.people);
      state.people.forEach(p => { const s = sh.per[p.id]; if (s.total > 0) { tabs[p.id].meals.push({ meal: m, share: s }); tabs[p.id].total += s.total; } });
    });
    state.payments.forEach(pay => { const t = tabs[pay.personId]; if (t) { t.paid += pay.amount || 0; t.payments.push(pay); } });
    state.people.forEach(p => { const t = tabs[p.id]; t.balance = t.total - t.paid; settle(t); });
    return tabs;
  }

  /* Work out how much of each expense on one person's tab is paid. A payment marked for an expense (pay.meal)
     pays that expense first. Whatever is left over, plus every payment not marked for an expense, pays the
     oldest unpaid expenses first. Sets paid, left and settled on each entry of tab.meals, and tab.credit
     (money paid beyond everything they owe). */
  function settle(tab) {
    const byId = {};
    tab.meals.forEach(x => { x.paid = 0; x.left = x.share.total; byId[x.meal.id] = x; });
    let pool = 0;
    tab.payments.forEach(pay => {
      let a = pay.amount || 0;
      const x = pay.meal ? byId[pay.meal] : null;
      if (x) { const use = Math.min(a, x.left); x.paid += use; x.left -= use; a -= use; }
      pool += a;
    });
    tab.meals.map((x, i) => [x, i]).sort((a, b) => String(a[0].meal.at || '').localeCompare(String(b[0].meal.at || '')) || a[1] - b[1])
      .forEach(([x]) => { const use = Math.min(pool, x.left); x.paid += use; x.left -= use; pool -= use; });
    tab.meals.forEach(x => { x.settled = x.left === 0; });
    tab.credit = pool;
  }

  /* ---------- state ---------- */
  const text = v => typeof v === 'string' && v.trim().length > 0 && v.length <= LIMITS.text;
  const softText = v => typeof v === 'string' && v.length <= LIMITS.text;
  const money = v => Number.isInteger(v) && v >= 0 && v <= LIMITS.money;
  const isId = v => typeof v === 'string' && ID.test(v);

  /* Fill in fields that trips saved by older versions do not have. Safe to call on every read. */
  function normalize(state) {
    if (!Array.isArray(state.claims)) state.claims = [];
    if (!state.gcash) state.gcash = { name: '', number: '', qr: '' };
    (state.meals || []).forEach(m => {
      if (!KINDS.includes(m.kind)) m.kind = 'dine';
      if (!MODES.includes(m.mode)) m.mode = 'items';
      if (!Array.isArray(m.items)) m.items = [];
      if (!m.qty) m.qty = {};
      if (!m.none) m.none = {};
      if (!Array.isArray(m.evenAmong)) m.evenAmong = [];
      if (!Number.isInteger(m.headPrice)) m.headPrice = 0;
      if (!m.custom) m.custom = {};
    });
    return state;
  }

  function newTrip(input) {
    const people = [{ id: input.meId, name: input.me }].concat((input.friends || []).map(f => ({ id: f.id, name: f.name })));
    if (!text(input.name)) return { error: 'Give the trip a name.' };
    if (people.length > LIMITS.people) return { error: 'That is too many people for one trip.' };
    const seen = new Set();
    for (const p of people) {
      if (!isId(p.id) || seen.has(p.id) || !text(p.name)) return { error: 'Every person needs a name.' };
      seen.add(p.id); p.name = p.name.trim();
    }
    return { state: { name: input.name.trim(), createdAt: input.createdAt || '', bankerId: input.meId, gcash: { name: '', number: '', qr: '' }, people, meals: [], payments: [], claims: [] } };
  }

  /* Apply one op to state in place. Returns null on success, or { code: 'forbidden' | 'invalid', message }.
     Callers must apply to a clone if they need to roll back. Ops:
       friend or owner:  qty {meal,pid,item,n}  none {meal,pid,on}  among {meal,item,pid,on}
       owner only:       trip {name}  gcash {name?,number?,qr?}  banker {pid}
                         personAdd {id,name}  personName {pid,name}  personDel {pid}
                         mealAdd {id,name,at}  mealSet {meal,name?,at?,mode?,extra?,paid?,evenTotal?,evenAmong?}  mealDel {meal}
                         itemAdd {meal,id,name,price}  itemSet {meal,item,name?,price?,shared?}  itemDel {meal,item}
                         payAdd {id,pid,amount,method,at,note?,meal?}  payDel {id}
                         claimConfirm {id}  claimDismiss {id}
       A meal is any expense: mealAdd also takes kind? and mode?; mealSet also takes kind?, headPrice?, custom? {pid: amount}.
       A claim is a friend saying "I have sent it": claim {id,pid,amount,method,at} (one open claim per person, a new one
       replaces the old; optional parts [{meal, amount}] says which expenses it pays and must add up to amount)  claimCancel {id}. Confirming turns it into a payment with the same id. */
  function applyOp(state, op, isOwner) {
    const bad = m => ({ code: 'invalid', message: m || 'That change could not be read.' });
    if (!op || typeof op !== 'object' || typeof op.type !== 'string') return bad();
    if (!isOwner && !FRIEND_OPS.includes(op.type)) return { code: 'forbidden', message: 'Only the person who pays the bills can change that.' };
    const person = id => state.people.find(p => p.id === id);
    const meal = id => state.meals.find(m => m.id === id);
    const has = k => Object.prototype.hasOwnProperty.call(op, k);
    normalize(state);
    let m, it, c;
    switch (op.type) {
      case 'qty':
        m = meal(op.meal); if (!m || !person(op.pid)) return bad('That meal or person is no longer on the list.');
        it = m.items.find(i => i.id === op.item); if (!it || it.shared) return bad('That item is no longer on the menu.');
        if (!Number.isInteger(op.n) || op.n < 0 || op.n > LIMITS.qty) return bad();
        m.qty[op.pid] = m.qty[op.pid] || {};
        if (op.n) { m.qty[op.pid][it.id] = op.n; delete m.none[op.pid]; } else delete m.qty[op.pid][it.id];
        if (!Object.keys(m.qty[op.pid]).length) delete m.qty[op.pid];
        return null;
      case 'none':
        m = meal(op.meal); if (!m || !person(op.pid)) return bad('That meal or person is no longer on the list.');
        if (op.on) m.none[op.pid] = true; else delete m.none[op.pid];
        return null;
      case 'among':
        m = meal(op.meal); if (!m || !person(op.pid)) return bad('That meal or person is no longer on the list.');
        it = m.items.find(i => i.id === op.item); if (!it || !it.shared) return bad('That item is no longer on the menu.');
        it.among = (it.among || []).filter(i => i !== op.pid);
        if (op.on) { it.among.push(op.pid); delete m.none[op.pid]; }
        return null;
      case 'trip':
        if (!text(op.name)) return bad('Give the trip a name.');
        state.name = op.name.trim(); return null;
      case 'gcash':
        if (has('name')) { if (!softText(op.name)) return bad(); state.gcash.name = op.name.trim(); }
        if (has('number')) { if (!softText(op.number)) return bad(); state.gcash.number = op.number.trim(); }
        if (has('qr')) {
          if (typeof op.qr !== 'string' || op.qr.length > LIMITS.qr || (op.qr && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(op.qr))) return bad('That picture is too large or not an image.');
          state.gcash.qr = op.qr;
        }
        return null;
      case 'banker':
        if (!person(op.pid)) return bad(); state.bankerId = op.pid; return null;
      case 'personAdd':
        if (!isId(op.id) || person(op.id) || !text(op.name)) return bad('Give the person a name.');
        if (state.people.length >= LIMITS.people) return bad('That is too many people for one trip.');
        state.people.push({ id: op.id, name: op.name.trim() }); return null;
      case 'personName':
        if (!person(op.pid) || !text(op.name)) return bad('Give the person a name.');
        person(op.pid).name = op.name.trim(); return null;
      case 'personDel':
        if (!person(op.pid)) return null;
        if (op.pid === state.bankerId) return bad('The person who pays the bills cannot be removed.');
        state.people = state.people.filter(p => p.id !== op.pid);
        state.meals.forEach(x => {
          delete x.qty[op.pid]; delete x.none[op.pid];
          x.evenAmong = (x.evenAmong || []).filter(i => i !== op.pid);
          delete x.custom[op.pid];
          x.items.forEach(i => { i.among = (i.among || []).filter(a => a !== op.pid); });
        });
        state.payments = state.payments.filter(p => p.personId !== op.pid);
        state.claims = state.claims.filter(x => x.pid !== op.pid);
        return null;
      case 'mealAdd':
        if (!isId(op.id) || meal(op.id) || !text(op.name) || !DATE.test(op.at || '')) return bad();
        if (has('kind') && !KINDS.includes(op.kind)) return bad();
        if (has('mode') && !MODES.includes(op.mode)) return bad();
        if (state.meals.length >= LIMITS.meals) return bad('This trip has too many expenses.');
        c = has('kind') ? op.kind : 'dine';
        state.meals.push({ id: op.id, kind: c, name: op.name.trim(), at: op.at, mode: has('mode') ? op.mode : DEFAULT_MODE[c], items: [], qty: {}, none: {}, extra: 0, paid: null, evenTotal: 0, evenAmong: [], headPrice: 0, custom: {} });
        return null;
      case 'mealSet':
        m = meal(op.meal); if (!m) return bad('That expense is no longer on the list.');
        if (has('name')) { if (!text(op.name)) return bad('Give the expense a name.'); }
        if (has('at') && !DATE.test(op.at || '')) return bad();
        if (has('mode') && !MODES.includes(op.mode)) return bad();
        if (has('kind') && !KINDS.includes(op.kind)) return bad();
        if (has('headPrice') && !money(op.headPrice)) return bad();
        if (has('custom') && !(op.custom && typeof op.custom === 'object' && !Array.isArray(op.custom) && Object.keys(op.custom).every(k => person(k) && money(op.custom[k])))) return bad();
        if (has('extra') && !money(op.extra)) return bad();
        if (has('paid') && op.paid !== null && !money(op.paid)) return bad();
        if (has('evenTotal') && !money(op.evenTotal)) return bad();
        if (has('evenAmong') && !(Array.isArray(op.evenAmong) && op.evenAmong.every(person))) return bad();
        if (has('name')) m.name = op.name.trim();
        ['at', 'mode', 'kind', 'extra', 'paid', 'evenTotal', 'headPrice'].forEach(k => { if (has(k)) m[k] = op[k]; });
        if (has('custom')) { m.custom = {}; Object.keys(op.custom).forEach(k => { if (op.custom[k]) m.custom[k] = op.custom[k]; }); }
        if (has('evenAmong')) m.evenAmong = Array.from(new Set(op.evenAmong));
        return null;
      case 'mealDel':
        state.meals = state.meals.filter(x => x.id !== op.meal);
        /* Money already paid for a deleted expense stays on the person's tab as an ordinary payment. */
        state.payments.forEach(x => { if (x.meal === op.meal) delete x.meal; });
        /* An open claim keeps its parts: on confirm, a part whose expense is gone becomes an ordinary payment. */
        return null;
      case 'itemAdd':
        m = meal(op.meal); if (!m) return bad('That meal is no longer on the list.');
        if (!isId(op.id) || m.items.find(i => i.id === op.id) || !text(op.name) || !money(op.price)) return bad('Give the item a name and a price.');
        if (m.items.length >= LIMITS.items) return bad('This meal has too many items.');
        m.items.push({ id: op.id, name: op.name.trim(), price: op.price, shared: false, among: [] }); return null;
      case 'itemSet':
        m = meal(op.meal); it = m && m.items.find(i => i.id === op.item); if (!it) return bad('That item is no longer on the menu.');
        if (has('name') && !text(op.name)) return bad('Give the item a name.');
        if (has('price') && !money(op.price)) return bad();
        if (has('shared') && typeof op.shared !== 'boolean') return bad();
        if (has('name')) it.name = op.name.trim();
        if (has('price')) it.price = op.price;
        if (has('shared') && op.shared !== it.shared) {
          it.shared = op.shared; it.among = [];
          Object.keys(m.qty).forEach(pid => { delete m.qty[pid][it.id]; if (!Object.keys(m.qty[pid]).length) delete m.qty[pid]; });
        }
        return null;
      case 'itemDel':
        m = meal(op.meal); if (!m) return null;
        m.items = m.items.filter(i => i.id !== op.item);
        Object.keys(m.qty).forEach(pid => { delete m.qty[pid][op.item]; if (!Object.keys(m.qty[pid]).length) delete m.qty[pid]; });
        return null;
      case 'payAdd':
        if (!isId(op.id) || state.payments.find(p => p.id === op.id) || !person(op.pid)) return bad();
        if (!money(op.amount) || op.amount === 0) return bad('Enter the amount you received.');
        if (op.method !== 'gcash' && op.method !== 'cash') return bad();
        if (typeof op.at !== 'string' || op.at.length > 40) return bad();
        if (state.payments.length >= LIMITS.payments) return bad('This trip has too many payments.');
        if (has('note') && !softText(op.note)) return bad();
        if (has('meal') && !meal(op.meal)) return bad('That expense is no longer on the list.');
        c = { id: op.id, personId: op.pid, amount: op.amount, method: op.method, at: op.at, note: has('note') ? op.note.trim() : '' };
        if (has('meal')) c.meal = op.meal;
        state.payments.push(c); return null;
      case 'payDel':
        state.payments = state.payments.filter(p => p.id !== op.id); return null;
      case 'claim':
        if (!isId(op.id) || !person(op.pid) || op.pid === state.bankerId) return bad();
        if (state.claims.find(x => x.id === op.id) || state.payments.find(p => p.id === op.id)) return bad();
        if (!money(op.amount) || op.amount === 0) return bad('Enter the amount you sent.');
        if (op.method !== 'gcash' && op.method !== 'cash') return bad();
        if (typeof op.at !== 'string' || op.at.length > 40) return bad();
        if (has('parts')) {
          /* parts: which expenses this money is for. Amounts must add up to the claim. */
          if (!Array.isArray(op.parts) || !op.parts.length || op.parts.length > LIMITS.meals || op.id.length > 14) return bad();
          if (!op.parts.every(x => x && meal(x.meal) && money(x.amount) && x.amount > 0)) return bad('One of those expenses is no longer on the list.');
          if (new Set(op.parts.map(x => x.meal)).size !== op.parts.length) return bad();
          if (op.parts.reduce((a, x) => a + x.amount, 0) !== op.amount) return bad();
        }
        state.claims = state.claims.filter(x => x.pid !== op.pid);
        c = { id: op.id, pid: op.pid, amount: op.amount, method: op.method, at: op.at };
        if (has('parts')) c.parts = op.parts.map(x => ({ meal: x.meal, amount: x.amount }));
        state.claims.push(c); return null;
      case 'claimCancel':
      case 'claimDismiss':
        state.claims = state.claims.filter(x => x.id !== op.id); return null;
      case 'claimConfirm':
        c = state.claims.find(x => x.id === op.id); if (!c) return bad('That note is no longer on the list.');
        it = c.parts && c.parts.length ? c.parts : null;
        if (state.payments.length + (it ? it.length : 1) > LIMITS.payments) return bad('This trip has too many payments.');
        state.claims = state.claims.filter(x => x.id !== op.id);
        if (!it) { state.payments.push({ id: c.id, personId: c.pid, amount: c.amount, method: c.method, at: c.at }); return null; }
        /* One payment per expense, so each expense shows as paid by itself. An expense deleted since is kept as money on the tab. */
        it.forEach((x, i) => {
          const pay = { id: c.id + ('0' + i.toString(36)).slice(-2), personId: c.pid, amount: x.amount, method: c.method, at: c.at };
          if (meal(x.meal)) pay.meal = x.meal;
          if (!state.payments.find(y => y.id === pay.id)) state.payments.push(pay);
        });
        return null;
      default:
        return bad();
    }
  }

  return { LIMITS, FRIEND_OPS, KINDS, MODES, DEFAULT_MODE, normalize, splitEven, spread, mealShares, entered, tripTabs, newTrip, applyOp };
});

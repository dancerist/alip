'use strict';
/* Alip notifications: decides who is told what. Pure functions, no network.
   Every function returns a list of { to, title, body, tag, path } where `to` is 'owner' or a person id,
   `tag` lets a newer notification replace an older one about the same thing, and `path` is where a tap leads
   (relative to the trip: '' for the trip page). The server turns these into pushes. */
const Alip = require('./shared.js');

const peso = c => '₱' + (c / 100).toLocaleString('en-PH', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
const payerName = s => { const p = s.people.find(x => x.id === s.bankerId); return p ? p.name : 'The payer'; };
const personName = (s, id) => { const p = s.people.find(x => x.id === id); return p ? p.name : 'Someone'; };
const mealName = (s, id) => { const m = s.meals.find(x => x.id === id); return m ? (m.name || 'an expense') : ''; };
function listNames(names) {
  const n = names.filter(Boolean);
  if (!n.length) return '';
  if (n.length === 1) return n[0];
  if (n.length === 2) return n[0] + ' and ' + n[1];
  return n[0] + ', ' + n[1] + ' and ' + (n.length - 2) + ' more';
}
const clip = (t, max) => (t.length > max ? t.slice(0, max - 1) + '…' : t);
const note = (to, title, body, tag) => ({ to, title: clip(title, 80), body: clip(body, 160), tag, path: '' });

/* What to send straight away for one op that was just applied. `prev` and `next` are the trip before and after. */
function immediate(prev, next, op, isOwner) {
  const out = [], payer = payerName(next);
  if (op.type === 'claim') {
    const c = next.claims.find(x => x.id === op.id); if (!c) return out;
    const names = listNames((c.parts || []).map(x => mealName(next, x.meal)));
    out.push(note('owner', `${personName(next, c.pid)} says they sent ${peso(c.amount)}`,
      (names ? `For ${names}. ` : '') + (c.method === 'cash' ? 'They are paying cash. Confirm when you have it.' : 'Check your GCash, then confirm.'), 'claim-' + c.pid));
  } else if (op.type === 'claimConfirm' && isOwner) {
    const c = prev.claims.find(x => x.id === op.id); if (!c) return out;
    const left = Alip.tripTabs(next)[c.pid]; const bal = left ? left.balance : 0;
    out.push(note(c.pid, `${payer} confirmed your ${peso(c.amount)}`, bal > 0 ? `You still owe ${peso(bal)}.` : 'You are all square.', 'pay-' + c.pid));
  } else if (op.type === 'claimDismiss' && isOwner) {
    const c = prev.claims.find(x => x.id === op.id); if (!c) return out;
    out.push(note(c.pid, `${payer} has not received your ${peso(c.amount)}`, 'Check that it was sent, then let them know again.', 'pay-' + c.pid));
  } else if (op.type === 'payAdd' && isOwner && op.pid !== next.bankerId) {
    const tab = Alip.tripTabs(next)[op.pid]; if (!tab) return out;
    const forMeal = op.meal ? mealName(next, op.meal) : '';
    out.push(note(op.pid, `${payer} recorded ${peso(op.amount)} from you`,
      (forMeal ? `For ${forMeal}. ` : '') + (tab.balance > 0 ? `You still owe ${peso(tab.balance)}.` : 'You are all square.'), 'pay-' + op.pid));
  }
  return out;
}

/* Sent a little while after the owner stops editing an expense: tells each person it is on their tab. */
function expenseReady(state, mealId) {
  const m = state.meals.find(x => x.id === mealId); if (!m) return [];
  const payer = payerName(state), sh = Alip.mealShares(m, state.people), out = [];
  state.people.forEach(p => {
    if (p.id === state.bankerId) return;
    if (m.mode === 'items') {
      if (!m.items.length || Alip.entered(m, sh, p.id)) return;
      out.push(note(p.id, `${payer} added ${m.name}`, 'Tap to fill in what you had.', 'meal-' + m.id));
    } else if (sh.per[p.id].total > 0) {
      out.push(note(p.id, `${payer} added ${m.name}`, `Your share is ${peso(sh.per[p.id].total)}.`, 'meal-' + m.id));
    }
  });
  return out;
}

/* Sent a little while after a friend stops tallying an expense: tells the owner, and says when everyone is in. */
function tallyDone(state, mealId, pid) {
  const m = state.meals.find(x => x.id === mealId); if (!m || m.mode !== 'items' || pid === state.bankerId) return [];
  const sh = Alip.mealShares(m, state.people); if (!sh.per[pid] || !Alip.entered(m, sh, pid)) return [];
  const everyone = state.people.every(p => Alip.entered(m, sh, p.id));
  const amount = sh.per[pid].total;
  return [note('owner', `${personName(state, pid)} filled in ${m.name}`,
    (amount ? `${peso(amount)} on their tab.` : 'They had nothing.') + (everyone ? ' Everyone is in now.' : ''), 'tally-' + m.id + '-' + pid)];
}

/* The owner tapped Remind: one notification per person who still owes (or just `onlyPid`). Lists unpaid expenses. */
function reminders(state, onlyPid) {
  const payer = payerName(state), tabs = Alip.tripTabs(state), out = [];
  state.people.forEach(p => {
    if (p.id === state.bankerId || (onlyPid && p.id !== onlyPid)) return;
    const t = tabs[p.id]; if (!t || t.balance <= 0) return;
    const unpaid = listNames(t.meals.filter(x => !x.settled).map(x => x.meal.name));
    out.push(note(p.id, `You owe ${payer} ${peso(t.balance)}`, (unpaid ? `For ${unpaid}. ` : '') + 'Tap to pay.', 'remind-' + p.id));
  });
  return out;
}

module.exports = { immediate, expenseReady, tallyDone, reminders, peso };

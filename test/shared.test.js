'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Alip = require('../shared.js');

const people = [{ id: 'aaaaaa', name: 'Nico' }, { id: 'bbbbbb', name: 'Ana' }, { id: 'cccccc', name: 'Ben' }];

function trip() {
  const r = Alip.newTrip({ name: 'Siargao', me: 'Nico', meId: 'aaaaaa', friends: [{ id: 'bbbbbb', name: 'Ana' }, { id: 'cccccc', name: 'Ben' }] });
  assert.equal(r.error, undefined);
  return r.state;
}
function ok(state, op, owner = true) { assert.equal(Alip.applyOp(state, op, owner), null, JSON.stringify(op)); }

test('splitEven hands the remainder out one centavo at a time and sums exactly', () => {
  assert.deepEqual(Alip.splitEven(100, ['a', 'b', 'c']), { a: 34, b: 33, c: 33 });
  assert.deepEqual(Alip.splitEven(101, ['a', 'b', 'c']), { a: 34, b: 34, c: 33 });
  assert.deepEqual(Alip.splitEven(5, []), {});
  for (const total of [0, 1, 7, 99999, 100000000]) {
    const s = Alip.splitEven(total, ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    assert.equal(Object.values(s).reduce((a, b) => a + b, 0), total);
    assert.ok(Math.max(...Object.values(s)) - Math.min(...Object.values(s)) <= 1);
  }
});

test('spread always sums exactly to the extra and skips people with nothing', () => {
  const cases = [[1000, { a: 300, b: 300, c: 400 }], [1, { a: 1, b: 1, c: 1 }], [12345, { a: 777, b: 1, c: 0, d: 50000 }], [99, { a: 33, b: 33, c: 34 }]];
  for (const [extra, subs] of cases) {
    const out = Alip.spread(extra, subs);
    assert.equal(Object.values(out).reduce((a, b) => a + b, 0), extra, JSON.stringify(subs));
    assert.equal(out.c === undefined || subs.c > 0, true);
  }
  assert.deepEqual(Alip.spread(0, { a: 10 }), {});
  assert.deepEqual(Alip.spread(100, { a: 0 }), {});
  assert.deepEqual(Alip.spread(100, { a: 100, b: 300 }), { a: 25, b: 75 });
});

test('mealShares splits a shared item between whoever had some and spreads the extra', () => {
  const meal = {
    mode: 'items', extra: 100, qty: { aaaaaa: { i1: 2 }, bbbbbb: { i1: 1 } }, none: { cccccc: true },
    items: [{ id: 'i1', name: 'Rice', price: 5000, shared: false }, { id: 'i2', name: 'Pitcher', price: 10000, shared: true, among: ['aaaaaa', 'bbbbbb', 'cccccc'] }],
  };
  const sh = Alip.mealShares(meal, people);
  assert.equal(sh.per.aaaaaa.sub, 10000 + 3334);
  assert.equal(sh.per.bbbbbb.sub, 5000 + 3333);
  assert.equal(sh.per.cccccc.sub, 3333);
  assert.equal(sh.per.aaaaaa.extra + sh.per.bbbbbb.extra + sh.per.cccccc.extra, 100);
  assert.equal(sh.total, 15000 + 10000 + 100);
  assert.equal(sh.unassigned, 0);
  assert.deepEqual(sh.per.cccccc.lines, [{ name: 'Pitcher', share: 3, amount: 3333 }]);

  meal.items[1].among = [];
  const sh2 = Alip.mealShares(meal, people);
  assert.equal(sh2.unassigned, 10000);
  assert.equal(Alip.entered(meal, sh2, 'cccccc'), true, 'said they had nothing');
});

test('even mode splits the total among the chosen people, or everyone', () => {
  const meal = { mode: 'even', evenTotal: 1000, evenAmong: [], items: [], qty: {}, none: {}, extra: 0 };
  let sh = Alip.mealShares(meal, people);
  assert.deepEqual([sh.per.aaaaaa.total, sh.per.bbbbbb.total, sh.per.cccccc.total], [334, 333, 333]);
  meal.evenAmong = ['bbbbbb', 'cccccc'];
  sh = Alip.mealShares(meal, people);
  assert.deepEqual([sh.per.aaaaaa.total, sh.per.bbbbbb.total, sh.per.cccccc.total], [0, 500, 500]);
  assert.equal(sh.total, 1000);
});

test('tripTabs adds meals across the trip and subtracts payments', () => {
  const s = trip();
  ok(s, { type: 'mealAdd', id: 'meal01', name: 'Lunch', at: '2026-12-01' });
  ok(s, { type: 'itemAdd', meal: 'meal01', id: 'item01', name: 'Adobo', price: 25000 });
  ok(s, { type: 'mealAdd', id: 'meal02', name: 'Dinner', at: '2026-12-02' });
  ok(s, { type: 'mealSet', meal: 'meal02', mode: 'even', evenTotal: 90000 });
  ok(s, { type: 'qty', meal: 'meal01', pid: 'bbbbbb', item: 'item01', n: 2 }, false);
  ok(s, { type: 'payAdd', id: 'pay001', pid: 'bbbbbb', amount: 40000, method: 'gcash', at: '2026-12-03' });
  ok(s, { type: 'payAdd', id: 'pay002', pid: 'cccccc', amount: 1000, method: 'cash', at: '2026-12-03' });
  const tabs = Alip.tripTabs(s);
  assert.equal(tabs.bbbbbb.total, 50000 + 30000);
  assert.equal(tabs.bbbbbb.paid, 40000);
  assert.equal(tabs.bbbbbb.balance, 40000);
  assert.equal(tabs.bbbbbb.meals.length, 2);
  assert.equal(tabs.cccccc.balance, 30000 - 1000);
  assert.equal(tabs.aaaaaa.total, 30000);
});

test('newTrip validates names and people', () => {
  assert.equal(Alip.newTrip({ name: ' ', me: 'Nico', meId: 'aaaaaa' }).error, 'Give the trip a name.');
  assert.equal(Alip.newTrip({ name: 'Trip', me: '', meId: 'aaaaaa' }).error, 'Every person needs a name.');
  assert.equal(Alip.newTrip({ name: 'Trip', me: 'A', meId: 'aaaaaa', friends: [{ id: 'aaaaaa', name: 'B' }] }).error, 'Every person needs a name.');
  const s = Alip.newTrip({ name: ' Trip ', me: ' Nico ', meId: 'aaaaaa' }).state;
  assert.equal(s.name, 'Trip');
  assert.equal(s.people[0].name, 'Nico');
  assert.equal(s.bankerId, 'aaaaaa');
});

test('applyOp: friends may only tally, and bad input is rejected', () => {
  const s = trip();
  ok(s, { type: 'mealAdd', id: 'meal01', name: 'Lunch', at: '2026-12-01' });
  ok(s, { type: 'itemAdd', meal: 'meal01', id: 'item01', name: 'Adobo', price: 25000 });
  ok(s, { type: 'itemAdd', meal: 'meal01', id: 'item02', name: 'Halo-halo', price: 12000 });
  ok(s, { type: 'itemSet', meal: 'meal01', item: 'item02', shared: true });

  assert.equal(Alip.applyOp(s, { type: 'trip', name: 'Hacked' }, false).code, 'forbidden');
  assert.equal(Alip.applyOp(s, { type: 'payAdd', id: 'pay001', pid: 'bbbbbb', amount: 1, method: 'cash', at: '' }, false).code, 'forbidden');
  assert.equal(Alip.applyOp(s, null, true).code, 'invalid');
  assert.equal(Alip.applyOp(s, { type: 'nope' }, true).code, 'invalid');
  assert.equal(Alip.applyOp(s, { type: 'qty', meal: 'meal01', pid: 'bbbbbb', item: 'item01', n: 100 }, false).code, 'invalid');
  assert.equal(Alip.applyOp(s, { type: 'qty', meal: 'meal01', pid: 'bbbbbb', item: 'item01', n: 1.5 }, false).code, 'invalid');
  assert.equal(Alip.applyOp(s, { type: 'qty', meal: 'meal01', pid: 'bbbbbb', item: 'item02', n: 1 }, false).code, 'invalid', 'shared items have no quantity');
  assert.equal(Alip.applyOp(s, { type: 'qty', meal: 'nomeal', pid: 'bbbbbb', item: 'item01', n: 1 }, false).code, 'invalid');
  assert.equal(Alip.applyOp(s, { type: 'itemAdd', meal: 'meal01', id: 'item03', name: 'X', price: -1 }, true).code, 'invalid');
  assert.equal(Alip.applyOp(s, { type: 'personDel', pid: 'aaaaaa' }, true).code, 'invalid', 'the payer cannot be removed');
  assert.equal(Alip.applyOp(s, { type: 'gcash', qr: 'data:text/html;base64,AAAA' }, true).code, 'invalid');
  assert.equal(Alip.applyOp(s, { type: 'mealAdd', id: 'meal02', name: 'Dinner', at: 'tomorrow' }, true).code, 'invalid');

  ok(s, { type: 'qty', meal: 'meal01', pid: 'bbbbbb', item: 'item01', n: 2 }, false);
  ok(s, { type: 'among', meal: 'meal01', pid: 'bbbbbb', item: 'item02', on: true }, false);
  ok(s, { type: 'none', meal: 'meal01', pid: 'cccccc', on: true }, false);
  const m = s.meals[0];
  assert.deepEqual(m.qty, { bbbbbb: { item01: 2 } });
  assert.deepEqual(m.items[1].among, ['bbbbbb']);
  assert.deepEqual(m.none, { cccccc: true });
  ok(s, { type: 'qty', meal: 'meal01', pid: 'bbbbbb', item: 'item01', n: 0 }, false);
  assert.deepEqual(m.qty, {});
});

test('per-expense payments: marked payments pay their expense, the rest pays the oldest first', () => {
  const A = require('../shared.js');
  const st = A.newTrip({ name: 'T', me: 'Nico', meId: 'aaaaaa', friends: [{ id: 'bbbbbb', name: 'Ana' }] }).state;
  const ok = (op, own) => assert.equal(A.applyOp(st, op, own), null, JSON.stringify(op));
  ok({ type: 'mealAdd', id: 'day1aa', name: 'Day one', at: '2026-12-17', kind: 'fare' }, true);
  ok({ type: 'mealSet', meal: 'day1aa', evenTotal: 20000 }, true);          // Ana 100.00
  ok({ type: 'mealAdd', id: 'day2aa', name: 'Day two', at: '2026-12-18', kind: 'fare' }, true);
  ok({ type: 'mealSet', meal: 'day2aa', evenTotal: 30000 }, true);          // Ana 150.00
  ok({ type: 'payAdd', id: 'pay001', pid: 'bbbbbb', amount: 15000, method: 'gcash', at: 'x', meal: 'day2aa' }, true);
  let tab = A.tripTabs(st).bbbbbb;
  const by = id => tab.meals.find(m => m.meal.id === id);
  assert.equal(by('day2aa').settled, true); assert.equal(by('day1aa').left, 10000); assert.equal(tab.balance, 10000);
  ok({ type: 'payAdd', id: 'pay002', pid: 'bbbbbb', amount: 4000, method: 'cash', at: 'x' }, true);   // unmarked: oldest first
  tab = A.tripTabs(st).bbbbbb;
  assert.equal(by('day1aa').left, 6000); assert.equal(tab.credit, 0);
  // a friend claims the rest of day one; confirming makes a payment marked for that expense
  ok({ type: 'claim', id: 'claim001', pid: 'bbbbbb', amount: 6000, method: 'gcash', at: 'x', parts: [{ meal: 'day1aa', amount: 6000 }] }, false);
  assert.notEqual(A.applyOp(st, { type: 'claim', id: 'claim002', pid: 'bbbbbb', amount: 6000, method: 'gcash', at: 'x', parts: [{ meal: 'day1aa', amount: 5000 }] }, false), null);
  ok({ type: 'claimConfirm', id: 'claim001' }, true);
  tab = A.tripTabs(st).bbbbbb;
  assert.equal(tab.balance, 0); assert.equal(by('day1aa').settled, true); assert.equal(st.payments.at(-1).meal, 'day1aa');
  // deleting an expense keeps the money on the tab
  ok({ type: 'mealDel', meal: 'day2aa' }, true);
  tab = A.tripTabs(st).bbbbbb;
  assert.equal(tab.balance, -15000); assert.equal(tab.credit, 15000); assert.ok(st.payments.every(p => p.meal !== 'day2aa'));
});

test('a claim keeps its full amount when one of its expenses is deleted before the owner confirms', () => {
  const A = require('../shared.js');
  const st = A.newTrip({ name: 'T', me: 'Nico', meId: 'aaaaaa', friends: [{ id: 'bbbbbb', name: 'Ana' }] }).state;
  const ok = (op, own) => assert.equal(A.applyOp(st, op, own), null, JSON.stringify(op));
  ok({ type: 'mealAdd', id: 'meal0a', name: 'One', at: '2026-12-17', kind: 'fare' }, true);
  ok({ type: 'mealSet', meal: 'meal0a', evenTotal: 20000 }, true);
  ok({ type: 'mealAdd', id: 'meal0b', name: 'Two', at: '2026-12-18', kind: 'fare' }, true);
  ok({ type: 'mealSet', meal: 'meal0b', evenTotal: 30000 }, true);
  ok({ type: 'claim', id: 'claim003', pid: 'bbbbbb', amount: 25000, method: 'gcash', at: 'x', parts: [{ meal: 'meal0a', amount: 10000 }, { meal: 'meal0b', amount: 15000 }] }, false);
  ok({ type: 'mealDel', meal: 'meal0b' }, true);
  ok({ type: 'claimConfirm', id: 'claim003' }, true);
  const paid = st.payments.filter(p => p.personId === 'bbbbbb').reduce((a, p) => a + p.amount, 0);
  assert.equal(paid, 25000);
  const tab = A.tripTabs(st).bbbbbb;
  assert.equal(tab.balance, -15000); assert.equal(tab.credit, 15000);
});

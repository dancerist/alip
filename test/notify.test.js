'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../shared.js');
const N = require('../notify.js');

function trip() {
  const st = A.newTrip({ name: 'Cebu', me: 'Nico', meId: 'aaaaaa', friends: [{ id: 'bbbbbb', name: 'Neor' }, { id: 'cccccc', name: 'Tom' }] }).state;
  const ok = (op, own) => assert.equal(A.applyOp(st, op, own), null, JSON.stringify(op));
  ok({ type: 'mealAdd', id: 'dine01', name: 'Dine', at: '2026-12-17', kind: 'dine' }, true);
  ok({ type: 'itemAdd', meal: 'dine01', id: 'rice01', name: 'Rice', price: 1500 }, true);
  ok({ type: 'mealAdd', id: 'fare01', name: 'Fare', at: '2026-12-18', kind: 'fare' }, true);
  ok({ type: 'mealSet', meal: 'fare01', evenTotal: 30000 }, true);
  return { st, ok };
}
const apply = (st, op, own) => { const prev = structuredClone(st); assert.equal(A.applyOp(st, op, own), null); return N.immediate(prev, st, op, own); };

test('a new expense tells each friend, by kind of split, and skips the payer', () => {
  const { st } = trip();
  const fare = N.expenseReady(st, 'fare01');
  assert.deepEqual(fare.map(n => n.to), ['bbbbbb', 'cccccc']);
  assert.equal(fare[0].title, 'Nico added Fare'); assert.equal(fare[0].body, 'Your share is ₱100.');
  const dine = N.expenseReady(st, 'dine01');
  assert.equal(dine.length, 2); assert.equal(dine[0].body, 'Tap to fill in what you had.');
});

test('a finished tally tells the owner once, with the amount and whether everyone is in', () => {
  const { st, ok } = trip();
  assert.deepEqual(N.tallyDone(st, 'dine01', 'bbbbbb'), []);                 // not entered yet
  ok({ type: 'qty', meal: 'dine01', pid: 'bbbbbb', item: 'rice01', n: 2 }, false);
  const one = N.tallyDone(st, 'dine01', 'bbbbbb');
  assert.equal(one[0].to, 'owner'); assert.equal(one[0].title, 'Neor filled in Dine'); assert.equal(one[0].body, '₱30 on their tab.');
  ok({ type: 'none', meal: 'dine01', pid: 'cccccc', on: true }, false);
  ok({ type: 'none', meal: 'dine01', pid: 'aaaaaa', on: true }, true);
  assert.equal(N.tallyDone(st, 'dine01', 'cccccc')[0].body, 'They had nothing. Everyone is in now.');
});

test('claims, confirmations and recorded payments reach the right person', () => {
  const { st } = trip();
  const claim = apply(st, { type: 'claim', id: 'claim001', pid: 'bbbbbb', amount: 10000, method: 'gcash', at: 'x', parts: [{ meal: 'fare01', amount: 10000 }] }, false);
  assert.equal(claim[0].to, 'owner'); assert.equal(claim[0].title, 'Neor says they sent ₱100');
  assert.equal(claim[0].body, 'For Fare. Check your GCash, then confirm.');
  const conf = apply(st, { type: 'claimConfirm', id: 'claim001' }, true);
  assert.equal(conf[0].to, 'bbbbbb'); assert.equal(conf[0].title, 'Nico confirmed your ₱100'); assert.equal(conf[0].body, 'You are all square.');
  const pay = apply(st, { type: 'payAdd', id: 'pay00001', pid: 'cccccc', amount: 4000, method: 'cash', at: 'x', meal: 'fare01' }, true);
  assert.equal(pay[0].to, 'cccccc'); assert.equal(pay[0].body, 'For Fare. You still owe ₱60.');
  apply(st, { type: 'claim', id: 'claim002', pid: 'cccccc', amount: 6000, method: 'cash', at: 'x' }, false);
  const no = apply(st, { type: 'claimDismiss', id: 'claim002' }, true);
  assert.equal(no[0].to, 'cccccc'); assert.match(no[0].title, /has not received your ₱60/);
  assert.deepEqual(apply(st, { type: 'trip', name: 'Renamed' }, true), []);   // ordinary edits tell nobody
});

test('reminders go only to people who still owe and list what is unpaid', () => {
  const { st, ok } = trip();
  ok({ type: 'payAdd', id: 'pay00002', pid: 'bbbbbb', amount: 10000, method: 'gcash', at: 'x' }, true);
  const all = N.reminders(st);
  assert.deepEqual(all.map(n => n.to), ['cccccc']);
  assert.equal(all[0].title, 'You owe Nico ₱100'); assert.equal(all[0].body, 'For Fare. Tap to pay.');
  assert.deepEqual(N.reminders(st, 'bbbbbb'), []);
  assert.ok(all.every(n => n.title.length <= 80 && n.body.length <= 160));
});

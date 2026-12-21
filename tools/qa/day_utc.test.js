#!/usr/bin/env node
// UTC trading day (util.tradeDate) and the perps risk detectors (server/riskscan.js: lev, oi, funding, latency).
//   - tradeDate is the UTC calendar date: no 17:00 Chicago roll, weekends are trading days
//   - each detector on synthetic fills and positions; futures-only detectors are retired
//
//   node --test tools/qa/day_utc.test.js        (pure: no database, no server, nothing leaves the machine)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tradeDate } = require('../../server/util');
const RS = require('../../server/riskscan');
const { perpsDetect, roundTrips } = RS;

test('tradeDate is the UTC date around midnight', () => {
  assert.equal(tradeDate('2026-12-16T23:59:59.999Z'), '2026-12-16');
  assert.equal(tradeDate('2026-12-17T00:00:00.000Z'), '2026-12-17');
  assert.equal(tradeDate(new Date('2026-12-17T00:00:00.001Z')), '2026-12-17');
});
test('tradeDate has no New York or Chicago session roll', () => {
  // 17:00 Chicago and 18:00 New York are 23:00 UTC in winter: the date must not move
  assert.equal(tradeDate('2026-12-16T23:00:00Z'), '2026-12-16');
  assert.equal(tradeDate('2026-07-15T22:00:00Z'), '2026-07-15');
  assert.equal(tradeDate('2026-07-15T23:30:00Z'), '2026-07-15');
});
test('weekends are trading days', () => {
  assert.equal(tradeDate('2026-12-19T12:00:00Z'), '2026-12-19');
  assert.equal(tradeDate('2026-12-20T23:59:00Z'), '2026-12-20');
  assert.equal(tradeDate('2026-12-20T00:00:00Z'), '2026-12-20');
  assert.equal(tradeDate('2026-12-18T23:59:59Z'), '2026-12-18');
});
test('tradeDate with no argument is today in UTC', () => { assert.equal(tradeDate(), new Date().toISOString().slice(0, 10)); });
test('tradeDate keeps no stale answer between calls', () => {
  assert.equal(tradeDate('2026-12-18T10:00:00Z'), '2026-12-18');
  assert.equal(tradeDate('2026-12-19T10:00:00Z'), '2026-12-19');
  assert.equal(tradeDate('2026-12-18T10:00:30Z'), '2026-12-18');
});

const S = { lev: { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 }, top10: ['BTC', 'ETH', 'SOL'], oiPct: 1 };
const fill = (acct, market, side, sz, iso, realized = 0) => ({ acct_id: acct, market, side, sz, created_at: iso, realized });

test('futures-only detectors are retired and old types still resolve', () => {
  assert.deepEqual([...RS.RETIRED].sort(), ['contracts', 'news', 'weekend']);
  RS.RETIRED.forEach((k) => { assert.equal(RS.DEF[k].on, false); });
  ['lev', 'oi', 'funding', 'latency'].forEach((k) => { assert.equal(RS.DEF[k].on, true); assert.ok(Array.isArray(RS.DEF[k].th)); });
});
test('lev: near the class cap raises, below it does not', () => {
  const positions = [{ acct_id: 1, market: 'BTC-PERP', sz: 0.5, lev: 10, rules: S }, { acct_id: 2, market: 'BTC-PERP', sz: 0.5, lev: 5, rules: S }, { acct_id: 3, market: 'DOGE-PERP', sz: 100, lev: 3, rules: S }];
  const out = perpsDetect({ positions, th: { lev: [90, 1] } }).filter((x) => x.type === 'lev');
  assert.deepEqual(out.map((x) => String(x.acct)).sort(), ['1', '3']);
  assert.match(out[0].sum, /leverage cap/);
  assert.equal(perpsDetect({ positions, th: { lev: [90, 2] } }).filter((x) => x.type === 'lev').length, 0);
  assert.equal(perpsDetect({ positions, th: { lev: [90, 1] }, on: { lev: false } }).length, 0);
});
test('lev: a market with no leverage (cap 0) is not flagged', () => {
  const out = perpsDetect({ positions: [{ acct_id: 1, market: 'EURUSD', sz: 1, lev: 5, rules: S }], th: { lev: [90, 1] } });
  assert.equal(out.length, 0);
});
test('oi: size against the open interest cap', () => {
  const oiOf = (m) => (m === 'BTC-PERP' ? { oi: 1000, mark: 100000 } : null);
  const positions = [{ acct_id: 1, market: 'BTC-PERP', sz: -9, lev: 2, rules: S }, { acct_id: 2, market: 'BTC-PERP', sz: 5, lev: 2, rules: S }, { acct_id: 3, market: 'SOL-PERP', sz: 1e6, lev: 2, rules: S }];
  const out = perpsDetect({ positions, oiOf, th: { oi: [80] } }).filter((x) => x.type === 'oi');
  assert.deepEqual(out.map((x) => String(x.acct)), ['1']);
  assert.equal(perpsDetect({ positions, th: { oi: [80] } }).filter((x) => x.type === 'oi').length, 0);
});
test('roundTrips: flat to flat per market', () => {
  const t = roundTrips([fill(1, 'BTC-PERP', 'buy', 1, '2026-12-01T10:00:00Z'), fill(1, 'BTC-PERP', 'buy', 1, '2026-12-01T10:00:10Z'), fill(1, 'BTC-PERP', 'sell', 2, '2026-12-01T10:00:20Z', 5), fill(1, 'ETH-PERP', 'sell', 1, '2026-12-01T10:00:21Z')]);
  assert.equal(t.length, 1); assert.equal(t[0].sec, 20); assert.equal(t[0].realized, 5); assert.equal(t[0].fills, 3);
});
test('funding: open just before the hour, close just after, repeatedly', () => {
  const fills = []; const funding = [];
  for (let d = 1; d <= 3; d++) {
    const dd = String(d).padStart(2, '0');
    fills.push(fill(7, 'BTC-PERP', 'buy', 1, `2026-12-${dd}T09:57:00Z`), fill(7, 'BTC-PERP', 'sell', 1, `2026-12-${dd}T10:02:00Z`, 1));
    funding.push({ acct_id: 7, market: 'BTC-PERP', hour: `2026-12-${dd}T10:00:00Z`, amount: 0.4 });
    fills.push(fill(8, 'BTC-PERP', 'buy', 1, `2026-12-${dd}T09:30:00Z`), fill(8, 'BTC-PERP', 'sell', 1, `2026-12-${dd}T10:30:00Z`));
  }
  const out = perpsDetect({ fills, funding, th: { funding: [5, 5, 3] } }).filter((x) => x.type === 'funding');
  assert.deepEqual(out.map((x) => String(x.acct)), ['7']);
  assert.equal(perpsDetect({ fills, funding, th: { funding: [5, 5, 4] } }).filter((x) => x.type === 'funding').length, 0);
  // paying funding, not collecting it: no hit
  const paid = funding.map((f) => Object.assign({}, f, { amount: -0.4 }));
  assert.equal(perpsDetect({ fills, funding: paid, th: { funding: [5, 5, 3] } }).filter((x) => x.type === 'funding').length, 0);
});
test('latency: many quick winning round trips', () => {
  const fills = [];
  for (let i = 0; i < 25; i++) {
    const m = String(i).padStart(2, '0');
    fills.push(fill(5, 'ETH-PERP', 'buy', 1, `2026-12-02T10:${m}:00Z`), fill(5, 'ETH-PERP', 'sell', 1, `2026-12-02T10:${m}:08Z`, i < 22 ? 3 : -2));
    fills.push(fill(6, 'ETH-PERP', 'buy', 1, `2026-12-02T10:${m}:00Z`), fill(6, 'ETH-PERP', 'sell', 1, `2026-12-02T10:${m}:08Z`, i % 2 ? 3 : -3));
    fills.push(fill(9, 'ETH-PERP', 'buy', 1, `2026-12-02T11:${m}:00Z`), fill(9, 'ETH-PERP', 'sell', 1, `2026-12-02T12:${m}:00Z`, 9));
  }
  const out = perpsDetect({ fills, th: { latency: [30, 75, 20] } }).filter((x) => x.type === 'latency');
  assert.deepEqual(out.map((x) => String(x.acct)), ['5']);
  assert.equal(perpsDetect({ fills: fills.slice(0, 20), th: { latency: [30, 75, 20] } }).length, 0);
});
test('no data gives no alerts and bad rows do not throw', () => {
  assert.deepEqual(perpsDetect({}), []);
  assert.doesNotThrow(() => perpsDetect({ positions: [{ acct_id: 1, market: null, sz: 'x', lev: null }], fills: [{ acct_id: 1 }], oiOf: () => { throw new Error('x'); } }));
});

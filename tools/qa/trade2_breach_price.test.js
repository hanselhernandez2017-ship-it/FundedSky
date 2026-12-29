#!/usr/bin/env node
// SkyX Breach Price / Pass Price maths (web/trade2/src/core/breach.js), checked against the server's own rule check
// (server/rules.js perpsCheck): at the Breach Price the rule breaks, a cent short of it it doesn't; after closing at the Pass
// Price (taker fee paid) a flat evaluation passes. No server or database:
//
//   node --test tools/qa/trade2_breach_price.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const R = require('../../server/rules.js');

const load = () => import(pathToFileURL(path.join(__dirname, '../../web/trade2/src/core/breach.js')).href);

/* 50K evaluation: max loss line 46,000, daily line 48,000, target line 52,500 */
const rules = { dailyLoss: { floor: 48000 }, maxLoss: { floor: 46000 }, profitTarget: { target: 2500, left: 2450, progress: 50 } };
const SNAP = { mode: 'perps', kind: 'eval', start: 50000, dll: 2000, maxLoss: 4000, lines: { max: 46000, target: 52500 } };
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, a + ' != ' + b);
const judge = (equity, open) => R.perpsCheck(SNAP, { equity, dayStartEquity: 50000, open, status: 'active' });

test('breach price: the higher loss line, long below and short above, agrees with perpsCheck', async () => {
  const B = await load();
  for (const side of ['long', 'short']) {
    const dir = side === 'long' ? 1 : -1;
    const pos = { side, size: 0.5, mark: 90000, equity: 50050, rules };
    const b = B.breachPrice(pos);
    assert.equal(b.rule, 'daily');
    close(b.price, 90000 - dir * 2050 / 0.5);
    const at = (p) => pos.equity + dir * pos.size * (p - pos.mark);
    assert.equal(judge(at(b.price), true).breach.rule, 'dll');
    assert.equal(judge(at(b.price + dir * 0.1), true).breach, null);
  }
});

test('breach price: max loss when it is nearer, or the only line', async () => {
  const B = await load();
  const pos = { side: 'long', size: 1, mark: 90000, equity: 47000 };
  assert.deepEqual(B.breachPrice({ ...pos, rules: { dailyLoss: { floor: 45000 }, maxLoss: { floor: 46000 } } }), { price: 89000, rule: 'max' });
  assert.deepEqual(B.breachPrice({ ...pos, rules: { dailyLoss: null, maxLoss: { floor: 46000 } } }), { price: 89000, rule: 'max' });
});

test('breach price: not reachable, no rules or already there gives null', async () => {
  const B = await load();
  const pos = { side: 'long', size: 0.01, mark: 90000, equity: 50000, rules };
  /* 0.01 BTC cannot lose 2,000 before the price is 0 */
  assert.equal(B.breachPrice(pos), null);
  /* a short that small needs the price to more than triple: still shown; a tiny one past ten times is not */
  assert.ok(B.breachPrice({ ...pos, side: 'short' }).price > 90000);
  assert.equal(B.breachPrice({ ...pos, side: 'short', size: 0.001 }), null);
  assert.equal(B.breachPrice({ ...pos, rules: null }), null);
  assert.equal(B.breachPrice({ ...pos, rules: { dailyLoss: null, maxLoss: null } }), null);
  assert.equal(B.breachPrice({ ...pos, size: 1, equity: 48000 }), null);
  assert.equal(B.breachPrice({ ...pos, size: 0 }), null);
});

test('pass price: closing there, fee paid, leaves equity on the target line', async () => {
  const B = await load();
  const line = B.targetLine({ equity: 50050, startBalance: 50000, rules });
  assert.equal(line, 52500);
  const fee = 0.00045;
  for (const side of ['long', 'short']) {
    const dir = side === 'long' ? 1 : -1;
    const p = B.passPrice({ side, size: 0.5, mark: 90000, equity: 50050, line, fee });
    const after = 50050 + dir * 0.5 * (p - 90000) - fee * 0.5 * p;
    close(after, 52500);
    assert.ok(dir * (p - 90000) > 0);
    assert.equal(judge(after + 0.01, false).pass, true);
    assert.equal(judge(after - 0.01, false).pass, false);
  }
});

test('pass price: target line once reached, unreachable and missing target', async () => {
  const B = await load();
  assert.equal(B.targetLine({ equity: 53000, startBalance: 50000, rules: { profitTarget: { target: 2500, left: 0 } } }), 52500);
  assert.equal(B.targetLine({ equity: 50000, startBalance: 50000, rules: { profitTarget: null } }), null);
  assert.equal(B.targetLine({ equity: 50000, startBalance: 50000, rules: null }), null);
  /* a small short cannot make 2,500 even at price 0 */
  assert.equal(B.passPrice({ side: 'short', size: 0.01, mark: 90000, equity: 50000, line: 52500 }), null);
  assert.equal(B.passPrice({ side: 'long', size: 0.5, mark: 90000, equity: 50000, line: null }), null);
});

// ---------- the order panel's Estimated Breach Price (orderBreachPrice) ----------
test('order breach price: a new long from flat equals breachPrice on the position it opens, fee and fill-vs-mark booked', async () => {
  const B = await load();
  const o = B.orderBreachPrice({ pos: null, orderSide: 'buy', qty: 0.5, fill: 90010, fee: 20, mark: 90000, equity: 50050, rules });
  // equity after the fill at the mark: 50050 - 20 - 0.5 x 10 = 50025; daily room 2025 over 0.5
  close(o.price, 90000 - 2025 / 0.5); assert.equal(o.rule, 'daily'); assert.equal(o.side, 'long'); close(o.size, 0.5);
  const same = B.breachPrice({ side: 'long', size: 0.5, mark: 90000, equity: 50025, rules }); close(o.price, same.price);
  // and the server's check agrees: at the price the daily rule breaks
  assert.equal(judge(50025 + 0.5 * (o.price - 90000), true).breach.rule, 'dll');
});
test('order breach price: adding, reducing, flipping and closing an existing position', async () => {
  const B = await load(); const pos = { side: 'long', size: 1 }; const base = { fill: 90000, fee: 0, mark: 90000, equity: 50050, rules };
  close(B.orderBreachPrice({ ...base, pos, orderSide: 'buy', qty: 1 }).price, 90000 - 2050 / 2);
  close(B.orderBreachPrice({ ...base, pos, orderSide: 'sell', qty: 0.5 }).price, 90000 - 2050 / 0.5);
  const f = B.orderBreachPrice({ ...base, pos, orderSide: 'sell', qty: 3 }); assert.equal(f.side, 'short'); close(f.size, 2); close(f.price, 90000 + 2050 / 2);
  assert.equal(B.orderBreachPrice({ ...base, pos, orderSide: 'sell', qty: 1 }), null, 'flat after the order');
  assert.equal(B.orderBreachPrice({ ...base, pos: null, orderSide: 'buy', qty: 1, rules: null }), null, 'no rules (Practice)');
  assert.equal(B.orderBreachPrice({ ...base, pos: null, orderSide: 'buy', qty: 0 }), null);
});

#!/usr/bin/env node
// SkyX advanced orders on Paper Trading Engine accounts (server/pte/tradeapi.js, Platform API v1): stop limit, trailing stop, chase,
// up to 3 take profit levels, OCO, per-order max slippage, leverage changes, and what an account without advancedTrading is refused.
// In-process: the fake engine (tools/dev/pte-fake) on a free 127.0.0.1 port and tradeapi.create() with stand-ins. No database.
//
//   node --test tools/qa/pte_orders_v1.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const R = require('../../server/rules');

let F; let client; let api; let T;
const notes = [];
const BTC = 'BTCUSDT-PERP';
const INS = { 'BTC-PERP': { id: 'BTC-PERP', pteId: BTC, label: 'BTC-PERP', step: '0.001', tick: '0.1', minQty: 0.001, maxLev: 100, mmr: 0.005 } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => 'qa' + crypto.randomBytes(8).toString('hex');
const mark = () => F.state.mark(BTC);
const move = async (price) => { F.state.setMark(BTC, price); await sleep(20); };

let uid = 500;
async function mkAcct(extra) {
  uid++;
  const ext = 'fs-QA-ORD-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const config = Object.assign({ maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', phase: 'challenge-1', dailyLossRate: '0.5', maxDrawdownRate: '0.6', profitTargetRate: '0.9' },
    extra === false ? {} : Object.assign({ advancedTrading: true, orderPolicy: { maxOpenOrders: 50, marketSlippageRate: '0.05' } }, extra));
  await client.call('POST', '/v1/accounts', { as: { role: 'platform', subject: 'fs-backend' }, read: false, body: { accountId: ext, traderId: 'u' + uid, initialBalance: '100000', config } });
  const rules = { v: 1, mode: 'perps', kind: 'eval', start: 100000, target: 8000, dll: 3000, maxLoss: 6000, ddType: 'static', dllMode: 'breach', lev: { ...R.PERPS_LEV }, top10: R.PERPS_TOP10.slice(), oiPct: 1 };
  return { id: uid, user_id: uid, engine: 'pte', ext_id: ext, kind: 'eval', status: 'active', start_balance: 100000, balance: 100000, rules };
}
const engGet = async (a, s, query) => (await client.call('GET', '/v1/accounts/' + a.ext_id + (s || ''), { as: { role: 'trader', subject: 'u' + a.user_id }, query })).data;
const openRows = async (a) => (await engGet(a, '/orders', { status: 'OPEN', limit: 200 })).filter((x) => x.status === 'OPEN');
const posQty = async (a) => { const p = ((await engGet(a, '')).positions || [])[0]; return p ? +p.qty : 0; };
const order = (a, o) => api.placeOrder(a, Object.assign({ cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz: 0.1 }, o));
const refused = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });

test.before(async () => {
  F = await require('../dev/pte-fake/server').start({ port: 0, delayMs: 0 });
  process.env.PTE_BASE = F.url;
  client = require('../../server/pte/client');
  client.configure({ log: () => {} });
  client.setCredentials(async () => ({ gatewayUrl: '', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  T = require('../../server/pte/tradeapi');
  api = T.create({
    client: () => client,
    market: () => ({ ready: async () => {}, has: (id) => !!INS[id], instrument: (id) => INS[id] || null, quote: () => ({ mark: mark(), mid: mark(), bid: mark() - 0.1, ask: mark() + 0.1, midAt: Date.now() }), ticker: async () => null }),
    feed: () => ({ instrument: (id) => ({ id, sym: 'BTC', cat: 'crypto', maxLev: 50 }), quote: () => ({ oi: 1e6, mark: mark() }) }),
    eng: () => ({ controls: async () => ({ markets: {} }), config: async () => ({ maxOpenOrders: 50, minNotional: 10, takerBps: 4.5, makerBps: 1.5, thinOiPct: 0 }), statusNow: () => 'open', marketMaxLev: () => 20, thinOf: () => null, marketStatus: () => ({}) }),
    db: () => ({ one: async () => null }),
    api: () => ({ gate: () => {}, reasonOf: () => null }),
    audit: async () => {}, notify: async (userId, title, body) => { notes.push({ title, body }); },
    settleMs: 200, pollMs: 10, syncWaitMs: 200, warnEveryMs: 0, cancelTtlMs: 1500
  });
});
test.after(() => { if (F) F.stop(); });
test.beforeEach(async () => { notes.length = 0; F.state.setMark(BTC, 65000); });

test('capabilities follow the account terms', async () => {
  const a = await mkAcct(); const s = await api.state(a);
  assert.deepEqual(s.acct.caps.orderTypes, ['market', 'limit', 'stop-market', 'stop-limit']);
  for (const k of ['leverageChange', 'trailingStop', 'tpLevels', 'chase', 'noEntryTrail', 'noAfterTp1', 'levelsNeedSl']) assert.equal(s.acct.caps[k], true, k);
  assert.equal((await api.limits(a, 'BTC-PERP')).maxSlipPct, 0.05);
  const old = await mkAcct(false); const o = await api.state(old);
  assert.deepEqual(o.acct.caps, api.CAPS);
  assert.equal((await api.limits(old, 'BTC-PERP')).maxSlipPct, undefined);
});

test('an account without advancedTrading is refused every advanced order, in words', async () => {
  const a = await mkAcct(false);
  await refused(order(a, { type: 'stop-limit', trigger: 66000, px: 66100 }), /Stop limit orders are not available/);
  await refused(order(a, { type: 'chase' }), /Chase orders are not available/);
  await refused(order(a, { tps: [{ px: 66000, pct: 100 }], sl: 64000 }), /Take profit levels are not available/);
  await refused(order(a, { slip: 1 }), /Max slippage is not available/);
  await refused(order(a, { trail: { by: 'pct', value: 1 } }), /Trailing stops are not available/);
  assert.deepEqual(await api.setLeverage(a, { market: 'BTC-PERP', lev: 3 }), { market: 'BTC-PERP', lev: 10, fixed: true });
  await order(a, {});
  await refused(api.setPositionTpSl(a, { market: 'BTC-PERP', trail: { by: 'pct', value: 1 } }), /Trailing stops are not available/);
});

test('stop limit: rests, can be moved, triggers into a limit that only fills at its price or better', async () => {
  const a = await mkAcct();
  await refused(order(a, { type: 'stop-limit', trigger: 64000, px: 64100 }), /stop limit buy triggers above/);
  await refused(order(a, { type: 'stop-limit', trigger: 66000, px: 66100, tif: 'post-only' }), /IOC and Post Only/);
  const r = await order(a, { type: 'stop-limit', trigger: 66000, px: 66100 });
  assert.deepEqual([r.order.type, r.order.trig, r.order.px, r.order.status, r.order.triggered], ['stop-limit', 66000, 66100, 'open', false]);
  assert.equal((await api.modifyOrder(a, { orderId: r.order.id, price: 66050, trigger: 66020 })).order.px, 66050);
  // gaps over the limit: it triggers and rests
  await move(66500);
  assert.equal(await posQty(a), 0);
  const s = await api.state(a); assert.equal(s.orders[0].triggered, true);
  await refused(api.modifyOrder(a, { orderId: r.order.id, price: 66600 }), /has triggered and cannot be changed/);
  await move(66000);
  assert.equal(await posQty(a), 0.1);
});

test('chase: rests at the bid, follows it, holds at the max distance, is never moved by hand', async () => {
  const a = await mkAcct();
  await refused(order(a, { type: 'chase', tp: 66000 }), /cannot carry a take profit/);
  await refused(order(a, { type: 'chase', chase: { maxPct: 11 } }), /max chase distance/);
  const r = await order(a, { type: 'chase', chase: { maxPct: 1, ttlSec: 120 } });
  assert.deepEqual([r.order.type, r.order.px, r.order.status, r.order.chase.ttlSec, r.order.chase.limit], ['limit', 64999.9, 'open', 120, 65649.9]);
  await move(65300);
  assert.equal((await openRows(a))[0].limitPrice, '65299.9');
  await move(66000);
  assert.equal((await openRows(a))[0].limitPrice, '65649.9');
  await refused(api.modifyOrder(a, { orderId: r.order.id, price: 65000 }), /moves its own price/);
  await api.cancel(a, r.order.id);
});

test('per-order max slippage goes to the engine, never wider than the account, and a thin book is refused', async () => {
  const a = await mkAcct();
  await order(a, { slip: 10 });
  const sent = (await engGet(a, '/orders', { limit: 10 }))[0];
  assert.equal(sent.slippageRate, '0.05');
  await order(a, { slip: 0.5 });
  assert.equal((await engGet(a, '/orders', { limit: 10 }))[0].slippageRate, '0.005');
  F.state.instrument(BTC).depth = 0.01;
  try { await refused(order(a, { slip: 0.5 }), /within your max slippage/); } finally { F.state.instrument(BTC).depth = null; }
  await refused(order(a, { slip: 20 }), /between 0.1% and 10%/);
});

test('leverage: changed on the engine, shown on the account, refused over the cap', async () => {
  const a = await mkAcct();
  assert.deepEqual(await api.setLeverage(a, { market: 'BTC-PERP', lev: 4 }), { market: 'BTC-PERP', lev: 4 });
  assert.equal((await engGet(a, '')).workingLeverage[BTC], 4);
  await order(a, {});
  const s = await api.state(a); assert.equal(s.sum.positions[0].lev, 4); assert.equal(s.acct.lev['BTC-PERP'], 4);
  await refused(api.setLeverage(a, { market: 'BTC-PERP', lev: 50 }), /from 1 to 10/);
  await refused(api.setLeverage(a, { market: 'BTC-PERP', lev: 2.5 }), /whole leverage/);
});

test('take profit levels: three with a shared stop, shown waiting then as levels; stop cannot be moved alone', async () => {
  const a = await mkAcct();
  const tps = [{ px: 66000, pct: 25 }, { px: 67000, pct: 25 }, { px: 68000, pct: 50 }];
  await refused(order(a, { tps }), /Add a stop loss price/);
  await refused(order(a, { tps, sl: 64000, beAfterTp1: true }), /not available/);
  await refused(order(a, { tps: [{ px: 66000, pct: 60 }, { px: 67000, pct: 30 }], sl: 64000 }), /add up to 100%/);
  const entry = await order(a, { type: 'limit', px: 64900, tps, sl: 64000 });
  let s = await api.state(a);
  assert.deepEqual(s.orders.filter((x) => x.status === 'waiting').map((x) => [x.type, x.trig, x.leg ? x.leg.no : 0]), [['tp', 66000, 1], ['tp', 67000, 2], ['tp', 68000, 3], ['sl', 64000, 0]]);
  await move(64800);
  s = await api.state(a);
  const levels = s.orders.filter((x) => x.type === 'tp');
  assert.deepEqual(levels.map((x) => [x.trig, x.sz, x.leg.no, x.leg.pct]).sort(), [[66000, 0.025, 1, 25], [67000, 0.025, 2, 25], [68000, 0.05, 3, 50]]);
  const stop = s.orders.find((x) => x.type === 'sl');
  assert.deepEqual([stop.trig, stop.sz], [64000, null]);
  await refused(api.setPositionTpSl(a, { market: 'BTC-PERP', sl: 64500 }), /share this stop loss/);
  await refused(api.modifyOrder(a, { orderId: stop.id, trigger: 64500 }), /cannot be moved/);
  await refused(order(a, { tps, sl: 64000 }), /already has take profit levels/);
  // TP1 fills: the stop shrinks with it, and nothing is "resized"
  await move(66050);
  assert.equal(await posQty(a), 0.075);
  assert.equal((await api.syncTpSl(a, BTC, 'fill')).skip, 'levels');
  // a new take profit and stop replace the levels with one pair for the whole position
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 69000, sl: 65000 });
  await sleep(20);
  const rows = await openRows(a);
  assert.deepEqual(rows.map((x) => [x.type, x.qty]).sort(), [['LIMIT', '0.075'], ['STOP_MARKET', '0.075']]);
  assert.ok(entry.order.id);
});

test('OCO on a position: one order group; one leg fills, the other goes', async () => {
  const a = await mkAcct(); await order(a, {});
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 66000, sl: 64000 });
  const rows = await openRows(a); assert.equal(new Set(rows.map((x) => x.ocoGroup)).size, 1); assert.equal(rows.length, 2);
  await move(66100);
  assert.equal(await posQty(a), 0); assert.equal((await openRows(a)).length, 0);
});

test('trailing stop on a position: follows the mark, never back, survives a TP change and an add, closes all', async () => {
  const a = await mkAcct(); await order(a, {});
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 70000, sl: 64000 });
  await refused(api.setPositionTpSl(a, { market: 'BTC-PERP', sl: 64000, trail: { by: 'pct', value: 1 } }), /not both/);
  await refused(api.setPositionTpSl(a, { market: 'BTC-PERP', trail: { by: 'pct', value: 1, activation: 66000 } }), /activation price is not available/);
  await api.setPositionTpSl(a, { market: 'BTC-PERP', trail: { by: 'px', value: 500 } });
  await sleep(20);
  let rows = await openRows(a);
  assert.deepEqual(rows.map((x) => x.type).sort(), ['LIMIT', 'TRAILING_STOP'], 'the fixed stop is replaced, the take profit stays');
  await move(66000); await move(65800);
  let s = await api.state(a);
  let sl = s.orders.find((x) => x.type === 'sl');
  assert.deepEqual([sl.trig, sl.sz, sl.trail.by, sl.trail.value, sl.trail.best], [65500, null, 'px', 500, 66000]);
  await refused(api.modifyOrder(a, { orderId: sl.id, trigger: 65000 }), /moves by itself/);
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 71000 });
  await sleep(20);
  rows = await openRows(a);
  assert.equal(rows.find((x) => x.type === 'TRAILING_STOP').stopPrice, '65500', 'kept its place');
  assert.equal(rows.find((x) => x.type === 'LIMIT').limitPrice, '71000');
  // an add: a second trailing stop for the added size; the screen shows the first
  await order(a, { sz: 0.05 });
  await sleep(30);
  rows = await openRows(a);
  assert.deepEqual(rows.filter((x) => x.type === 'TRAILING_STOP').map((x) => +x.qty).sort(), [0.05, 0.1]);
  s = await api.state(a);
  assert.equal(s.orders.filter((x) => x.type === 'sl').length, 1); assert.equal(s.orders.find((x) => x.type === 'sl').trig, 65500);
  await move(65000);
  assert.equal(await posQty(a), 0); assert.equal((await openRows(a)).length, 0);
  // removing it (the screen's cancel of the position's stop loss)
  await order(a, {});
  await api.setPositionTpSl(a, { market: 'BTC-PERP', trail: { by: 'pct', value: 1 } });
  await api.setPositionTpSl(a, { market: 'BTC-PERP', sl: null });
  await sleep(20);
  assert.equal((await openRows(a)).length, 0);
});

test('50 open orders include the places held for waiting take profit and stop loss', async () => {
  const a = await mkAcct({ orderPolicy: { maxOpenOrders: 4, marketSlippageRate: '0.05' } });
  await order(a, { type: 'limit', px: 60000, sz: 0.01, tp: 70000, sl: 59000 });
  await refused(order(a, { type: 'limit', px: 60000, sz: 0.01, tp: 70000, sl: 59000 }), /counting the take profit and stop loss places/);
});

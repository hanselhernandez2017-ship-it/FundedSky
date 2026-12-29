#!/usr/bin/env node
// Position TP / SL on Paper Trading Engine accounts (server/pte/tradeapi.js): the legs follow the position's size after every fill
// (market add, a bracket followed by an add, a resting limit that fills later via the ingester's afterFills, a partial close), a
// failed resize is told to the trader (bell + audit), a TP / SL save tries every old leg and reports what is left, and an order
// recovered after a 500 is read to its final state. In-process: the fake engine (tools/dev/pte-fake) on a free 127.0.0.1 port and
// tradeapi.create() with stand-ins for our market list, engine settings, database and audit. No database, nothing leaves 127.0.0.1.
//
//   node --test tools/qa/pte_tpsl.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const R = require('../../server/rules');

let F; let client; let T; let api; let rowNow = null; const watched = [];
const notes = []; const audits = [];
const BTC = 'BTCUSDT-PERP';
const INS = { 'BTC-PERP': { id: 'BTC-PERP', pteId: BTC, label: 'BTC-PERP', step: '0.001', tick: '0.1', minQty: 0.001, maxLev: 100, mmr: 0.005 },
  'ETH-PERP': { id: 'ETH-PERP', pteId: 'ETHUSDT-PERP', label: 'ETH-PERP', step: '0.001', tick: '0.01', minQty: 0.001, maxLev: 100, mmr: 0.005 } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => 'qa' + crypto.randomBytes(8).toString('hex');
const fake = (p, b) => fetch(F.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) }).then((r) => r.json());
const mark = () => F.state.mark(BTC);

let uid = 900;
async function mkAcct() {
  uid++;
  const ext = 'fs-QA-TPSL-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  await client.call('POST', '/v1/accounts', { as: { role: 'platform', subject: 'fs-backend' }, read: false, body: { accountId: ext, traderId: 'u' + uid, initialBalance: '100000', config: { maxLeverage: 10, makerFeeRate: '0.00015', takerFeeRate: '0.00045', phase: 'challenge-1', dailyLossRate: '0.5', maxDrawdownRate: '0.6', profitTargetRate: '0.9' } } });
  const rules = { v: 1, mode: 'perps', kind: 'eval', start: 100000, target: 8000, dll: 3000, maxLoss: 6000, ddType: 'static', dllMode: 'breach', lev: { ...R.PERPS_LEV }, top10: R.PERPS_TOP10.slice(), oiPct: 1 };
  return { id: uid, user_id: uid, engine: 'pte', ext_id: ext, kind: 'eval', status: 'active', start_balance: 100000, balance: 100000, rules };
}
const engGet = async (a, s, query) => (await client.call('GET', '/v1/accounts/' + a.ext_id + (s || ''), { as: { role: 'trader', subject: 'u' + a.user_id }, query })).data;
async function legs(a) {
  const open = await engGet(a, '/orders', { status: 'OPEN', limit: 200 });
  const L = open.filter((x) => x.status === 'OPEN' && x.reduceOnly && /:(tp|sl)$/.test(x.clientOrderId));
  return { tp: L.filter((x) => /:tp$/.test(x.clientOrderId)), sl: L.filter((x) => /:sl$/.test(x.clientOrderId)) };
}
const posQty = async (a) => { const acc = await engGet(a, ''); const p = (acc.positions || []).find((x) => x.instrumentId === BTC); return p ? +p.qty : 0; };
const rem = (x) => +x.qty - +(x.filledQty || 0);
const buy = (a, sz, extra) => api.placeOrder(a, Object.assign({ cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'market', sz }, extra || {}));
// one pair, each leg covering the whole position
async function onePairCovers(a, want) {
  await sleep(30);
  const L = await legs(a); const q = await posQty(a);
  assert.equal(q, want, 'position size');
  assert.equal(L.tp.length, 1, 'one take profit leg: ' + L.tp.map((x) => x.clientOrderId + '=' + rem(x)).join(','));
  assert.equal(L.sl.length, 1, 'one stop loss leg: ' + L.sl.map((x) => x.clientOrderId + '=' + rem(x)).join(','));
  assert.ok(Math.abs(rem(L.tp[0]) - want) < 1e-9, 'tp covers ' + rem(L.tp[0]));
  assert.ok(Math.abs(rem(L.sl[0]) - want) < 1e-9, 'sl covers ' + rem(L.sl[0]));
  return L;
}

test.before(async () => {
  F = await require('../dev/pte-fake/server').start({ port: 0, delayMs: 0 });
  process.env.PTE_BASE = F.url;
  client = require('../../server/pte/client');
  client.configure({ log: () => {} });
  client.setCredentials(async () => ({ gatewayUrl: '', apiKey: 'pte_test_key', apiSecret: 'pte_test_secret' }));
  T = require('../../server/pte/tradeapi');
  api = T.create({
    client: () => client,
    market: () => ({ ready: async () => {}, has: (id) => !!INS[id], instrument: (id) => INS[id] || null, quote: () => ({ mark: mark(), mid: mark(), midAt: Date.now() }), ticker: async () => null,
      watch: (id) => { watched.push(id); return () => { watched.splice(watched.indexOf(id), 1); }; }, mids: () => ({ 'BTC-PERP': mark() }), check: () => {} }),
    feed: () => ({ instrument: (id) => (id === 'BTC-PERP' ? { id, sym: 'BTC', cat: 'crypto', maxLev: 50 } : null), quote: () => ({ oi: 1e6, mark: mark() }) }),
    eng: () => ({ controls: async () => ({ markets: {} }), config: async () => ({ maxOpenOrders: 50, minNotional: 10, takerBps: 4.5, makerBps: 1.5, thinOiPct: 0 }), statusNow: () => 'open', marketMaxLev: () => 20, thinOf: () => null, marketStatus: () => ({}) }),
    db: () => ({ one: async (sql) => (/FROM trade_accounts/.test(sql) ? rowNow : null) }),
    api: () => ({ gate: () => {}, reasonOf: () => null }),
    audit: async (actor, action, target, meta) => { audits.push({ action, target, meta }); },
    notify: async (userId, title, body) => { notes.push({ userId, title, body }); },
    settleMs: 400, pollMs: 10, syncWaitMs: 200, warnEveryMs: 0, cancelTtlMs: 1500
  });
});
test.after(() => { if (F) F.stop(); });
test.beforeEach(async () => { notes.length = 0; audits.length = 0; await fake('/_fake/mark', { instrumentId: BTC, price: 65000 }); });

test('1: a market add resizes the position TP / SL to the whole position; the stop then closes all of it', async () => {
  const a = await mkAcct();
  assert.equal((await buy(a, 0.1)).order.status, 'filled');
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 70000, sl: 60000 });
  await onePairCovers(a, 0.1);
  const r = await buy(a, 0.2);
  assert.equal(r.order.status, 'filled');
  const L = await onePairCovers(a, 0.3);
  assert.equal(+L.sl[0].stopPrice, 60000); assert.equal(+L.tp[0].limitPrice, 70000);
  assert.ok(audits.some((x) => x.action === 'trade.pte.tpsl_resize' && x.meta.qty === 0.3));
  assert.equal(notes.length, 0, 'no bell when the resize worked');
  // idempotent: another check changes nothing
  const again = await api.syncTpSl(a, BTC, 'test');
  assert.equal(again.changed, false);
  await onePairCovers(a, 0.3);
  // the stop fires: the whole position closes, nothing is left behind
  await fake('/_fake/mark', { instrumentId: BTC, price: 59000 }); await sleep(30);
  assert.equal(await posQty(a), 0);
  const left = await legs(a); assert.equal(left.tp.length + left.sl.length, 0);
});

test('1: an entry bracket followed by an add covers the whole position at the bracket prices', async () => {
  const a = await mkAcct();
  await buy(a, 0.1, { tp: 71000, sl: 61000 }); await sleep(20);
  await onePairCovers(a, 0.1);
  await buy(a, 0.2);
  const L = await onePairCovers(a, 0.3);
  assert.equal(+L.sl[0].stopPrice, 61000); assert.equal(+L.tp[0].limitPrice, 71000);
  assert.ok(L.sl[0].clientOrderId.startsWith(T.POS), 'replaced by a position OCO');
});

test('1: a resting limit that fills later is resized by afterFills (the ingester); a partial close shrinks the pair', async () => {
  const a = await mkAcct();
  await buy(a, 0.1);
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 70000, sl: 60000 });
  const lim = await api.placeOrder(a, { cid: cid(), market: 'BTC-PERP', side: 'buy', type: 'limit', px: 64000, sz: 0.2 });
  assert.equal(lim.order.status, 'open');
  await sleep(20);
  await fake('/_fake/mark', { instrumentId: BTC, price: 63900 }); await sleep(20);
  assert.equal(await posQty(a), 0.3);
  // before the ingester runs, the legs still cover only the first 0.1 (the bug)
  const before = await legs(a); assert.ok(Math.abs(rem(before.sl[0]) - 0.1) < 1e-9);
  const out = await api.afterFills(a, [BTC]);
  assert.equal(out[0].changed, true);
  await onePairCovers(a, 0.3);
  // a partial close by a reduce-only market order: the pair follows the smaller position
  const c = await api.placeOrder(a, { cid: cid(), market: 'BTC-PERP', side: 'sell', type: 'market', sz: 0.1, reduceOnly: true });
  assert.equal(c.order.status, 'filled');
  await onePairCovers(a, 0.2);
  // afterFills for an account that is not on the engine does nothing
  assert.deepEqual(await api.afterFills(Object.assign({}, a, { engine: null }), [BTC]), []);
});

test('1: a resize the engine refuses or does not confirm is told to the trader; the old legs stay', async () => {
  const a = await mkAcct();
  await buy(a, 0.1);
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 70000, sl: 60000 });
  await fake('/_fake/next', { status: 409, method: 'POST', path: '/orders/oco', commit: false, code: 'TRADING_PAUSED' });
  await buy(a, 0.2);
  await sleep(30);
  let L = await legs(a);
  assert.equal(L.sl.length, 1); assert.ok(Math.abs(rem(L.sl[0]) - 0.1) < 1e-9, 'old stop kept');
  assert.equal(notes.length, 1); assert.equal(notes[0].title, 'Take Profit / Stop Loss Not Resized'); assert.equal(notes[0].userId, a.user_id);
  assert.ok(audits.some((x) => x.action === 'trade.pte.tpsl_resize_failed' && x.meta.code === 'TRADING_PAUSED'));
  // an answer that never arrives (500, not run): not confirmed -> told, old legs kept; the next check fixes it
  await fake('/_fake/next', { status: 500, method: 'POST', path: '/orders/oco', commit: false });
  const r = await api.syncTpSl(a, BTC, 'test');
  assert.equal(r.failed, 'UNCONFIRMED'); assert.equal(notes.length, 2);
  assert.match(notes[1].body, /did not confirm the resized take profit and stop loss/); assert.doesNotMatch(notes[1].body, /may or may not|still cover only part/);
  L = await legs(a); assert.equal(L.sl.length, 1);
  assert.equal((await api.syncTpSl(a, BTC, 'test')).changed, true);
  await onePairCovers(a, 0.3);
});

test('3: a market order recovered after a 500 is read to its final state (filled), not shown as resting', async () => {
  const a = await mkAcct();
  await fake('/_fake/next', { status: 500, method: 'POST', path: '/orders', commit: true });
  const r = await buy(a, 0.05);
  assert.equal(r.order.status, 'filled');
  assert.ok(Math.abs(r.order.filled - 0.05) < 1e-9);
  assert.ok(r.fills.length >= 1);
  // a dropped connection after the order ran: the same
  await fake('/_fake/next', { status: 'drop', method: 'POST', path: '/orders', commit: true });
  const d = await buy(a, 0.05);
  assert.equal(d.order.status, 'filled');
  // a 202 that never ran stays pending (Trade 2 shows Waiting for the Trading Engine)
  await fake('/_fake/next', { status: 202, method: 'POST', path: '/orders', commit: false });
  const p = await buy(a, 0.05);
  assert.equal(p.pending, true);
});

test('4: a failed cancel during a TP / SL replacement still cancels the other legs and reports what is left', async () => {
  const a = await mkAcct();
  await buy(a, 0.1);
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 70000, sl: 60000 });
  const old = await legs(a);
  // removing the take profit replaces the pair with a stop-only OCO; the first DELETE (the old tp) fails
  await fake('/_fake/next', { status: 500, method: 'DELETE', commit: false });
  const r = await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: null });
  assert.equal(r.ok, true);
  assert.deepEqual(r.left, [old.tp[0].clientOrderId]);
  assert.match(r.warning, /could not cancel an old order on your BTC-PERP position \(take profit at \$70,000\.00\)/);
  await sleep(30);
  const L = await legs(a);
  assert.ok(!L.sl.some((x) => x.clientOrderId === old.sl[0].clientOrderId), 'the old stop loss was still cancelled');
  assert.equal(L.sl.length, 1); assert.ok(L.sl[0].clientOrderId.startsWith(T.POS));
  assert.equal(notes.length, 1); assert.equal(notes[0].title, 'Old Take Profit / Stop Loss Still Open');
  assert.ok(audits.some((x) => x.action === 'trade.pte.tpsl_left'));
  // the next save cleans it up: one stop, no take profit
  const r2 = await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: null, sl: 60500 });
  assert.equal(r2.left, undefined);
  await sleep(30);
  const L2 = await legs(a); assert.equal(L2.tp.length, 0); assert.equal(L2.sl.length, 1); assert.equal(+L2.sl[0].stopPrice, 60500);
});

test('4: two old legs that cannot be cancelled: plural wording and both prices as money', async () => {
  const a = await mkAcct();
  await buy(a, 0.1);
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 97000.5, sl: 60000 });
  // the add places a new pair for the whole position; both old legs fail to cancel
  await fake('/_fake/next', { status: 500, method: 'DELETE', commit: false });
  await fake('/_fake/next', { status: 500, method: 'DELETE', commit: false });
  await buy(a, 0.2);
  await sleep(30);
  assert.equal(notes.length, 1); assert.equal(notes[0].title, 'Old Take Profit / Stop Loss Still Open');
  assert.match(notes[0].body, /^We could not cancel 2 old orders on your BTC-PERP position \(.*\$97,000\.50.*\)\. They can still fill\./);
});

test('live figures: an order switches the stream to an at-once read; P&L and Daily Loss Left follow the mark every second', async () => {
  const a = Object.assign(await mkAcct(), { day_start_equity: 100000, day_start_at: new Date().toISOString() }); rowNow = a;
  const out = []; const res = { writeHead() {}, write(x) { out.push(String(x)); return true; }, end() {} };
  const S = { timers: [] }; const req = { query: { m: 'ETH-PERP' } };
  const acctEvents = () => out.filter((x) => x.startsWith('event: acct')).map((x) => JSON.parse(x.split('data: ')[1]));
  const stop = api.stream(req, res, a, S);
  try {
    await sleep(300);
    const n0 = acctEvents().length; assert.ok(n0 >= 1, 'first state on open');
    assert.equal(acctEvents()[n0 - 1].sum.positions.length, 0);
    // an order over HTTP: the stream reads the account at once (not after 15 s)
    await buy(a, 0.1);
    await sleep(250);
    const ev = acctEvents(); const st1 = ev[ev.length - 1];
    assert.ok(ev.length > n0, 'pushed after the order');
    assert.equal(st1.sum.positions.length, 1);
    assert.ok(watched.includes('ETH-PERP') && watched.includes('BTC-PERP'), 'the held market is watched for its mark although another market is on screen');
    // the mark moves: within about a second the position P&L, equity and Daily Loss Left follow, without waiting for a full read
    const left0 = st1.acct.left.daily; const entry = st1.sum.positions[0].entry;
    await fake('/_fake/mark', { instrumentId: BTC, price: 64000 });
    await sleep(1150);
    const st2 = acctEvents().pop();
    const p = st2.sum.positions[0];
    assert.equal(p.mark, 64000);
    assert.ok(Math.abs(p.upnl - 0.1 * (64000 - entry)) < 1e-6, 'upnl at the new mark');
    assert.ok(st2.acct.left.daily < left0 - 90, 'daily loss left moved with the mark: ' + left0 + ' -> ' + st2.acct.left.daily);
    assert.ok(Math.abs((st1.sum.equity - st2.sum.equity) - (st1.sum.upnl - st2.sum.upnl)) < 1e-6, 'equity moved by the P&L move only');
    // remark with no movement: nothing to send
    assert.equal(api.remark(a, st2), null);
  } finally { stop(); for (const t of S.timers) clearInterval(t); rowNow = null; }
  assert.equal(watched.length, 0, 'watchers released on close');
});

test('cancel all waits for a running TP / SL resize: no fresh OCO comes back; cancel marks expire on their own', async () => {
  const a = await mkAcct();
  await buy(a, 0.1);
  await api.setPositionTpSl(a, { market: 'BTC-PERP', tp: 70000, sl: 60000 });
  // an add straight on the engine (as a resting order filling later would be): the legs now cover only 0.1 of 0.3
  await client.call('POST', '/v1/accounts/' + a.ext_id + '/orders', { as: { role: 'trader', subject: 'u' + a.user_id }, read: false, body: { clientOrderId: cid(), instrumentId: BTC, side: 'BUY', type: 'MARKET', qty: '0.2' } });
  await sleep(30);
  assert.equal(await posQty(a), 0.3);
  const [sy, ca] = await Promise.all([api.syncTpSl(a, BTC, 'test'), api.cancelAll(a)]);
  assert.equal(sy.changed, true, 'the resize ran first');
  assert.ok(ca.cancelled >= 2, 'cancel all cancelled the new pair too: ' + ca.cancelled);
  await sleep(40);
  const L = await legs(a); assert.equal(L.tp.length + L.sl.length, 0, 'no TP / SL left after Cancel All');
  assert.ok(api._cancellingSize() > 0);
  await sleep(1600);
  assert.equal(api._cancellingSize(), 0, 'cancel marks removed after cancelTtlMs');
});

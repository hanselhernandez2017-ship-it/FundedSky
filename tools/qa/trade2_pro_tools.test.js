#!/usr/bin/env node
// Trade 2 trading tools: keyboard shortcut rules (web/trade2/src/shell/hotkeys.js), what Flatten All sends
// (shell/flatten-run.js), what the cancel hotkey cancels (shell/cancel-run.js) and the CSV export (portfolio/csv.js). Pure logic with a fake engine, no server or database:
//
//   node --test tools/qa/trade2_pro_tools.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = (f) => import(pathToFileURL(path.join(__dirname, '../../web/trade2/src', f)).href);
const ev = (key, code, m = {}) => ({ key, code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...m });

test('key presses read as bindings', async () => {
  const H = await load('shell/hotkeys.js');
  assert.equal(H.combo(ev('B', 'KeyB', { shiftKey: true })), 'Shift+B');
  assert.equal(H.combo(ev('\u00c5', 'KeyA', { shiftKey: true, altKey: true })), 'Shift+Alt+A');
  assert.equal(H.combo(ev('k', 'KeyK', { metaKey: true })), 'Ctrl+K');
  assert.equal(H.combo(ev('/', 'Digit7', { shiftKey: true })), '/');
  assert.equal(H.combo(ev('?', 'Slash', { shiftKey: true })), '?');
  assert.equal(H.combo(ev('!', 'Digit1', { shiftKey: true })), 'Shift+1');
  assert.equal(H.combo(ev('Shift', 'ShiftLeft', { shiftKey: true })), '');
  assert.deepEqual(H.parts('Shift+Alt+X'), ['Shift', 'Alt', 'X']);
});

test('defaults are unchanged and unique', async () => {
  const H = await load('shell/hotkeys.js');
  const map = H.bindings({});
  assert.deepEqual([map.buy, map.sell, map.close, map.cancel, map.search, map.search2], ['Shift+B', 'Shift+S', 'Shift+C', 'Shift+X', '/', 'Ctrl+K']);
  /* one Close All: no second close-everything action */
  assert.equal(H.action('closeall'), null);
  assert.equal(map.flatten, 'Shift+Alt+A');
  const used = Object.values(map).filter(Boolean);
  assert.equal(new Set(used).size, used.length);
  for (const a of H.ACTIONS) if (a.def) assert.equal(H.check({}, a.id, a.def), null, a.id);
});

test('conflicts, reserved keys and the modifier rule', async () => {
  const H = await load('shell/hotkeys.js');
  assert.equal(H.check({}, 'reverse', 'Shift+B').type, 'used');
  assert.equal(H.check({}, 'reverse', 'Shift+B').with, 'buy');
  assert.equal(H.check({}, 'buy', 'B').type, 'modifier');
  assert.equal(H.check({}, 'buy', 'Ctrl+B').type, 'modifier');
  for (const k of ['?', 'Escape', 'Enter', 'Alt+R', 'Shift+Alt+F', 'Ctrl+Z', 'Ctrl+W', '5', 'ArrowUp']) assert.equal(H.check({}, 'search', k).type, 'reserved', k);
  assert.equal(H.check({}, 'tf:1h', 'H'), null);
});

test('assigning takes the key from its old action; a reset to the default is not saved', async () => {
  const H = await load('shell/hotkeys.js');
  const a = H.assign({}, 'reverse', 'Shift+B');
  assert.deepEqual(a, { buy: '', reverse: 'Shift+B' });
  const map = H.bindings(a);
  assert.equal(map.buy, '');
  assert.equal(map.reverse, 'Shift+B');
  assert.deepEqual(H.assign(a, 'buy', 'Shift+B'), {});
  assert.deepEqual(H.assign({}, 'sell', ''), { sell: '' });
  assert.equal(H.bindings({ sell: '' }).sell, '');
});

test('saved maps are cleaned: unknown actions, unsafe keys and doubles cannot send orders', async () => {
  const H = await load('shell/hotkeys.js');
  assert.deepEqual(H.sanitize({ nope: 'Shift+Q', buy: 'B', sell: 'Ctrl+W', close: 5, cancel: 'Shift+Y' }), { cancel: 'Shift+Y' });
  const map = H.bindings({ reverse: 'Shift+Y', breakeven: 'Shift+Y' });
  assert.equal([map.reverse, map.breakeven].filter((x) => x === 'Shift+Y').length, 1);
  assert.deepEqual(H.sanitize(null), {});
});

/* a small engine: closes succeed unless the market is in `fail`; a position's TP / SL goes with it */
function fake({ positions = [], orders = [], fail = {}, pending = [] } = {}) {
  let P = positions.slice();
  let O = orders.slice();
  const calls = [];
  return {
    calls,
    left: () => ({ positions: P.map((p) => p.market), orders: O.map((o) => o.id) }),
    getPositions: async () => P.slice(),
    getOpenOrders: async () => O.slice(),
    async cancelOrder({ orderId }) { calls.push('cancel ' + orderId); O = O.filter((o) => o.id !== orderId); return { ok: true }; },
    async cancelAll({ market }) { calls.push('cancelAll ' + (market || '*')); O = O.filter((o) => market && o.market !== market); return { ok: true }; },
    async closeOne(market) { P = P.filter((p) => p.market !== market); },
    async closeAll() {
      calls.push('closeAll');
      const results = P.map((p) => (fail[p.market] ? { market: p.market, ok: false, message: fail[p.market] } : { market: p.market, ok: true, pending: pending.includes(p.market) }));
      P = P.filter((p) => fail[p.market] || pending.includes(p.market));
      O = O.filter((o) => !(o.wholePosition && !P.some((p) => p.market === o.market)));
      return { ok: results.every((r) => r.ok), results };
    }
  };
}
const pos = (market, side = 'long') => ({ market, side });
const limit = (id, market, side = 'buy') => ({ id, market, side, type: 'limit', reduceOnly: false });
const stop = (market) => ({ id: 'sl:' + market, market, type: 'stop-loss', reduceOnly: true, wholePosition: true });

test('cancel hotkey: only the counted orders go; Take Profit, Stop Loss and take profit levels stay', async () => {
  const C = await load('shell/cancel-run.js');
  const level = { id: 'L1', market: 'BTC-USD', side: 'sell', type: 'take-profit', reduceOnly: true, leg: { no: 1, pct: 50 } };
  const fixed = { id: 'w', market: 'BTC-USD', type: 'stop-loss', noCancel: true };
  const e = fake({ positions: [pos('BTC-USD')], orders: [limit('1', 'BTC-USD'), stop('BTC-USD'), level, fixed, limit('2', 'BTC-USD', 'sell'), limit('3', 'ETH-USD')] });
  const list = C.hotCancellable(await e.getOpenOrders(), 'BTC-USD');
  assert.deepEqual(list.map((o) => o.id), ['1', '2']);
  const r = await C.runCancel(e, 'a', list);
  assert.deepEqual(e.calls, ['cancel 1', 'cancel 2']);
  assert.deepEqual(e.left().orders, ['sl:BTC-USD', 'L1', 'w', '3']);
  assert.deepEqual([r.cancelled, r.pending, r.results], [2, false, []]);
});

test('cancel hotkey: a failed cancel is reported and the rest still go', async () => {
  const C = await load('shell/cancel-run.js');
  const engine = { cancelOrder: async ({ orderId }) => { if (orderId === '1') return { ok: false, message: 'That order is already filled.' }; if (orderId === '2') throw new Error('offline'); return { ok: true }; } };
  const r = await C.runCancel(engine, 'a', [limit('1', 'BTC-USD'), limit('2', 'BTC-USD'), limit('3', 'BTC-USD')]);
  assert.equal(r.cancelled, 1);
  assert.deepEqual(r.results.map((x) => x.message), ['That order is already filled.', 'No connection. Check your positions and open orders before trying again.']);
});

test('flatten: orders only is one cancel-all', async () => {
  const F = await load('shell/flatten-run.js');
  const e = fake({ orders: [limit('1', 'BTC-USD'), limit('2', 'ETH-USD')] });
  const r = await F.runFlatten(e, 'a', { delay: 0 });
  assert.deepEqual(e.calls, ['cancelAll *']);
  assert.deepEqual([r.closed, r.cancelled, r.ordersLeft, r.stillOpen.length], [0, 2, 0, 0]);
});

test('flatten: entries first, then positions, then what is left', async () => {
  const F = await load('shell/flatten-run.js');
  const e = fake({ positions: [pos('BTC-USD')], orders: [limit('1', 'ETH-USD'), stop('BTC-USD'), { id: '3', market: 'SOL-USD', type: 'limit', reduceOnly: true }] });
  const r = await F.runFlatten(e, 'a', { delay: 0 });
  assert.deepEqual(e.calls, ['cancel 1', 'closeAll', 'cancelAll *']);
  assert.deepEqual(e.left(), { positions: [], orders: [] });
  assert.deepEqual([r.closed, r.positions, r.cancelled], [1, 1, 3]);
});

test('flatten: a position that will not close keeps its Stop Loss', async () => {
  const F = await load('shell/flatten-run.js');
  const e = fake({ positions: [pos('BTC-USD'), pos('ETH-USD')], orders: [stop('BTC-USD'), stop('ETH-USD'), limit('1', 'BTC-USD'), { id: '9', market: 'SOL-USD', type: 'limit', reduceOnly: true }], fail: { 'ETH-USD': 'Trading is halted.' } });
  const r = await F.runFlatten(e, 'a', { delay: 0 });
  assert.deepEqual(e.left(), { positions: ['ETH-USD'], orders: ['sl:ETH-USD'] });
  assert.ok(!e.calls.includes('cancelAll *'));
  assert.deepEqual(r.stillOpen, [{ market: 'ETH-USD', message: 'Trading is halted.' }]);
  assert.equal(r.kept, true);
  assert.equal(r.closed, 1);
});

test('flatten: an unconfirmed close keeps its Stop Loss too', async () => {
  const F = await load('shell/flatten-run.js');
  const e = fake({ positions: [pos('BTC-USD')], orders: [stop('BTC-USD')], pending: ['BTC-USD'] });
  const r = await F.runFlatten(e, 'a', { delay: 0 });
  assert.deepEqual(e.calls, ['closeAll']);
  assert.deepEqual(r.pending, ['BTC-USD']);
  assert.equal(r.closed, 0);
});

test('flatten: a plain stop against a position stays when the close fails or is not confirmed', async () => {
  const F = await load('shell/flatten-run.js');
  for (const how of [{ fail: { 'BTC-USD': 'No price.' } }, { pending: ['BTC-USD'] }]) {
    const guard = { id: 's', market: 'BTC-USD', side: 'sell', type: 'stop-market', reduceOnly: false };
    const add = limit('1', 'BTC-USD', 'buy');
    const e = fake({ positions: [pos('BTC-USD', 'long')], orders: [guard, add], ...how });
    const r = await F.runFlatten(e, 'a', { delay: 0 });
    assert.deepEqual(e.calls, ['cancel 1', 'closeAll']);
    assert.deepEqual(e.left().orders, ['s']);
    assert.equal(r.kept, true);
    assert.equal(r.closed, 0);
  }
  /* closed: the stop goes with the last sweep. A short is protected by a buy */
  const e = fake({ positions: [pos('BTC-USD', 'short')], orders: [{ id: 's', market: 'BTC-USD', side: 'buy', type: 'stop-limit', reduceOnly: false }] });
  await F.runFlatten(e, 'a', { delay: 0 });
  assert.deepEqual(e.calls, ['closeAll', 'cancelAll *']);
  assert.deepEqual(e.left(), { positions: [], orders: [] });
});

test('flatten: reads are fresh, and an order that filled before its cancel is reported, not called flat', async () => {
  const F = await load('shell/flatten-run.js');
  let filled = false;
  const reads = [];
  const e = {
    getPositions: async (id, o) => { reads.push(!!(o && o.fresh)); return filled ? [pos('BTC-USD')] : []; },
    getOpenOrders: async (id, o) => { reads.push(!!(o && o.fresh)); return filled ? [] : [limit('1', 'BTC-USD')]; },
    cancelAll: async () => { filled = true; return { ok: true }; }
  };
  const r = await F.runFlatten(e, 'a', { delay: 0 });
  assert.ok(reads.length && reads.every(Boolean));
  assert.deepEqual(r.stillOpen.map((x) => x.market), ['BTC-USD']);
  assert.deepEqual([r.positions, r.closed], [1, 0]);
});

test('flatten: one market only closes and cancels that market', async () => {
  const F = await load('shell/flatten-run.js');
  const e = fake({ positions: [pos('BTC-USD'), pos('ETH-USD')], orders: [stop('BTC-USD'), stop('ETH-USD'), limit('1', 'BTC-USD'), limit('2', 'ETH-USD')] });
  e.closePosition = async ({ market }) => { e.calls.push('close ' + market); await e.closeOne(market); return { ok: true }; };
  const r = await F.runFlatten(e, 'a', { delay: 0, market: 'BTC-USD' });
  assert.deepEqual(e.calls, ['cancel 1', 'close BTC-USD', 'cancelAll BTC-USD']);
  assert.deepEqual(e.left(), { positions: ['ETH-USD'], orders: ['sl:ETH-USD', '2'] });
  assert.deepEqual([r.positions, r.closed, r.cancelled, r.ordersLeft, r.stillOpen.length], [1, 1, 2, 0, 0]);
});

test('the server accepts the same key shapes as the app', async () => {
  const H = await load('shell/hotkeys.js');
  const src = require('fs').readFileSync(path.join(__dirname, '../../server/trade/api.js'), 'utf8');
  assert.equal(/const BINDING = \/(.*)\/;/.exec(src)[1], H.VALID.source);
});

test('csv: UTC times, plain numbers, date range and quoting', async () => {
  const C = await load('portfolio/csv.js');
  const t = Date.parse('2026-12-28T23:59:59.000Z');
  const rows = [{ id: '2', orderId: '7', time: t, market: 'BTC-PERP', side: 'sell', direction: 'Close Long', price: 101234.5, size: 0.0000001, fee: -0.5, liquidity: 'taker', realizedPnl: -1234.56, kind: 'order' },
    { id: '1', time: Date.parse('2026-11-01T00:00:00Z'), price: 1, size: 1 }];
  const got = C.inRange('fills', rows, '2026-12-28', '2026-12-28');
  assert.equal(got.length, 1);
  const lines = C.toCsv('fills', got).trim().split('\r\n');
  assert.equal(lines[0], 'Time (UTC),Trade ID,Order ID,Market,Side,Direction,Price,Size,Value,Fee,Liquidity,Realized PnL,Kind');
  assert.equal(lines[1], '2026-12-28T23:59:59.000Z,2,7,BTC-PERP,sell,Close Long,101234.5,0.0000001,0.01012345,-0.5,taker,-1234.56,order');
  const o = C.toCsv('orders', [{ id: '1', reason: '=cmd, "x"', createdAt: t, updatedAt: t }]);
  assert.ok(o.includes('"\'=cmd, ""x"""'));
  assert.equal(C.dayStart('2026-02-30'), null);
  assert.equal(C.plain(null), '');
  const f = C.toCsv('funding', [{ time: t, market: 'BTC-PERP', side: 'long', positionSize: 1.5, rate: 0.0000125, payment: -1.89 }]);
  assert.equal(f.split('\r\n')[1], '2026-12-28T23:59:59.000Z,BTC-PERP,long,1.5,0.0000125,-1.89');
});

test('cancelling one take profit level says what is left open, with no Undo', async () => {
  const L = await load('core/level-text.js');
  const rest = '0.5 BTC now has no take profit. Your other levels and your stop loss stay as they are.';
  assert.deepEqual(L.levelCancelled({ leg: { no: 2 }, filled: 0 }, '0.5', 'BTC', 'Cancelled'), { title: 'Take Profit 2 Cancelled', body: rest });
  const tp1 = { leg: { no: 1 }, filled: 0, then: { breakEven: true } };
  assert.deepEqual(L.levelCancelled(tp1, '0.5', 'BTC', 'Removed'), { title: 'Take Profit 1 Removed', body: rest + ' The stop loss change set for after TP1 will not happen.' });
  assert.equal(L.levelCancelled({ ...tp1, then: null }, '0.5', 'BTC', 'Removed').body, rest);
  /* TP1 has started to fill, so its step has already run */
  assert.equal(L.levelCancelled({ ...tp1, filled: 0.1 }, '0.5', 'BTC', 'Cancelled').body, rest);
});

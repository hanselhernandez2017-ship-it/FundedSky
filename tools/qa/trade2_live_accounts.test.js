#!/usr/bin/env node
// Trade 2 live adapter, account half (web/trade2/src/engine/live/accounts.js): the server's account list rows and engine state()
// mapped to the ENGINE.md shapes. Pure mapping, no server or database:
//
//   node --test tools/qa/trade2_live_accounts.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '../../web/trade2/src/engine/live/accounts.js')).href);

const row = (o = {}) => Object.assign({ id: 26916, label: 'Starter 2-Step 10K Phase 1', kind: 'eval', status: 'active', canTrade: true, reason: null, payLock: null, fsAccount: { id: 'A1', planName: 'Starter Plan' }, start: 10000, balance: 10000, equity: 10000, upnl: 0, positions: 1, orders: 2,
  rules: { lines: { max: 9500, daily: 9700, target: 10800 }, left: { daily: 300, max: 500, target: 800 }, target: 800, dll: 300, maxLoss: 500 }, createdAt: '2026-12-01T00:00:00Z', checksWait: false }, o);
const state = (acct = {}, extra = {}) => Object.assign({
  acct: Object.assign({ id: 26916, kind: 'eval', status: 'active', start: 10000, lev: { 'BTC-PERP': 5 }, checksWait: false, payLock: null, dayStartEquity: 10010, tradingDays: 3, minDays: null,
    rules: { start: 10000, ddType: 'static', dailyLoss: { limit: 300, floor: 9710, left: 290, used: 10, base: 10010, resetsAt: 1798416000000, action: 'breach' }, maxLoss: { limit: 500, floor: 9500, left: 500, used: 0, type: 'static', high: null, locked: null }, profitTarget: { target: 800, line: 10800, left: 800, progress: 0 } } }, acct),
  sum: { balance: 10000, upnl: 0, equity: 10000, used: 100, reserved: 50, maint: 10, free: 9850, positions: [{ market: 'BTC-PERP', sz: 0.01, entry: 90000, mark: 90000, lev: 5, upnl: 0, margin: 180, notional: 900, realized: 0, funding: -0.2, openedAt: '2026-12-27T10:00:00Z', roe: 0, liqPx: null, mmr: 0.0125, maint: 11.25, status: 'open' }] },
  orders: [
    { id: '30', cid: 'pos-sl-1', market: 'BTC-PERP', side: 'sell', type: 'sl', px: null, trig: '85000', sz: null, filled: 0, avg: null, reduceOnly: true, parent: null, status: 'open', at: '2026-12-27T10:00:00Z' },
    { id: '29', cid: 'pos-tp-1', market: 'BTC-PERP', side: 'sell', type: 'tp', px: null, trig: '99000', sz: null, filled: 0, avg: null, reduceOnly: true, parent: null, status: 'open', at: '2026-12-27T10:00:00Z' },
    { id: '28', cid: 'old-tp', market: 'BTC-PERP', side: 'sell', type: 'tp', px: null, trig: '98000', sz: null, filled: 0, avg: null, reduceOnly: true, parent: null, status: 'open', at: '2026-12-27T09:00:00Z' },
    { id: '27', cid: 'ticket-abc~tp', market: 'ETH-PERP', side: 'sell', type: 'tp', px: null, trig: '3500', sz: null, filled: 0, reduceOnly: true, parent: '26', status: 'waiting', at: '2026-12-27T09:00:00Z' },
    { id: '26', cid: 'ticket-abc', market: 'ETH-PERP', side: 'buy', type: 'limit', px: '3000', trig: null, sz: '0.5', filled: 0.1, avg: '3000', reduceOnly: false, parent: null, status: 'open', lev: 10, at: '2026-12-27T09:00:00Z' }
  ], defaultLev: 10 }, extra);

test('account from list row and state: engine rules, day start, trading days, ids', async () => {
  const A = await load();
  const a = A.toAccount(row(), state());
  assert.equal(a.id, 'T26916');
  assert.equal(a.kind, 'evaluation');
  assert.equal(a.phase, '2-step-1');
  assert.equal(a.program, 'Starter Plan');
  assert.equal(a.status, 'active');
  assert.equal(a.marginUsed, 100);
  assert.equal(a.orderMargin, 50);
  assert.equal(a.available, 9850);
  assert.equal(a.dayStartEquity, 10010);
  assert.equal(a.todayPnl, -10);
  assert.equal(a.tradingDays, 3);
  assert.equal(a.minTradingDays, null);
  assert.deepEqual(a.rules.dailyLoss, { limit: 300, used: 10, left: 290, floor: 9710, resetsAt: 1798416000000, stale: false });
  assert.equal(a.rules.maxLoss.floor, 9500);
  assert.equal(a.rules.maxLoss.type, 'static');
  // line and basis from the server (an engine account sends basis 'closed' and equityLeft, server/pte/tradeapi.js rulesOut)
  assert.deepEqual(a.rules.profitTarget, { target: 800, progress: 0, left: 800, line: 10800, basis: 'equity', equityLeft: null });
});

test('rules: null daily loss stays null, trailing type kept, Practice has none, older server falls back to the list lines', async () => {
  const A = await load();
  const s = state({ rules: { dailyLoss: null, maxLoss: { limit: 2000, floor: 50000, left: 300, used: 1700, type: 'trailing' }, profitTarget: null } });
  const a = A.toAccount(row({ kind: 'funded', label: 'Classic 50K Funded' }), s);
  assert.equal(a.rules.dailyLoss, null);
  assert.equal(a.rules.maxLoss.type, 'trailing');
  assert.equal(a.rules.profitTarget, null);
  assert.equal(a.phase, null);
  assert.equal(A.toAccount(row({ kind: 'practice', label: 'Practice', rules: null }), state({ kind: 'practice', rules: null })).rules, null);
  /* a state without acct.rules (before the engine lane): the list row's lines */
  const old = state(); delete old.acct.rules;
  const b = A.toAccount(row(), old);
  assert.equal(b.rules.dailyLoss.floor, 9700);
  assert.equal(b.rules.maxLoss.floor, 9500);
  assert.equal(b.rules.profitTarget.target, 800);
  /* list only, a trailed floor above start - limit reads as trailing */
  const c = A.toAccount(row({ kind: 'funded', rules: { lines: { max: 9700, daily: null, target: null }, left: { max: 300 }, dll: 0, maxLoss: 500, target: null } }), null);
  assert.equal(c.rules.maxLoss.type, 'trailing');
  assert.equal(c.rules.dailyLoss, null);
  assert.equal(c.marginUsed, null);
});

test('status map', async () => {
  const A = await load();
  assert.equal(A.statusOf({ status: 'active', payLock: 'P-1' }), 'payout-review');
  assert.equal(A.statusOf({ status: 'active', checksWait: true }), 'close-only');
  assert.equal(A.statusOf({ status: 'paused' }), 'close-only');
  assert.equal(A.statusOf({ status: 'breached' }), 'breached');
  assert.equal(A.statusOf({ status: 'passed' }), 'passed');
  assert.equal(A.statusOf({ status: 'closed' }), 'halted');
  assert.equal(A.statusOf({ status: 'liquidated' }), 'halted');
  const a = A.toAccount(row({ status: 'active', payLock: 'P-1', reason: 'Trading is paused while your payout P-1 is reviewed.' }), null);
  assert.equal(a.canOpen, false);
  assert.equal(a.canClose, true);
  assert.match(a.statusReason, /payout/);
});

test('positions and orders: tp:/sl: rows, waiting TP on its entry, an older TP keeps its own id', async () => {
  const A = await load();
  const b = A.toBook(state(), 'T26916');
  assert.equal(b.positions.length, 1);
  const p = b.positions[0];
  assert.deepEqual([p.side, p.size, p.tp, p.sl, p.maintenanceMargin, p.marginMode, p.fundingPaid], ['long', 0.01, 99000, 85000, 11.25, 'cross', -0.2]);
  const ids = b.orders.map((o) => o.id);
  assert.deepEqual(ids.slice(0, 2).sort(), ['sl:BTC-PERP', 'tp:BTC-PERP']);
  assert.ok(ids.includes('28'));
  assert.ok(!ids.includes('27'));
  const lim = b.orders.find((o) => o.id === '26');
  assert.deepEqual([lim.price, lim.size, lim.filled, lim.status, lim.tp, lim.clientId], [3000, 0.5, 0.1, 'partially-filled', 3500, 'ticket-abc']);
  const tp = b.orders.find((o) => o.id === 'tp:BTC-PERP');
  assert.deepEqual([tp.type, tp.triggerPrice, tp.size, tp.wholePosition], ['take-profit', 99000, 0.01, true]);
  assert.equal(A.toAccount(row(), state()).ordersCount, b.orders.length);
});

test('fills and funding', async () => {
  const A = await load();
  const f = A.toFill({ id: 9, order: 8, market: 'BTC-PERP', side: 'sell', px: 91000, sz: 0.02, fee: 0.8, liquidity: 'taker', kind: 'tp', realized: 10, at: '2026-12-27T11:00:00Z', direction: 'Close Long', entryPrice: 90000, closedSize: 0.01, leverage: 5 }, 'T1');
  assert.deepEqual([f.id, f.orderId, f.kind, f.direction, f.entryPrice, f.closedSize, f.leverage], ['9', '8', 'take-profit', 'Close Long', 90000, 0.01, 5]);
  const open = A.toFill({ id: 10, order: 8, market: 'BTC-PERP', side: 'buy', px: 91000, sz: 0.02, fee: 0.8, kind: 'trade', realized: 0, at: '2026-12-27T11:00:00Z', direction: 'Open Long', entryPrice: null, closedSize: null, leverage: 5 }, 'T1');
  assert.equal(open.leverage, undefined);
  assert.equal(open.entryPrice, undefined);
  const u = A.toFunding({ id: 3, market: 'ETH-PERP', hour: '2026-12-27T10:00:00Z', rate: 0.0001, oracle: 3000, sz: -0.5, amount: 0.15 }, 'T1');
  assert.deepEqual([u.side, u.positionSize, u.payment, u.time], ['short', 0.5, 0.15, Date.parse('2026-12-27T10:00:00Z')]);
});

const src = (p) => import(pathToFileURL(path.join(__dirname, '../../web/trade2/src', p)).href);

test('live ids read as BTC-USD / NVDA-USD; the market keeps its real id and base', async () => {
  const { pairName } = await src('core/format.js');
  const M = await src('engine/live/markets.js');
  const m = M.toMarket({ id: 'XYZ-NVDA-PERP', sym: 'NVDA', name: 'Nvidia', cat: 'stocks', szDec: 3, maxLev: 4, mid: 181 });
  assert.deepEqual([m.id, m.base, pairName(m.id)], ['XYZ-NVDA-PERP', 'NVDA', 'NVDA-USD']);
  assert.deepEqual(['BTC-PERP', 'NVDA-USD', 'XYZ-XYZ100-PERP'].map(pairName), ['BTC-USD', 'NVDA-USD', 'XYZ100-USD']);
});

test('coin logos and glyphs for live ids', async () => {
  const { coinIcon } = await src('core/coins.js');
  for (const [id, base] of [['BTC-PERP', 'BTC'], ['XYZ-NVDA-PERP', 'NVDA'], ['ETH-USD', 'ETH'], ['XYZ-XYZ100-PERP', 'XYZ100']]) assert.ok(coinIcon(id).includes('data-coin="' + base + '"'), id);
  assert.ok(!coinIcon('BTC-PERP').includes('coin-ic g'));
  /* logo files: every listed coin has its file and every file is listed; prefixes resolve; stocks and dex markets never take one */
  const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..', '..', 'web', 'trade2');
  const listed = /const FILES = new Set\(\('([^']+)'\)/.exec(fs.readFileSync(path.join(root, 'src', 'core', 'coins.js'), 'utf8'))[1].split(' ').sort();
  assert.deepStrictEqual(listed, fs.readdirSync(path.join(root, 'coins')).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4).toUpperCase()).sort());
  for (const [m, file] of [['1INCH-PERP', '1inch'], ['ATOM-PERP', 'atom'], ['1000SAND-PERP', 'sand'], ['POL-PERP', 'matic'], [{ id: 'KSM-PERP', base: 'KSM', category: 'crypto' }, 'ksm']]) assert.ok(coinIcon(m).includes('/static/coins/' + file + '.svg'), file);
  assert.ok(coinIcon({ id: 'kPEPE-PERP', base: 'kPEPE' }).includes('>PE</text>'));
  assert.ok(coinIcon('1000PEPE-PERP').includes('>PE</text>'));
  for (const m of ['XYZ-DASH-PERP', { id: 'XYZ-BTC-PERP', base: 'BTC', category: 'stocks' }, { id: 'ACT-PERP', base: 'ACT' }]) assert.ok(!/<img|#F7931A/.test(coinIcon(m)), JSON.stringify(m));
});

test('engine logos: our CC0 coin logo first, then the engine logo through our route, then the glyph', async () => {
  const { coinIcon, setLogo, logoOf } = await src('core/coins.js');
  const M = await src('engine/live/markets.js');
  const L = (id) => '/api/trade/logo/' + id + '?v=0123456789ab';
  const row = (id, sym, cat, logo) => M.toMarket({ id, sym, name: sym, cat, szDec: 2, maxLev: 10, mid: 10, logo });
  /* only our own route is taken from the market list */
  assert.equal(row('SOL-PERP', 'SOL', 'crypto', L('SOL-PERP')).logo, L('SOL-PERP'));
  for (const bad of ['https://cdn.example.com/sol.png', '//evil.example.com/x', 'javascript:alert(1)', '/api/trade/logo/SOL-PERP"><script>', '/static/x.png', null, 7]) {
    assert.equal(row('SOL-PERP', 'SOL', 'crypto', bad).logo, null, String(bad)); assert.equal(logoOf(bad), null);
  }
  const ext = (html) => (/<img class="ext" src="([^"]+)"/.exec(html) || [])[1] || null;
  /* 1. a coin in our inline set or our files keeps our logo */
  assert.equal(ext(coinIcon(row('BTC-PERP', 'BTC', 'crypto', L('BTC-PERP')))), null);
  assert.ok(!coinIcon(row('BTC-PERP', 'BTC', 'crypto', L('BTC-PERP'))).includes('coin-ic g'));
  const atom = coinIcon(row('ATOM-PERP', 'ATOM', 'crypto', L('ATOM-PERP')));
  assert.ok(atom.includes('/static/coins/atom.svg') && ext(atom) === null);
  /* 2. otherwise the engine logo over the glyph (the glyph stays underneath until it loads, and if it fails) */
  const sol = coinIcon(row('SOL-PERP', 'SOL', 'crypto', L('SOL-PERP')));
  assert.equal(ext(sol), L('SOL-PERP')); assert.ok(sol.includes('coin-ic g ci-cry') && sol.includes('>SO</text>') && sol.includes('loading="lazy"'));
  const nvda = coinIcon(row('XYZ-NVDA-PERP', 'NVDA', 'stocks', L('XYZ-NVDA-PERP')));
  assert.equal(ext(nvda), L('XYZ-NVDA-PERP')); assert.ok(nvda.includes('ci-stk') && nvda.includes('>NV</text>'));
  const gold = coinIcon(row('XYZ-GOLD-PERP', 'GOLD', 'commodities', L('XYZ-GOLD-PERP')));
  assert.equal(ext(gold), L('XYZ-GOLD-PERP'));
  /* a bare id (positions, orders, alerts) finds the logo the market list remembered */
  assert.equal(ext(coinIcon('XYZ-NVDA-PERP')), null);
  setLogo('XYZ-NVDA-PERP', L('XYZ-NVDA-PERP')); setLogo('HYPE-PERP', L('HYPE-PERP'));
  assert.equal(ext(coinIcon('XYZ-NVDA-PERP', 16)), L('XYZ-NVDA-PERP'));
  assert.equal(ext(coinIcon('HYPE-PERP')), L('HYPE-PERP'));
  assert.equal(ext(coinIcon('BTC-PERP')), null);
  setLogo('HYPE-PERP', 'https://cdn.example.com/hype.png');
  assert.equal(ext(coinIcon('HYPE-PERP')), null, 'an outside address clears it');
  setLogo('XYZ-NVDA-PERP', null);
  /* 3. no logo: the glyph, as before */
  assert.ok(!coinIcon(row('XYZ-TSLA-PERP', 'TSLA', 'stocks', null)).includes('<img'));
});

test('competition and funded accounts have no phase', async () => {
  const A = await load();
  const { phaseLabel } = await src('accounts/parts.js');
  const comp = A.toAccount(row({ kind: 'comp', label: 'Weekly Competition' }), null);
  assert.deepEqual([comp.phase, comp.program, phaseLabel(comp)], [null, 'Competition', 'Competition']);
  const funded = A.toAccount(row({ kind: 'funded', label: 'Classic 50K Funded' }), null);
  assert.deepEqual([funded.phase, phaseLabel(funded)], [null, 'Funded']);
});

test('a TP / SL with no size of its own is a whole-position row (order history)', async () => {
  const A = await load();
  const o = A.toOrder({ id: '5', market: 'BTC-PERP', side: 'sell', type: 'sl', trig: '85000', sz: null, filled: 0, status: 'cancelled' }, 'T1');
  assert.equal(o.wholePosition, true);
  assert.equal(A.toOrder({ id: '6', market: 'BTC-PERP', side: 'buy', type: 'limit', px: '1', sz: '2', filled: 0, status: 'open' }, 'T1').wholePosition, undefined);
});

test('caps: absent keeps today\'s capabilities; a PTE account\'s caps replace them', async () => {
  const A = await load();
  const today = { orderTypes: ['market', 'limit'], tif: ['gtc'], marginModes: ['cross'], leverageChange: true, trailingStop: true, tpLevels: true, chase: true,
    noEntryTrail: false, noTrailActivation: false, noAfterTp1: false, levelsNeedSl: false, noChaseTpSl: false, chaseHolds: false };
  assert.deepEqual(A.toCaps(null), today);
  /* any caps object is an engine (PTE) account: no trailing stop unless its caps say so */
  assert.deepEqual(A.toCaps({ orderTypes: [] }), { ...today, trailingStop: false, tpLevels: false, chase: false });
  const pte = { orderTypes: ['market', 'limit', 'stop-market'], tif: ['gtc', 'ioc', 'post-only'], marginModes: ['cross'], leverageChange: false };
  assert.deepEqual(A.toCaps(pte), { ...pte, trailingStop: false, tpLevels: false, chase: false, noEntryTrail: false, noTrailActivation: false, noAfterTp1: false, levelsNeedSl: false, noChaseTpSl: false, chaseHolds: false });
  assert.equal(A.toCaps({ ...pte, trailingStop: true }).trailingStop, true);
  assert.equal(A.toCaps({ ...pte, chase: true }).chase, true, 'chase only when an engine says so');
  const c = A.toOrder({ id: '8', market: 'BTC-PERP', side: 'buy', type: 'limit', px: '99.9', sz: '1', filled: 0, status: 'open', chase: { maxPct: 1, ttlSec: 300, from: 99.9, until: 5, moves: 2 } }, 'T1');
  assert.deepEqual([c.type, c.price, c.chase], ['limit', 99.9, { maxPct: 1, ttlSec: 300, from: 99.9, until: 5, moves: 2 }]);
  const o = A.toOrder({ id: '7', market: 'BTC-PERP', side: 'buy', type: 'stop-market', trig: '95000', sz: '1', filled: 0, tif: 'ioc', status: 'open' }, 'T1');
  assert.deepEqual([o.type, o.triggerPrice, o.tif], ['stop-market', 95000, 'ioc']);
});

test('capabilities follow the selected account, in place; orders are checked against the account they are for', async (t) => {
  const { createAccountData } = await src('engine/live/actions.js');
  const caps = { orderTypes: ['market', 'limit', 'stop-market'], tif: ['gtc', 'ioc', 'post-only'], marginModes: ['cross'], leverageChange: false };
  const sent = [];
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  global.fetch = async (url, o = {}) => {
    if (o.body) sent.push([String(url), JSON.parse(o.body)]);
    const id = +(/acct=(\d+)/.exec(url) || [0, 1])[1];
    const body = String(url).includes('/limits') ? { maxLev: 5 } : String(url).includes('/accounts') ? { accounts: [row({ id: 1 }), row({ id: 2, caps })] }
      : o.body ? { ok: false, code: 'X', message: 'stop here' } : state({ id, ...(id === 2 ? { caps } : {}) });
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const capabilities = { reduceOnly: true };
  const acc = createAccountData({ on() {}, account: () => null, setAccount() {} }, { signedIn: async () => true, capabilities });
  const held = capabilities;
  acc.seed({ accounts: [row({ id: 1 }), row({ id: 2, caps })], account: state({ id: 1 }) });
  assert.deepEqual([held.orderTypes, held.tif, held.leverageChange, held.reduceOnly], [['market', 'limit'], ['gtc'], true, true]);
  await acc.getLeverage({ accountId: 'T2', market: 'BTC-PERP' });
  assert.deepEqual([held.orderTypes, held.tif, held.leverageChange], [caps.orderTypes, caps.tif, false]);
  await acc.getLeverage({ accountId: 'T1', market: 'BTC-PERP' });
  assert.deepEqual([held.orderTypes, held.tif, held.leverageChange], [['market', 'limit'], ['gtc'], true]);

  const stop = { market: 'BTC-PERP', side: 'buy', type: 'stop-market', size: 1, triggerPrice: 95000, tif: 'ioc' };
  assert.equal((await acc.placeOrder({ ...stop, accountId: 'T1' })).code, 'NOT_SUPPORTED');
  assert.equal((await acc.setLeverage({ accountId: 'T2', market: 'BTC-PERP', leverage: 3 })).code, 'NOT_SUPPORTED');
  assert.equal(sent.length, 0);
  await acc.placeOrder({ ...stop, accountId: 'T2', leverage: 3 });
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0][1].type, sent[0][1].trigger, sent[0][1].tif], ['stop-market', 95000, 'ioc']);
});

test('engine account: string order ids are kept, and a waiting TP / SL has no Cancel', async () => {
  const A = await load();
  const o = (id, extra) => Object.assign({ id, cid: id, market: 'BTC-PERP', side: 'sell', type: 'tp', px: null, trig: 99000, sz: 0.01, filled: 0, reduceOnly: true, parent: null, status: 'waiting', at: '2026-12-27T09:00:00Z' }, extra);
  const entry = o('order-abc', { side: 'buy', type: 'limit', px: 90000, trig: null, reduceOnly: false, status: 'open' });
  /* on its entry the waiting leg is a figure on that row; without the entry in the list it is a row of its own */
  const orders = [entry, o('order-abc:tp', { parent: 'order-abc' }), o('order-gone:tp', { parent: 'order-gone' })];
  const pte = A.toBook(state({ engine: 'pte' }, { orders }), 'T26916').orders;
  assert.deepEqual(pte.map((x) => x.id), ['order-abc', 'order-gone:tp']);
  assert.equal(pte[0].tp, 99000);
  assert.equal(pte[0].noCancel, undefined);
  assert.equal(pte[1].noCancel, true);
  assert.equal(A.toBook(state({}, { orders }), 'T26916').orders[1].noCancel, undefined);
});

test('trailing stops: orders, the position\'s stop loss and a leg waiting for its entry carry the trail; a drag never makes it fixed', async (t) => {
  const A = await load();
  const tr = { by: 'pct', value: 1, activation: null, from: 100, best: 103, active: true };
  assert.deepEqual(A.toTrail(tr), tr);
  assert.equal(A.toTrail({ by: 'ticks', value: 1 }), null);
  assert.equal(A.toTrail(null), null);
  const st = {
    acct: { id: 5, kind: 'practice', status: 'active', start: 50000 },
    sum: { balance: 50000, equity: 50000, upnl: 0, used: 0, reserved: 0, maint: 0, free: 50000, positions: [{ market: 'BTC-PERP', sz: 1, entry: 100, mark: 103, lev: 10, upnl: 3, margin: 10, notional: 103 }] },
    orders: [
      { id: '12', market: 'ETH-PERP', side: 'sell', type: 'sl', trig: '1960', sz: null, filled: 0, status: 'waiting', parent: '11', trail: { by: 'px', value: 40, activation: null, from: null, best: null, active: false } },
      { id: '11', market: 'ETH-PERP', side: 'buy', type: 'limit', px: '2000', sz: '1', filled: 0, status: 'open' },
      { id: '10', market: 'BTC-PERP', side: 'sell', type: 'sl', trig: '101.97', sz: null, filled: 0, status: 'open', trail: tr }
    ]
  };
  const b = A.toBook(st, 'T5');
  assert.deepEqual(b.positions[0].slTrail, tr); assert.equal(b.positions[0].sl, 101.97);
  const own = b.orders.find((o) => o.id === 'sl:BTC-PERP'); assert.deepEqual(own.trail, tr); assert.equal(own.type, 'stop-loss');
  const lim = b.orders.find((o) => o.id === '11'); assert.deepEqual(lim.slTrail, { by: 'px', value: 40, activation: null, from: null, best: null, active: false });
  assert.equal(A.toOrder({ id: '9', market: 'BTC-PERP', side: 'sell', type: 'sl', trig: '90', sz: null, filled: 0, status: 'open' }, 'T5').trail, null);
  // the live adapter: a trailing stop is sent as `trail` (never as sl), refused for an engine account, and a drag of it is refused
  const { createAccountData } = await src('engine/live/actions.js');
  const sent = []; const real = global.fetch; t.after(() => { global.fetch = real; });
  const pteCaps = { orderTypes: ['market', 'limit'], tif: ['gtc'], marginModes: ['cross'], leverageChange: false };
  global.fetch = async (url, o = {}) => {
    if (o.body) sent.push([String(url), JSON.parse(o.body)]);
    const id = +(/acct=(\d+)/.exec(url) || [0, 5])[1];
    const body = String(url).includes('/accounts') ? { accounts: [row({ id: 5 }), row({ id: 6, caps: pteCaps })] } : o.body ? { order: { id: '1', market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1, filled: 1, status: 'filled' }, market: 'BTC-PERP', tp: null, sl: null } : id === 6 ? state({ id: 6, caps: pteCaps }) : st;
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const caps = A.toCaps(null);
  const acc = createAccountData({ on() {}, setAccount() {} }, { signedIn: async () => true, capabilities: caps });
  await acc.getAccounts();
  const r = await acc.placeOrder({ accountId: 'T5', market: 'BTC-PERP', side: 'buy', type: 'market', size: 1, sl: 95, trail: { by: 'pct', value: 1 } });
  assert.equal(r.ok, true);
  const body = sent.find((x) => x[0].includes('/api/trade/order'))[1];
  assert.deepEqual(body.trail, { by: 'pct', value: 1 }); assert.equal(body.sl, undefined);
  await acc.getAccount('T6');
  const n = sent.length;
  const r2 = await acc.placeOrder({ accountId: 'T6', market: 'BTC-PERP', side: 'buy', type: 'market', size: 1, trail: { by: 'pct', value: 1 } });
  assert.deepEqual([r2.ok, r2.message], [false, 'Trailing stops are not available on this account.']);
  const r3 = await acc.setPositionTpSl({ accountId: 'T6', market: 'BTC-PERP', trail: { by: 'pct', value: 1 } });
  assert.equal(r3.ok, false); assert.equal(sent.length, n, 'nothing sent for the engine account');
  await acc.getAccount('T5');
  const r4 = await acc.modifyOrder({ accountId: 'T5', orderId: 'sl:BTC-PERP', triggerPrice: 99 });
  assert.deepEqual([r4.ok, r4.message], [false, 'A trailing stop moves by itself and cannot be dragged or edited. Set a new stop loss or trailing stop instead.']);
  assert.equal(sent.length, n, 'a drag of a trailing stop sends nothing');
});

test('take profit levels: shown on the position and on a resting entry, sent as tps, refused for an engine account', async (t) => {
  const A = await load();
  const st = {
    acct: { id: 5, kind: 'practice', status: 'active', start: 50000 },
    sum: { balance: 50000, equity: 50000, upnl: 0, used: 0, reserved: 0, maint: 0, free: 50000, positions: [{ market: 'BTC-PERP', sz: 1, entry: 100, mark: 103, lev: 10, upnl: 3, margin: 10, notional: 103 }] },
    orders: [
      { id: '22', market: 'ETH-PERP', side: 'sell', type: 'tp', trig: '2100', sz: '0.5', filled: 0, status: 'waiting', parent: '21', leg: { no: 2, pct: 50 } },
      { id: '23', market: 'ETH-PERP', side: 'sell', type: 'tp', trig: '2050', sz: '0.5', filled: 0, status: 'waiting', parent: '21', leg: { no: 1, pct: 50 }, then: { be: true } },
      { id: '21', market: 'ETH-PERP', side: 'buy', type: 'limit', px: '2000', sz: '1', filled: 0, status: 'open' },
      { id: '12', market: 'BTC-PERP', side: 'sell', type: 'tp', trig: '110', sz: '0.5', filled: 0, status: 'open', parent: '10', leg: { no: 2, pct: 50 } },
      { id: '11', market: 'BTC-PERP', side: 'sell', type: 'tp', trig: '105', sz: '0.5', filled: '0.2', status: 'open', parent: '10', leg: { no: 1, pct: 50 }, then: { be: true, trail: { by: 'pct', value: 1 } } }
    ]
  };
  const b = A.toBook(st, 'T5');
  assert.deepEqual(b.positions[0].tps, [{ id: '11', no: 1, price: 105, size: 0.5, filled: 0.2 }, { id: '12', no: 2, price: 110, size: 0.5, filled: 0 }]);
  assert.equal(b.positions[0].tp, null, 'no whole-position take profit');
  const lim = b.orders.find((o) => o.id === '21'); assert.deepEqual(lim.tps, [{ no: 1, price: 2050, pct: 50 }, { no: 2, price: 2100, pct: 50 }]); assert.deepEqual(lim.then, { breakEven: true, trail: null });
  const l1 = b.orders.find((o) => o.id === '11'); assert.deepEqual(l1.leg, { no: 1, pct: 50 }); assert.deepEqual(l1.then, { breakEven: true, trail: { by: 'pct', value: 1 } }); assert.equal(l1.wholePosition, undefined);
  const { createAccountData } = await src('engine/live/actions.js');
  const sent = []; const real = global.fetch; t.after(() => { global.fetch = real; });
  const pteCaps = { orderTypes: ['market', 'limit'], tif: ['gtc'], marginModes: ['cross'], leverageChange: false };
  global.fetch = async (url, o = {}) => {
    if (o.body) sent.push([String(url), JSON.parse(o.body)]);
    const id = +(/acct=(\d+)/.exec(url) || [0, 5])[1];
    const body = String(url).includes('/accounts') ? { accounts: [row({ id: 5 }), row({ id: 6, caps: pteCaps })] } : o.body ? { order: { id: '1', market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1, filled: 1, status: 'filled' } } : id === 6 ? state({ id: 6, caps: pteCaps }) : st;
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const acc = createAccountData({ on() {}, setAccount() {} }, { signedIn: async () => true, capabilities: A.toCaps(null) });
  await acc.getAccounts();
  const r = await acc.placeOrder({ accountId: 'T5', market: 'BTC-PERP', side: 'buy', type: 'market', size: 1, tp: 120, tps: [{ price: 105, pct: 50 }, { price: 110, pct: 50 }], beAfterTp1: true, trailAfterTp1: { by: 'pct', value: 1 } });
  assert.equal(r.ok, true);
  const body = sent.find((x) => x[0].includes('/api/trade/order'))[1];
  assert.deepEqual([body.tps, body.tp, body.beAfterTp1, body.trailAfterTp1], [[{ px: 105, pct: 50 }, { px: 110, pct: 50 }], undefined, true, { by: 'pct', value: 1 }]);
  await acc.getAccount('T6'); const n = sent.length;
  const r2 = await acc.placeOrder({ accountId: 'T6', market: 'BTC-PERP', side: 'buy', type: 'market', size: 1, tps: [{ price: 105, pct: 100 }] });
  assert.deepEqual([r2.ok, r2.message], [false, 'Take profit levels are not available on this account.']); assert.equal(sent.length, n);
});

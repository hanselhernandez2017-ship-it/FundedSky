#!/usr/bin/env node
// Tests for SkyX (server/trade): the Hyperliquid adapter on hand-written fixtures, the bad-tick guard and stale halt,
// the price service on the synthetic feed, and the execution engine on a local database with a fake feed whose prices and
// books each test sets. Nothing here reaches Hyperliquid or any other outside service.
//
//   DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_engine.test.js
//
// The engine tests need a local fs or fs_<lane> database (they create their own users and remove them, with everything they
// own, at the end). Without one they are skipped and the pure tests still run.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const URL_OK = (() => { try { const u = new URL(process.env.DATABASE_URL || ''); return ['localhost', '127.0.0.1', '::1'].includes(u.hostname) && /^\/fs(_[a-z0-9_]+)?$/.test(u.pathname); } catch (e) { return false; } })();
const DB_OK = URL_OK && process.env.NODE_ENV !== 'production' && !Object.keys(process.env).some((k) => /^RAILWAY_/.test(k));
if (!DB_OK) process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';

const HL = require('../../server/trade/hl');
const INS = require('../../server/trade/instruments');
const { Guard, Feed } = require('../../server/trade/feed');
const ENG = require('../../server/trade/engine');
const FX = path.join(__dirname, 'fixtures', 'hl');
const fx = (f) => JSON.parse(fs.readFileSync(path.join(FX, f), 'utf8'));
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// ---------- Hyperliquid adapter on fixtures ----------
test('adapter: metaAndAssetCtxs parses universes and contexts; instruments hide delisted and unlisted markets', () => {
  const main = HL.parseMeta(fx('meta_main.json')); const xyz = HL.parseMeta(fx('meta_xyz.json'));
  assert.equal(main.length, 5); assert.equal(main[0].coin, 'BTC'); assert.equal(main[0].szDec, 5); assert.equal(main[0].maxLev, 40);
  near(main[0].ctx.mark, 92461); near(main[0].ctx.funding, 0.0000125); near(main[0].ctx.oracle, 92450); near(main[0].ctx.prevDayPx, 91210);
  assert.equal(main[4].delisted, true); assert.equal(main[4].ctx.mid, null);
  assert.equal(xyz[0].coin, 'xyz:NVDA'); assert.equal(xyz[0].onlyIsolated, true);
  const L = INS.build([{ dex: '', assets: main }, { dex: 'xyz', assets: xyz }], 20); const by = Object.fromEntries(L.map((i) => [i.id, i]));
  assert.deepEqual(Object.keys(by).sort(), ['BTC-PERP', 'ETH-PERP', 'KPEPE-PERP', 'SOL-PERP', 'XYZ-GOLD-PERP', 'XYZ-NVDA-PERP', 'XYZ-XYZ100-PERP']);
  assert.equal(by['BTC-PERP'].cat, 'crypto'); assert.equal(by['XYZ-NVDA-PERP'].cat, 'stocks'); assert.equal(by['XYZ-GOLD-PERP'].cat, 'commodities'); assert.equal(by['XYZ-XYZ100-PERP'].cat, 'indices');
  assert.equal(by['BTC-PERP'].maxLev, 20, 'our cap'); assert.equal(by['BTC-PERP'].hlMaxLev, 40); assert.equal(by['XYZ-NVDA-PERP'].maxLev, 10);
  assert.equal(by['KPEPE-PERP'].label, 'kPEPE-USD'); assert.equal(by['XYZ-NVDA-PERP'].coin, 'xyz:NVDA'); assert.equal(by['XYZ-NVDA-PERP'].name, 'Nvidia');
  assert.throws(() => HL.parseMeta({ universe: [] }), /unexpected shape/);
});
test('adapter: REST allMids, l2Book, candleSnapshot and recentTrades', () => {
  const m = HL.parseMids(fx('all_mids.json')); near(m.BTC, 92460.5); near(m.kPEPE, 0.0045125);
  const b = HL.parseBook(fx('l2book.json')); assert.equal(b.coin, 'BTC'); assert.deepEqual(b.bids[0], [92460, 1.25, 3]); assert.deepEqual(b.asks[0], [92461, 0.8, 2]); assert.ok(b.bids[1][0] < b.bids[0][0] && b.asks[1][0] > b.asks[0][0]);
  const c = fx('candles.json').map(HL.parseCandle).filter(Boolean); assert.equal(c.length, 2, 'a bar with an unknown interval is dropped'); assert.deepEqual(c[1], { coin: 'BTC', iv: '1h', t: 1796418000000, o: 92300, h: 92600, l: 92250, c: 92460.5, v: 740.5 });
  const t = HL.parseTrades(fx('recent_trades.json')); assert.equal(t.length, 2, 'a print with a bad price is dropped'); assert.equal(t[0].side, 'buy'); assert.equal(t[1].side, 'sell'); assert.equal(t[0].tid, '900001');
});
test('adapter: every websocket message kind, and malformed ones ignored', () => {
  const M = fs.readFileSync(path.join(FX, 'ws.jsonl'), 'utf8').trim().split('\n').map(HL.parseMessage);
  assert.deepEqual(M.map((x) => x.kind), ['ack', 'mids', 'mids', 'book', 'trades', 'candle', 'ctx', 'pong', 'error', 'unknown', 'unknown']);
  near(M[1].mids.BTC, 92461.5); near(M[2].mids['xyz:NVDA'], 181.4); assert.equal(M[3].book.coin, 'ETH'); assert.equal(M[3].book.asks[0][0], 3125.9);
  assert.equal(M[4].trades.length, 2); assert.equal(M[4].trades[0].side, 'buy'); assert.equal(M[5].candle.iv, '1m'); near(M[5].candle.c, 3125.85);
  assert.equal(M[6].coin, 'SOL'); near(M[6].ctx.mark, 141.22); near(M[6].ctx.funding, -0.0000031); assert.match(M[8].msg, /Invalid subscription/);
  assert.equal(HL.subMsg({ type: 'l2Book', coin: 'BTC' }), '{"method":"subscribe","subscription":{"type":"l2Book","coin":"BTC"}}');
  assert.equal(HL.subMsg({ type: 'allMids', dex: 'xyz' }, false), '{"method":"unsubscribe","subscription":{"type":"allMids","dex":"xyz"}}');
});
test('adapter: the live transport only ever uses Hyperliquid\'s own addresses in production', () => {
  const keep = { ...process.env };
  try { process.env.HL_API_URL = 'http://127.0.0.1:9/info'; process.env.NODE_ENV = 'development'; assert.equal(HL.apiUrl(), 'http://127.0.0.1:9/info');
    process.env.NODE_ENV = 'production'; assert.equal(HL.apiUrl(), 'https://api.hyperliquid.xyz/info'); assert.equal(HL.wsUrl(), 'wss://api.hyperliquid.xyz/ws');
    process.env.NODE_ENV = 'development'; process.env.HL_API_URL = 'https://evil.example/info'; assert.equal(HL.apiUrl(), 'https://api.hyperliquid.xyz/info'); }
  finally { for (const k of ['HL_API_URL', 'NODE_ENV']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
});
test('instruments: Hyperliquid price and size rounding', () => {
  assert.equal(INS.pxDecimals(92460.5, 5), 0); assert.equal(INS.roundPx(92460.5, 5), 92461); assert.equal(INS.roundPx(3125.37, 4), 3125.4); assert.equal(INS.roundPx(0.0045125, 0), 0.004513, 'at most 6 - szDecimals decimals');
  assert.equal(INS.pxDecimals(141.205, 2), 2); assert.equal(INS.roundSz(0.123456789, 5), 0.12345); assert.equal(INS.roundSz(3, 0), 3);
});

// ---------- bad-tick guard and stale halt ----------
test('guard: a jump beyond the limit is ignored; a gap confirmed by several prints over time is accepted', () => {
  const g = new Guard({ jumpPct: 0.08, confirmN: 3, confirmMs: 2000, staleMs: 20000 }); const t0 = 1e12;
  assert.ok(g.check('X', 100, t0).ok); assert.ok(g.check('X', 105, t0 + 100).ok);
  assert.equal(g.check('X', 150, t0 + 200).ok, false, 'one bad tick'); assert.equal(g.last('X'), 105);
  assert.equal(g.check('X', 104, t0 + 300).ok, true, 'normal prices go on'); assert.equal(g.check('X', 0, t0).ok, false); assert.equal(g.check('X', NaN, t0).ok, false);
  // a real gap: three prints at the new level, the last one at least 2 s after the first
  assert.equal(g.check('X', 130, t0 + 1000).ok, false); assert.equal(g.check('X', 130.5, t0 + 2000).ok, false); const r = g.check('X', 130.2, t0 + 3100); assert.equal(r.ok, true); assert.equal(r.reason, 'confirmed gap'); assert.equal(g.last('X'), 130.2);
  // fast repeats do not confirm a gap on their own
  const g2 = new Guard({ jumpPct: 0.08, confirmN: 3, confirmMs: 2000 }); g2.check('Y', 100, t0); for (let i = 1; i <= 10; i++) assert.equal(g2.check('Y', 140, t0 + i * 10).ok, false);
  assert.ok(g2.near('Y', 107)); assert.equal(g2.near('Y', 109), false);
  assert.equal(g.stale('X', t0 + 3100 + 19000), false); assert.equal(g.stale('X', t0 + 3100 + 21000), true); assert.equal(g.stale('nothing', t0), true);
});
function scripted() { // a transport that answers from the fixtures and whose socket the test drives by hand
  const sent = []; let h = null;
  return { name: 'script', sent, push: (o) => h.onMessage(typeof o === 'string' ? o : JSON.stringify(o)),
    info: async (b) => (b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : b.type === 'l2Book' ? fx('l2book.json') : b.type === 'allMids' ? fx('all_mids.json') : []),
    socket: (handlers) => { h = handlers; setTimeout(() => handlers.onOpen(), 1); return { send: (s) => sent.push(JSON.parse(s)), close() {}, open: true }; } };
}
test('feed: bad ticks never reach prices; a market with no good price is halted, then resumes', async () => {
  const T = scripted(); const F = new Feed({ transport: T, guard: new Guard({ jumpPct: 0.08, confirmN: 3, confirmMs: 2000, staleMs: 20000 }) });
  await F.loadMarkets(); F.started = true; F.connect(); await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(T.sent.slice(0, 2), [{ method: 'subscribe', subscription: { type: 'allMids' } }, { method: 'subscribe', subscription: { type: 'allMids', dex: 'xyz' } }]);
  assert.equal(F.list().length, 7); near(F.quote('BTC-PERP').mid, 92460.5); near(F.quote('XYZ-GOLD-PERP').mark, 4212.5);
  const ev = []; for (const k of ['tick', 'halt', 'resume', 'book']) F.on(k, (id) => ev.push(k + ':' + id));
  T.push({ channel: 'allMids', data: { mids: { BTC: '92500' } } }); near(F.quote('BTC-PERP').mid, 92500);
  T.push({ channel: 'allMids', data: { mids: { BTC: '9250' } } }); near(F.quote('BTC-PERP').mid, 92500, 0); assert.ok(F.stats.rejected >= 1);
  // a book far from the price, or crossed, is refused; a sound one is kept
  T.push({ channel: 'l2Book', data: { coin: 'BTC', time: 1, levels: [[{ px: '50000', sz: '1', n: 1 }], [{ px: '50001', sz: '1', n: 1 }]] } }); assert.equal(F.book('BTC-PERP'), null);
  T.push({ channel: 'l2Book', data: { coin: 'BTC', time: 1, levels: [[{ px: '92510', sz: '1', n: 1 }], [{ px: '92490', sz: '1', n: 1 }]] } }); assert.equal(F.book('BTC-PERP'), null);
  T.push({ channel: 'l2Book', data: { coin: 'BTC', time: 1, levels: [[{ px: '92499', sz: '1', n: 1 }], [{ px: '92501', sz: '2', n: 1 }]] } }); assert.deepEqual(F.book('BTC-PERP').asks, [[92501, 2, 1]]);
  near(F.quote('BTC-PERP').ask, 92501); near(F.quote('BTC-PERP').bid, 92499);
  // a mark far from the mid is ignored too
  T.push({ channel: 'activeAssetCtx', data: { coin: 'BTC', ctx: { markPx: '1', oraclePx: '92480', funding: '0.00002' } } }); near(F.quote('BTC-PERP').mark, 92461); near(F.quote('BTC-PERP').funding, 0.00002);
  // stale: no good price for 20 s halts the market; a good tick resumes it
  F.checkStale(Date.now() + 25000); assert.equal(F.quote('BTC-PERP').halted, true); assert.equal(F.quote('BTC-PERP').haltWhy, 'stale'); assert.ok(ev.includes('halt:BTC-PERP'));
  T.push({ channel: 'allMids', data: { mids: { BTC: '92505' } } }); assert.equal(F.quote('BTC-PERP').halted, false); assert.ok(ev.includes('resume:BTC-PERP'));
  // demand subscriptions are counted: two watchers, one subscribe per book speed (20 levels and fast); the last unwatch lingers before unsubscribing
  T.sent.length = 0; F.watch('ETH-PERP', 'book'); F.watch('ETH-PERP', 'book'); assert.equal(T.sent.length, 2); F.unwatch('ETH-PERP', 'book'); F.unwatch('ETH-PERP', 'book'); assert.equal(T.sent.length, 2, 'linger');
  F.stop();
});
test('feed: the synthetic replay transport runs end to end (markets, ticks, books, candles)', async () => {
  const F = new Feed({ transport: require('../../server/trade/replay').create({ seed: 7, stepMs: 50 }) });
  await F.start(); const ticks = []; F.on('tick', (id) => ticks.push(id)); F.watch('ETH-PERP', 'book');
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(F.list().length > 40); assert.ok(F.list().every((i) => i.id !== 'FTM-PERP' && i.id !== 'XYZ-EUR-PERP' && i.id !== 'XYZ-OLDCO-PERP'));
  assert.ok(ticks.includes('BTC-PERP')); const b = await F.bookFor('ETH-PERP'); assert.ok(b && b.bids[0][0] < b.asks[0][0]);
  const c = await F.candles('XYZ-GOLD-PERP', '1h', 50); assert.equal(c.length, 50); assert.ok(c.every((x) => x.h >= x.l));
  const s = await F.stats24('BTC-PERP'); assert.ok(s.high >= s.low);
  assert.equal(F.trending(3).length, 3); F.stop();
});

// ---------- Hyperliquid rate budget ----------
test('budget: a burst of public requests never spends more than the weight budget, and the market list still fits', async () => {
  const PER = 900; let spent = 0; const calls = {};
  const fakeFetch = async (u, o) => { const b = JSON.parse(o.body); spent += HL.weightOf(b); calls[b.type] = (calls[b.type] || 0) + 1;
    const ans = b.type === 'metaAndAssetCtxs' ? fx(b.dex ? 'meta_xyz.json' : 'meta_main.json') : b.type === 'l2Book' ? Object.assign(fx('l2book.json'), { coin: b.coin }) : b.type === 'allMids' ? fx('all_mids.json') : b.type === 'recentTrades' ? fx('recent_trades.json') : fx('candles.json');
    return { ok: true, status: 200, json: async () => ans }; };
  const budget = new HL.Budget({ perMin: PER }); const T = HL.live({ fetch: fakeFetch, budget });
  const F = new Feed({ transport: T }); await F.loadMarkets(); const ids = F.list().map((i) => i.id);
  ids.slice(0, 3).forEach((id) => { F.watch(id, 'trades'); F.watch(id, 'candle', '1m'); });
  const ivs = HL.INTERVALS; const jobs = [];
  for (let i = 0; i < 400; i++) { const id = ids[i % ids.length]; jobs.push(F.candles(id, ivs[i % ivs.length], 50 + (i % 400)), F.stats24(id), F.recentTrades(id), F.bookFor(id, 0)); }
  const R = await Promise.allSettled(jobs);
  assert.ok(spent <= PER, `spent ${spent} of ${PER}`); assert.ok(budget.refused > 0, 'the burst was cut off');
  assert.ok(R.filter((x) => x.status === 'rejected').every((x) => x.reason.status === 503 && /busy/.test(x.reason.message)));
  // candles: one cache entry per market and interval, whatever bar count was asked for
  assert.ok((calls.candleSnapshot || 0) <= ids.length * ivs.length);
  // recent trades and 24h stats are fetched only for watched markets
  assert.ok((calls.recentTrades || 0) <= 3);
  // the market list (top priority) still has room after the burst
  await F.loadMarkets(); assert.ok(spent <= PER);
  // weights as documented
  assert.equal(HL.weightOf({ type: 'l2Book' }), 2); assert.equal(HL.weightOf({ type: 'metaAndAssetCtxs' }), 20); assert.equal(HL.weightOf({ type: 'candleSnapshot', req: { interval: '1m', startTime: 0, endTime: 500 * 60e3 } }), 29);
  // the window rolls: a minute later the budget is back
  let t = 1e12; const b2 = new HL.Budget({ perMin: 100, now: () => t }); for (let i = 0; i < 5; i++) assert.ok(b2.take({ type: 'metaAndAssetCtxs' })); assert.equal(b2.take({ type: 'metaAndAssetCtxs' }), false);
  assert.equal(b2.take({ type: 'recentTrades' }), false, 'low tier is full first'); t += 60001; assert.ok(b2.take({ type: 'recentTrades' }));
});
test('switch: production starts the platform only with TRADE_ON=1 or TRADE_FEED; TRADE_OFF=1 always wins', () => {
  const { enabled } = require('../../server/trade/feed'); const keep = { ...process.env }; const K = ['NODE_ENV', 'TRADE_ON', 'TRADE_OFF', 'TRADE_FEED'];
  const set = (o) => { for (const k of K) delete process.env[k]; Object.assign(process.env, o); };
  try { set({ NODE_ENV: 'production' }); assert.equal(enabled(), false); set({ NODE_ENV: 'production', TRADE_ON: '1' }); assert.equal(enabled(), true);
    set({ NODE_ENV: 'production', TRADE_FEED: 'hyperliquid' }); assert.equal(enabled(), true); set({ NODE_ENV: 'production', TRADE_ON: '1', TRADE_OFF: '1' }); assert.equal(enabled(), false);
    set({ NODE_ENV: 'development' }); assert.equal(enabled(), true); set({ NODE_ENV: 'development', TRADE_OFF: '1' }); assert.equal(enabled(), false); }
  finally { for (const k of K) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
});
test('hosts: trade. maps to /trade; an unknown subdomain of ours redirects page views to the home page', () => {
  const H = require('../../server/hosts'); const keep = process.env.BASE_DOMAIN; process.env.BASE_DOMAIN = 'fundedsky.com';
  const run = (host, path, method = 'GET') => { const req = { headers: { host }, method, path, url: path, originalUrl: path }; let out = { next: false }; const res = { redirect: (c, u) => { out = { code: c, url: u }; } }; H.route(req, res, () => { out = { next: true, url: req.url }; }); return out; };
  try {
    assert.deepEqual(run('trade.fundedsky.com', '/'), { next: true, url: '/trade' }); assert.deepEqual(run('trade.fundedsky.com', '/BTC-PERP'), { next: true, url: '/trade/BTC-PERP' });
    assert.equal(run('trade.fundedsky.com', '/login').url, 'https://app.fundedsky.com/login'); assert.equal(run('app.fundedsky.com', '/trade').url, 'https://trade.fundedsky.com/');
    assert.deepEqual(run('nope.fundedsky.com', '/anything'), { code: 302, url: 'https://fundedsky.com/' }); assert.deepEqual(run('nope.fundedsky.com', '/api/trade/markets'), { next: true, url: '/api/trade/markets' });
    assert.deepEqual(run('nope.fundedsky.com', '/x', 'POST'), { next: true, url: '/x' }); assert.deepEqual(run('something.railway.app', '/x'), { next: true, url: '/x' });
  } finally { if (keep === undefined) delete process.env.BASE_DOMAIN; else process.env.BASE_DOMAIN = keep; }
});
test('feed: a stale mark falls back to the mid for liquidation and triggers', async () => {
  const F = new Feed({ transport: scripted() }); await F.loadMarkets(); const q = F.q.get('BTC-PERP');
  q.mark = 90000; q.markAt = Date.now(); q.mid = 92000; assert.equal(F.quote('BTC-PERP').mark, 90000);
  q.markAt = Date.now() - 6000; assert.equal(F.quote('BTC-PERP').mark, 92000);
});
test('feed: an unreachable Hyperliquid is polled once at a time and logged at most once a minute', async () => {
  let n = 0; let release; const gate = new Promise((r) => { release = r; });
  const T = { name: 'down', info: async (b) => { if (b.type === 'metaAndAssetCtxs') return fx(b.dex ? 'meta_xyz.json' : 'meta_main.json'); n++; await gate; throw new Error('connect ECONNREFUSED'); }, socket: () => ({ send() {}, close() {}, open: false }) };
  const F = new Feed({ transport: T }); await F.loadMarkets(); const logs = []; const keep = console.error; console.error = (m) => logs.push(String(m));
  try { const p = [F.restMids(), F.restMids(), F.restMids()]; release(); await Promise.all(p); assert.equal(n, 1, 'no overlapping fetches');
    for (let i = 0; i < 5; i++) await F.restMids(); assert.equal(logs.filter((l) => /prices over REST/.test(l)).length, 1); }
  finally { console.error = keep; }
});

// ---------- pure engine maths ----------
test('engine maths: walking the book, position changes and the account summary', () => {
  const asks = [[100, 1], [101, 1], [102, 5]];
  let w = ENG.walk(asks, 2.5, 'buy', null, false); near(w.avg, (100 + 101 + 0.5 * 102) / 2.5); assert.equal(w.filled, 2.5); assert.equal(w.best, 100); assert.equal(w.worst, 102);
  w = ENG.walk(asks, 3, 'buy', 101, false); assert.equal(w.filled, 2); assert.equal(w.rest, 1);
  w = ENG.walk([[99, 1]], 3, 'sell', null, true); assert.equal(w.filled, 3); near(w.avg, 99);
  let p = ENG.applyFill(null, 'buy', 2, 100); assert.deepEqual([p.sz, p.entry, p.realized, p.opened], [2, 100, 0, true]);
  p = ENG.applyFill({ sz: 2, entry: 100 }, 'buy', 2, 110); assert.equal(p.sz, 4); near(p.entry, 105);
  p = ENG.applyFill({ sz: 4, entry: 105 }, 'sell', 1, 115); assert.equal(p.sz, 3); near(p.entry, 105); near(p.realized, 10);
  p = ENG.applyFill({ sz: 3, entry: 105 }, 'sell', 5, 100); assert.equal(p.sz, -2); near(p.entry, 100); near(p.realized, -15); assert.equal(p.flipped, true);
  p = ENG.applyFill({ sz: -2, entry: 100 }, 'buy', 2, 90); assert.equal(p.sz, 0); near(p.realized, 20);
  const ins = { hlMaxLev: 20 }; const s = ENG.summary({ balance: 1000 }, [{ market: 'X', sz: 10, entry_px: 100, lev: 10, realized: 0, funding: 0 }], [{ type: 'limit', status: 'open', reduce_only: false, sz: 1, filled_sz: 0, px: 50, lev: 5 }], () => ({ mark: 95 }), () => ins);
  near(s.upnl, -50); near(s.equity, 950); near(s.used, 95); near(s.maint, 950 * 0.025); near(s.reserved, 10); near(s.free, 950 - 95 - 10);
  assert.equal(s.positions[0].liqPx, null, 'too little leverage to ever be liquidated');
  // at the estimated liquidation price, equity equals maintenance (long and short)
  for (const sz of [100, -100]) { const P = [{ market: 'X', sz, entry_px: 100, lev: 10, realized: 0, funding: 0 }]; const lp = ENG.summary({ balance: 1000 }, P, [], () => ({ mark: 99 }), () => ins).positions[0].liqPx;
    assert.ok(lp > 0); const at = ENG.summary({ balance: 1000 }, P, [], () => ({ mark: lp }), () => ins); near(at.equity, at.maint, 1e-6); }
});

// ---------- the engine on the database ----------
class FakeFeed extends EventEmitter {
  constructor() { super(); this.I = new Map(); this.Q = new Map(); this.B = new Map(); }
  add(id, o) { this.I.set(id, Object.assign({ id, coin: id, label: id.replace('-PERP', '-USD'), sym: id.split('-')[0], cat: 'crypto', szDec: 3, hlMaxLev: 20, maxLev: 20 }, o)); }
  set(id, q) { this.Q.set(id, Object.assign({ id, funding: 0, halted: false, haltWhy: '' }, this.Q.get(id) || {}, q)); }
  setBook(id, bids, asks) { this.B.set(id, { bids, asks, t: Date.now() }); const q = this.Q.get(id) || {}; this.set(id, { bid: bids[0][0], ask: asks[0][0], mid: q.mid || (bids[0][0] + asks[0][0]) / 2 }); }
  instrument(id) { return this.I.get(id) || null; }
  quote(id) { const q = this.Q.get(id); return q ? Object.assign({ mark: q.mid, oracle: q.mid }, q) : null; }
  async bookFor(id) { const b = this.B.get(id); return b ? Object.assign({}, b, { t: Date.now() }) : null; }
  book(id) { return this.B.get(id) || null; } watch() { return true; } unwatch() {}
}
const ladder = (px, step, sz, n, dir) => Array.from({ length: n }, (_, i) => [+(px + dir * i * step).toFixed(6), sz]);
let db, E, F, AUD; const USERS = [];
const CFG = { startBalance: 10000, takerBps: 5, makerBps: 2, maxSlipPct: 0.05, minNotional: 10, maxOpenOrders: 50, defaultLev: 10, maxPositionNotional: 5e6, bookMaxAge: 3000 };
// the trade accounts of this test's users: the engines' database-wide passes (funding, start, day roll) touch only these
const MINE = async () => (await db.all('SELECT id FROM trade_accounts WHERE user_id = ANY($1::bigint[])', [USERS])).map((r) => r.id);
async function user() { const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); const u = await db.one("INSERT INTO users(tid,email,pass_hash,first,role) VALUES($1,$2,'x','Trade Test','trader') RETURNING id", ['T-TT' + tag, 'trade-test-' + tag + '@example.test']); USERS.push(u.id); return (await E.ensurePractice(u.id)).id; }
const market = (o) => Object.assign({ cid: 'c' + Math.random().toString(36).slice(2, 12), type: 'market' }, o);
function freshPrices() {
  F.set('BTC-PERP', { mid: 100, mark: 100, oracle: 100, halted: false, haltWhy: '', funding: 0.0001 }); F.setBook('BTC-PERP', ladder(99.9, 0.1, 1, 30, -1), ladder(100.1, 0.1, 1, 30, 1));
  F.set('ETH-PERP', { mid: 50, mark: 50, oracle: 50, halted: false, haltWhy: '' }); F.setBook('ETH-PERP', ladder(49.95, 0.05, 10, 20, -1), ladder(50.05, 0.05, 10, 20, 1));
}
const T2 = DB_OK ? test : test.skip;
test.before(async () => {
  if (!DB_OK) return; db = require('../../server/db');
  await db.q(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'trade', 'schema.sql'), 'utf8'));
  F = new FakeFeed(); F.add('BTC-PERP', { szDec: 3, hlMaxLev: 20, maxLev: 20 }); F.add('ETH-PERP', { szDec: 2, hlMaxLev: 10, maxLev: 10 }); freshPrices();
  AUD = []; E = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async (...a) => { AUD.push(a); } });
});
test.after(async () => { if (DB_OK) { await db.q('DELETE FROM users WHERE id = ANY($1)', [USERS]); await db.end(); } });

T2('fills: a market order walks the book and pays the taker fee; the fill is recorded', async () => {
  freshPrices(); const A = await user();
  const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 2.5 }));
  assert.equal(r.order.status, 'filled'); const avg = (100.1 + 100.2 + 0.5 * 100.3) / 2.5; near(r.fills[0].px, avg); near(r.fills[0].fee, 2.5 * avg * 5 / 1e4);
  const st = await E.state(A); assert.equal(st.sum.positions[0].sz, 2.5); near(st.sum.positions[0].entry, avg); near(st.sum.balance, 10000 - 2.5 * avg * 5 / 1e4);
  const f = await db.one('SELECT * FROM trade_fills WHERE acct_id=$1', [A]); assert.equal(f.liquidity, 'taker'); assert.equal(+f.book_px, 100.1); assert.ok(+f.slip_bps > 0);
  await assert.rejects(db.q('UPDATE trade_fills SET px=1 WHERE id=$1', [f.id]), /cannot be changed/);
});
T2('fills: market orders never fill beyond the slippage bound; an opening order bigger than that is refused, a close fills what it can', async () => {
  freshPrices(); const A = await user();
  F.setBook('ETH-PERP', [[49.9, 1]], [[50.05, 2], [53, 100]]);
  // owner, Dec 28 2026: refused before anything fills, with the most that would fill (tools/qa/trade_depth.test.js has the rest)
  await assert.rejects(E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 5 })), /Max size at market right now is 2 ETH \(not enough liquidity within 5%\)\. Lower the size or use a limit order\./);
  assert.equal((await E.state(A)).sum.positions.length, 0);
  await E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 2 }));
  F.setBook('ETH-PERP', [[49.9, 1], [40, 100]], [[50.05, 2], [53, 100]]);
  const r = await E.closePosition(A, 'ETH-PERP', 'c' + Math.random().toString(36).slice(2, 12)); assert.equal(r.order.status, 'cancelled'); assert.equal(r.order.filled, 1); assert.match(r.order.reason, /rest was cancelled/);
  F.setBook('ETH-PERP', [[49.9, 1]], [[60, 100]]);
  await assert.rejects(E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 1 })), /Not enough liquidity/);
});
T2('fills: a walk past a fast book\'s top levels asks the feed for depth first (feed.depthFor) and walks the book it returns', async () => {
  freshPrices(); const A = await user(); const calls = [];
  // only 5 asks held (a fast top whose deeper levels are old); the feed's depth read finds 30
  F.setBook('BTC-PERP', ladder(99.9, 0.1, 1, 30, -1), ladder(100.1, 0.1, 1, 5, 1));
  F.depthFor = async (m, book, side, sz, bound) => { calls.push([m, side, sz, bound > 100]); return Object.assign({}, book, { asks: ladder(100.1, 0.1, 1, 30, 1) }); };
  try {
    const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 7 }));
    assert.equal(r.order.status, 'filled'); assert.equal((await E.state(A)).sum.positions[0].sz, 7);
    assert.ok(calls.length >= 1); assert.deepEqual(calls[0], ['BTC-PERP', 'buy', 7, true]);
  } finally { delete F.depthFor; }
  // without the depth read the same order is refused at 5 (the book held)
  const B = await user(); F.setBook('BTC-PERP', ladder(99.9, 0.1, 1, 30, -1), ladder(100.1, 0.1, 1, 5, 1));
  await assert.rejects(E.placeOrder(B, market({ market: 'BTC-PERP', side: 'buy', sz: 7 })), /Max size at market right now is 5 BTC/);
});
T2('fills: a depth read that throws or gives nothing back leaves the fill, a resting limit and a liquidation on the book held', async () => {
  const modes = [async () => { throw new Error('boom'); }, async () => undefined]; const errLog = console.error; console.error = () => {};
  try {
    for (const dfail of modes) {
      F.depthFor = dfail;
      // a market order: walks the 5 asks held
      freshPrices(); const A = await user(); F.setBook('BTC-PERP', ladder(99.9, 0.1, 1, 30, -1), ladder(100.1, 0.1, 1, 5, 1));
      const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 4 })); assert.equal(r.order.status, 'filled');
      // a resting limit (execResting): fills when the price crosses
      freshPrices(); const B = await user();
      const l = await E.placeOrder(B, { cid: 'dfail-' + Math.random().toString(36).slice(2, 10), market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 98 }); assert.equal(l.order.status, 'open');
      F.setBook('BTC-PERP', ladder(97.8, 0.1, 1, 10, -1), ladder(97.9, 0.1, 1, 10, 1)); F.set('BTC-PERP', { mid: 97.85 });
      await E.processMarket('BTC-PERP'); assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [l.order.id])).status, 'filled');
      // a liquidation (liquidate): closes on the book held
      freshPrices(); const C = await user(); await E.setLeverage(C, 'BTC-PERP', 20);
      F.setBook('BTC-PERP', ladder(99.9, 0.1, 1000, 5, -1), ladder(100.1, 0.1, 1000, 5, 1)); await E.placeOrder(C, market({ market: 'BTC-PERP', side: 'buy', sz: 1900 }));
      F.set('BTC-PERP', { mid: 95, mark: 95 }); F.setBook('BTC-PERP', ladder(94.9, 0.1, 1000, 5, -1), ladder(95.1, 0.1, 1000, 5, 1));
      await E.processMarket('BTC-PERP'); const st = await E.state(C); assert.equal(st.acct.status, 'liquidated'); assert.equal(st.sum.positions.length, 0);
    }
  } finally { delete F.depthFor; console.error = errLog; }
});
T2('fills: a resting limit fills as a maker when the price crosses; a crossing limit takes at once and rests the rest', async () => {
  freshPrices(); const A = await user();
  const r = await E.placeOrder(A, { cid: 'lim-rest-01', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 1, px: 98 }); assert.equal(r.order.status, 'open'); assert.equal(r.fills.length, 0);
  await E.processMarket('BTC-PERP'); assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [r.order.id])).status, 'open', 'not crossed yet');
  F.setBook('BTC-PERP', ladder(97.8, 0.1, 1, 10, -1), ladder(97.9, 0.1, 1, 10, 1)); F.set('BTC-PERP', { mid: 97.85 });
  await E.processMarket('BTC-PERP'); const o = await db.one('SELECT * FROM trade_orders WHERE id=$1', [r.order.id]); assert.equal(o.status, 'filled'); near(+o.avg_px, 98);
  const f = await db.one('SELECT * FROM trade_fills WHERE order_id=$1', [o.id]); assert.equal(f.liquidity, 'maker'); near(+f.fee, 98 * 2 / 1e4);
  // another trader: the ask depth A just took stays taken for A for a few seconds (trade_fills_realism.test.js)
  freshPrices(); const A2 = await user();
  const r2 = await E.placeOrder(A2, { cid: 'lim-take-01', market: 'BTC-PERP', side: 'buy', type: 'limit', sz: 3, px: 100.2 }); assert.equal(r2.order.status, 'open'); near(r2.order.filled, 2); near(r2.fills[0].px, 100.15);
});
T2('fills: TP and SL wait for their entry, trigger on the mark, and the other side is cancelled when the position closes', async () => {
  freshPrices(); const A = await user();
  const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 105, sl: 95 }));
  let kids = await db.all('SELECT * FROM trade_orders WHERE parent_id=$1 ORDER BY type', [r.order.id]); assert.deepEqual(kids.map((k) => [k.type, k.status, k.side, k.trigger_dir, k.reduce_only]), [['sl', 'open', 'sell', 'below', true], ['tp', 'open', 'sell', 'above', true]]);
  F.set('BTC-PERP', { mid: 104, mark: 104 }); await E.processMarket('BTC-PERP'); assert.equal((await E.state(A)).sum.positions.length, 1, 'below TP: nothing');
  F.set('BTC-PERP', { mid: 105.5, mark: 105.5 }); F.setBook('BTC-PERP', ladder(105.4, 0.1, 1, 10, -1), ladder(105.6, 0.1, 1, 10, 1)); await E.processMarket('BTC-PERP');
  const st = await E.state(A); assert.equal(st.sum.positions.length, 0); kids = await db.all('SELECT * FROM trade_orders WHERE parent_id=$1 ORDER BY type', [r.order.id]);
  assert.deepEqual(kids.map((k) => [k.type, k.status]), [['sl', 'cancelled'], ['tp', 'filled']]); assert.equal(kids[0].reason, 'Position closed');
  const f = await db.one("SELECT * FROM trade_fills WHERE acct_id=$1 AND kind='tp'", [A]); near(+f.px, 105.4); assert.ok(+f.realized > 5);
  // with a limit entry, the children wait; cancelling the entry cancels them
  freshPrices(); const r2 = await E.placeOrder(A, { cid: 'lim-tpsl-01', market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 1, px: 103, sl: 108 });
  assert.equal((await db.one('SELECT status FROM trade_orders WHERE parent_id=$1', [r2.order.id])).status, 'waiting');
  await E.cancel(A, r2.order.id); assert.equal((await db.one('SELECT status, reason FROM trade_orders WHERE parent_id=$1', [r2.order.id])).status, 'cancelled');
  // TP on the wrong side is refused
  await assert.rejects(E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1, tp: 90 })), /Take profit must be above/);
  await assert.rejects(E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 1, sl: 90 })), /Stop loss must be above/);
});
T2('cancel: open orders cancel once; a reduce-only order needs a position and is capped at its size', async () => {
  freshPrices(); const A = await user(); const B = await user();
  const r = await E.placeOrder(A, { cid: 'cancel-001', market: 'ETH-PERP', side: 'sell', type: 'limit', sz: 2, px: 60 });
  await assert.rejects(E.cancel(B, r.order.id), /not found/, 'another account cannot cancel it');
  assert.equal((await E.cancel(A, r.order.id)).order.status, 'cancelled'); await assert.rejects(E.cancel(A, r.order.id), /already cancelled/);
  await assert.rejects(E.placeOrder(A, market({ market: 'ETH-PERP', side: 'sell', sz: 1, reduceOnly: true })), /reduce-only/i);
  await E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 3 }));
  const ro = await E.placeOrder(A, market({ market: 'ETH-PERP', side: 'sell', sz: 10, reduceOnly: true })); near(ro.order.filled, 3); assert.equal((await E.state(A)).sum.positions.length, 0);
  const c = await E.cancelAll(A); assert.equal(typeof c.cancelled, 'number');
});
T2('margin and leverage: orders beyond free margin, leverage beyond the market maximum, and lowering leverage without margin are refused', async () => {
  freshPrices(); const A = await user();
  F.setBook('BTC-PERP', ladder(99.9, 0.1, 1000, 5, -1), ladder(100.1, 0.1, 1000, 5, 1));
  // 10x default: $10,000 buys at most ~$99,500 of value
  await assert.rejects(E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1000 })), /Not enough margin/);
  await assert.rejects(E.setLeverage(A, 'BTC-PERP', 21), /1× to 20×/); await assert.rejects(E.setLeverage(A, 'ETH-PERP', 11), /1× to 10×/);
  await E.setLeverage(A, 'BTC-PERP', 20); const r = await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1500 })); assert.equal(r.order.status, 'filled');
  const st = await E.state(A); assert.equal(st.sum.positions[0].lev, 20); near(st.sum.used, 1500 * 100 / 20, 1);
  await assert.rejects(E.setLeverage(A, 'BTC-PERP', 1), /Not enough margin to lower leverage/);
  // open limits reserve margin
  await assert.rejects(E.placeOrder(A, { cid: 'res-lim-01', market: 'ETH-PERP', side: 'buy', type: 'limit', sz: 1000, px: 45 }), /Not enough margin/);
  await assert.rejects(E.placeOrder(A, market({ market: 'NOPE-PERP', side: 'buy', sz: 1 })), /not available/);
  await assert.rejects(E.placeOrder(A, { cid: 'x', market: 'BTC-PERP', side: 'buy', type: 'market', sz: 1 }), /missing its id/);
  await assert.rejects(E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 0.0001 })), /smallest size/);
  await assert.rejects(E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 0.05 })), /smallest order/);
});
T2('P&L and fees: realized profit and both fees land in the balance; unrealized follows the mark', async () => {
  freshPrices(); const A = await user();
  F.setBook('BTC-PERP', [[99.9, 10]], [[100, 10]]); await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 2 }));
  F.set('BTC-PERP', { mid: 110, mark: 110 }); let st = await E.state(A); near(st.sum.upnl, 20); near(st.sum.positions[0].upnl, 20);
  F.setBook('BTC-PERP', [[110, 10]], [[110.1, 10]]); await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'sell', sz: 2 }));
  st = await E.state(A); const fees = 2 * 100 * 5 / 1e4 + 2 * 110 * 5 / 1e4; near(st.sum.balance, 10000 + 20 - fees); near(st.sum.upnl, 0);
  const R = await db.all('SELECT realized FROM trade_fills WHERE acct_id=$1 ORDER BY id', [A]); near(+R[0].realized, 0); near(+R[1].realized, 20);
});
T2('funding: each position opened before the hour pays or gets size x oracle x rate once per hour', async () => {
  freshPrices(); const A = await user(); const B = await user();
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 2 })); await E.placeOrder(B, market({ market: 'BTC-PERP', side: 'sell', sz: 3 }));
  const hour = Math.floor(Date.now() / 3600e3) * 3600e3; await db.q("UPDATE trade_positions SET opened_at=$2 WHERE acct_id = ANY($1)", [[A, B], new Date(hour - 60000)]);
  F.set('BTC-PERP', { mid: 100, mark: 100, oracle: 100, funding: 0.0001 });
  const bA = (await E.state(A)).sum.balance, bB = (await E.state(B)).sum.balance;
  await E.fundingRun(hour); await E.fundingRun(hour);
  near((await E.state(A)).sum.balance, bA - 2 * 100 * 0.0001); near((await E.state(B)).sum.balance, bB + 3 * 100 * 0.0001);
  const rows = await db.all('SELECT * FROM trade_funding WHERE acct_id = ANY($1)', [[A, B]]); assert.equal(rows.length, 2); near(+rows.find((x) => +x.acct_id === A).amount, -0.02);
  const p = await db.one('SELECT funding FROM trade_positions WHERE acct_id=$1', [A]); near(+p.funding, -0.02);
  // two hours in a row both run (fundingTick never holds a lock that could block the next hour)
  const D = await user(); await E.placeOrder(D, market({ market: 'BTC-PERP', side: 'buy', sz: 1 })); await db.q('UPDATE trade_positions SET opened_at=$2 WHERE acct_id=$1', [D, new Date(hour - 3 * 3600e3)]);
  const E2 = ENG.create({ db, feed: F, cfg: CFG, scope: MINE, audit: async () => {} });
  const n1 = await E2.fundingTick(hour - 3600e3 + 1000); const n2 = await E2.fundingTick(hour + 1000); const n3 = await E2.fundingTick(hour + 2000);
  assert.ok(n1 >= 1 && n2 >= 1, `hour 1: ${n1}, hour 2: ${n2}`); assert.equal(n3, 0, 'same hour again in this process: skipped');
  assert.equal((await db.all('SELECT hour FROM trade_funding WHERE acct_id=$1 ORDER BY hour', [D])).length, 2);
  // a position opened after the hour pays nothing for it
  const C = await user(); await E.placeOrder(C, market({ market: 'BTC-PERP', side: 'buy', sz: 1 })); await E.fundingRun(hour); assert.equal((await db.all('SELECT 1 FROM trade_funding WHERE acct_id=$1', [C])).length, 0);
});
T2('liquidation: equity below maintenance closes everything, cancels orders and flags the account; reset starts it again', async () => {
  freshPrices(); const A = await user(); await E.setLeverage(A, 'BTC-PERP', 20);
  F.setBook('BTC-PERP', ladder(99.9, 0.1, 1000, 5, -1), ladder(100.1, 0.1, 1000, 5, 1));
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 1900 })); await E.placeOrder(A, { cid: 'liq-lim-01', market: 'ETH-PERP', side: 'buy', type: 'limit', sz: 1, px: 40 });
  // a 2% drop at 19x: still above maintenance (about 97.4 is the line)
  F.set('BTC-PERP', { mid: 98, mark: 98 }); F.setBook('BTC-PERP', ladder(97.9, 0.1, 1000, 5, -1), ladder(98.1, 0.1, 1000, 5, 1)); assert.equal(await E.checkLiq(A), false);
  // halted prices postpone it
  F.set('BTC-PERP', { mid: 95, mark: 95, halted: true, haltWhy: 'stale' }); assert.equal(await E.checkLiq(A), false); assert.equal((await E.state(A)).acct.status, 'active');
  F.set('BTC-PERP', { halted: false, haltWhy: '' }); F.setBook('BTC-PERP', ladder(94.9, 0.1, 1000, 5, -1), ladder(95.1, 0.1, 1000, 5, 1));
  const before = await E.state(A); assert.ok(before.sum.equity < before.sum.maint, 'below maintenance');
  await E.processMarket('BTC-PERP');
  const st = await E.state(A); assert.equal(st.acct.status, 'liquidated'); assert.equal(st.sum.positions.length, 0); assert.equal(st.orders.length, 0); assert.ok(st.sum.balance >= 0);
  assert.ok(await db.one("SELECT 1 FROM trade_fills WHERE acct_id=$1 AND kind='liquidation'", [A])); assert.ok(AUD.some((a) => a[1] === 'trade.liquidated' && a[2] === 'T' + A));
  await assert.rejects(E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 1 })), /liquidated/);
  freshPrices(); await E.reset(A, USERS[USERS.length - 1]); const r = await E.state(A); assert.equal(r.acct.status, 'active'); assert.equal(r.sum.balance, 10000); assert.equal(r.acct.epoch, 2); assert.equal(r.acct.resets, 1);
  assert.equal((await E.history(A, 'fills')).length, 0, 'history shows the new epoch only'); assert.ok(AUD.some((a) => a[1] === 'trade.account.reset'));
  assert.equal((await E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 1 }))).order.status, 'filled');
});
T2('stale halt: orders in a halted market are refused and resting orders do not fill', async () => {
  freshPrices(); const A = await user();
  const r = await E.placeOrder(A, { cid: 'halt-lim-01', market: 'ETH-PERP', side: 'buy', type: 'limit', sz: 1, px: 49 });
  F.set('ETH-PERP', { halted: true, haltWhy: 'stale', mid: 48, mark: 48 }); F.setBook('ETH-PERP', [[47.9, 10]], [[48, 10]]);
  await assert.rejects(E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 1 })), /paused because its price feed is not live/);
  await E.processMarket('ETH-PERP'); assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [r.order.id])).status, 'open');
  F.set('ETH-PERP', { halted: false, haltWhy: '' }); await E.processMarket('ETH-PERP'); assert.equal((await db.one('SELECT status FROM trade_orders WHERE id=$1', [r.order.id])).status, 'filled');
});
T2('concurrency: orders at once cannot spend the same margin; the same cid at once makes one order', async () => {
  freshPrices(); const A = await user(); F.setBook('BTC-PERP', ladder(99.9, 0.1, 10000, 5, -1), ladder(100.1, 0.1, 10000, 5, 1));
  // each needs about $3,500 of margin at 10x on $10,000: at most two of eight can fill
  const R = await Promise.allSettled(Array.from({ length: 8 }, () => E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 350 }))));
  const ok = R.filter((x) => x.status === 'fulfilled'); assert.equal(ok.length, 2, R.filter((x) => x.status === 'rejected').map((x) => x.reason.message).join(' | ').slice(0, 300));
  assert.ok(R.filter((x) => x.status === 'rejected').every((x) => /Not enough margin/.test(x.reason.message)));
  const st = await E.state(A); assert.ok(st.sum.used <= st.sum.equity); near(st.sum.positions[0].sz, 700);
  const B = await user(); const same = Array.from({ length: 6 }, () => E.placeOrder(B, { cid: 'same-cid-0001', market: 'ETH-PERP', side: 'buy', type: 'market', sz: 1 }));
  const S2 = await Promise.all(same); assert.equal(new Set(S2.map((x) => x.order.id)).size, 1); assert.equal(S2.filter((x) => !x.dup).length, 1);
  assert.equal((await db.all('SELECT 1 FROM trade_fills WHERE acct_id=$1', [B])).length, 1); near((await E.state(B)).sum.positions[0].sz, 1);
});
T2('cold start: positions get book and mark subscriptions once the market list arrives', async () => {
  freshPrices(); const A = await user(); await E.placeOrder(A, market({ market: 'ETH-PERP', side: 'buy', sz: 1 }));
  const F2 = new FakeFeed(); const W = []; F2.watch = (id, k) => { if (!F2.I.has(id)) return false; W.push(id + ':' + k); return true; };
  const E3 = ENG.create({ db, feed: F2, cfg: CFG, scope: MINE, audit: async () => {} }); await E3.start(); E3.stop(); await E3.start();
  assert.ok(!W.includes('ETH-PERP:book'), 'unknown market: nothing yet');
  F2.add('ETH-PERP', { szDec: 2, hlMaxLev: 10, maxLev: 10 }); F2.emit('markets'); assert.ok(W.includes('ETH-PERP:book') && W.includes('ETH-PERP:ctx'));
  E3.stop();
});
T2('accounts: one practice account per user, opened once with an audit entry', async () => {
  const u = await db.one("INSERT INTO users(tid,email,pass_hash,role) VALUES($1,$2,'x','trader') RETURNING id", ['T-TTone' + Date.now().toString(36), 'trade-one-' + Date.now().toString(36) + '@example.test']); USERS.push(u.id);
  const [a, b] = await Promise.all([E.ensurePractice(u.id), E.ensurePractice(u.id)]); assert.equal(a.id, b.id); assert.equal(+a.balance, 10000);
  assert.equal(AUD.filter((x) => x[1] === 'trade.account.open' && x[0] === u.id).length, 1);
});
// QA Dec 28 (engine accounts), checked on our engine: limits that only closed the position when placed need no margin then, so
// several stacked against one position used to fill into a short many times the margin allowed (37x on a 10x market). Each waiting
// limit's opening part is margin-checked when it fills, and the position cap counts a flip too.
T2('stacked opposite limits: each fill that opens or flips is checked against margin and the position cap, so they cannot pass either', async () => {
  freshPrices(); const A = await user();
  F.setBook('BTC-PERP', ladder(99.9, 0.1, 1000, 30, -1), ladder(100.1, 0.1, 1000, 30, 1));
  await E.placeOrder(A, market({ market: 'BTC-PERP', side: 'buy', sz: 900 }));
  for (let i = 0; i < 5; i++) { const r = await E.placeOrder(A, { cid: 'stk-' + A + '-' + i, market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 900, px: 102 }); assert.equal(r.order.status, 'open'); }
  F.set('BTC-PERP', { mid: 102.5, mark: 102.5 }); F.setBook('BTC-PERP', ladder(102.4, 0.1, 100000, 30, -1), ladder(102.6, 0.1, 100000, 30, 1));
  for (let i = 0; i < 8; i++) await E.processMarket('BTC-PERP');
  const st = await E.state(A); const p = st.sum.positions.find((x) => x.market === 'BTC-PERP');
  assert.ok(!p || Math.abs(p.sz) <= 900, 'at most one flip of 900: ' + (p && p.sz));
  assert.ok(st.sum.lev <= 10 + 1e-6, 'account leverage within the 10x the margin allows: ' + st.sum.lev);
  const rows = await db.all("SELECT status, reason FROM trade_orders WHERE acct_id=$1 AND type='limit' ORDER BY id", [A]);
  assert.ok(rows.filter((r) => r.status === 'cancelled' && /^Cancelled when it would fill: Not enough margin\./.test(r.reason)).length >= 3, JSON.stringify(rows));
  // the position cap on a flip: long $40,000, a sell limit that would flip to short $61,200 past a $50,000 cap is refused when placed
  // (it used to rest and then be cancelled whole when it filled, its closing part too); a market flip past the cap is refused the same way
  const E2 = ENG.create({ db, feed: F, cfg: Object.assign({}, CFG, { maxPositionNotional: 50000 }), scope: MINE, audit: async () => {} });
  freshPrices(); const B = await user(); await E2.setLeverage(B, 'BTC-PERP', 20);
  F.setBook('BTC-PERP', ladder(99.9, 0.1, 1000, 30, -1), ladder(100.1, 0.1, 1000, 30, 1)); F.set('BTC-PERP', { mid: 100, mark: 100 });
  await E2.placeOrder(B, market({ market: 'BTC-PERP', side: 'buy', sz: 400 }));
  await assert.rejects(E2.placeOrder(B, { cid: 'flip-' + B, market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 1000, px: 102 }), /A position can be at most \$50,000 of value\./);
  await assert.rejects(E2.placeOrder(B, market({ market: 'BTC-PERP', side: 'sell', sz: 1000 })), /A position can be at most \$50,000 of value\./);
  // still checked when it fills: two sell limits that each fit when placed (one flips to short $45,900, one only closes the long)
  // would together leave a short of 850 x 102 = $86,700, so the one that fills second is cancelled at its fill
  const f1 = await E2.placeOrder(B, { cid: 'flipa-' + B, market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 850, px: 102 }); assert.equal(f1.order.status, 'open');
  const f2 = await E2.placeOrder(B, { cid: 'flipb-' + B, market: 'BTC-PERP', side: 'sell', type: 'limit', sz: 400, px: 102 }); assert.equal(f2.order.status, 'open');
  F.set('BTC-PERP', { mid: 102.5, mark: 102.5 }); F.setBook('BTC-PERP', ladder(102.4, 0.1, 100000, 30, -1), ladder(102.6, 0.1, 100000, 30, 1));
  for (let i = 0; i < 3; i++) await E2.processMarket('BTC-PERP');
  const os = await db.all('SELECT status, reason FROM trade_orders WHERE id = ANY($1) ORDER BY id', [[f1.order.id, f2.order.id]]);
  assert.equal(os.filter((x) => x.status === 'filled').length, 1, JSON.stringify(os));
  assert.ok(os.some((x) => x.status === 'cancelled' && /^Cancelled when it would fill: A position can be at most \$50,000 of value\./.test(x.reason)), JSON.stringify(os));
  const pB = (await E2.state(B)).sum.positions.find((x) => x.market === 'BTC-PERP');
  assert.ok(!pB || Math.abs(pB.sz) * 102 <= 50000, 'the position stays within the cap: ' + (pB && pB.sz));
  freshPrices();
});

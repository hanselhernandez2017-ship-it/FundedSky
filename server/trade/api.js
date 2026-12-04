// FundedSky Trade: HTTP API and the live stream for trade.<base> (web/trade). Mounted by server/index.js with mount(app, { h, limit }).
//
// Public (signed out works, read only): markets, ticker, book, trades, candles, boot, and the stream (server-sent events).
// Signed in (the shared fs_sess session): the Practice account, its history, and every change (order, cancel, close, leverage,
// reset). Changes are POSTs, so the CSRF origin check in index.js applies; each runs in engine.js under the account's row lock.
//
// The stream is one EventSource per tab: GET /api/trade/stream?m=<market>&iv=<interval>. Events:
//   hello {feed}, mids {id: mid} every second for the market list (one payload shared by every stream; at most 500 streams), q (the focused market's quote), book, trades, candle,
//   status {id, halted, why}, acct (the whole account, on every change and every 3 s while it has positions or orders).
// Book, trades, quote and candle are sent at most 10 times a second. Server-sent events (not a websocket) keep it on plain HTTP:
// no new dependency, the same cookie, compression is skipped (Cache-Control: no-transform), and the page's CSP connect-src 'self'
// covers it. A browser opening a new market opens a new stream.
'use strict';

const INS = require('./instruments');
const HL = require('./hl');
const { bad, clean } = require('../util');

const STREAMS = new Set(); const PER_IP = new Map();
const MAX_PER_IP = 8; const MAX_ALL = 500;
// the market list's mids, built once a second and sent to every open stream (not once per stream)
let MIDS = { t: 0, s: '' }; let midsTimer = null;
function midsTick() {
  if (!STREAMS.size) { clearInterval(midsTimer); midsTimer = null; return; }
  const F = require('./feed').get(); const o = {}; for (const i of F.list()) { const q = F.q.get(i.id); if (q && q.mid != null) o[i.id] = q.mid; }
  MIDS = { t: Date.now(), s: `event: mids\ndata: ${JSON.stringify(o)}\n\n` };
  for (const S of STREAMS) { try { S.res.write(MIDS.s); } catch (e) { /* closed */ } }
}

function mount(app, { h, limit }) {
  const FEED = () => require('./feed').get(); const ENG = () => require('./engine').get();
  // switched off (production default until TRADE_ON=1): every trade API answers 503 and nothing creates the feed
  app.use('/api/trade', (req, res, next) => (require('./feed').enabled() ? next() : res.status(503).set('Cache-Control', 'no-store').json({ error: 'FundedSky Trade is coming soon.' })));
  const P = limit(120, 60000, 'trade-pub');
  const mkt = (v) => { const id = clean(v, 60); const ins = INS.ID_RE.test(id) ? FEED().instrument(id) : null; if (!ins) bad('That market is not available.', 404); return ins; };
  const pub = (res, s) => res.set('Cache-Control', `public, max-age=${s}`);
  const signedIn = (req) => { if (!req.user) bad('Sign in to trade.', 401); if (req.user.status !== 'active') bad('Your account cannot trade right now. Contact support.', 403); };
  const acctOf = async (req) => { signedIn(req); return ENG().ensurePractice(req.user.id); };

  const marketRow = (ins) => { const q = FEED().quote(ins.id) || {}; return { id: ins.id, label: ins.label, sym: ins.sym, name: ins.name, cat: ins.cat, szDec: ins.szDec, maxLev: ins.maxLev, mid: q.mid, prev: q.prevDayPx, vol: Math.round(q.dayNtlVlm || 0), funding: q.funding, halted: !!q.halted }; };
  app.get('/api/trade/markets', h(async (req, res) => { pub(res, 2); const F = FEED(); return { cats: INS.CATS.map((k) => ({ id: k, name: INS.CAT_NAME[k] })), markets: F.list().map(marketRow), trending: F.trending(), feed: F.name }; }));
  app.get('/api/trade/ticker', P, h(async (req, res) => { const ins = mkt(req.query.m); pub(res, 2); const F = FEED(); const q = F.quote(ins.id); const s = await F.stats24(ins.id).catch(() => ({}));
    const next = Math.ceil(Date.now() / 3600e3) * 3600e3; return { market: marketRow(ins), q, high: s.high, low: s.low, nextFunding: next }; }));
  // book and trades from memory only (the stream keeps them current for a watched market); never a Hyperliquid read per request
  app.get('/api/trade/book', P, h(async (req, res) => { const ins = mkt(req.query.m); pub(res, 1); const b = FEED().book(ins.id); return { market: ins.id, book: b && Date.now() - b.t < 10000 ? { bids: b.bids.slice(0, 20), asks: b.asks.slice(0, 20), t: b.t } : null }; }));
  app.get('/api/trade/trades', P, h(async (req, res) => { const ins = mkt(req.query.m); pub(res, 1); return { market: ins.id, trades: await FEED().recentTrades(ins.id) }; }));
  app.get('/api/trade/candles', limit(120, 60000, 'trade-candles'), h(async (req, res) => { const ins = mkt(req.query.m); const iv = HL.INTERVALS.includes(req.query.iv) ? req.query.iv : bad('Choose a timeframe.');
    const n = Math.max(50, Math.min(500, parseInt(req.query.n, 10) || 500)); pub(res, iv === '1m' ? 5 : 15); return { market: ins.id, iv, candles: await FEED().candles(ins.id, iv, n) }; }));

  app.get('/api/trade/boot', h(async (req, res) => {
    res.set('Cache-Control', 'no-store'); const H = require('../hosts'); const base = H.BASE(); const u = (kind, p) => (base ? H.urlFor(kind, p, base) : p);
    const links = { login: u('app', '/login?next=' + encodeURIComponent('/trade')), signup: u('app', '/signup?next=' + encodeURIComponent('/trade')), checkout: u('checkout', '/'), dashboard: u('app', '/'), home: u('root', '/') };
    if (!req.user) return { me: null, links, feed: FEED().name };
    const me = { first: req.user.first || '', tid: req.user.tid, canTrade: req.user.status === 'active' };
    if (!me.canTrade) return { me, links, feed: FEED().name };
    const a = await ENG().ensurePractice(req.user.id); return { me, links, feed: FEED().name, account: await ENG().state(a.id) };
  }));
  app.get('/api/trade/account', h(async (req, res) => { res.set('Cache-Control', 'no-store'); const a = await acctOf(req); return ENG().state(a.id); }));
  app.get('/api/trade/history', h(async (req, res) => { res.set('Cache-Control', 'no-store'); const a = await acctOf(req); const k = ['orders', 'fills', 'funding'].includes(req.query.kind) ? req.query.kind : 'orders'; return { kind: k, rows: await ENG().history(a.id, k) }; }));
  const W = (n, name) => limit(n, 10000, name);
  app.post('/api/trade/order', W(40, 'trade-order'), h(async (req) => { const a = await acctOf(req); return ENG().placeOrder(a.id, req.body || {}); }));
  app.post('/api/trade/cancel', W(60, 'trade-cancel'), h(async (req) => { const a = await acctOf(req); return ENG().cancel(a.id, (req.body || {}).id); }));
  app.post('/api/trade/cancel-all', W(20, 'trade-cancel'), h(async (req) => { const a = await acctOf(req); const m = (req.body || {}).market; return ENG().cancelAll(a.id, m ? mkt(m).id : null); }));
  app.post('/api/trade/close', W(40, 'trade-order'), h(async (req) => { const a = await acctOf(req); const b = req.body || {}; return ENG().closePosition(a.id, mkt(b.market).id, b.cid); }));
  app.post('/api/trade/leverage', W(30, 'trade-lev'), h(async (req) => { const a = await acctOf(req); const b = req.body || {}; return ENG().setLeverage(a.id, mkt(b.market).id, b.lev); }));
  app.post('/api/trade/reset', limit(10, 3600e3, 'trade-reset'), h(async (req) => { const a = await acctOf(req); if ((req.body || {}).confirm !== 'RESET') bad('Confirm the reset first.'); await ENG().reset(a.id, req.user.id); return ENG().state(a.id); }));

  // ---------- the stream ----------
  app.get('/api/trade/stream', (req, res) => {
    const F = FEED(); const ins = (() => { const id = clean(req.query.m, 60); return INS.ID_RE.test(id) ? F.instrument(id) : null; })() || F.instrument(F.trending(1)[0] || 'BTC-PERP');
    const iv = HL.INTERVALS.includes(req.query.iv) ? req.query.iv : '15m';
    const ip = String(req.ip || ''); const n = PER_IP.get(ip) || 0;
    if (!ins) return res.status(503).json({ error: 'Prices are not available yet. Try again in a moment.' });
    if (n >= MAX_PER_IP || STREAMS.size >= MAX_ALL) return res.status(429).json({ error: 'Too many live connections. Close a tab and try again.' });
    PER_IP.set(ip, n + 1);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (ev, d) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`); } catch (e) { /* closed */ } };
    res.write('retry: 3000\n\n');
    const m = ins.id; const S = { m, user: req.user && req.user.status === 'active' ? req.user.id : null, sess: req.sess, res, acct: null, dirty: { q: true, book: true, candle: null }, trades: [], timers: [] };
    STREAMS.add(S);
    F.watch(m, 'book'); F.watch(m, 'trades'); F.watch(m, 'ctx'); F.watch(m, 'candle', iv);
    send('hello', { feed: F.name, market: m, iv, signedIn: !!S.user });
    const onTick = (id) => { if (id === m) S.dirty.q = true; };
    const onBook = (id) => { if (id === m) { S.dirty.book = true; S.dirty.q = true; } };
    const onTrades = (id, L) => { if (id === m) { S.trades.push(...L); if (S.trades.length > 50) S.trades.splice(0, S.trades.length - 50); } };
    const onCandle = (id, civ, bar) => { if (id === m && civ === iv) S.dirty.candle = bar; };
    const onStatus = (id) => { if (id === m) { const q = F.quote(m) || {}; send('status', { id, halted: !!q.halted, why: q.haltWhy || '' }); } };
    F.on('tick', onTick); F.on('book', onBook); F.on('ctx', onTick); F.on('trades', onTrades); F.on('candle', onCandle); F.on('halt', onStatus); F.on('resume', onStatus);
    // account updates for the signed-in user
    let acctTimer = null; let hasLive = false;
    const pushAcct = () => { if (!S.acct || acctTimer) return; acctTimer = setTimeout(async () => { acctTimer = null; try { const st = await require('./engine').get().state(S.acct); if (st) { hasLive = !!(st.sum.positions.length || st.orders.length); send('acct', st); } } catch (e) { /* next time */ } }, 120); };
    const onAcct = (acctId) => { if (acctId === S.acct) pushAcct(); };
    if (S.user) require('./engine').get().ensurePractice(S.user).then((a) => { S.acct = a.id; pushAcct(); }).catch(() => {});
    const E = require('./engine').get(); E.on('acct', onAcct); E.on('liquidated', onAcct);
    const tick = () => {
      const D = S.dirty;
      if (D.q) { D.q = false; const q = F.quote(m); if (q) send('q', q); }
      if (D.book) { D.book = false; const b = F.book(m); if (b) send('book', { bids: b.bids.slice(0, 20), asks: b.asks.slice(0, 20), t: b.t }); }
      if (S.trades.length) { send('trades', S.trades.splice(0)); }
      if (D.candle) { send('candle', D.candle); D.candle = null; }
    };
    const every = (ms, fn) => { const h0 = setInterval(fn, ms); S.timers.push(h0); };
    every(100, tick); if (!midsTimer) { midsTimer = setInterval(midsTick, 1000); if (midsTimer.unref) midsTimer.unref(); } every(3000, () => { if (hasLive) pushAcct(); }); every(15000, () => { try { res.write(': ping\n\n'); } catch (e) { /* closed */ } });
    // a session signed out elsewhere (or expired) stops getting account updates
    every(60000, async () => { if (!S.sess) return; try { const ok = await require('../db').one('SELECT 1 FROM sessions WHERE token=$1 AND expires_at > now()', [S.sess]); if (!ok) { send('signedout', {}); res.end(); } } catch (e) { /* keep going */ } });
    if (Date.now() - MIDS.t < 3000) res.write(MIDS.s); else midsTick();
    const close = () => {
      if (!STREAMS.has(S)) return; STREAMS.delete(S); const k = (PER_IP.get(ip) || 1) - 1; if (k > 0) PER_IP.set(ip, k); else PER_IP.delete(ip);
      for (const t of S.timers) clearInterval(t); if (acctTimer) clearTimeout(acctTimer);
      F.removeListener('tick', onTick); F.removeListener('book', onBook); F.removeListener('ctx', onTick); F.removeListener('trades', onTrades); F.removeListener('candle', onCandle); F.removeListener('halt', onStatus); F.removeListener('resume', onStatus);
      E.removeListener('acct', onAcct); E.removeListener('liquidated', onAcct);
      F.unwatch(m, 'book'); F.unwatch(m, 'trades'); F.unwatch(m, 'ctx'); F.unwatch(m, 'candle', iv);
    };
    req.on('close', close); res.on('close', close); res.on('error', close);
  });
}

// Start the feed and the engine (server start-up, inside db.job). TRADE_OFF=1 leaves the whole platform off (pages still load
// and say prices are unavailable).
async function start() {
  if (!require('./feed').enabled()) { console.log('[trade] off (production starts it only with TRADE_ON=1; TRADE_OFF=1 always stops it)'); return; }
  const F = require('./feed').get(); await F.start(); await require('./engine').get().start();
}
function stop() { clearInterval(midsTimer); midsTimer = null; for (const S of [...STREAMS]) { for (const t of S.timers) clearInterval(t); try { S.res.end(); } catch (e) { /* already closed */ } } if (!require('./feed').enabled()) return; try { require('./engine').get().stop(); require('./feed').get().stop(); } catch (e) { /* not started */ } }
const streams = () => STREAMS.size;

module.exports = { mount, start, stop, streams };

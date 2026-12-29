// Hyperliquid public market data: message parsing and the live transport (REST + one websocket).
// Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api (info endpoint, websocket subscriptions).
//
// Only public, unauthenticated market data is read. Nothing is ever sent to Hyperliquid on a trader's behalf: our fills are
// simulated on our server (server/trade/engine.js). Browsers never call Hyperliquid; they get prices from us (server/trade/api.js).
//
// REST  POST https://api.hyperliquid.xyz/info
//   {type:'metaAndAssetCtxs', dex?}  -> [ {universe:[{name, szDecimals, maxLeverage, onlyIsolated?, isDelisted?}]}, [ctx, ...] ]
//        ctx = {funding, openInterest, prevDayPx, dayNtlVlm, premium, oraclePx, markPx, midPx, impactPxs, dayBaseVlm}  (strings)
//   {type:'allMids', dex?}           -> { "BTC": "97000.5", ... }   (xyz dex keys are "xyz:NVDA")
//   {type:'l2Book', coin}            -> { coin, time, levels: [[{px, sz, n}...bids], [{px, sz, n}...asks]] }
//   {type:'candleSnapshot', req:{coin, interval, startTime, endTime}} -> [ {t, T, s, i, o, c, h, l, v, n} ]
//   {type:'recentTrades', coin}      -> [ {coin, side:'A'|'B', px, sz, time, hash, tid} ]
// WS    wss://api.hyperliquid.xyz/ws
//   send {method:'subscribe', subscription:{type:'allMids', dex?}} | {type:'l2Book', coin, fast?} | {type:'trades', coin}
//        | {type:'candle', coin, interval} | {type:'activeAssetCtx', coin} | {type:'bbo', coin};  {method:'unsubscribe', subscription}
//   recv {channel:'subscriptionResponse', data:{method, subscription}}
//        {channel:'allMids', data:{mids:{coin: px}}}
//        {channel:'l2Book', data:{coin, time, levels, fast?}}   l2Book without fast: 20 levels every 5 s (Hyperliquid's default);
//          with fast:true: 5 levels every 0.5 s, each frame marked fast:true. Both can be held for one coin (feed.js merges them).
//        {channel:'bbo', data:{coin, time, bbo:[{px, sz, n} | null, {px, sz, n} | null]}}   (best bid and offer, on blocks where it changes)
//        {channel:'trades', data:[{coin, side, px, sz, time, hash, tid}]}
//        {channel:'candle', data:{t, T, s, i, o, c, h, l, v, n}}
//        {channel:'activeAssetCtx', data:{coin, ctx:{...as above}}}
//        {channel:'pong'} for {method:'ping'}; {channel:'error', data:'...'}
//   The server closes a connection that sends nothing for 60 seconds, so we ping every 20.
// Trade side: 'B' = the buyer took liquidity (an up-tick, shown green), 'A' = the seller did.
// Funding: ctx.funding is the hourly rate (a fraction); a long pays size x oracle price x rate each hour when it is positive.
'use strict';

const PROD = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const API = 'https://api.hyperliquid.xyz/info';
const WS = 'wss://api.hyperliquid.xyz/ws';
// a local stand-in for tests (non-production only), like DISCORD_API_BASE; production always uses the fixed addresses above
const apiUrl = () => (!PROD() && /^http:\/\/127\.0\.0\.1:\d+\/info$/.test(process.env.HL_API_URL || '') ? process.env.HL_API_URL : API);
const wsUrl = () => (!PROD() && /^ws:\/\/127\.0\.0\.1:\d+\/ws$/.test(process.env.HL_WS_URL || '') ? process.env.HL_WS_URL : WS);

const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : null; };
const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const IV_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };

// ---------- parsing (pure; unit-tested with fixtures in tools/qa/fixtures/hl/) ----------
function parseCtx(c) {
  if (!c || typeof c !== 'object') return null;
  return { mark: num(c.markPx), mid: num(c.midPx), oracle: num(c.oraclePx), funding: num(c.funding), prevDayPx: num(c.prevDayPx), dayNtlVlm: num(c.dayNtlVlm), oi: num(c.openInterest), premium: num(c.premium) };
}
// metaAndAssetCtxs -> [{ coin, szDec, maxLev, onlyIsolated, delisted, ctx }]
function parseMeta(json) {
  if (!Array.isArray(json) || json.length < 2 || !json[0] || !Array.isArray(json[0].universe) || !Array.isArray(json[1])) throw new Error('metaAndAssetCtxs: unexpected shape');
  return json[0].universe.map((u, i) => (u && typeof u.name === 'string' ? { coin: u.name, idx: i, szDec: Math.max(0, Math.min(8, parseInt(u.szDecimals, 10) || 0)), maxLev: Math.max(1, parseInt(u.maxLeverage, 10) || 1), onlyIsolated: !!u.onlyIsolated, delisted: !!u.isDelisted, ctx: parseCtx(json[1][i]) } : null)).filter(Boolean);
}
// allMids (REST answer, or the WS data.mids) -> { coin: px }
function parseMids(m) {
  const src = m && m.mids && typeof m.mids === 'object' ? m.mids : m; const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const [k, v] of Object.entries(src)) { const n = num(v); if (n > 0) out[k] = n; }
  return out;
}
const lv = (L) => (Array.isArray(L) ? L.map((x) => [num(x && x.px), num(x && x.sz), parseInt(x && x.n, 10) || 0]).filter((x) => x[0] > 0 && x[1] > 0) : []);
function parseBook(d) {
  if (!d || typeof d.coin !== 'string' || !Array.isArray(d.levels) || d.levels.length !== 2) return null;
  const bids = lv(d.levels[0]).sort((a, b) => b[0] - a[0]); const asks = lv(d.levels[1]).sort((a, b) => a[0] - b[0]);
  return { coin: d.coin, t: num(d.time) || Date.now(), bids, asks, fast: d.fast === true };
}
// bbo -> { coin, t, bid, ask } (null when either side is missing)
function parseBbo(d) {
  if (!d || typeof d.coin !== 'string' || !Array.isArray(d.bbo) || d.bbo.length !== 2) return null;
  const bid = num(d.bbo[0] && d.bbo[0].px), ask = num(d.bbo[1] && d.bbo[1].px);
  return bid > 0 && ask > 0 ? { coin: d.coin, t: num(d.time) || Date.now(), bid, ask } : null;
}
function parseTrades(arr) {
  return (Array.isArray(arr) ? arr : []).map((x) => (x && typeof x.coin === 'string' && num(x.px) > 0 && num(x.sz) > 0 ? { coin: x.coin, side: x.side === 'B' ? 'buy' : 'sell', px: num(x.px), sz: num(x.sz), t: num(x.time) || Date.now(), tid: x.tid != null ? String(x.tid) : '' } : null)).filter(Boolean);
}
function parseCandle(c) {
  if (!c || typeof c.s !== 'string' || !INTERVALS.includes(c.i)) return null;
  const o = num(c.o), h = num(c.h), l = num(c.l), cl = num(c.c); if (!(o > 0 && h > 0 && l > 0 && cl > 0)) return null;
  return { coin: c.s, iv: c.i, t: num(c.t), o, h, l, c: cl, v: num(c.v) || 0 };
}
// One websocket message -> { kind, ... } (kind 'unknown' for anything else; never throws on bad input)
function parseMessage(raw) {
  let m; try { m = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return { kind: 'unknown' }; }
  if (!m || typeof m !== 'object') return { kind: 'unknown' };
  switch (m.channel) {
    case 'allMids': return { kind: 'mids', dex: m.data && typeof m.data.dex === 'string' ? m.data.dex : null, mids: parseMids(m.data) };
    case 'l2Book': { const b = parseBook(m.data); return b ? { kind: 'book', book: b } : { kind: 'unknown', channel: 'l2Book', coin: m.data && typeof m.data.coin === 'string' ? m.data.coin : null, fast: !!(m.data && m.data.fast === true) }; }
    case 'bbo': { const b = parseBbo(m.data); return b ? { kind: 'bbo', bbo: b } : { kind: 'unknown' }; }
    case 'trades': return { kind: 'trades', trades: parseTrades(m.data) };
    case 'candle': { const c = parseCandle(m.data); return c ? { kind: 'candle', candle: c } : { kind: 'unknown' }; }
    case 'activeAssetCtx': return m.data && typeof m.data.coin === 'string' ? { kind: 'ctx', coin: m.data.coin, ctx: parseCtx(m.data.ctx) } : { kind: 'unknown' };
    case 'pong': return { kind: 'pong' };
    case 'subscriptionResponse': return { kind: 'ack', method: m.data && typeof m.data.method === 'string' ? m.data.method : null, sub: m.data && m.data.subscription, data: m.data };
    case 'error': return { kind: 'error', msg: String(m.data || '').slice(0, 200) };
    default: return { kind: 'unknown' };
  }
}
const subMsg = (sub, on = true) => JSON.stringify({ method: on ? 'subscribe' : 'unsubscribe', subscription: sub });

// ---------- REST weight budget ----------
// Hyperliquid allows about 1200 weight per minute per IP on /info. l2Book and allMids weigh 2, candleSnapshot 20 plus 1 per 60
// bars, everything else we use 20. We spend at most HL_WEIGHT_PER_MIN (900) in any rolling minute, in tiers, so the market list
// and mids always fit: market list and mids may use the whole budget, l2Book up to 75%, candles and recent trades up to 50%.
// A request over its tier is refused at once (503 "busy"), never queued, so a burst of visitors cannot starve fills or prices.
// prio (candles only): 'chart', the chart a viewer is waiting on, keeps the old candle ceiling (50%); 'bulk' (sparklines, 24 h high / low)
// stops at 25%, so the chart always has 25% (about 7 reads a minute) that background reads cannot take, and books and mids lose nothing. Without it a market list's sparkline burst (one candleSnapshot per row) used the whole candle tier and the chart of the
// market just picked was refused at once ("Chart Data Unavailable" after switching markets).
// 'poll' (l2Book only): the REST fallback for a book a browser is viewing while the socket sends none (feed.js bookTick) stops at
// 35%, so fills' own book reads (75%) and the mids always keep room.
const weightOf = (b) => {
  const t = b && b.type; if (t === 'l2Book' || t === 'allMids') return 2;
  if (t === 'candleSnapshot') { const r = b.req || {}; const n = Math.max(0, ((+r.endTime || 0) - (+r.startTime || 0)) / (IV_MS[r.interval] || 60e3)); return 20 + Math.ceil(n / 60); }
  return 20;
};
const TIER = { metaAndAssetCtxs: 1, allMids: 1, l2Book: 0.75 };
const PRIO = { chart: 0.5, bulk: 0.25, poll: 0.35 };
class Budget {
  constructor(o = {}) { this.perMin = o.perMin || 900; this.low = o.low == null ? 0.5 : o.low; this.now = o.now || Date.now; this.log = []; this.refused = 0; }
  used(t = this.now()) { while (this.log.length && t - this.log[0][0] >= 60000) this.log.shift(); return this.log.reduce((s, x) => s + x[1], 0); }
  take(body, prio) { const t = this.now(); const w = weightOf(body); const cap = this.perMin * (PRIO[prio] || TIER[body && body.type] || this.low);
    if (this.used(t) + w > cap) { this.refused++; return false; } this.log.push([t, w]); return true; }
}
const busy = () => { const { HttpError } = require('../util'); const e = new HttpError(503, 'Market data is busy right now. Try again in a moment.'); e.code = 'HL_BUDGET'; return e; };

// ---------- rate-limit backoff (HTTP 429) ----------
// One hold per request type (metaAndAssetCtxs, allMids, l2Book, candleSnapshot, recentTrades). A 429 starts or lengthens the hold:
// 5 s, then doubling to at most 5 minutes (30 s for allMids and l2Book: prices and books keep markets trading, and they weigh
// only 2), with jitter (half the step plus a random part of the other half), or Retry-After when
// Hyperliquid sends a longer one (at most 10 minutes). While a type is held its calls fail at once without reaching Hyperliquid
// (no weight spent), so callers keep their last good data. One log line when a hold starts and one when that type answers again.
// 429s from requests already in flight when the hold began do not lengthen it.
const FAST = { allMids: 1, l2Book: 1 };
class Backoff {
  constructor(o = {}) { this.baseMs = o.baseMs || 5000; this.maxMs = o.maxMs || 300000; this.fastMaxMs = o.fastMaxMs || 30000; this.raMaxMs = o.raMaxMs || 600000; this.now = o.now || Date.now; this.rand = o.rand || Math.random; this.log = o.log || ((m) => console.error(m)); this.H = new Map(); }
  held(type, t = this.now()) { const h = this.H.get(type); if (!h || t >= h.until) return false; h.skipped++; return true; }
  hit(type, retryAfterMs, t = this.now()) {
    const h = this.H.get(type);
    if (h && t < h.until) { h.refused++; return h; }
    const n = h ? h.n + 1 : 1; const step = Math.min(FAST[type] ? this.fastMaxMs : this.maxMs, this.baseMs * 2 ** (n - 1));
    let wait = Math.round(step / 2 + this.rand() * step / 2);
    if (retryAfterMs > wait) wait = Math.min(this.raMaxMs, retryAfterMs);
    const x = { n, since: h ? h.since : t, until: t + wait, refused: (h ? h.refused : 0) + 1, skipped: h ? h.skipped : 0 }; this.H.set(type, x);
    if (!h) this.log(`[trade] Hyperliquid info ${type}: HTTP 429 (rate limited). Backing off and serving the last good data; one line here when it answers again.`);
    return x;
  }
  ok(type, t = this.now()) {
    const h = this.H.get(type); if (!h) return; this.H.delete(type);
    this.log(`[trade] Hyperliquid info ${type}: answering again after ${Math.round((t - h.since) / 1000)} s of rate limiting (${h.refused} refused, ${h.skipped} skipped while backing off)`);
  }
  list(t = this.now()) { return [...this.H.entries()].map(([type, h]) => ({ type, since: h.since, until: h.until, n: h.n, refused: h.refused, skipped: h.skipped, waiting: t < h.until })); }
}
// Retry-After: seconds or an HTTP date -> ms (null when missing or unreadable)
const retryAfterMs = (v, t = Date.now()) => { if (v == null || v === '') return null; const s = String(v).trim(); if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 1000); const d = Date.parse(s); return Number.isFinite(d) ? Math.max(0, d - t) : null; };
// A refusal callers treat like "busy" (HTTP 503 to browsers). quiet: Backoff already logged it, so callers do not log it again.
const limited = (type) => { const { HttpError } = require('../util'); const e = new HttpError(503, 'Market data is busy right now. Try again in a moment.'); e.code = 'HL_429'; e.quiet = true; e.hlType = type; return e; };

// ---------- live transport ----------
// info(body, prio, o): POST to the info endpoint, inside the weight budget and the 429 backoff. Timeout 8 s, or o.timeoutMs
// (100 ms to 8 s; feed.js depthFor uses ~1.2 s so a fill never waits long for depth): the request is aborted and the call fails
// with code HL_TIMEOUT when no full answer came in time (even if a stand-in fetch ignores the abort signal). socket(handlers): one
// websocket (Node 22's built-in WebSocket). opts.fetch, opts.budget and opts.backoff are for tests.
const INFO_TIMEOUT_MS = 8000;
const timedOut = (type, ms) => { const e = new Error(`Hyperliquid info ${type}: no answer within ${ms} ms`); e.code = 'HL_TIMEOUT'; e.timeoutMs = ms; return e; };
function live(opts = {}) {
  const budget = opts.budget || new Budget({ perMin: Math.max(100, Math.min(1100, parseInt(process.env.HL_WEIGHT_PER_MIN, 10) || 900)) });
  const backoff = opts.backoff || new Backoff();
  const doFetch = opts.fetch || ((u, o) => fetch(u, o));
  // one line a minute while the budget refuses reads (with the count), so a busy chart shows in the logs
  let saidBusy = 0; let busyN = 0;
  const noteBusy = (type, prio) => { busyN++; const t = Date.now(); if (t - saidBusy < 60000) return; saidBusy = t;
    (opts.log || ((m) => console.error(m)))(`[trade] Hyperliquid weight budget full: ${type}${prio ? ' (' + prio + ')' : ''} refused, ${budget.used()}/${budget.perMin} used in the last minute, ${busyN} refused since the last line`); busyN = 0; };
  async function info(body, prio, o) {
    const type = (body && body.type) || '?';
    const ms = o && +o.timeoutMs > 0 ? Math.max(100, Math.min(INFO_TIMEOUT_MS, Math.round(+o.timeoutMs))) : INFO_TIMEOUT_MS;
    if (backoff.held(type)) throw limited(type);
    if (!budget.take(body, prio)) { noteBusy(type, prio); throw busy(); }
    // the timer aborts the request and settles `gone`; racing it bounds the wait for the answer and its body alike
    const ac = new AbortController(); let t = null;
    const gone = new Promise((res, rej) => { t = setTimeout(() => { rej(timedOut(type, ms)); ac.abort(); }, ms); });
    gone.catch(() => {});
    try {
      const r = await Promise.race([doFetch(apiUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal }), gone]);
      if (!r.ok && r.body && typeof r.body.cancel === 'function') r.body.cancel().catch(() => {});
      if (r.status === 429) { backoff.hit(type, retryAfterMs(r.headers && typeof r.headers.get === 'function' ? r.headers.get('retry-after') : null)); throw limited(type); }
      if (!r.ok) throw new Error('Hyperliquid info ' + type + ': HTTP ' + r.status);
      const j = await Promise.race([r.json(), gone]); backoff.ok(type); return j;
    } catch (e) {
      // an abort from our own timer surfaces from fetch as AbortError: report it as the timeout it is
      if (ac.signal.aborted && e && e.code !== 'HL_TIMEOUT' && e.code !== 'HL_429') throw timedOut(type, ms);
      throw e;
    } finally { clearTimeout(t); }
  }
  function socket({ onOpen, onMessage, onClose }) {
    if (typeof WebSocket !== 'function') throw new Error('this Node has no built-in WebSocket (Node 22 or later is needed)');
    const ws = new WebSocket(wsUrl()); let closed = false;
    // binary frames as ArrayBuffer (Node's default is Blob, which Buffer.from cannot read, so such a frame would be lost unseen)
    try { ws.binaryType = 'arraybuffer'; } catch (e) { /* older WebSocket without binaryType */ }
    ws.addEventListener('open', () => onOpen && onOpen());
    ws.addEventListener('message', (ev) => onMessage(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')));
    const done = (why) => { if (closed) return; closed = true; onClose && onClose(why); };
    ws.addEventListener('close', (ev) => done('closed ' + (ev && ev.code)));
    ws.addEventListener('error', () => done('error'));
    return { send: (s) => { if (ws.readyState === 1) ws.send(s); }, close: () => { try { ws.close(); } catch (e) { /* already closed */ } done('closed by us'); }, get open() { return ws.readyState === 1; } };
  }
  return { name: 'hyperliquid', info, socket, budget, backoff, limits: () => backoff.list() };
}

module.exports = { API, WS, INTERVALS, IV_MS, INFO_TIMEOUT_MS, Budget, PRIO, Backoff, retryAfterMs, weightOf, num, parseCtx, parseMeta, parseMids, parseBook, parseBbo, parseTrades, parseCandle, parseMessage, subMsg, live, apiUrl, wsUrl };

// Synthetic Hyperliquid for local development and tests (TRADE_FEED=replay, the default outside production).
// It answers the same REST bodies and pushes the same websocket messages as Hyperliquid (formats in server/trade/hl.js), so
// everything after the transport (parsing, the bad-tick guard, the engine, the browser) runs exactly as it does live.
// Prices are seeded random walks from realistic levels (TRADE_SEED fixes the sequence); books, trades, candles and funding are
// generated around them. Nothing here is ever used in production: feed.js refuses replay when NODE_ENV=production unless
// TRADE_FEED=replay is set on purpose (a staging copy).
'use strict';

const { pxDecimals } = require('./instruments');

// [coin, start price, szDecimals, maxLeverage, relative 24h volume]
const MAIN = [['BTC', 92450, 5, 40, 100], ['ETH', 3125, 4, 25, 60], ['SOL', 141.2, 2, 20, 30], ['XRP', 2.08, 0, 20, 14], ['DOGE', 0.1512, 0, 10, 9], ['BNB', 905.3, 3, 10, 5],
  ['ADA', 0.4215, 0, 10, 4], ['AVAX', 13.62, 2, 10, 3], ['LINK', 13.84, 1, 10, 3], ['LTC', 84.9, 2, 10, 2], ['DOT', 2.315, 1, 10, 1.5], ['SUI', 1.648, 1, 10, 5],
  ['HYPE', 33.41, 2, 10, 25], ['TRX', 0.2841, 0, 10, 1], ['TON', 1.612, 1, 10, 1], ['NEAR', 1.912, 1, 10, 1.5], ['APT', 1.734, 2, 10, 1], ['ARB', 0.2131, 1, 10, 1.2],
  ['OP', 0.3302, 1, 10, 0.9], ['AAVE', 189.4, 2, 10, 2.2], ['UNI', 5.842, 1, 10, 1.4], ['ATOM', 2.412, 2, 10, 0.6], ['BCH', 521.3, 3, 10, 1.1], ['ETC', 13.48, 2, 10, 0.5],
  ['FIL', 1.524, 1, 10, 0.5], ['INJ', 5.811, 1, 10, 0.6], ['SEI', 0.1421, 0, 10, 0.7], ['TIA', 0.6112, 1, 10, 0.5], ['WLD', 0.6043, 1, 10, 1.1], ['ENA', 0.2712, 0, 10, 2.4],
  ['kPEPE', 0.004513, 0, 10, 3.3], ['kSHIB', 0.008512, 0, 10, 0.6], ['kBONK', 0.009821, 0, 10, 0.8], ['WIF', 0.3814, 0, 10, 1], ['TAO', 281.4, 3, 10, 1.6], ['RENDER', 1.612, 1, 10, 0.5],
  ['FTM', 0.7, 1, 10, 0, true]];
const XYZ = [['NVDA', 181.3, 3, 10, 9], ['TSLA', 431.2, 3, 10, 7], ['AAPL', 271.5, 3, 10, 3], ['MSFT', 482.1, 3, 10, 2], ['GOOGL', 301.4, 3, 10, 2.5], ['AMZN', 229.8, 3, 10, 2],
  ['META', 641.2, 3, 10, 2], ['AMD', 212.6, 3, 10, 2], ['NFLX', 101.3, 3, 10, 0.8], ['COIN', 262.4, 3, 10, 1.6], ['PLTR', 171.3, 3, 10, 2.1], ['HOOD', 121.8, 3, 10, 1.4],
  ['INTC', 40.12, 2, 10, 0.6], ['MSTR', 181.7, 3, 10, 1.9], ['ORCL', 201.9, 3, 10, 0.9],
  ['GOLD', 4212.5, 4, 20, 8], ['SILVER', 55.31, 2, 20, 3], ['CL', 59.12, 2, 10, 2.4], ['NATGAS', 4.612, 1, 10, 0.6], ['COPPER', 5.214, 1, 10, 0.5], ['PLATINUM', 1651.2, 3, 10, 0.4],
  ['XYZ100', 25112, 4, 20, 10], ['JP225', 50120, 4, 10, 0.6], ['KR200', 561.2, 3, 10, 0.4],
  ['EUR', 1.1612, 0, 20, 0.3], ['OLDCO', 10, 2, 5, 0, true]];

// mulberry32: small seeded PRNG
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const IVMS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
const fx = (px, sd) => String(+px.toFixed(Math.max(0, pxDecimals(px, sd))));
const fs = (sz, sd) => String(+sz.toFixed(sd));

function create(opts = {}) {
  const seed = opts.seed != null ? opts.seed : parseInt(process.env.TRADE_SEED || '20261204', 10);
  const R = rng(seed); const gauss = () => { let u = 0, v = 0; while (!u) u = R(); while (!v) v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const stepMs = opts.stepMs || 500; const now = opts.now || (() => Date.now());
  const M = {}; // coin -> market state
  const add = (dex, row) => { const [sym, px, sd, ml, vol, delisted] = row; const coin = dex ? dex + ':' + sym : sym; const crypto = !dex;
    M[coin] = { coin, dex, sym, px, sd, ml, vol, delisted: !!delisted, sig: crypto ? 2.2e-4 : 1.1e-4, fund: (R() - 0.35) * 0.00003, oi: vol * 1e6 / px, hist: {}, tid: 1 }; };
  MAIN.forEach((r) => add('', r)); XYZ.forEach((r) => add('xyz', r));
  // history: a reverse random walk from the start price, so the newest bar ends where live prices begin; built once per interval
  function hist(m, iv) {
    if (m.hist[iv]) return m.hist[iv];
    const ms = IVMS[iv]; const n = 1500; const r2 = rng(hash(m.coin + iv) ^ seed); const g = () => { let u = 0, v = 0; while (!u) u = r2(); while (!v) v = r2(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const sig = m.sig * Math.sqrt(ms / stepMs) * 0.55; const end = Math.floor(now() / ms) * ms; const bars = []; let c = m.px;
    for (let i = 0; i < n; i++) { const t = end - i * ms; const o = c * Math.exp(-sig * g()); const hi = Math.max(o, c) * (1 + Math.abs(g()) * sig * 0.6); const lo = Math.min(o, c) * (1 - Math.abs(g()) * sig * 0.6);
      bars.push({ t, o, h: hi, l: lo, c, v: (m.vol * 1e5 / m.px) * (ms / 60e3) * (0.4 + r2()) }); c = o; }
    bars.reverse(); bars[bars.length - 1].o = bars[bars.length - 1].c = m.px; bars[bars.length - 1].h = Math.max(bars[bars.length - 1].h, m.px); bars[bars.length - 1].l = Math.min(bars[bars.length - 1].l, m.px);
    return (m.hist[iv] = bars);
  }
  for (const m of Object.values(M)) { const h = hist(m, '1h'); m.prev = h[Math.max(0, h.length - 25)].o; }
  function touch(m) { for (const [iv, bars] of Object.entries(m.hist)) { const ms = IVMS[iv]; const t = Math.floor(now() / ms) * ms; let b = bars[bars.length - 1];
    if (b.t !== t) { b = { t, o: m.px, h: m.px, l: m.px, c: m.px, v: 0 }; bars.push(b); if (bars.length > 3000) bars.splice(0, bars.length - 3000); }
    b.c = m.px; b.h = Math.max(b.h, m.px); b.l = Math.min(b.l, m.px); } }
  function step() { for (const m of Object.values(M)) { if (m.delisted || m.frozen) continue; const sd = m.sym === 'EUR' ? m.sig * 0.2 : m.sig; m.px = m.px * Math.exp(sd * gauss() + (m.drift || 0)); touch(m); } }
  const ctxOf = (m) => ({ funding: (m.fund + (R() - 0.5) * 0.000004).toFixed(8), openInterest: (m.oi).toFixed(2), prevDayPx: fx(m.prev, m.sd), dayNtlVlm: (m.vol * 1.8e7 * (0.9 + 0.2 * R())).toFixed(2), premium: ((R() - 0.5) * 0.0004).toFixed(6), oraclePx: fx(m.px * (1 + (R() - 0.5) * 0.0004), m.sd), markPx: fx(m.px * (1 + (R() - 0.5) * 0.0002), m.sd), midPx: fx(m.px, m.sd), impactPxs: [fx(m.px * 0.9998, m.sd), fx(m.px * 1.0002, m.sd)], dayBaseVlm: (m.vol * 1.8e7 / m.px).toFixed(2) });
  function book(m) {
    const d = pxDecimals(m.px, m.sd); const tick = 10 ** -d; const step0 = Math.max(tick, m.px * 0.00008); const half = Math.max(tick, m.px * 0.00003);
    const r2 = rng(hash(m.coin) ^ Math.floor(now() / 250)); const lvl = (i, s) => { const px = m.px + s * (half + i * step0 * (1 + 0.3 * r2())); const ntl = (m.vol * 4000 + 2000) * (0.3 + 1.7 * r2()) * (1 + i * 0.12);
      return { px: fx(px, m.sd), sz: fs(Math.max(10 ** -m.sd, ntl / m.px), m.sd), n: 1 + Math.floor(r2() * 12) }; };
    const bids = [], asks = []; for (let i = 0; i < 20; i++) { bids.push(lvl(i, -1)); asks.push(lvl(i, 1)); }
    return { coin: m.coin, time: now(), levels: [bids, asks] };
  }
  function trades(m, k) { const out = []; for (let i = 0; i < k; i++) { const buy = R() < 0.5; out.push({ coin: m.coin, side: buy ? 'B' : 'A', px: fx(m.px * (1 + (buy ? 1 : -1) * 0.00004 * R()), m.sd), sz: fs(Math.max(10 ** -m.sd, (m.vol * 300 + 50) * (0.1 + 3 * R() * R()) / m.px), m.sd), time: now(), hash: '0x' + hash(m.coin + m.tid).toString(16).padStart(8, '0'), tid: m.tid++ }); } return out; }
  const candleOut = (m, iv, b) => ({ t: b.t, T: b.t + IVMS[iv] - 1, s: m.coin, i: iv, o: fx(b.o, m.sd), c: fx(b.c, m.sd), h: fx(b.h, m.sd), l: fx(b.l, m.sd), v: fs(b.v, m.sd), n: 10 + Math.floor(b.v % 97) });
  const dexOf = (d) => Object.values(M).filter((m) => m.dex === (d || ''));

  async function info(body) {
    const b = body || {};
    if (b.type === 'metaAndAssetCtxs') { const L = dexOf(b.dex); return [{ universe: L.map((m) => Object.assign({ name: m.coin, szDecimals: m.sd, maxLeverage: m.ml, marginTableId: m.ml }, m.delisted ? { isDelisted: true } : {})) }, L.map(ctxOf)]; }
    if (b.type === 'allMids') { const o = {}; for (const m of dexOf(b.dex)) if (!m.delisted) o[m.coin] = fx(m.px, m.sd); return o; }
    if (b.type === 'l2Book') { const m = M[b.coin]; return m ? book(m) : null; }
    if (b.type === 'recentTrades') { const m = M[b.coin]; return m ? trades(m, 30) : []; }
    if (b.type === 'candleSnapshot') { const q = b.req || {}; const m = M[q.coin]; if (!m || !IVMS[q.interval]) return []; return hist(m, q.interval).filter((x) => x.t >= (q.startTime || 0) && x.t <= (q.endTime || Infinity)).slice(-5000).map((x) => candleOut(m, q.interval, x)); }
    throw new Error('replay: unknown info type ' + b.type);
  }

  // one fake websocket: subscriptions in, Hyperliquid-shaped messages out every stepMs
  const sockets = new Set();
  function socket({ onOpen, onMessage, onClose }) {
    const subs = new Map(); let open = false; let timer = null;
    const emit = (o) => { if (open) onMessage(JSON.stringify(o)); };
    const push = (sub) => {
      const m = M[sub.coin];
      if (sub.type === 'allMids') { const o = {}; for (const x of dexOf(sub.dex)) if (!x.delisted && !x.silent) o[x.coin] = fx(x.px, x.sd); emit({ channel: 'allMids', data: { mids: o } }); }
      else if (sub.type === 'l2Book' && m) { const b = book(m); emit({ channel: 'l2Book', data: sub.fast ? Object.assign(b, { levels: [b.levels[0].slice(0, 5), b.levels[1].slice(0, 5)], fast: true }) : b }); }
      else if (sub.type === 'bbo' && m) { const b = book(m); emit({ channel: 'bbo', data: { coin: m.coin, time: b.time, bbo: [b.levels[0][0], b.levels[1][0]] } }); }
      else if (sub.type === 'trades' && m) { const k = Math.floor(R() * 4); if (k) emit({ channel: 'trades', data: trades(m, k) }); }
      else if (sub.type === 'activeAssetCtx' && m) emit({ channel: 'activeAssetCtx', data: { coin: m.coin, ctx: ctxOf(m) } });
      else if (sub.type === 'candle' && m && IVMS[sub.interval]) { const h = hist(m, sub.interval); emit({ channel: 'candle', data: candleOut(m, sub.interval, h[h.length - 1]) }); }
    };
    const S = { send(s) { let m; try { m = JSON.parse(s); } catch (e) { return; }
        if (m.method === 'ping') return emit({ channel: 'pong' });
        const sub = m.subscription; if (!sub || !sub.type) return emit({ channel: 'error', data: 'Invalid subscription' }); const k = JSON.stringify(sub);
        if (m.method === 'subscribe') { subs.set(k, sub); emit({ channel: 'subscriptionResponse', data: { method: 'subscribe', subscription: sub } }); push(sub); }
        else if (m.method === 'unsubscribe') { subs.delete(k); emit({ channel: 'subscriptionResponse', data: { method: 'unsubscribe', subscription: sub } }); } },
      close() { if (!open) return; open = false; clearInterval(timer); sockets.delete(S); onClose && onClose('closed by us'); },
      drop() { if (!open) return; open = false; clearInterval(timer); sockets.delete(S); onClose && onClose('dropped'); },
      get open() { return open; }, subs };
    setTimeout(() => { open = true; sockets.add(S); onOpen && onOpen(); timer = setInterval(() => { if (!opts.manual) step(); for (const sub of subs.values()) push(sub); }, stepMs); if (timer.unref) timer.unref(); }, 5);
    return S;
  }
  return { name: 'replay', info, socket, markets: M, step, sockets };
}

module.exports = { create, MAIN, XYZ };

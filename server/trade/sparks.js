'use strict';
// Sparklines for the market list (GET /api/trade/sparks?m=A,B,C): the last 24 hourly closes of many markets in one answer, from a
// server-side cache, so the list never sends one candle request per row and the chart's own candle requests keep their limit.
//
//   const S = require('./sparks').create();
//   await S.get('fs', ['BTC-PERP', 'ETH-PERP'], (id) => readBars(id))
//     -> { sparks: { 'BTC-PERP': [open, close1, ..., close24] }, pending: [ids still loading], failed: [ids that could not load] }
//
// - read(id) resolves to hourly bars ({ o, c }, oldest first) for one market; it is our feed (Hyperliquid's weight budget) or the
//   engine (server/pte/market.js at the client's lowest priority), and a failure is remembered per market with a doubling backoff
//   (30 s to 5 min) so a market that cannot load is not asked for again on every list redraw.
// - At most `concurrency` reads per source at once; a request waits at most waitMs, then answers what it has and lists the rest as
//   pending (the reads carry on and fill the cache for the next ask).
// - A series is reused for ttlMs (5 min): hourly bars barely move, and the list puts the live price on the last point itself.

const BARS = 24;
const round = (v) => (Number.isFinite(v) ? Number(v.toPrecision(6)) : null);

function create(opts = {}) {
  const o = Object.assign({ ttlMs: 300000, failMs: 30000, failMaxMs: 300000, waitMs: 4000, concurrency: 3, max: 5000, now: () => Date.now() }, opts);
  const cache = new Map(); // src|id -> { v, at, fails, failAt, p }
  const lanes = new Map(); // src -> { running, queue }
  const lane = (src) => { let L = lanes.get(src); if (!L) lanes.set(src, L = { running: 0, queue: [] }); return L; };
  function run(src, fn) {
    const L = lane(src);
    return new Promise((resolve, reject) => {
      const go = () => { L.running++; Promise.resolve().then(fn).then(resolve, reject).finally(() => { L.running--; const n = L.queue.shift(); if (n) n(); }); };
      if (L.running < o.concurrency) go(); else L.queue.push(go);
    });
  }
  const seriesOf = (bars) => { const L = (Array.isArray(bars) ? bars : []).filter((b) => b && b.c > 0).slice(-BARS); return L.length ? [round(L[0].o)].concat(L.map((b) => round(b.c))) : []; };
  function load(src, id, read) {
    const k = src + '|' + id; let e = cache.get(k);
    if (!e) { if (cache.size > o.max) cache.clear(); cache.set(k, e = { v: null, at: 0, fails: 0, failAt: 0, p: null }); }
    const now = o.now();
    if (e.v && now - e.at < o.ttlMs) return { e, ready: true };
    if (e.fails && now - e.failAt < Math.min(o.failMaxMs, o.failMs * 2 ** (e.fails - 1))) return { e, ready: true, failed: !e.v };
    if (!e.p) e.p = run(src, () => read(id)).then((bars) => { e.v = seriesOf(bars); e.at = o.now(); e.fails = 0; }, () => { e.fails++; e.failAt = o.now(); }).finally(() => { e.p = null; });
    return { e, ready: false };
  }
  async function get(src, ids, read) {
    const want = [...new Set(ids)];
    const got = want.map((id) => ({ id, r: load(src, id, read) }));
    const open = got.filter((x) => !x.r.ready).map((x) => x.r.e.p).filter(Boolean);
    if (open.length) await Promise.race([Promise.all(open), new Promise((r) => { const t = setTimeout(r, o.waitMs); if (t.unref) t.unref(); })]);
    const out = { sparks: {}, pending: [], failed: [] };
    for (const { id, r } of got) {
      const e = r.e;
      if (e.v && e.v.length > 1) out.sparks[id] = e.v;
      else if (e.p) out.pending.push(id);
      else out.failed.push(id);
    }
    return out;
  }
  return { get, _cache: cache };
}

let shared = null;
module.exports = { create, get: () => shared || (shared = create()), BARS };

/* Mock market data: a random walk per market, candle history for every timeframe, a moving order book and a trade stream.
   Everything is seeded (same seed, same history and ticks when the clock is virtual).

   Simplifications (fine for a UI mock, documented in ENGINE.md):
   - One 15m base history per market, ending at the current price. 1h, 4h and 1d are its aggregates and 1m / 5m its
     subdivisions, so a price at a time is on the chart at every timeframe. 4h and 1d bars older than BASE_DAYS are
     generated on their own. History can be pinned through given prices (the sample positions' entries).
   - Our own orders take liquidity for pricing (slippage) but do not deplete the book for the next tick.
   Cadence (spec §14): the book is rebuilt every tick (100ms by default); prints arrive every 0.2–2s per market (busier markets
   more often); candles build live from the prints. Funding rates are per hour, as on the live platform. */

import { makeRng } from './rng.js';
import { MARKETS, toMarket } from './markets.js';
import { TF_SEC, roundTo } from '../adapter.js';

const LEVELS = 60;
const HIST_BARS = 600;
const MAX_BARS = 3000;
const BASE_SEC = 900;
const BASE_DAYS = 48;
const DAY_SEC = 86400;

function niceStep(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const f = x / p;
  return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
}

/* roundTo(v, step) with the step's figures worked out once: the history rounds hundreds of thousands of numbers. */
function rounder(step) {
  const f = Math.pow(10, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  return (v) => Math.round(Math.round(v / step) * step * f) / f;
}

export function createFeed({ seed, now, volMult = 1, nextFundingAt, extraMarkets = [] }) {
  const rng = makeRng(seed + ':ticks');
  const S = new Map();
  let tradeSeq = 1;

  for (const spec of MARKETS.concat(extraMarkets)) {
    const m = toMarket(spec);
    const bookTick = Math.max(m.tick, roundTo(niceStep(spec.price * 0.00008), m.tick));
    const levelSize = (spec.vol24 * 0.00006) / spec.price;
    const r0 = makeRng(seed + ':book:' + m.id);
    const sizes = () => Array.from({ length: LEVELS }, (_, i) => levelSize * (0.3 + 1.4 * r0.uniform()) * (1 + i * 0.05));
    S.set(m.id, {
      spec, m, rp: rounder(m.tick), rs: rounder(m.sizeStep), mid: spec.price, mark: spec.price, basis: 0, last: spec.price, lastSide: 'buy',
      funding: 0.0000125 * (0.4 + 0.9 * r0.uniform()) * (r0.uniform() < 0.15 ? -1 : 1),
      printEvery: Math.min(2, Math.max(0.2, 2.5e8 / spec.vol24 * 0.5)),
      bookTick, levelSize, bidSizes: sizes(), askSizes: sizes(),
      trades: [], hist: {}, vol24: spec.vol24, oi: spec.oi, open24: spec.price, high24: spec.price, low24: spec.price
    });
  }

  /* ---------- candle history ---------- */
  const bootSec = Math.floor(now() / 1000);
  const baseEnd = Math.floor(bootSec / BASE_SEC) * BASE_SEC;
  const winStart = Math.floor(bootSec / DAY_SEC) * DAY_SEC - BASE_DAYS * DAY_SEC;

  /* Independent bars ending at endPrice, for the part of 4h / 1d history that is older than the base window. */
  function genBars(s, tf, endPrice, endTime, n, chunk) {
    const r = makeRng(seed + ':hist:' + s.m.id + ':' + tf + ':' + chunk);
    const tfSec = TF_SEC[tf];
    const sigma = s.spec.dailyVol * Math.sqrt(tfSec / 86400);
    const volPerSec = s.spec.vol24 / 86400 / s.spec.price;
    const out = [];
    let c = endPrice;
    let lv = 0;
    let tr = 0;
    /* Calmer than a pure random walk, so the sample chart reads like a market: mild volatility clusters and a slow trend
       term (swings that last tens of bars), with smaller per-bar noise. */
    for (let i = 0; i < n; i++) {
      lv = 0.96 * lv + 0.22 * r.normal();
      tr = 0.97 * tr + 0.24 * r.normal();
      const sg = sigma * Math.exp(lv * 0.3);
      const ret = sg * (0.62 * r.normal() + 0.32 * tr) + sg * 0.04;
      const close = c;
      const open = c / Math.exp(ret);
      const hi = Math.max(open, close) * Math.exp(Math.abs(r.normal()) * sg * 0.32);
      const lo = Math.min(open, close) * Math.exp(-Math.abs(r.normal()) * sg * 0.32);
      const volume = volPerSec * tfSec * Math.exp(0.45 * r.normal()) * (0.6 + 1.6 * Math.min(3, Math.abs(ret) / sigma));
      const t = s.m.tick;
      out.push({ time: endTime - i * tfSec, open: roundTo(open, t), high: roundTo(hi, t), low: roundTo(lo, t), close: roundTo(close, t), volume: roundTo(volume, s.m.sizeStep) });
      c = open;
    }
    out.reverse();
    for (const b of out) {
      b.high = Math.max(b.high, b.open, b.close);
      b.low = Math.min(b.low, b.open, b.close);
    }
    return out;
  }

  /* The base: 15m bars generated backwards from the current price, as far back as something asks. It can be continued at any
     time and gives the same bars whatever the order of the requests. */
  function baseGen(s) {
    const r = makeRng(seed + ':base:' + s.m.id);
    const sigma = s.spec.dailyVol * Math.sqrt(BASE_SEC / DAY_SEC);
    const volPerSec = s.spec.vol24 / DAY_SEC / s.spec.price;
    let c = s.last;
    let lv = 0;
    let tr = 0;
    let time = baseEnd;
    return () => {
      lv = 0.96 * lv + 0.22 * r.normal();
      tr = 0.97 * tr + 0.24 * r.normal();
      const sg = sigma * Math.exp(lv * 0.3);
      const ret = sg * (0.8 * r.normal() + 0.08 * tr) + sg * 0.004;
      const close = c;
      const open = c / Math.exp(ret);
      const high = Math.max(open, close) * Math.exp(Math.abs(r.normal()) * sg * 0.42);
      const low = Math.min(open, close) * Math.exp(-Math.abs(r.normal()) * sg * 0.42);
      const volume = volPerSec * BASE_SEC * Math.exp(0.45 * r.normal()) * (0.6 + 1.6 * Math.min(3, Math.abs(ret) / sigma));
      const bar = { time, open, high: s.rp(high), low: s.rp(low), close, volume: s.rs(volume) };
      c = open;
      time -= BASE_SEC;
      return bar;
    };
  }

  /* Bends the base through the pinned prices: a log offset, zero now, exact at each pin, gone two days before the oldest. */
  function offsetAt(s, sec) {
    const k = s.knots;
    if (!k || sec >= k[0][0] || sec <= k[k.length - 1][0]) return 0;
    let i = 1;
    while (sec < k[i][0]) i++;
    const [t1, v1] = k[i - 1];
    const [t0, v0] = k[i];
    return v0 + (v1 - v0) * (sec - t0) / (t1 - t0);
  }

  function baseBar(s) {
    const b = s.gen();
    const mid = Math.exp(offsetAt(s, b.time + BASE_SEC / 2));
    b.open = s.rp(b.open * Math.exp(offsetAt(s, b.time)));
    b.close = s.rp(b.close * Math.exp(offsetAt(s, b.time + BASE_SEC)));
    let high = Math.max(b.open, b.close, s.rp(b.high * mid));
    let low = Math.min(b.open, b.close, s.rp(b.low * mid));
    for (const [sec, price] of s.pins) {
      if (sec < b.time || sec >= b.time + BASE_SEC) continue;
      high = Math.max(high, price);
      low = Math.min(low, price);
    }
    b.high = high;
    b.low = low;
    return b;
  }

  /* The base bars, oldest first, reaching back to fromSec at least. */
  function base(s, fromSec) {
    if (!s.hist['15m']) {
      s.gen = baseGen(s);
      s.subs = new Map();
      s.hist['15m'] = { bars: [baseBar(s)], chunks: 1 };
    }
    const h = s.hist['15m'];
    let t = h.bars[0].time;
    if (t > fromSec) {
      const older = [];
      while (t > fromSec) { const b = baseBar(s); older.push(b); t = b.time; }
      h.bars = older.reverse().concat(h.bars);
    }
    return h.bars;
  }

  /* index of the first bar at or after sec */
  function lowerBound(bars, sec) {
    let lo = 0;
    let hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time < sec) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /* The 1m bars inside one base bar: they open and close with it and reach its high and low. The forming bar gives only the
     minutes that have started. */
  function minutes(s, bar) {
    const forming = bar.time + BASE_SEC > now() / 1000;
    if (!forming && s.subs.has(bar.time)) return s.subs.get(bar.time);
    const k = Math.max(1, Math.min(15, Math.floor((now() / 1000 - bar.time) / 60) + 1));
    const r = makeRng(seed + ':sub:' + s.m.id + ':' + bar.time);
    const sg = Math.log(bar.high / bar.low) / Math.sqrt(k) * 0.7;
    const walk = [0];
    for (let i = 1; i <= k; i++) walk.push(walk[i - 1] + r.normal() * sg);
    const at = (i) => (i === 0 ? bar.open : i === k ? bar.close : Math.max(bar.low, Math.min(bar.high, s.rp(bar.open * Math.exp(Math.log(bar.close / bar.open) * i / k + walk[i] - walk[k] * i / k)))));
    const out = [];
    const weights = [];
    let total = 0;
    let top = 0;
    let bottom = 0;
    for (let i = 0; i < k; i++) {
      const open = at(i);
      const close = at(i + 1);
      const high = Math.min(bar.high, Math.max(open, close, s.rp(Math.max(open, close) * Math.exp(Math.abs(r.normal()) * sg * 0.3))));
      const low = Math.max(bar.low, Math.min(open, close, s.rp(Math.min(open, close) * Math.exp(-Math.abs(r.normal()) * sg * 0.3))));
      out.push({ time: bar.time + i * 60, open, high, low, close, volume: 0 });
      weights.push(0.3 + r.uniform());
      total += weights[i];
      if (high > out[top].high) top = i;
      if (low < out[bottom].low) bottom = i;
    }
    out[top].high = bar.high;
    out[bottom].low = bar.low;
    for (let i = 0; i < k; i++) out[i].volume = s.rs(bar.volume * weights[i] / total);
    for (const [sec, price] of s.pins) {
      const m = out[Math.floor((sec - bar.time) / 60)];
      if (!m) continue;
      m.high = Math.max(m.high, price);
      m.low = Math.min(m.low, price);
    }
    if (!forming) s.subs.set(bar.time, out);
    return out;
  }

  /* bars (oldest first) folded into bars of sec seconds */
  function fold(s, bars, sec) {
    const out = [];
    let cur = null;
    for (const b of bars) {
      const time = Math.floor(b.time / sec) * sec;
      if (!cur || cur.time !== time) {
        cur = { time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
        out.push(cur);
      } else {
        cur.high = Math.max(cur.high, b.high);
        cur.low = Math.min(cur.low, b.low);
        cur.close = b.close;
        cur.volume = s.rs(cur.volume + b.volume);
      }
    }
    return out;
  }

  /* At least n bars of tf that start before `before` (seconds), oldest first. `next` is the open that follows them. */
  function barsBefore(s, tf, before, next, n) {
    const sec = TF_SEC[tf];
    const from = Math.floor((before - 1) / sec) * sec - (n - 1) * sec;
    if (sec < BASE_SEC) {
      const b = base(s, Math.floor(from / BASE_SEC) * BASE_SEC);
      const one = [];
      for (let i = lowerBound(b, Math.floor(from / BASE_SEC) * BASE_SEC); i < b.length && b[i].time < before; i++) one.push(...minutes(s, b[i]));
      return fold(s, one, sec).filter((x) => x.time >= from && x.time < before);
    }
    let agg = [];
    if (before > winStart) {
      const lo = Math.max(from, winStart);
      const b = base(s, lo);
      agg = fold(s, b.slice(lowerBound(b, lo), lowerBound(b, before)), sec);
    }
    if (agg.length >= n) return agg;
    const end = agg.length ? agg[0].time : before;
    const price = agg.length ? agg[0].open : next;
    const h = s.hist[tf];
    return genBars(s, tf, price, end - sec, n - agg.length, h ? h.chunks++ : 0).concat(agg);
  }

  /* The loaded bars of tf, at least `need` of them. */
  function history(id, tf, need = HIST_BARS) {
    const s = S.get(id);
    if (tf === '15m') {
      base(s, baseEnd - (need - 1) * BASE_SEC);
      return s.hist[tf];
    }
    if (!s.hist[tf]) {
      const tfSec = TF_SEC[tf];
      const end = Math.floor(now() / 1000 / tfSec) * tfSec;
      s.hist[tf] = { bars: barsBefore(s, tf, end + tfSec, s.last, need), chunks: 1 };
    } else if (s.hist[tf].bars.length < need) {
      extendBack(id, tf, need - s.hist[tf].bars.length);
    }
    return s.hist[tf];
  }

  /* Older bars before the first loaded one (scrolling the chart back). */
  function extendBack(id, tf, n) {
    const s = S.get(id);
    const h = s.hist[tf] || history(id, tf);
    if (tf === '15m') {
      const had = h.bars.length;
      base(s, h.bars[0].time - n * BASE_SEC);
      return h.bars.slice(0, h.bars.length - had);
    }
    const older = barsBefore(s, tf, h.bars[0].time, h.bars[0].open, n);
    h.bars = older.concat(h.bars);
    return older;
  }

  /* The 1m bar at a past time: a price the chart shows at every timeframe. */
  function priceAt(id, ms) {
    const s = S.get(id);
    const sec = Math.floor(ms / 1000);
    const b = base(s, sec);
    const bar = b[Math.max(0, lowerBound(b, sec + 1) - 1)];
    const m = minutes(s, bar);
    return m[Math.max(0, Math.min(m.length - 1, Math.floor((sec - bar.time) / 60)))];
  }

  /* ---------- order book ---------- */
  function rawBook(s) {
    const bt = s.bookTick;
    let bestBid = Math.floor(s.mid / bt) * bt;
    if (s.mid - bestBid < bt * 0.2) bestBid -= bt;
    const bids = [];
    const asks = [];
    for (let i = 0; i < LEVELS; i++) {
      bids.push([roundTo(bestBid - i * bt, s.m.tick), roundTo(s.bidSizes[i], s.m.sizeStep)]);
      asks.push([roundTo(bestBid + (i + 1) * bt, s.m.tick), roundTo(s.askSizes[i], s.m.sizeStep)]);
    }
    return { bids, asks };
  }

  function group(levels, g, isBid, tick, step) {
    if (!g) return levels;
    const out = [];
    for (const [p, q] of levels) {
      const gp = roundTo((isBid ? Math.floor(p / g + 1e-9) : Math.ceil(p / g - 1e-9)) * g, tick);
      const last = out[out.length - 1];
      if (last && last[0] === gp) last[1] = roundTo(last[1] + q, step);
      else out.push([gp, q]);
    }
    return out;
  }

  /* Levels beyond the 60 simulated ones, so a grouped book and the depth chart have enough rows. Built from the same sizes,
     without drawing random numbers, so prices and matching are unchanged. */
  function deepen(s, b, n) {
    const bids = b.bids.slice();
    const asks = b.asks.slice();
    const far = (sizes, i) => roundTo(sizes[i % LEVELS] * 4 / (1 + (i % LEVELS) * 0.05), s.m.sizeStep);
    for (let i = LEVELS; i < Math.min(n, 12000); i++) {
      const bp = b.bids[0][0] - i * s.bookTick;
      if (bp > 0) bids.push([roundTo(bp, s.m.tick), far(s.bidSizes, i)]);
      asks.push([roundTo(b.asks[0][0] + i * s.bookTick, s.m.tick), far(s.askSizes, i)]);
    }
    return { bids, asks };
  }

  function book(id, depth = 20, g = 0) {
    const s = S.get(id);
    const b = rawBook(s);
    const gg = g && g > s.bookTick ? g : 0;
    const deep = gg ? deepen(s, b, Math.ceil(depth * gg / s.bookTick) + 1) : b;
    const bids = group(deep.bids, gg, true, s.m.tick, s.m.sizeStep).slice(0, depth);
    const asks = group(deep.asks, gg, false, s.m.tick, s.m.sizeStep).slice(0, depth);
    const bb = b.bids[0][0];
    const ba = b.asks[0][0];
    return { market: id, bids, asks, mid: roundTo((bb + ba) / 2, s.m.tick / 10), spread: roundTo(ba - bb, s.m.tick), bookTick: s.bookTick, ts: now() };
  }

  /* ---------- ticker ---------- */
  function ticker(id) {
    const s = S.get(id);
    const change = s.last - s.open24;
    return {
      market: id, last: s.last, mark: s.mark, index: roundTo(s.mid * (1 + s.basis), s.m.tick),
      open24h: s.open24, change24h: roundTo(change, s.m.tick), change24hPct: change / s.open24,
      high24h: s.high24, low24h: s.low24, volume24h: s.vol24, openInterest: s.oi,
      funding: s.funding, nextFundingAt: nextFundingAt(), status: s.m.status, statusReason: s.m.statusReason || '', ts: now()
    };
  }

  /* 24h stats from the base history so the header agrees with the chart. */
  function stats24(s) {
    const from = Math.floor(bootSec / 3600) * 3600 - 23 * 3600;
    const b = base(s, from);
    const bars = b.slice(lowerBound(b, from));
    s.open24 = bars[0].open;
    s.high24 = Math.max(...bars.map((x) => x.high));
    s.low24 = Math.min(...bars.map((x) => x.low));
  }
  for (const s of S.values()) { s.pins = []; stats24(s); }

  /* Makes the history pass through [[ms, price], …]. Called by the seed before anything has read this market. */
  function pin(id, list) {
    const s = S.get(id);
    s.pins = list.map(([ms, price]) => [Math.floor(ms / 1000), price]).sort((a, b) => b[0] - a[0]);
    s.knots = null;
    delete s.hist['15m'];
    const raw = s.pins.map(([sec]) => {
      const b = base(s, sec);
      const bar = b[Math.max(0, lowerBound(b, sec + 1) - 1)];
      return bar.open * Math.pow(bar.close / bar.open, (sec - bar.time) / BASE_SEC);
    });
    s.knots = [[bootSec, 0]].concat(s.pins.map(([sec, price], i) => [sec, Math.log(price / raw[i])]), [[s.pins[s.pins.length - 1][0] - 2 * DAY_SEC, 0]]);
    delete s.hist['15m'];
    stats24(s);
  }

  /* Recent prints before the first tick, so the tape is never empty (also with ?freeze=1, where no tick runs). Seeded per
     market, at the current best bid / ask give or take a few book steps; they use their own random stream, so prices and
     ticks are unchanged. */
  for (const [id, s] of S) {
    const r = makeRng(seed + ':tape:' + id);
    const b = rawBook(s);
    const t0 = now();
    let at = t0;
    let drift = 0;
    for (let j = 0; j < 40; j++) {
      const side = r.uniform() < 0.52 ? 'buy' : 'sell';
      const p = j ? roundTo((side === 'buy' ? b.asks[0][0] : b.bids[0][0]) + drift * s.bookTick, s.m.tick) : s.last;
      const q = roundTo(Math.max(s.m.sizeStep, s.levelSize * 0.15 * Math.exp(1.1 * r.normal())), s.m.sizeStep);
      s.trades.push({ id: 'T' + tradeSeq++, market: id, price: p, size: q, side, time: Math.round(at) });
      at -= s.printEvery * 1000 * (0.3 + 1.4 * r.uniform());
      drift = Math.max(-6, Math.min(6, drift + (r.uniform() < 0.5 ? -1 : 1) * (r.uniform() < 0.4 ? 1 : 0)));
    }
  }

  /* ---------- one tick ---------- */
  function step(dtMs) {
    const dt = dtMs / 1000;
    const changedBars = [];
    const newTrades = new Map();
    const nowMs = now();
    const nowSec = Math.floor(nowMs / 1000);
    for (const [id, s] of S) {
      if (s.m.status === 'halted') continue;
      const sigma = s.spec.dailyVol * volMult * Math.sqrt(dt / 86400);
      let ret = sigma * rng.normal();
      if (rng.uniform() < 0.002) ret += sigma * 6 * (rng.uniform() < 0.5 ? -1 : 1);
      s.mid *= Math.exp(ret);
      s.mark = roundTo(s.mark + 0.6 * (s.mid - s.mark), s.m.tick);
      s.basis = 0.98 * s.basis + 0.00002 * rng.normal();
      s.funding = Math.max(-0.0001, Math.min(0.0001, s.funding + 0.0000002 * rng.normal()));
      for (let i = 0; i < LEVELS; i++) {
        if (rng.uniform() < 0.25) s.bidSizes[i] = s.bidSizes[i] * 0.7 + 0.3 * s.levelSize * (0.3 + 1.4 * rng.uniform()) * (1 + i * 0.05) * (rng.uniform() < 0.01 ? 6 : 1);
        if (rng.uniform() < 0.25) s.askSizes[i] = s.askSizes[i] * 0.7 + 0.3 * s.levelSize * (0.3 + 1.4 * rng.uniform()) * (1 + i * 0.05) * (rng.uniform() < 0.01 ? 6 : 1);
      }
      const b = rawBook(s);
      const lam = dt / s.printEvery;
      const k = rng.poisson(lam);
      const fresh = [];
      for (let j = 0; j < k; j++) {
        const side = rng.uniform() < (ret > 0 ? 0.65 : 0.35) ? 'buy' : 'sell';
        const p = side === 'buy' ? b.asks[0][0] : b.bids[0][0];
        const q = roundTo(Math.max(s.m.sizeStep, s.levelSize * 0.15 * Math.exp(1.1 * rng.normal())), s.m.sizeStep);
        fresh.push({ id: 'T' + tradeSeq++, market: id, price: p, size: q, side, time: nowMs });
      }
      if (fresh.length) {
        const t = fresh[fresh.length - 1];
        s.last = t.price;
        s.lastSide = t.side;
        s.trades = fresh.slice().reverse().concat(s.trades).slice(0, 200);
        newTrades.set(id, fresh.slice().reverse());
      }
      s.high24 = Math.max(s.high24, s.last);
      s.low24 = Math.min(s.low24, s.last);
      const tVol = fresh.reduce((a, t) => a + t.size, 0);
      for (const tf of Object.keys(s.hist)) {
        const tfSec = TF_SEC[tf];
        const bars = s.hist[tf].bars;
        const start = Math.floor(nowSec / tfSec) * tfSec;
        let last = bars[bars.length - 1];
        if (start > last.time) {
          last = { time: start, open: last.close, high: Math.max(last.close, s.last), low: Math.min(last.close, s.last), close: s.last, volume: 0 };
          bars.push(last);
          /* the base is never trimmed below its window: the other timeframes are built from it */
          if (bars.length > (tf === '15m' ? MAX_BARS * 4 : MAX_BARS)) bars.shift();
        }
        last.close = s.last;
        last.high = Math.max(last.high, s.last);
        last.low = Math.min(last.low, s.last);
        last.volume = roundTo(last.volume + tVol, s.m.sizeStep);
        changedBars.push({ market: id, tf, bar: { ...last } });
      }
    }
    return { changedBars, newTrades };
  }

  return {
    ids: () => [...S.keys()],
    market: (id) => (S.get(id) ? S.get(id).m : undefined),
    markets: () => [...S.values()].map((s) => s.m),
    has: (id) => S.has(id),
    state: (id) => S.get(id),
    mark: (id) => S.get(id).mark,
    rawBook: (id) => rawBook(S.get(id)),
    book,
    ticker,
    history,
    extendBack,
    priceAt,
    pin,
    seed,
    trades: (id, n = 50) => S.get(id).trades.slice(0, n),
    setPrice(id, p) {
      const s = S.get(id);
      s.mid = p;
      s.mark = roundTo(p, s.m.tick);
      s.last = roundTo(p, s.m.tick);
    },
    step
  };
}

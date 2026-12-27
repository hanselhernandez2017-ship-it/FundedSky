/* Mock market data: a random walk per market, candle history for every timeframe, a moving order book and a trade stream.
   Everything is seeded (same seed, same history and ticks when the clock is virtual).

   Simplifications (fine for a UI mock, documented in ENGINE.md):
   - Each timeframe's history is generated on its own, ending at the current price, so 1m and 1h do not aggregate exactly.
     From the moment a timeframe is loaded, its live bars are built from the same ticks, so they agree going forward.
   - Our own orders take liquidity for pricing (slippage) but do not deplete the book for the next tick.
   Cadence (spec §14): the book is rebuilt every tick (100ms by default); prints arrive every 0.2–2s per market (busier markets
   more often); candles build live from the prints. Funding rates are per hour, as on the live platform. */

import { makeRng } from './rng.js';
import { MARKETS, toMarket } from './markets.js';
import { TF_SEC, roundTo } from '../adapter.js';

const LEVELS = 60;
const HIST_BARS = 600;
const MAX_BARS = 3000;

function niceStep(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const f = x / p;
  return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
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
      spec, m, mid: spec.price, mark: spec.price, basis: 0, last: spec.price, lastSide: 'buy',
      funding: 0.0000125 * (0.4 + 0.9 * r0.uniform()) * (r0.uniform() < 0.15 ? -1 : 1),
      printEvery: Math.min(2, Math.max(0.2, 2.5e8 / spec.vol24 * 0.5)),
      bookTick, levelSize, bidSizes: sizes(), askSizes: sizes(),
      trades: [], hist: {}, vol24: spec.vol24, oi: spec.oi, open24: spec.price, high24: spec.price, low24: spec.price
    });
  }

  /* ---------- candle history ---------- */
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

  function history(id, tf) {
    const s = S.get(id);
    if (!s.hist[tf]) {
      const tfSec = TF_SEC[tf];
      const end = Math.floor(now() / 1000 / tfSec) * tfSec;
      s.hist[tf] = { bars: genBars(s, tf, s.last, end, HIST_BARS, 0), chunks: 1 };
    }
    return s.hist[tf];
  }

  /* Older bars before the first loaded one (scrolling the chart back). */
  function extendBack(id, tf, n) {
    const s = S.get(id);
    const h = history(id, tf);
    const first = h.bars[0];
    const older = genBars(s, tf, first.open, first.time - TF_SEC[tf], n, h.chunks++);
    h.bars = older.concat(h.bars);
    return older;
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

  /* 24h stats from the 1h history so the header agrees with the chart. */
  for (const [id, s] of S) {
    const bars = history(id, '1h').bars.slice(-24);
    s.open24 = bars[0].open;
    s.high24 = Math.max(...bars.map((b) => b.high));
    s.low24 = Math.min(...bars.map((b) => b.low));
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
          if (bars.length > MAX_BARS) bars.splice(0, bars.length - MAX_BARS);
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

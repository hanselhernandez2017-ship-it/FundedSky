/* Extra candles some indicators need beyond the chart's own bars (datafeed only, no drawing):
   - days: daily bars, for Pivot Points;
   - seeds: the part of the first VWAP period that is older than the loaded bars, summed from a coarser timeframe.
   getAux() answers at once with what is here and starts the rest; onReady() is called when more arrives. */

import { periodStart } from './ind/math.js';

const SEED_TF = { session: ['15m', 900], week: ['1h', 3600], month: ['4h', 14400] };
/* the live server holds at most 500 bars of a timeframe: a series this long has older history */
const TRUNCATED = 450;
const RETRY_MS = 60000;

export function createAux({ engine, onReady }) {
  const cache = new Map();
  function fetched(key, args) {
    const have = cache.get(key);
    if (have && !(have.failed && Date.now() - have.failed > RETRY_MS)) return have.data;
    const slot = { data: null, failed: 0 };
    cache.set(key, slot);
    engine.getCandles(args).then((L) => { slot.data = L; onReady(); }, () => { slot.failed = Date.now(); });
    return null;
  }
  return {
    getAux(market, base, bars, list) {
      const out = { days: null, seeds: {}, truncated: base.length >= TRUNCATED };
      if (!bars.length) return out;
      const last = bars[bars.length - 1].time;
      if (list.some((x) => x.type === 'pivot')) out.days = fetched('d:' + market + ':' + Math.floor(last / 86400), { market, tf: '1d', limit: 500 });
      for (const x of list) {
        if (x.type !== 'vwap' || !out.truncated) continue;
        const [tf, sec] = SEED_TF[x.anchor] || SEED_TF.session;
        const first = bars[0].time;
        const start = periodStart(first, x.anchor);
        if (first <= start) continue;
        const L = fetched('s:' + market + ':' + x.anchor + ':' + first, { market, tf, limit: 500 });
        /* a seed that does not reach back to the period's start would be wrong too */
        if (!L || !L.length || L[0].time > start) continue;
        let pv = 0;
        let v = 0;
        for (const b of L) if (b.time >= start && b.time + sec <= first) { pv += ((b.high + b.low + b.close) / 3) * b.volume; v += b.volume; }
        out.seeds[x.anchor] = { start, pv, v };
      }
      return out;
    },
    clear() { cache.clear(); }
  };
}

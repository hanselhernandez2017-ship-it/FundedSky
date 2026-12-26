/* The "since entry" sparkline on each position: the trade's PnL path (price move in the position's favour) from the entry to
   the mark now. Closes come from engine.getCandles once per position and are refreshed every 30s; the last point follows the
   mark on every paint. Above the dashed entry line is profit, below it loss, for longs and shorts alike. */

import { TF_SEC } from '../engine/adapter.js';

const STALE = 30000;
const POINTS = 60;

export function createSparks(ctx, onData) {
  const cache = new Map();

  function load(pos, rec) {
    rec.loading = true;
    rec.at = ctx.now();
    const age = Math.max(0, (ctx.now() - pos.openedAt) / 1000);
    const tf = Object.keys(TF_SEC).find((k) => age / TF_SEC[k] <= POINTS) || '1d';
    const from = pos.openedAt / 1000 - TF_SEC[tf];
    ctx.engine.getCandles({ market: pos.market, tf, limit: Math.min(POINTS, Math.ceil(age / TF_SEC[tf]) + 2) }).then((bars) => {
      rec.closes = bars.filter((b) => b.time >= from).map((b) => b.close);
      rec.loading = false;
      onData();
    }).catch(() => { rec.loading = false; });
  }

  return function spark(pos, width, height) {
    const key = pos.accountId + '|' + pos.market + '|' + pos.openedAt;
    let rec = cache.get(key);
    if (!rec) { rec = { closes: [], at: 0, loading: false }; cache.set(key, rec); }
    if (!rec.loading && (!rec.at || ctx.now() - rec.at > STALE)) load(pos, rec);
    const dir = pos.side === 'long' ? 1 : -1;
    const vals = [pos.entryPrice, ...rec.closes.slice(0, -1), pos.markPrice].map((p) => dir * (p - pos.entryPrice));
    const lo = Math.min(0, ...vals);
    const hi = Math.max(0, ...vals);
    const range = hi - lo || 1;
    const x = (i) => (2 + i / (vals.length - 1) * (width - 4)).toFixed(1);
    const y = (v) => (2 + (hi - v) / range * (height - 4)).toFixed(1);
    const line = vals.map((v, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(v)).join('');
    const tone = pos.unrealizedPnl >= 0 ? 'up' : 'dn';
    return '<svg class="tb-spark ' + tone + '" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="none" role="img" aria-label="Price since entry, ' + (tone === 'up' ? 'in profit' : 'in loss') + '">'
      + '<path class="a" d="' + line + 'L' + x(vals.length - 1) + ' ' + y(0) + 'L' + x(0) + ' ' + y(0) + 'Z"/>'
      + '<path class="z" d="M2 ' + y(0) + 'H' + (width - 2) + '"/>'
      + '<path class="l" d="' + line + '"/>'
      + '<circle cx="' + x(vals.length - 1) + '" cy="' + y(vals[vals.length - 1]) + '" r="2"/></svg>';
  };
}

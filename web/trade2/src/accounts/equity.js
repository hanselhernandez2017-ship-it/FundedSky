/* Account equity mini-graph. Same history as the Portfolio screen (portfolio/history.js): the adapter's optional
   getEquityHistory, or with the mock a seeded SAMPLE curve, labelled as such; a real engine without the method gets no
   graph. The last point is always the live equity. */

import { sparkSvg, REFRESH_MS } from '../markets/spark.js';
import { loadHistory, isSample as sampleHistory } from '../portfolio/history.js';

const cache = new Map();

export const isSample = (ctx) => sampleHistory(ctx);
export const hasEquity = (ctx) => !!ctx.engine.getEquityHistory || sampleHistory(ctx);

/* Forget cached history (after a Practice reset). */
export function dropEquity(id) {
  cache.delete(id);
}

function series(ctx, a) {
  const hit = cache.get(a.id);
  if (hit && performance.now() - hit.at < REFRESH_MS) return hit.p;
  const p = loadHistory(ctx, a)
    .then((h) => h.pts.map((x) => x[1]))
    .catch(() => { cache.delete(a.id); return []; });
  cache.set(a.id, { at: performance.now(), p });
  return p;
}

/* opts: { w, h, floor: true draws the Max Loss floor beside the starting balance } */
export function paintEquity(ctx, el, a, opts = {}) {
  if (!el || !a || !hasEquity(ctx)) return;
  series(ctx, a).then((v) => {
    if (!el.isConnected || v.length < 2) return;
    const s = v.slice();
    s[s.length - 1] = a.equity;
    const guides = [{ value: a.startBalance, cls: 'start' }];
    if (opts.floor && a.rules && a.rules.maxLoss) guides.push({ value: a.rules.maxLoss.floor, cls: 'floor' });
    const html = sparkSvg(s, { w: opts.w, h: opts.h, tone: a.equity >= a.startBalance ? 'up' : 'dn', guides });
    if (el.spkHtml !== html) { el.spkHtml = html; el.innerHTML = html; }
  });
}

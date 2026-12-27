/* Account equity mini-graph. Same source as the Portfolio screen (shell/portfolio.js): the adapter's optional
   getEquityHistory({ accountId, range }) -> [[ms, equity], …]; with the mock a seeded SAMPLE curve, labelled as such; a real
   engine without the method gets no graph. The last point is always the live equity.
   sample() is a copy of the one in shell/portfolio.js so both draw the same curve; keep them equal until it is shared. */

import { sparkSvg, REFRESH_MS } from '../markets/spark.js';

const DAY = 86400000;
const cache = new Map();

function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

function bridge(rnd, t0, t1, a, b, n, amp) {
  const w = [0];
  for (let i = 1; i <= n; i++) w.push(w[i - 1] + (rnd() - 0.5) * amp);
  return w.map((v, i) => [t0 + (t1 - t0) * i / n, a + (b - a) * i / n + v - w[n] * i / n]);
}

function sample(a, now) {
  const midnight = now - (now % DAY);
  const days = Math.max(a.tradingDays > 0 ? 12 : 0, Math.min(90, a.tradingDays * 3));
  const amp = a.startBalance * 0.0045;
  const today = bridge(seeded(a.id + 'today'), midnight, now, a.dayStartEquity, a.equity, 24, a.positionsCount || a.todayPnl ? amp * 0.14 : 0);
  if (!days) return [[midnight - DAY, a.startBalance]].concat(today);
  const floor = a.rules && a.rules.maxLoss ? a.rules.maxLoss.floor + amp * 0.5 : 0;
  const past = bridge(seeded(a.id), midnight - days * DAY, midnight, a.startBalance, a.dayStartEquity, days * 4, amp * 1.5).map((p) => [p[0], Math.max(floor, p[1])]);
  past[past.length - 1] = [midnight, a.dayStartEquity];
  return past.slice(0, -1).concat(today);
}

export const isSample = (ctx) => !ctx.engine.getEquityHistory && !!ctx.engine.debug;
export const hasEquity = (ctx) => !!ctx.engine.getEquityHistory || isSample(ctx);

/* Forget cached history (after a Practice reset). */
export function dropEquity(id) {
  cache.delete(id);
}

function series(ctx, a) {
  const hit = cache.get(a.id);
  if (hit && performance.now() - hit.at < REFRESH_MS) return hit.p;
  const p = (isSample(ctx) ? Promise.resolve(sample(a, ctx.now())) : ctx.engine.getEquityHistory({ accountId: a.id, range: 'All' }))
    .then((h) => h.map((x) => x[1]))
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

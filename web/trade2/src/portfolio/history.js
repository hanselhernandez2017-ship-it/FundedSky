/* Account history for the Portfolio visuals and the mini equity graphs.

   A history is { pts: [[ms, equity, balance], …], fills, funding, sample }.
   - Fills and funding come from the engine. The balance at any time is today's balance minus everything recorded after it.
   - Equity comes from engine.getEquityHistory({ accountId, range }) -> [[ms, equity, balance?], …] when the adapter has it
     (not yet part of the contract). In the preview the mock's debug.equityHistory(accountId) is drawn (a seeded SAMPLE curve if it
     is missing), labelled as sample either way.
     A real engine without the method gets the balance line only: no equity is made up there. */

const DAY = 86400000;
/* the most fills and funding rows asked for; at this many, older ones may be missing */
export const LIMIT = 1000;

export const isSample = (ctx) => !ctx.engine.getEquityHistory && !!ctx.engine.debug;

function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

/* a bridge: a random walk bent so it starts at a and ends exactly at b */
function bridge(rnd, t0, t1, a, b, n, amp) {
  const w = [0];
  for (let i = 1; i <= n; i++) w.push(w[i - 1] + (rnd() - 0.5) * amp);
  return w.map((v, i) => [t0 + (t1 - t0) * i / n, a + (b - a) * i / n + v - w[n] * i / n]);
}

/* what changed the balance, oldest first: [[ms, amount], …] */
export function records(fills, funding) {
  return fills.map((f) => [f.time, (f.realizedPnl || 0) - (f.fee || 0)]).concat(funding.map((u) => [u.time, u.payment])).sort((x, y) => x[0] - y[0]);
}

export function balanceAt(a, recs, t) {
  let b = a.balance;
  for (let i = recs.length - 1; i >= 0 && recs[i][0] > t; i--) b -= recs[i][1];
  return b;
}

/* The preview's curve. The balance steps with the recorded fills and funding; equity adds an open-position swing that passes
   through the day's starting equity and ends on the live equity. Before the first record it is a seeded walk from the start
   balance. The swing is a function of time, so a new fill never reshapes the past. */
function samplePoints(a, recs, now) {
  const midnight = now - (now % DAY);
  const from = recs.length ? Math.min(recs[0][0] - 1, midnight) : midnight;
  const eqFrom = from < midnight ? balanceAt(a, recs, from) : a.dayStartEquity;
  const balFrom = balanceAt(a, recs, from);
  const moved = a.tradingDays > 0 || a.dayStartEquity !== a.startBalance || recs.length > 0;
  const amp = a.startBalance * 0.0045;
  const days = Math.max(moved ? 12 : 0, Math.min(90, a.tradingDays * 3));
  let past = [[from - DAY, a.startBalance, a.startBalance]];
  if (days) {
    /* kept above the max loss floor, so the sample never shows a breach that did not happen */
    const floor = a.rules ? a.rules.maxLoss.floor + amp * 0.5 : 0;
    const walk = bridge(seeded(a.id), from - days * DAY, from, a.startBalance, eqFrom, days * 4, amp * 1.5);
    /* the balance moves once a day, as closed trades would, not with every wiggle of equity */
    past = walk.slice(0, -1).map((p, i) => [p[0], Math.max(floor, p[1]), Math.max(floor, walk[i - (i % 4)][1]) + (balFrom - eqFrom) * (i - (i % 4)) / (walk.length - 1)]);
  }
  const rnd = seeded(a.id + 'swing');
  const waves = [2.1, 0.73, 0.29].map((h) => [h * 3600000, rnd() * 6.28]);
  const swing = a.positionsCount || a.todayPnl ? Math.max(amp * 0.14, Math.abs(a.todayPnl) * 0.25) : 0;
  const knots = [[from, eqFrom - balFrom], [midnight, a.dayStartEquity - balanceAt(a, recs, midnight)], [now, a.equity - a.balance]].filter((k, i, all) => i === 0 || k[0] > all[i - 1][0]);
  const times = new Set([from, midnight, now]);
  for (let i = 1; i < 72; i++) times.add(Math.round(from + (now - from) * i / 72));
  for (let i = 1; i < 24; i++) times.add(Math.round(midnight + (now - midnight) * i / 24));
  recs.forEach((r) => { if (r[0] > from && r[0] <= now) times.add(r[0]); });
  const recent = [...times].sort((x, y) => x - y).map((t) => {
    let j = 1;
    while (j < knots.length - 1 && t > knots[j][0]) j++;
    const lo = knots[j - 1];
    const hi = knots[j] || lo;
    const f = hi[0] === lo[0] ? 1 : Math.max(0, Math.min(1, (t - lo[0]) / (hi[0] - lo[0])));
    const noise = waves.reduce((s, w) => s + Math.sin(t / w[0] + w[1]), 0) / 3 * swing * Math.sin(Math.PI * f);
    const bal = balanceAt(a, recs, t);
    return [t, bal + lo[1] + (hi[1] - lo[1]) * f + noise, bal];
  });
  return past.concat(recent);
}

export async function loadHistory(ctx, a) {
  const [fills, funding] = await Promise.all([ctx.engine.getFills(a.id, { limit: LIMIT }), ctx.engine.getFundingHistory(a.id, { limit: LIMIT })]);
  const recs = records(fills, funding);
  const now = ctx.now();
  let pts = [];
  let balanceOnly = false;
  if (isSample(ctx)) pts = ctx.engine.debug.equityHistory ? ctx.engine.debug.equityHistory(a.id) : samplePoints(a, recs, now);
  else if (ctx.engine.getEquityHistory) {
    const h = await ctx.engine.getEquityHistory({ accountId: a.id, range: 'All' });
    pts = h.map((p) => [p[0], p[1], p[2] != null ? p[2] : balanceAt(a, recs, p[0])]);
  } else if (recs.length) {
    balanceOnly = true;
    pts = [[recs[0][0] - 1, null, balanceAt(a, recs, recs[0][0] - 1)]].concat(recs.map((r) => [r[0], null, balanceAt(a, recs, r[0])]), [[now, null, a.balance]]);
  }
  return { pts, fills, funding, sample: isSample(ctx), balanceOnly };
}

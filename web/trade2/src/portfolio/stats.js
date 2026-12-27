/* Figures worked out from the account's own fills and funding. Nothing here is estimated.
   A closed trade is the closing fills of one order. Its PnL is the price PnL, before fees and funding; Net PnL takes both off.
   Days are UTC, as the rules are. */

const DAY = 86400000;

export const dayOf = (ms) => Math.floor(ms / DAY);
export const isClose = (f) => String(f.direction || '').startsWith('Close');

/* newest first */
export function trades(fills) {
  const map = new Map();
  for (const f of fills) {
    if (!isClose(f)) continue;
    const k = f.orderId + ':' + f.market;
    const t = map.get(k);
    if (t) { t.pnl += f.realizedPnl; t.size += f.size; t.fills += 1; t.time = Math.max(t.time, f.time); }
    else map.set(k, { id: k, market: f.market, side: f.direction.endsWith('Long') ? 'Long' : 'Short', size: f.size, pnl: f.realizedPnl, time: f.time, kind: f.kind, fillId: f.id, fills: 1 });
  }
  return [...map.values()].sort((a, b) => b.time - a.time);
}

export function summary(list, fills, funding) {
  const wins = list.filter((t) => t.pnl > 0);
  const losses = list.filter((t) => t.pnl < 0);
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
  const gross = sum(wins, (t) => t.pnl);
  const lost = -sum(losses, (t) => t.pnl);
  const fees = sum(fills, (f) => f.fee || 0);
  const paid = sum(funding, (u) => u.payment);
  const ranked = list.slice().sort((a, b) => b.pnl - a.pnl);
  return {
    count: list.length,
    winRate: list.length ? wins.length / list.length : null,
    wins: wins.length,
    losses: losses.length,
    factor: lost > 0 ? gross / lost : null,
    avgWin: wins.length ? gross / wins.length : null,
    avgLoss: losses.length ? -lost / losses.length : null,
    best: ranked.length ? ranked[0] : null,
    worst: ranked.length ? ranked[ranked.length - 1] : null,
    fees,
    funding: paid,
    net: sum(fills, (f) => f.realizedPnl || 0) - fees + paid,
    top: ranked.filter((t) => t.pnl > 0).slice(0, 3),
    bottom: ranked.filter((t) => t.pnl < 0).reverse().slice(0, 3)
  };
}

/* day number -> { pnl, trades, fills } */
export function byDay(fills) {
  const map = new Map();
  for (const f of fills) {
    const k = dayOf(f.time);
    let d = map.get(k);
    if (!d) map.set(k, d = { pnl: 0, fills: [], orders: new Set() });
    d.fills.push(f);
    if (isClose(f)) { d.pnl += f.realizedPnl; d.orders.add(f.orderId); }
  }
  return map;
}

/* one row per market, biggest first */
export function byMarket(fills, mode) {
  const map = new Map();
  for (const f of fills) {
    if (mode === 'pnl' && !isClose(f)) continue;
    map.set(f.market, (map.get(f.market) || 0) + (mode === 'pnl' ? f.realizedPnl : f.price * f.size));
  }
  const total = [...map.values()].reduce((s, v) => s + Math.abs(v), 0);
  return [...map].map(([market, value]) => ({ market, value, share: total ? Math.abs(value) / total : 0 })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
}

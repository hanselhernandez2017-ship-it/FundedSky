/* Breach Price and Pass Price for one open position. Pure maths, no imports: the positions table shows these and
   tools/qa/trade2_breach_price.test.js checks them. Nothing here decides anything: the server judges every rule.

   The server (server/rules.js perpsCheck) judges equity: a loss rule breaks when equity <= its line, the target is met when a
   flat account's equity >= its line. One position moves equity by size x (price - mark), with every other position held at its
   current mark. The lines themselves never move with the price (the trailing line follows closed balance only). */

/* past this many times the mark a price says nothing useful (same limit as the liquidation price, core/risk.js) */
const FAR = 10;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const reachable = (px, mark) => (px > 0 && px <= mark * FAR ? px : null);

/* The mark price at which this position alone would take equity down to the nearer (higher) of the Daily Loss and Max Loss
   lines. side 'long' | 'short', size in base units. -> { price, rule: 'daily' | 'max' } or null when it can't be reached (or
   the account has no loss line, or is already at it). */
export function breachPrice({ side, size, mark, equity, rules }) {
  if (!rules || !(size > 0) || !(mark > 0) || !fin(equity)) return null;
  const d = rules.dailyLoss && fin(rules.dailyLoss.floor) ? rules.dailyLoss.floor : null;
  const m = rules.maxLoss && fin(rules.maxLoss.floor) ? rules.maxLoss.floor : null;
  if (d == null && m == null) return null;
  const rule = d != null && (m == null || d > m) ? 'daily' : 'max';
  const room = equity - (rule === 'daily' ? d : m);
  if (!(room > 0)) return null;
  const price = reachable(mark - (side === 'short' ? -1 : 1) * room / size, mark);
  return price == null ? null : { price, rule };
}

/* The equity the Profit Target needs: the server's line when it sends one (engine accounts, whose left is on the closed balance);
   else from how much is left (line - equity) and the target's size; once nothing is left the line is the starting balance plus the
   target. null when the account has no target. */
export function targetLine({ equity, startBalance, rules }) {
  const t = rules && rules.profitTarget;
  if (!t || !fin(t.target)) return null;
  if (fin(t.line)) return t.line;
  if (t.left > 0 && fin(equity)) return equity + t.left;
  return fin(startBalance) ? startBalance + t.target : null;
}

/* The price at which closing this position (taker fee paid) would leave equity on the target line. A long passes at or above
   it, a short at or below it. null when no price does that in a reachable range. */
export function passPrice({ side, size, mark, equity, line, fee = 0 }) {
  if (!(size > 0) || !(mark > 0) || !fin(equity) || !fin(line)) return null;
  const dir = side === 'short' ? -1 : 1;
  /* equity + dir x size x (p - mark) - fee x size x p = line */
  const price = (line - equity + dir * size * mark) / (size * (dir - fee));
  return reachable(price, mark);
}

/* The Breach Price after a new order (the order panel's Estimated Breach Price): the position this market would hold once the order
   fills, and the equity right after that fill at the current mark (the fee paid, and the gap between the fill and the mark booked),
   then breachPrice() on them, so the order panel and the positions table give the same number once it has filled. Every other
   position is held at its mark. pos: { side 'long' | 'short', size } or null; orderSide 'buy' | 'sell'; qty (base units); fill: the
   expected average fill; fee: the expected fee in dollars. -> { price, rule, side, size } or null (flat after the order, no loss line,
   unreachable). */
export function orderBreachPrice({ pos, orderSide, qty, fill, fee = 0, mark, equity, rules }) {
  if (!(qty > 0) || !(mark > 0) || !(fill > 0) || !fin(equity)) return null;
  const held = pos && pos.size > 0 ? (pos.side === 'short' ? -pos.size : pos.size) : 0;
  const dq = orderSide === 'sell' ? -qty : qty;
  const after = held + dq;
  if (Math.abs(after) < 1e-12) return null;
  const eq = equity - (fin(fee) ? fee : 0) + dq * (mark - fill);
  const r = breachPrice({ side: after > 0 ? 'long' : 'short', size: Math.abs(after), mark, equity: eq, rules });
  return r ? { ...r, side: after > 0 ? 'long' : 'short', size: Math.abs(after) } : null;
}

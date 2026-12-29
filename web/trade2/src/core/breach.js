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

/* The equity the Profit Target needs. The server sends how much is left (line - equity) and the target's size; once nothing is
   left the line is the starting balance plus the target. null when the account has no target. */
export function targetLine({ equity, startBalance, rules }) {
  const t = rules && rules.profitTarget;
  if (!t || !fin(t.target)) return null;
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

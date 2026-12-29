/* The account tiles of the Portfolio (Balance, Available, Today's PnL, Margin Usage): the figures that move with the price. */

import { usd, pct, tone } from '../core/format.js';

/* today: false where a 24H Net P&L card stands beside them (Analytics): Unrealized PnL takes the place of Today's PnL */
export function tilesHtml(a, { today = true } = {}) {
  const used = a.equity > 0 ? Math.min(1, (a.marginUsed + a.orderMargin) / a.equity) : 0;
  return '<div><span>Balance</span><b class="fig">' + usd(a.balance) + '</b></div><div><span>Available</span><b class="fig">' + usd(a.available) + '</b></div>'
    + (today ? '<div><span>Today\u2019s PnL</span><b class="fig ' + tone(a.todayPnl) + '">' + usd(a.todayPnl, { sign: true }) + '</b></div>'
      : '<div><span>Unrealized PnL</span><b class="fig ' + tone(a.unrealizedPnl) + '">' + usd(a.unrealizedPnl, { sign: true }) + '</b></div>')
    + '<div><span>Margin Usage</span><b class="fig">' + pct(used, { sign: false, d: 1 }) + '</b><i class="t2-meter"><i style="width:' + (used * 100).toFixed(1) + '%"></i></i></div>';
}

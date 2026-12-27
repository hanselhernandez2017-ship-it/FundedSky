/* SAMPLE accounts for the mock: one of each kind and status, so every screen state can be seen. Rules follow the live
   programmes' shape: Daily Loss 3% of the start (measured from the 00:00 UTC equity), Max Loss 6% of the start, Profit Target
   10% (1-Step), 8% (2-Step Phase 1) or 5% (2-Step Phase 2). The figures are sample data, not a trader's. Each account's
   closed trades (history.js) add up to the balance shown here.
   seedDemoAccounts adds a brand-new empty account for the demo switcher (?demo=1). */

import { buildHistory, netOf } from './history.js';

export const DEFAULT_ACCOUNT = 'FS-50K-10432';

const H = 3600e3;
const D = 86400e3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateText = (ms) => MONTHS[new Date(ms).getUTCMonth()] + ' ' + new Date(ms).getUTCDate();

/* Adds the account, its history and its open positions, then sets every figure that follows from the history. */
function seeded(ledger, feed, t, a, h) {
  const acc = ledger.addAccount(a);
  const open = h.open || [];
  const built = buildHistory(feed, a.id, { start: a.startBalance, dailyLoss: a.dailyLoss, maxLoss: a.maxLoss, trailing: a.kind === 'funded', winRate: 0.54, risk: 0.0028, maxNotional: 1.2, days: 28, ...h }, t);
  ledger.seedHistory(a.id, built.events.concat(h.extra || []));
  for (const p of open) ledger.seedPosition(a.id, p.market, p.side, p.size, p.entry, { leverage: p.leverage, openedAt: p.openedAt, fundingPaid: built.fundingPaid.get(p.market), tp: p.tp, sl: p.sl });
  const list = built.events.slice().sort((x, y) => x.time - y.time);
  const midnight = t - (t % D);
  let bal = a.startBalance;
  let atMidnight = a.startBalance;
  let peak = bal;
  for (const e of list) {
    bal += netOf(e);
    peak = Math.max(peak, bal);
    if (e.time < midnight) atMidnight = bal;
  }
  acc.balance = bal;
  acc.peakBalance = peak;
  acc.tradingDays = new Set(list.filter((e) => e.fill && e.fill.direction.startsWith('Open')).map((e) => Math.floor(e.time / D))).size;
  if (list.length) acc.createdAt = Math.min(acc.createdAt, list[0].time - 20 * H);
  if (h.dayStartBalance != null) acc.dayStartEquity = h.dayStartBalance;
  else {
    /* the higher of balance and equity at 00:00 UTC, as live */
    let upnl = 0;
    for (const p of open) if (p.openedAt < midnight) upnl += (p.side === 'long' ? 1 : -1) * p.size * (feed.priceAt(p.market, midnight).close - p.entry);
    acc.dayStartEquity = atMidnight + Math.max(0, upnl);
  }
}

export function seedAccounts(ledger, feed, now) {
  const t = now();
  const midnight = t - (t % D);
  const px = (id) => feed.mark(id);
  const r1 = (x) => Math.round(x * 10) / 10;
  const r2 = (x) => Math.round(x * 100) / 100;
  const r100 = (x) => Math.round(x / 100) * 100;

  /* The open positions' entries are set from the seeded marks, and the candle history is pinned through them. */
  const btcIn = Math.round(px('BTC-USD') * 0.9907 / 10) * 10;
  const ethIn = r1(px('ETH-USD') * 1.0085);
  const ethIn2 = r1(px('ETH-USD') * 0.996);
  const solIn = r2(px('SOL-USD') * 1.0079);
  const goldIn = r1(px('GOLD-USD') * 0.998);
  const at = { btc: t - 2.5 * H, eth: t - 5 * H, eth2: t - 9 * H, sol: t - 3.5 * H, gold: t - 76 * H };
  feed.pin('BTC-USD', [[at.btc, btcIn]]);
  feed.pin('ETH-USD', [[at.eth, ethIn], [at.eth2, ethIn2]]);
  /* yesterday's closed SOL trade, at its own prices */
  const solWin = { market: 'SOL-USD', side: 'long', size: 40, entry: 184, exit: 189.31, leverage: 5, openedAt: t - 30 * H, closedAt: t - 26 * H };
  feed.pin('SOL-USD', [[at.sol, solIn], [solWin.closedAt, solWin.exit], [solWin.openedAt, solWin.entry]]);
  feed.pin('GOLD-USD', [[at.gold, goldIn]]);

  seeded(ledger, feed, t, { id: 'PR-50K-7731', label: 'Practice Account', kind: 'practice', startBalance: 50000, createdAt: t - 9 * D },
    { days: 8, end: 50512.6, dayStartBalance: 50386.4, today: [210, -90] });

  /* The default account looks like a working day (design A): BTC long with a TP and an SL, ETH short, SOL long, and a resting
     BTC Buy Limit, so the chart shows its tags and the tables are not sparse. */
  const ethBid = r1(px('ETH-USD') * 0.94);
  seeded(ledger, feed, t, { id: 'FS-50K-10432', label: 'Classic 1-Step 50K', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step',
    startBalance: 50000, dailyLoss: 1500, maxLoss: 3000, profitTarget: 5000, createdAt: t - 30 * D },
    { end: 51137.32, dayStartBalance: 51170.31, today: [165, -170], min: 48400, max: 52600, fixed: [solWin],
      open: [
        { market: 'BTC-USD', side: 'long', size: 0.25, entry: btcIn, leverage: 10, openedAt: at.btc, tp: r100(px('BTC-USD') * 1.0145), sl: r100(px('BTC-USD') * 0.9723) },
        { market: 'ETH-USD', side: 'short', size: 2, entry: ethIn, leverage: 10, openedAt: at.eth, limit: true },
        { market: 'SOL-USD', side: 'long', size: 12, entry: solIn, leverage: 5, openedAt: at.sol }
      ],
      extra: [{ time: t - 38 * H, order: { market: 'ETH-USD', side: 'buy', type: 'limit', size: 1.5, filled: 0, price: ethBid, status: 'cancelled', reason: 'Cancelled by you.', createdAt: t - 40 * H, updatedAt: t - 38 * H } }] });
  ledger.placeOrder({ accountId: 'FS-50K-10432', market: 'BTC-USD', side: 'buy', type: 'limit', size: 0.1, price: r100(px('BTC-USD') * 0.982), tif: 'gtc' });

  /* 84% of today's Daily Loss is used: two losing trades this morning */
  seeded(ledger, feed, t, { id: 'FS-100K-20811', label: '2-Step 100K', kind: 'evaluation', program: '2-Step', phase: '2-step-2',
    startBalance: 100000, dailyLoss: 3000, maxLoss: 6000, profitTarget: 5000, createdAt: t - 30 * D },
    { end: 98741.2, dayStartBalance: 101210, today: [-1100, 240, -1400], risk: 0.0024, min: 96500, max: 103800,
      open: [{ market: 'ETH-USD', side: 'short', size: 4, entry: ethIn2, leverage: 5, openedAt: at.eth2 }] });

  seeded(ledger, feed, t, { id: 'FD-50K-3307', label: 'Funded 50K', kind: 'funded', program: 'Classic 1-Step', startBalance: 50000, dailyLoss: 1500, maxLoss: 3000, createdAt: t - 41 * D },
    { days: 34, end: 52310.4, min: 49000, max: 52800 });

  /* the payout was asked for two days ago: nothing was opened after that */
  const asked = midnight - 2 * D;
  seeded(ledger, feed, t, { id: 'FD-25K-2290', label: 'Funded 25K', kind: 'funded', program: '2-Step', startBalance: 25000, dailyLoss: 750, maxLoss: 1500,
    status: 'payout-review', statusReason: 'Payout requested ' + dateText(asked) + ': you can close positions but not open new ones until it is paid.', createdAt: t - 63 * D },
    { days: 34, lastDay: asked - D, end: 26120.75, min: 24400, max: 26500,
      open: [{ market: 'GOLD-USD', side: 'long', size: 2, entry: goldIn, leverage: 8, openedAt: at.gold }] });

  const broke = midnight - 4 * D + 15 * H + 41 * 60e3;
  seeded(ledger, feed, t, { id: 'FS-25K-09912', label: 'Classic 1-Step 25K', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step', startBalance: 25000, dailyLoss: 750, maxLoss: 1500, profitTarget: 2500,
    status: 'breached', statusReason: 'Max Loss reached on ' + dateText(broke) + ' at 15:41 UTC: equity fell to $23,480.10 (floor $23,500.00).', createdAt: t - 36 * D },
    { days: 26, lastDay: broke - D, end: 23480.1, final: { at: broke, before: 24085.4 }, winRate: 0.47, min: 23800, max: 25900 });

  seeded(ledger, feed, t, { id: 'FS-10K-08870', label: '1-Step 10K', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step', startBalance: 10000, dailyLoss: 300, maxLoss: 600, profitTarget: 1000,
    status: 'passed', statusReason: 'Profit Target reached with a closed balance of $11,042.50.', createdAt: t - 33 * D },
    { days: 26, lastDay: midnight - 3 * D, end: 11042.5, risk: 0.005, lastWin: true, min: 9600, max: 10990 });
}

export function seedDemoAccounts(ledger, now) {
  ledger.addAccount({ id: 'FS-50K-NEW01', label: 'Classic 1-Step 50K (New)', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step',
    startBalance: 50000, dailyLoss: 1500, maxLoss: 3000, profitTarget: 5000, createdAt: now() });
}

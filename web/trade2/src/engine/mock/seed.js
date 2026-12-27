/* SAMPLE accounts for the mock: one of each kind and status, so every screen state can be seen. Rules follow the live
   programmes' shape: Daily Loss 3% of the start (measured from the 00:00 UTC equity), Max Loss 6% of the start, Profit Target
   10% (1-Step), 8% (2-Step Phase 1) or 5% (2-Step Phase 2). The figures are sample data, not a trader's.
   seedDemoAccounts adds a brand-new empty account for the demo switcher (?demo=1). */

export const DEFAULT_ACCOUNT = 'FS-50K-10432';

export function seedAccounts(ledger, feed, now) {
  const t = now();
  const H = 3600e3;
  const D = 86400e3;
  const px = (id) => feed.mark(id);

  ledger.addAccount({ id: 'PR-50K-7731', label: 'Practice Account', kind: 'practice', startBalance: 50000, createdAt: t - 9 * D });

  /* The default account looks like a working day (design A): BTC long with a TP and an SL, ETH short, SOL long, and a resting
     BTC Buy Limit, so the chart shows its tags and the tables are not sparse. Entries are set from the seeded marks. */
  const r1 = (x) => Math.round(x * 10) / 10;
  const r2 = (x) => Math.round(x * 100) / 100;
  const r100 = (x) => Math.round(x / 100) * 100;
  const btcIn = Math.round(px('BTC-USD') * 0.9907 / 10) * 10;
  const ethIn = r1(px('ETH-USD') * 1.0085);
  const solIn = r2(px('SOL-USD') * 1.0079);
  ledger.addAccount({ id: 'FS-50K-10432', label: 'Classic 1-Step 50K', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step',
    startBalance: 50000, balance: 51137.32, dayStartEquity: 51170.31, dailyLoss: 1500, maxLoss: 3000, profitTarget: 5000, tradingDays: 2, createdAt: t - 12 * D });
  ledger.seedPosition('FS-50K-10432', 'BTC-USD', 'long', 0.25, btcIn, { leverage: 10, openedAt: t - 2.5 * H, fundingPaid: -2.31, tp: r100(px('BTC-USD') * 1.0145), sl: r100(px('BTC-USD') * 0.9723) });
  ledger.seedPosition('FS-50K-10432', 'ETH-USD', 'short', 2, ethIn, { leverage: 10, openedAt: t - 5 * H, fundingPaid: 0.84 });
  ledger.seedPosition('FS-50K-10432', 'SOL-USD', 'long', 12, solIn, { leverage: 5, openedAt: t - 3.5 * H, fundingPaid: -0.12 });
  ledger.seedHistory('FS-50K-10432', [
    { fill: { orderId: 'O0995', market: 'BTC-USD', side: 'buy', price: btcIn, size: 0.25, fee: 10.31, direction: 'Open Long', time: t - 2.5 * H } },
    { order: { market: 'BTC-USD', side: 'buy', type: 'market', size: 0.25, price: null, status: 'filled', avgFillPrice: btcIn, createdAt: t - 2.5 * H, updatedAt: t - 2.5 * H } },
    { fill: { orderId: 'O0993', market: 'SOL-USD', side: 'buy', price: solIn, size: 12, fee: 1.02, direction: 'Open Long', time: t - 3.5 * H } },
    { order: { market: 'SOL-USD', side: 'buy', type: 'market', size: 12, price: null, status: 'filled', avgFillPrice: solIn, createdAt: t - 3.5 * H, updatedAt: t - 3.5 * H } },
    { fill: { orderId: 'O0989', market: 'ETH-USD', side: 'sell', price: ethIn, size: 2, fee: 2.98, direction: 'Open Short', time: t - 5 * H } },
    { order: { market: 'ETH-USD', side: 'sell', type: 'limit', size: 2, price: ethIn, status: 'filled', avgFillPrice: ethIn, createdAt: t - 6 * H, updatedAt: t - 5 * H } },
    { fill: { orderId: 'O0987', market: 'SOL-USD', side: 'sell', price: 189.31, size: 40, fee: 3.41, realizedPnl: 212.4, direction: 'Close Long', time: t - 26 * H } },
    { order: { market: 'SOL-USD', side: 'sell', type: 'limit', size: 40, price: 189.31, status: 'filled', avgFillPrice: 189.31, createdAt: t - 27 * H, updatedAt: t - 26 * H } },
    { fill: { orderId: 'O0981', market: 'SOL-USD', side: 'buy', price: 184.0, size: 40, fee: 3.31, direction: 'Open Long', time: t - 30 * H } },
    { order: { market: 'SOL-USD', side: 'buy', type: 'market', size: 40, price: null, status: 'filled', avgFillPrice: 184.0, createdAt: t - 30 * H, updatedAt: t - 30 * H } },
    { order: { market: 'ETH-USD', side: 'buy', type: 'limit', size: 1.5, filled: 0, price: 3150.0, status: 'cancelled', reason: 'Cancelled by you.', createdAt: t - 40 * H, updatedAt: t - 38 * H } },
    { funding: { market: 'BTC-USD', rate: 0.0000125, positionSize: 0.25, side: 'long', payment: -0.29, time: t - 1 * H } },
    { funding: { market: 'ETH-USD', rate: 0.0000118, positionSize: 2, side: 'short', payment: 0.08, time: t - 1 * H } },
    { funding: { market: 'BTC-USD', rate: 0.0000131, positionSize: 0.25, side: 'long', payment: -0.30, time: t - 2 * H } }
  ]);
  ledger.placeOrder({ accountId: 'FS-50K-10432', market: 'BTC-USD', side: 'buy', type: 'limit', size: 0.1, price: r100(px('BTC-USD') * 0.982), tif: 'gtc' });

  ledger.addAccount({ id: 'FS-100K-20811', label: '2-Step 100K', kind: 'evaluation', program: '2-Step', phase: '2-step-2',
    startBalance: 100000, balance: 98741.2, dayStartEquity: 101210.0, dailyLoss: 3000, maxLoss: 6000, profitTarget: 5000, createdAt: t - 20 * D });
  ledger.seedPosition('FS-100K-20811', 'ETH-USD', 'short', 4, Math.round(px('ETH-USD') * 0.996 * 10) / 10, { leverage: 5, openedAt: t - 5 * H });

  ledger.addAccount({ id: 'FD-50K-3307', label: 'Funded 50K', kind: 'funded', program: 'Classic 1-Step', startBalance: 50000, balance: 52310.4, dailyLoss: 1500, maxLoss: 3000, createdAt: t - 41 * D });

  ledger.addAccount({ id: 'FD-25K-2290', label: 'Funded 25K', kind: 'funded', program: '2-Step', startBalance: 25000, balance: 26120.75, dailyLoss: 750, maxLoss: 1500,
    status: 'payout-review', statusReason: 'Payout requested Dec 24: you can close positions but not open new ones until it is paid.', createdAt: t - 63 * D });
  ledger.seedPosition('FD-25K-2290', 'GOLD-USD', 'long', 2, Math.round(px('GOLD-USD') * 0.998 * 10) / 10, { leverage: 8, openedAt: t - 30 * H });

  ledger.addAccount({ id: 'FS-25K-09912', label: 'Classic 1-Step 25K', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step', startBalance: 25000, balance: 23480.1, dailyLoss: 750, maxLoss: 1500, profitTarget: 2500,
    status: 'breached', statusReason: 'Max Loss reached on Dec 22 at 15:41 UTC: equity fell to $23,480.10 (floor $23,500.00).', createdAt: t - 30 * D });

  ledger.addAccount({ id: 'FS-10K-08870', label: '1-Step 10K', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step', startBalance: 10000, balance: 11042.5, dailyLoss: 300, maxLoss: 600, profitTarget: 1000,
    status: 'passed', statusReason: 'Profit Target reached with a closed balance of $11,042.50.', createdAt: t - 18 * D });
}

export function seedDemoAccounts(ledger, now) {
  ledger.addAccount({ id: 'FS-50K-NEW01', label: 'Classic 1-Step 50K (New)', kind: 'evaluation', program: 'Classic 1-Step', phase: '1-step',
    startBalance: 50000, dailyLoss: 1500, maxLoss: 3000, profitTarget: 5000, createdAt: now() });
}

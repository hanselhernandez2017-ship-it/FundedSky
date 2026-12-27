/* Demo states for review and QA (spec §14): forced from the hidden switcher (?demo=1) or the URL (?demo=1&state=<id>).
   Each scenario changes the mock's data and returns what the UI should select: { accountId?, market?, reloadChart? }.
   Mock only: the real engine adapter has no such thing. */

export const SCENARIOS = [
  ['normal', 'Normal (Classic 1-Step 50K)'],
  ['signed-out', 'Signed Out'],
  ['practice', 'Practice Account'],
  ['eval-2step', '2-Step Phase 2 (Near Daily Loss)'],
  ['funded', 'Funded Account'],
  ['empty', 'Empty Account'],
  ['daily-80', 'Daily Loss 80% Used'],
  ['daily-95', 'Daily Loss 95% Used'],
  ['daily-reached', 'Daily Loss Reached (Breached)'],
  ['breached', 'Breached Account'],
  ['payout-review', 'Payout Review (Close Only)'],
  ['passed', 'Passed Account'],
  ['market-halted', 'Market Halted'],
  ['market-close-only', 'Market Close Only'],
  ['feed-reconnecting', 'Feed Reconnecting'],
  ['chart-loading', 'Chart Loading (4s)'],
  ['chart-error', 'Chart Error'],
  ['long-name', 'Long Market Name'],
  ['big-price', 'Seven-Digit Price'],
  ['many-positions', '30 Positions'],
  ['no-history', 'No History']
];

export function runScenario(name, { ledger, feed, setSession, setFeedStatus, faults, publish }) {
  const EVAL = 'FS-50K-10432';
  const setDailyUsed = (id, frac) => {
    const acc = ledger.raw(id);
    const v = ledger.values(id);
    acc.dayStartEquity = v.equity + acc.rules.dailyLoss * frac;
    acc.warned = false;
  };
  setSession(true);
  faults.candleFail = false;
  faults.candleDelayMs = 0;
  let out = {};
  switch (name) {
    case 'signed-out': setSession(false); out = { accountId: null }; break;
    case 'practice': out = { accountId: 'PR-50K-7731' }; break;
    case 'eval-2step': out = { accountId: 'FS-100K-20811' }; break;
    case 'funded': out = { accountId: 'FD-50K-3307' }; break;
    case 'empty': out = { accountId: 'FS-50K-NEW01' }; break;
    case 'daily-80': setDailyUsed(EVAL, 0.8); out = { accountId: EVAL }; break;
    case 'daily-95': setDailyUsed(EVAL, 0.95); out = { accountId: EVAL }; break;
    case 'daily-reached': {
      /* the account's own dailyLoss.action decides: live perps always breach ('pause' is futures only) */
      setDailyUsed(EVAL, 1.001);
      ledger.step();
      out = { accountId: EVAL };
      break;
    }
    case 'breached': out = { accountId: 'FS-25K-09912' }; break;
    case 'payout-review': out = { accountId: 'FD-25K-2290', market: 'GOLD-USD' }; break;
    case 'passed': out = { accountId: 'FS-10K-08870' }; break;
    case 'market-halted': {
      const m = feed.market('BTC-USD');
      m.status = 'halted';
      m.statusReason = 'No fresh prices for 20 s. Orders resume when prices return.';
      out = { accountId: EVAL, market: 'BTC-USD' };
      break;
    }
    case 'market-close-only': {
      const m = feed.market('BTC-USD');
      m.status = 'close-only';
      m.statusReason = 'BTC-USD is close only for now: you can reduce or close positions.';
      out = { accountId: EVAL, market: 'BTC-USD' };
      break;
    }
    case 'feed-reconnecting': setFeedStatus('reconnecting', 'Lost the price feed, reconnecting'); setTimeout(() => setFeedStatus('live'), 8000); break;
    case 'chart-loading': faults.candleDelayMs = 4000; out = { reloadChart: true }; break;
    case 'chart-error': faults.candleFail = true; out = { reloadChart: true }; break;
    case 'long-name': out = { market: 'LONGNAMETOKEN-USD' }; break;
    case 'big-price': out = { market: 'MEGAPRICE-USD' }; break;
    case 'many-positions': {
      const id = 'PR-50K-7731';
      const ids = feed.ids().filter((x) => feed.market(x).status === 'open').slice(0, 30);
      ids.forEach((mid, i) => {
        if (ledger.raw(id).positions.has(mid)) return;
        const m = feed.market(mid);
        const px = feed.mark(mid);
        const qty = Math.max(m.sizeStep, Math.round(600 / px / m.sizeStep) * m.sizeStep);
        ledger.seedPosition(id, mid, i % 3 ? 'long' : 'short', Number(qty.toFixed(m.sizeDecimals)), px * (1 + (i % 2 ? -0.004 : 0.003)), { leverage: Math.min(3, m.maxLeverage) });
      });
      out = { accountId: id };
      break;
    }
    case 'no-history': ledger.clearHistory(EVAL); out = { accountId: EVAL }; break;
    default: out = { accountId: EVAL, market: 'BTC-USD' };
  }
  publish();
  return out;
}

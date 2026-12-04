// FundedSky Trade: account rules. The phase-2 hook for prop accounts.
//
// Phase 1 has one kind of account, 'practice': $50,000 simulated, no rules beyond margin and liquidation (engine.js).
// Phase 2 plugs paid FundedSky accounts in here without touching the engine:
//   - trade_accounts.kind 'eval' | 'funded', trade_accounts.fs_account = accounts.id, trade_accounts.rules = a snapshot of that
//     account's rules (server/rules.js snapshot: maxLoss / trailing drawdown, daily loss limit, consistency, position caps).
//   - preOrder(acct, order, sum): refuse an order a rule forbids (size cap, news lock, account in review) with bad('...').
//   - afterFill(t, acct, sum) and onEquity(acct, sum): check drawdown and the daily loss limit with the same summary the engine
//     uses for liquidation; return { breach: 'text' } to close everything and fail the account (engine.liquidate with that reason),
//     and hand the result to rules.js / core.js so the dashboard, emails and payouts see it.
//   - daily reset time, trading days and the profit target come from the same snapshot.
// Every hook gets the locked account row and runs inside the engine's transaction, so a rule check and the fill it guards are atomic.
'use strict';

const PRACTICE = {
  kind: 'practice',
  startBalance: (cfg) => cfg.startBalance,
  resettable: true,
  preOrder() {},
  afterFill() { return null; },
  onEquity() { return null; }
};

function forAccount(acct) {
  if (!acct || acct.kind === 'practice') return PRACTICE;
  // phase 2: eval and funded accounts get their rules here. Until then nothing but practice accounts can trade.
  return Object.assign({}, PRACTICE, { kind: acct.kind, resettable: false, preOrder() { const { bad } = require('../util'); bad('This account type cannot trade yet.', 403); } });
}

module.exports = { forAccount, PRACTICE };

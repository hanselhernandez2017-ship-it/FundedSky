// FundedSky Trade: account rules, asked by engine.js inside the account's locked transaction.
//
// practice  $50,000 simulated (kv trade.cfg startBalance), resettable, no rules beyond margin and liquidation (engine.js).
// eval | funded | comp  prop accounts (trade_accounts.fs_account = accounts.id, rules = rules.snapshotForTrade). Before an order:
//   - leverage: rules.levCap(snapshot, instrument) per leverage class (BTC/ETH 10x, top-10 coins 5x, other crypto 3x, stocks and
//     indices 4x, metals and energy 8x, forex 0 = the market cannot be traded); never above the market's own maximum.
//   - open-interest cap: one account's position in a market is at most a share of that market's Hyperliquid open interest.
//     The plan's oiPct is a PERCENT (1 = 1%); a per-market override in kv trade.markets ({ "<MARKET-ID>": { oiPct: 0.01 } }, also
//     read as oi or oiFrac) is a FRACTION (0.01 = 1%) and wins over the plan. Missing open interest refuses new exposure.
//   Orders that only make a position smaller are never refused here (rules changes must not trap a trader in a position).
// The daily loss, max loss and target checks run in engine.js (rules.perpsCheck) after every fill, on prices, after funding and
// after staff changes.
'use strict';

const { bad } = require('../util');

const PRACTICE = {
  kind: 'practice',
  startBalance: (cfg) => cfg.startBalance,
  resettable: true,
  prop: false,
  maxLev() { return null; },
  preOrder() {},
  afterFill() { return null; },
  onEquity() { return null; }
};
const PROP_KINDS = ['eval', 'funded', 'comp'];

// The open-interest share (a fraction) for a market: the kv trade.markets override (already a fraction), else the plan's oiPct
// (a percent) / 100. null: no cap known (refused by preOrder).
function oiFrac(rules, marketId, markets) {
  const m = markets && typeof markets === 'object' ? markets[marketId] : null;
  if (m && typeof m === 'object') {
    for (const k of ['oiPct', 'oi', 'oiFrac']) { const v = Number(m[k]); if (m[k] != null && m[k] !== '' && Number.isFinite(v) && v > 0 && v <= 1) return v; }
  }
  const p = Number(rules && rules.oiPct);
  return Number.isFinite(p) && p > 0 && p <= 100 ? p / 100 : null;
}
const fmtSz = (v) => (+v).toLocaleString('en-US', { maximumFractionDigits: 6 });
const fmtUsd = (v) => '$' + Math.round(+v).toLocaleString('en-US');

function prop(acct) {
  const R = require('../rules');
  const S = acct && acct.rules && typeof acct.rules === 'object' ? acct.rules : null;
  const ok = !!S && S.mode === 'perps';
  return Object.assign({}, PRACTICE, {
    kind: acct.kind, resettable: false, prop: true,
    // highest leverage on this market for this account (0: not tradable here)
    maxLev(ins) { return ok && ins ? R.levCap(S, ins) : 0; },
    // ctx: { ins, quote, posSz (signed, before), sz (this order), dirn (+1 buy, -1 sell), reduceOnly, markets (kv trade.markets) }
    preOrder(a, o, ctx) {
      const c = ctx || {}; const ins = c.ins || o.ins; const label = (ins && ins.label) || o.market;
      const ps = +c.posSz || 0; const after = ps + (c.dirn || 0) * (+c.sz || 0);
      // new exposure: a bigger position, or a flip to the other side
      const flips = Math.abs(after) > 1e-12 && Math.sign(after) !== Math.sign(ps);
      const grows = flips || Math.abs(after) > Math.abs(ps) + 1e-12;
      if (!grows) return;
      if (!ok) bad('This account has no trading rules yet. Contact support.', 403);
      if (!(R.levCap(S, ins) > 0)) bad(`${label} cannot be traded on this account.`, 403);
      const frac = oiFrac(S, o.market, c.markets);
      const q = c.quote || {}; const oi = +q.oi;
      if (!frac) bad('This account has no open-interest limit set. Contact support.', 403);
      if (!(oi > 0)) bad(`Open interest for ${label} is not available right now. Try again in a moment.`, 409);
      const cap = frac * oi;
      if (Math.abs(after) > cap + 1e-12) {
        const px = +q.mark || +q.mid || 0;
        bad(`A position in ${label} can be at most ${fmtSz(cap)}${px ? ' (about ' + fmtUsd(cap * px) + ')' : ''}, ${+(frac * 100).toFixed(4)}% of its open interest.`);
      }
    }
  });
}

function forAccount(acct) {
  if (!acct || acct.kind === 'practice') return PRACTICE;
  if (PROP_KINDS.includes(acct.kind)) return prop(acct);
  return Object.assign({}, PRACTICE, { kind: acct.kind, resettable: false, preOrder() { bad('This account type cannot trade.', 403); } });
}

module.exports = { forAccount, oiFrac, PRACTICE, PROP_KINDS };

// SkyX: account rules, asked by engine.js inside the account's locked transaction.
//
// practice  $50,000 simulated (kv trade.cfg startBalance), resettable, no rules beyond margin and liquidation (engine.js).
// eval | funded | comp  prop accounts (trade_accounts.fs_account = accounts.id, rules = rules.snapshotForTrade). Before an order:
//   - leverage: rules.levCap(snapshot, instrument) per leverage class (BTC/ETH 10x, top-10 coins 5x, other crypto 3x, stocks and
//     indices 4x, metals and energy 8x, forex 0 = the market cannot be traded); never above the market's own maximum.
//   - open-interest cap: one account's position in a market is at most a share of that market's Hyperliquid open interest.
//     The plan's oiPct is a PERCENT (1 = 1%); a per-market override in kv trade.markets ({ "<MARKET-ID>": { oiPct: 0.01 } }, also
//     read as oi or oiFrac) is a FRACTION (0.01 = 1%) and wins over the plan. On a thin market (engine.js thinOf) the plan's share
//     is cut to kv trade.cfg thinOiPct (0.25%) unless such an override is set. Missing open interest refuses new exposure, unless
//     the caller passes capUsd (the trading engine proxy, for an engine pair with no open-interest figure anywhere: fixedOiUsd,
//     kv trade.markets["<MARKET-ID>"].oiUsd or $10,000): then the position's value is capped at that many dollars.
//   Orders that only make a position smaller are never refused here (rules changes must not trap a trader in a position).
// The daily loss, max loss and target checks run in engine.js (rules.perpsCheck) after every fill, on prices, after funding and
// after staff changes.
//
// Market status (every account, Practice too): the control board's kv trade.markets / trade.halt, read by engine.js through
// adminapi.readControls / statusOf. marketGate() is asked for every new order:
//   close_only  only orders that make a position smaller or close it (reduce-only, close, TP/SL); cancels always work.
//   halted      nothing is placed (cancels only); engine.js also stops fills, TP/SL triggers, rule checks and the day roll.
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
// (a percent) / 100, at most thinFrac on a thin market (engine.js; a fraction, or null). null: no cap known (refused by preOrder).
function oiFrac(rules, marketId, markets, thinFrac) {
  const m = markets && typeof markets === 'object' ? markets[marketId] : null;
  if (m && typeof m === 'object') {
    for (const k of ['oiPct', 'oi', 'oiFrac']) { const v = Number(m[k]); if (m[k] != null && m[k] !== '' && Number.isFinite(v) && v > 0 && v <= 1) return v; }
  }
  const p = Number(rules && rules.oiPct); const f = Number.isFinite(p) && p > 0 && p <= 100 ? p / 100 : null;
  const th = Number(thinFrac); return f != null && Number.isFinite(th) && th > 0 ? Math.min(f, th) : f;
}
// does an order of sz in direction dirn (+1 buy, -1 sell) on a signed position posSz add exposure (grow, open or flip it)?
function grows(posSz, dirn, sz) {
  const ps = +posSz || 0; const after = ps + (dirn || 0) * (+sz || 0);
  const flips = Math.abs(after) > 1e-12 && Math.sign(after) !== Math.sign(ps);
  return flips || Math.abs(after) > Math.abs(ps) + 1e-12;
}
const MSG = {
  close_only: 'This market is in close-only mode. You can close or reduce positions and cancel orders, but not add to them.',
  halted: 'This market is halted. You can cancel orders, but no orders can be placed or filled until it reopens.'
};
// the order gate for a market's status ('open' | 'close_only' | 'halted'); ctx { posSz, sz, dirn } of the order (409 when refused)
function marketGate(status, ctx) {
  if (status === 'halted') bad(MSG.halted, 409);
  if (status === 'close_only') { const c = ctx || {}; if (!c.dirn || grows(c.posSz, c.dirn, c.sz)) bad(MSG.close_only, 409); }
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
    // ctx: { ins, quote, posSz (signed, before), sz (this order), dirn (+1 buy, -1 sell), reduceOnly, markets (kv trade.markets),
    //   thinOi (the thin-market cap as a fraction, or null) }
    preOrder(a, o, ctx) {
      const c = ctx || {}; const ins = c.ins || o.ins; const label = (ins && ins.label) || o.market;
      const ps = +c.posSz || 0; const after = ps + (c.dirn || 0) * (+c.sz || 0);
      // new exposure: a bigger position, or a flip to the other side
      if (!grows(ps, c.dirn, c.sz)) return;
      if (!ok) bad('This account has no trading rules yet. Contact support.', 403);
      if (!(R.levCap(S, ins) > 0)) bad(`${label} cannot be traded on this account.`, 403);
      const q = c.quote || {}; const oi = +q.oi;
      // no open interest anywhere (an engine market we do not price, whose engine ticker has none): a fixed cap in USD (fixedOiUsd)
      if (!(oi > 0) && c.capUsd > 0) {
        const px = +q.mark || +q.mid || 0; if (!(px > 0)) bad(`Open interest for ${label} is not available right now. Try again in a moment.`, 409);
        if (Math.abs(after) * px > c.capUsd + 1e-6) bad(`A position in ${label} can be at most ${fmtUsd(c.capUsd)} of value on this account (the limit for this market).`);
        return;
      }
      const frac = oiFrac(S, o.market, c.markets, c.thinOi);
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

// The fixed position cap in USD for a market with no open-interest figure (an engine pair we do not price, Dec 28 2026): kv
// trade.markets["<MARKET-ID>"].oiUsd when set (a number of dollars above 0), else FIXED_OI_USD. Never "no cap".
const FIXED_OI_USD = 10000;
function fixedOiUsd(marketId, markets) {
  const m = markets && typeof markets === 'object' ? markets[marketId] : null; const v = m && typeof m === 'object' ? Number(m.oiUsd) : NaN;
  return Number.isFinite(v) && v > 0 ? v : FIXED_OI_USD;
}

// Where an engine market's open-interest cap comes from (server/pte/tradeapi.js oiOf), in this order: 'feed' (our Hyperliquid feed's
// quote fq has open interest), 'engine' (the engine's quote eq has a LIVE reading, zero included), else 'fixed' (fixedOiUsd). -> { src, quote, capUsd } for
// preOrder: quote carries the open interest used (oi null for fixed, with the engine's prices kept), capUsd only for fixed.
function oiSource(marketId, fq, eq, markets) {
  if (fq && +fq.oi > 0) return { src: 'feed', quote: fq, capUsd: null };
  if (eq && (+eq.oi > 0 || eq.oiLive)) return { src: 'engine', quote: eq, capUsd: null };
  return { src: 'fixed', quote: Object.assign({}, eq || {}, { oi: null }), capUsd: fixedOiUsd(marketId, markets) };
}

function forAccount(acct) {
  if (!acct || acct.kind === 'practice') return PRACTICE;
  if (PROP_KINDS.includes(acct.kind)) return prop(acct);
  return Object.assign({}, PRACTICE, { kind: acct.kind, resettable: false, preOrder() { bad('This account type cannot trade.', 403); } });
}

module.exports = { forAccount, oiFrac, oiSource, fixedOiUsd, FIXED_OI_USD, grows, marketGate, MSG, PRACTICE, PROP_KINDS };

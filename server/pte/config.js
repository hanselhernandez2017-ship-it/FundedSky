// Paper Trading Engine (PTE): our trade snapshot (rules.snapshotForTrade) -> the engine's CreateAccountRequest parts.
// Pure: no network, no database, no clock. Plan: /tmp/team/pte/plan.md, section 2 (mapping) and 1.6 (payouts).
//
//   configFor(S, opts) -> { initialBalance, config, unsupported, ours }
//     initialBalance  Decimal string (S.start)
//     config          AccountConfig (openapi components.schemas.AccountConfig; immutable once the account exists). Every rate is a
//                     fraction of initialBalance as an exact decimal string; never a JSON number.
//     unsupported     [{ rule, ours, engine, action }] our rules the engine cannot express as specified. Not invented into the
//                     config: the proxy enforces them, or they wait for the engine team / owner / LEG (plan section 5, 6).
//     ours            [{ rule, ours }] rules FundedSky keeps on purpose (payquote, riskscan), so the engine is set not to judge them.
//   Throws on a snapshot that must never go to the engine (not perps, competition, no starting balance, a rate outside (0, 1)).
//
// opts (all optional; defaults are our engine's, server/trade/engine.js DEF):
//   takerBps 4.5, makerBps 1.5         fees (kv trade.cfg)
//   maxPositionNotional 5000000        our per-position cap; the engine's is aggregate (backstop only)
//   minNotional 10, maxOpenOrders 50   order rules with no engine field (listed as unsupported, proxy enforces)
'use strict';

const FUNDED_DRAWDOWN = 'EOD_TRAILING';
const DEF = { takerBps: 4.5, makerBps: 1.5, maxPositionNotional: 5e6, minNotional: 10, maxOpenOrders: 50 };
const LEV_KEYS = ['btc_eth', 'top10', 'crypto', 'equity', 'metals_energy', 'fx'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (v == null || v === '' ? NaN : Number(v));

// ---- exact decimals (BigInt), so 150 / 5000 is "0.03" and never 0.030000000000000002 ----
// A number with at most 8 decimals as a scaled BigInt (value x 10^8); null when it is not finite
const SCALE = 8n; const ONE = 10n ** SCALE;
function big(v) { const n = num(v); if (!Number.isFinite(n)) return null; return BigInt(Math.round(n * 1e8)); }
// A scaled BigInt as a Decimal string ("-1.5", "0.00045", "100000")
function str(b, scale = SCALE) { const neg = b < 0n; let a = neg ? -b : b; const f = 10n ** scale; const i = a / f; let d = (a % f).toString().padStart(Number(scale), '0').replace(/0+$/, ''); return (neg ? '-' : '') + i.toString() + (d ? '.' + d : ''); }
const dec = (v) => { const b = big(v); if (b == null) throw new Error('pte config: not a number: ' + v); return str(b); };
// a / b as a Decimal string with up to 12 decimals; exact: false when it does not terminate within them (rounded half up)
function ratio(a, b) {
  const A = big(a), B = big(b); if (A == null || B == null || B === 0n) return null; const P = 12n; const f = 10n ** P;
  const q = (A * f) / B; const exact = (A * f) % B === 0n; const r = exact ? q : (A * f * 2n + B) / (2n * B);
  return { s: str(r, P), exact };
}
const fromBps = (bps) => { const b = big(bps); if (b == null || b < 0n) throw new Error('pte config: bad fee: ' + bps); return str(b, SCALE + 4n); };

function rate(name, amount, start, unsupported) {
  const r = ratio(amount, start); if (!r) throw new Error(`pte config: ${name} has no rate`);
  const v = Number(r.s); if (!(v > 0 && v < 1)) throw new Error(`pte config: ${name} rate ${r.s} is outside (0, 1)`);
  if (!r.exact) unsupported.push({ rule: name + 'Rate', ours: `${amount} of ${start}`, engine: r.s, action: 'Rounded to 12 decimals; the engine line can differ from ours by a fraction of a cent.' });
  return r.s;
}

function configFor(S, opts) {
  if (!isObj(S) || S.mode !== 'perps') throw new Error('pte config: not a perps trade snapshot');
  if (S.kind === 'comp') throw new Error('pte config: competition accounts stay on FundedSky Trade');
  if (S.kind !== 'eval' && S.kind !== 'funded') throw new Error('pte config: unknown account kind ' + S.kind);
  const o = Object.assign({}, DEF, isObj(opts) ? opts : {});
  const start = num(S.start); if (!(start > 0)) throw new Error('pte config: no starting balance');
  const funded = S.kind === 'funded'; const unsupported = []; const ours = [];
  const lev = Object.assign({}, ...LEV_KEYS.map((k) => ({ [k]: 0 })), isObj(S.lev) ? S.lev : {});
  const levMax = Math.max(1, Math.min(125, Math.max(0, ...LEV_KEYS.map((k) => Math.floor(num(lev[k]) || 0)))));

  const config = {
    phase: funded ? 'funded' : Number(S.steps) === 2 ? (Number(S.stage) === 2 ? 'challenge-2' : 'challenge-1') : 'challenge',
    maxLeverage: levMax,
    makerFeeRate: fromBps(o.makerBps),
    takerFeeRate: fromBps(o.takerBps),
    schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false },
    payoutsEnabled: funded
  };
  if (num(S.dll) > 0) { config.dailyLossRate = rate('dailyLoss', S.dll, start, unsupported); config.dailyLossAction = 'FAIL_ACCOUNT'; }
  if (!(num(S.maxLoss) > 0)) throw new Error('pte config: no max loss');
  config.maxDrawdownRate = rate('maxDrawdown', S.maxLoss, start, unsupported);
  const trail = funded && S.ddType === 'trailing_lock';
  config.drawdownType = trail ? FUNDED_DRAWDOWN : 'STATIC';
  if (trail) config.trailingLockProfit = dec(S.maxLoss);
  if (!funded) {
    if (!(num(S.target) > 0)) throw new Error('pte config: an evaluation needs a profit target');
    config.profitTargetRate = rate('profitTarget', S.target, start, unsupported);
  }
  if (funded) { config.profitShareRate = '1'; config.payoutRules = { floorAfterPayout: 'KEEP_FLOOR' }; }
  config.maxPositionNotional = dec(o.maxPositionNotional);
  config.maxDepthShare = '1';

  // ---- what the engine cannot express as specified (plan section 2, GAP rows) ----
  const levTxt = LEV_KEYS.map((k) => `${k} ${Math.floor(num(lev[k]) || 0)}x`).join(', ');
  unsupported.push({ rule: 'leverageByClass', ours: levTxt + (Array.isArray(S.top10) ? `; top10 ${S.top10.join(' ')}` : ''), engine: `one account-wide maxLeverage ${levMax}`, action: 'Proxy caps leverage and notional per market (instruments.levCap); ask the engine for per-instrument caps.' });
  unsupported.push({ rule: 'openInterestCap', ours: `${num(S.oiPct) || 1}% of the market's Hyperliquid open interest per position`, engine: 'maxPositionNotional is aggregate; maxDepthShare is visible depth', action: `Proxy checks open interest; engine maxPositionNotional ${config.maxPositionNotional} aggregate and maxDepthShare 1 are loose backstops. Confirm MAX_POSITION_NOTIONAL refuses an order and never fails an account.` });
  if (config.dailyLossRate) unsupported.push({ rule: 'dailyLossBase', ours: 'line = max(balance, equity) at 00:00 UTC minus the limit; open losses count; touching the line is a breach', engine: 'base and touch-vs-below undocumented', action: 'Ask the engine team; do not move traders until it matches.' });
  if (trail) {
    unsupported.push({ rule: 'fundedTrailingMaxLoss', ours: `line = highest CLOSED balance minus ${dec(S.maxLoss)}, never down, locks at the starting balance; open profit and payouts never move it`, engine: `drawdownType ${FUNDED_DRAWDOWN}, trailingLockProfit ${config.trailingLockProfit} (basis and units undocumented)`, action: 'Owner decision 6: traders stay on our engine until the engine trails the closed balance and locks at the start. LEG.', block: true });
    const hi = num(isObj(S.trail) ? S.trail.high : NaN); const line = num(isObj(S.lines) ? S.lines.max : NaN);
    if ((Number.isFinite(hi) && hi > start) || (Number.isFinite(line) && Math.abs(line - (start - num(S.maxLoss))) > 0.005)) unsupported.push({ rule: 'trailingState', ours: `high ${hi}, line ${line}`, engine: 'a new account always starts its trail at initialBalance', action: 'Do not move an account that has already trailed.', block: true });
  }
  if (funded) unsupported.push({ rule: 'payoutVsDailyLoss', ours: 'a payout is never a daily gain or loss', engine: 'approval deducts the gross profit from the balance', action: 'Confirm the deduction never counts toward the daily loss (a 5% payout on a 3% limit would fail the account).' });
  unsupported.push({ rule: 'orderLimits', ours: `$${o.minNotional} minimum order, ${o.maxOpenOrders} open orders, any part more than 5% from mid cancelled`, engine: 'minQty per instrument, MAX_OPEN_ORDERS (value unknown), DEPTH_EXCEEDED', action: 'Proxy enforces the minimum and the open-order count.' });
  if (isObj(S.ovr) && Object.keys(S.ovr).length) unsupported.push({ rule: 'riskOverride', ours: 'staff rule overrides on this account (already in the numbers above)', engine: 'config is immutable after creation', action: 'Later overrides are not possible on an engine account (owner decision 8).' });

  // ---- kept by FundedSky on purpose (plan 1.6) ----
  if (funded) {
    const P = isObj(S.payout) ? S.payout : {};
    ours.push({ rule: 'split', ours: `${P.split || 80}% (Split Boost, 90% add-on, Fee Back in our ledger); engine profitShareRate 1` });
    ours.push({ rule: 'payoutEligibility', ours: `caps ${P.capFirstPct}% x${P.capFirstN} then ${P.capLaterPct}%, ${P.firstDays} profitable days >= ${P.profDayPct}%, best day <= ${P.bestDayPct}%, $${P.payoutMin} minimum, 7 days apart, $20,000 per person per month (payquote)` });
  }
  ours.push({ rule: 'conduct', ours: 'short holds and latency are riskscan detectors (shortHold, consistencyRate, newsBlackoutSeconds, inactivityDays, minTradingDays omitted: our rules have none)' });

  return { initialBalance: dec(start), config, unsupported, ours };
}

// The keys AccountConfig allows (additionalProperties false); the test checks configFor never sends another
const CONFIG_KEYS = ['maxLeverage', 'makerFeeRate', 'takerFeeRate', 'phase', 'dailyLossRate', 'maxDrawdownRate', 'drawdownType', 'profitTargetRate', 'minTradingDays', 'payoutsEnabled', 'profitShareRate',
  'feePerContract', 'microFeePerContract', 'schedule', 'dailyLossAction', 'trailingLockProfit', 'maxContracts', 'maxContractsBeforePayout', 'microContractWeight', 'inactivityDays', 'newsBlackoutSeconds',
  'consistencyRate', 'shortHold', 'payoutRules', 'maxDepthShare', 'maxPositionNotional'];

module.exports = { configFor, ratio, dec, fromBps, FUNDED_DRAWDOWN, CONFIG_KEYS, DEF };

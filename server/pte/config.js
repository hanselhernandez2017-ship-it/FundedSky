// Paper Trading Engine (PTE): our trade snapshot (rules.snapshotForTrade) -> the engine's CreateAccountRequest parts, Platform API v1
// (Roman, Dec 31 2026; /home/claude/roman-api/platform-integration.en.md). Pure: no network, no database, no clock.
// Owner (Dec 31 2026): our server sets every account's rules itself through the API from our catalog; the engine team configures nothing.
//
//   configFor(S, opts) -> { initialBalance, config, unsupported, ours, resolve }
//     initialBalance  Decimal string (S.start)
//     config          AccountConfig (openapi components.schemas.AccountConfig, additionalProperties false). Every rate is a fraction of
//                     initialBalance as an exact decimal string; never a JSON number (except maxLeverage and the other integers).
//     unsupported     [{ rule, ours, engine, action, block? }] our rules the engine cannot express as specified. Not invented into the
//                     config: the proxy enforces them, or they wait for the engine team / owner / LEG. block: the snapshot must not
//                     open on the engine (server/pte/switch.js keeps it on SkyX).
//     ours            [{ rule, ours }] rules FundedSky keeps on purpose (payquote, riskscan, proxy), so the engine is set not to judge them.
//     resolve         null, or the body for POST /v1/trading-profiles/resolve: config.tradingProfile still needs its volume screen
//                     (it carries the threshold without a snapshot time, which the engine refuses). server/pte/provision.js resolves it
//                     once, saves the answer in the stored request and only then creates the account (so a retry is a replay).
//   Throws on a snapshot that must never go to the engine (not perps, competition, no starting balance, a rate outside (0, 1)) and
//   on a config that fails validate().
//   validate(config, { final }) -> [problem sentences]  our copy of the v1 rules the gateway checks (unknown keys, enums, ranges, the
//     EVALUATION_V1, MARK and CLOSED_BALANCE_TRAILING conditions). final: also the resolved-profile condition (threshold + snapshot).
//     The API has no preview for a create (/rules/preview needs an existing account), so this is the check before POST /v1/accounts.
//
// What every new engine account gets (owner Dec 28-31 2026, docs/company/DECISIONS.md; gap report section 5 items 5-9):
//   tradingProfile EVALUATION_V1   per-market fees (crypto 0.045% / 0.015%, stocks, indices, commodities and ETFs 0.020% / 0.005%) and
//                                  leverage caps by program group, which equal our class caps (server/pte/profile.js); maxLeverage 10
//   thin markets                   24h volume under thinVolume ($10M) -> thinMaxLev (3x), screened by the engine at creation, plus our
//                                  manual thin list (trade.cfg thinMarkets)
//   breachExecution MARK + stalePriceGuard   a breach closes at the engine's mark (our "close at mark" rule), never against the book
//   fundingMode HOURLY             Hyperliquid's hourly rate at each UTC hour (our rule), not the venue's eight-hour conversion
//   orderPolicy                    maxOpenOrders (trade.cfg, 50) and marketSlippageRate (trade.cfg maxSlipPct, 0.05)
//   advancedTrading                Stop Limit, Trailing Stop, Chase, up to 3 TPs, leverage changes (SkyX turns them on per lane F)
//   daily loss                     dailyLossRate + FAIL_ACCOUNT. The engine's base is the higher of the day's opening balance and
//                                  equity, reset at 00:00 UTC (schedule), open P&L counts, touching the line breaches (guide, risk table)
//   evaluation                     STATIC max loss, profit target on the closed balance (programPolicy.profitTargetBasis BALANCE: flat,
//                                  realized after fees), no time limit (maxPhaseDays omitted), no minimum days (minTradingDays omitted)
//   funded (built, OFF)            CLOSED_BALANCE_TRAILING (floor = min(start, max(previous, peak closed balance - limit)), sampled at
//                                  every position reduction after fees, locks at the starting balance); payouts stay ours: payoutsEnabled
//                                  false, no FUNDEDSKY_V1, the gross comes off with a COUNT_AS_PROFIT balance adjustment (payouts.js). Blocked unless
//                                  opts.fundedOnEngine (kv pte.funded, off) and blocked on payoutFloor until the engine team answers.
//
// opts (all optional; defaults are our engine's, server/trade/engine.js DEF; provision.cfgOpts reads them from kv trade.cfg):
//   takerBps 4.5, makerBps 1.5                 crypto fees; tradfiTakerBps 2, tradfiMakerBps 0.5 stocks, indices, commodities
//   maxPositionNotional 5000000                our per-position cap; the engine's is aggregate (backstop only)
//   minNotional 10                             no engine field (proxy enforces)
//   maxOpenOrders 50, maxSlipPct 0.05          orderPolicy
//   thinVolume 10000000, thinMaxLev 3          the volume screen; thinIds: our manual thin markets as engine ids
//   tradingProfile                             an already resolved profile (sent unchanged)
//   fundedOnEngine false                       the funded switch (kv pte.funded)
'use strict';

const P = require('./profile');

const FUNDED_DRAWDOWN = 'CLOSED_BALANCE_TRAILING';
const DEF = { takerBps: 4.5, makerBps: 1.5, tradfiTakerBps: 2, tradfiMakerBps: 0.5, maxPositionNotional: 5e6, minNotional: 10, maxOpenOrders: 50, maxSlipPct: 0.05,
  thinVolume: 10e6, thinMaxLev: 3, thinIds: [], tradingProfile: null, fundedOnEngine: false };
const LEV_KEYS = ['btc_eth', 'top10', 'crypto', 'equity', 'metals_energy', 'fx'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (v == null || v === '' ? NaN : Number(v));

// ---- exact decimals (BigInt), so 150 / 5000 is "0.03" and never 0.030000000000000002 ----
// A number with at most 8 decimals as a scaled BigInt (value x 10^8); null when it is not finite
const SCALE = 8n;
function big(v) { const n = num(v); if (!Number.isFinite(n)) return null; return BigInt(Math.round(n * 1e8)); }
// A scaled BigInt as a Decimal string ("-1.5", "0.00045", "100000")
function str(b, scale = SCALE) { const neg = b < 0n; let a = neg ? -b : b; const f = 10n ** scale; const i = a / f; let d = (a % f).toString().padStart(Number(scale), '0').replace(/0+$/, ''); return (neg ? '-' : '') + i.toString() + (d ? '.' + d : ''); }
const dec = (v) => { const b = big(v); if (b == null) throw new Error('pte config: not a number: ' + v); return str(b); };
// a / b as a Decimal string with up to 12 decimals; exact: false when it does not terminate within them (rounded half up)
function ratio(a, b) {
  const A = big(a), B = big(b); if (A == null || B == null || B === 0n) return null; const Pn = 12n; const f = 10n ** Pn;
  const q = (A * f) / B; const exact = (A * f) % B === 0n; const r = exact ? q : (A * f * 2n + B) / (2n * B);
  return { s: str(r, Pn), exact };
}
const fromBps = (bps) => { const b = big(bps); if (b == null || b < 0n) throw new Error('pte config: bad fee: ' + bps); return str(b, SCALE + 4n); };

function rate(name, amount, start, unsupported) {
  const r = ratio(amount, start); if (!r) throw new Error(`pte config: ${name} has no rate`);
  const v = Number(r.s); if (!(v > 0 && v < 1)) throw new Error(`pte config: ${name} rate ${r.s} is outside (0, 1)`);
  if (!r.exact) unsupported.push({ rule: name + 'Rate', ours: `${amount} of ${start}`, engine: r.s, action: 'Rounded to 12 decimals; the engine line can differ from ours by a fraction of a cent.' });
  return r.s;
}

// Our class caps against the profile's program groups -> [sentences] where they differ (empty: the profile is exactly our leverage)
function levDiffs(lev, top10) {
  const out = [];
  for (const [g, x] of Object.entries(P.GROUPS)) { const ours = Math.floor(num(lev[x.cls]) || 0); if (ours !== x.max) out.push(`${g} ${x.max}x on the engine, our ${x.cls} ${ours}x`); }
  // the profile's 5x group is our Top 10 list without BTC and ETH (their own 10x group)
  const five = Object.values(P.ROWS).filter((r) => r.group === 'CRYPTO_5X').map((r) => r.id.replace(/USDT-PERP$/, '')).sort();
  const mine = (Array.isArray(top10) ? top10 : []).map((s) => String(s).toUpperCase()).filter((s) => P.ROWS[s] && P.ROWS[s].group !== 'BTC_ETH').sort();
  if (five.join(' ') !== mine.join(' ')) out.push(`CRYPTO_5X is ${five.join(' ')}; our Top 10 (without BTC and ETH) is ${mine.join(' ') || 'empty'}`);
  if (Math.floor(num(lev.fx) || 0) > 0) out.push(`forex ${Math.floor(num(lev.fx))}x on our side; the engine lists no forex`);
  return out;
}

// feePolicy.markets overrides for a fee group whose Back Office pair differs from the profile's (null when both pairs match the profile)
function feeOverrides(o) {
  const want = { CRYPTO: { taker: fromBps(o.takerBps), maker: fromBps(o.makerBps) }, NON_CRYPTO: { taker: fromBps(o.tradfiTakerBps), maker: fromBps(o.tradfiMakerBps) } };
  const groups = Object.keys(want).filter((g) => Number(want[g].taker) !== Number(P.FEES[g].taker) || Number(want[g].maker) !== Number(P.FEES[g].maker));
  if (!groups.length) return null;
  const markets = Object.values(P.ROWS).filter((r) => groups.includes(r.fee)).map((r) => ({ key: r.id, makerFeeRate: want[r.fee].maker, takerFeeRate: want[r.fee].taker }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { groups, markets };
}

// The { maker, taker } pair an engine account with this AccountConfig pays in each fee group: with the profile, the group's
// feePolicy override if it has one, else the profile's preset; without a profile, the account pair on every market
function feesByClass(cfg) {
  const c = isObj(cfg) ? cfg : {};
  const flat = { maker: c.makerFeeRate, taker: c.takerFeeRate };
  if (!isObj(c.tradingProfile) || c.tradingProfile.version !== P.VERSION) return { CRYPTO: flat, NON_CRYPTO: flat };
  const rows = isObj(c.feePolicy) && Array.isArray(c.feePolicy.markets) ? c.feePolicy.markets : [];
  const of = (g) => { const r = rows.find((x) => x && P.ofId(x.key) && P.ofId(x.key).fee === g); return r ? { maker: r.makerFeeRate, taker: r.takerFeeRate } : P.FEES[g]; };
  return { CRYPTO: of('CRYPTO'), NON_CRYPTO: of('NON_CRYPTO') };
}

// config.tradingProfile and, when the volume screen still has to run, the resolve request
function profileFor(o) {
  if (isObj(o.tradingProfile)) return { profile: JSON.parse(JSON.stringify(o.tradingProfile)), resolve: null };
  const manual = [...new Set((Array.isArray(o.thinIds) ? o.thinIds : []).map(String).filter((x) => /^[A-Za-z0-9._:-]{1,64}$/.test(x)))].sort();
  const lev = Math.floor(num(o.thinMaxLev));
  const thinMaxLeverage = lev >= 1 && lev <= 10 ? lev : 3;
  const profile = { version: P.VERSION, thinInstrumentIds: manual, thinMaxLeverage };
  if (!(num(o.thinVolume) > 0)) return { profile, resolve: null };
  profile.thinVolumeThresholdUsd = dec(Math.round(num(o.thinVolume)));
  return { profile, resolve: { thinVolumeThresholdUsd: profile.thinVolumeThresholdUsd, thinMaxLeverage, thinInstrumentIds: manual } };
}

function configFor(S, opts) {
  if (!isObj(S) || S.mode !== 'perps') throw new Error('pte config: not a perps trade snapshot');
  if (S.kind === 'comp') throw new Error('pte config: competition accounts stay on SkyX');
  if (S.kind !== 'eval' && S.kind !== 'funded') throw new Error('pte config: unknown account kind ' + S.kind);
  const o = Object.assign({}, DEF, isObj(opts) ? opts : {});
  const start = num(S.start); if (!(start > 0)) throw new Error('pte config: no starting balance');
  const funded = S.kind === 'funded'; const unsupported = []; const ours = [];
  const lev = Object.assign({}, ...LEV_KEYS.map((k) => ({ [k]: 0 })), isObj(S.lev) ? S.lev : {});
  const { profile, resolve } = profileFor(o);
  const fees = feeOverrides(o);
  const maxOpen = Math.floor(num(o.maxOpenOrders)); const openOk = maxOpen >= 1 && maxOpen <= 200;
  const slip = num(o.maxSlipPct); if (!(slip > 0 && slip < 1)) throw new Error('pte config: maxSlipPct ' + o.maxSlipPct + ' is outside (0, 1)');

  const config = {
    phase: funded ? 'funded' : Number(S.steps) === 2 ? (Number(S.stage) === 2 ? 'challenge-2' : 'challenge-1') : 'challenge',
    maxLeverage: P.MAX_LEVERAGE,
    // the account pair: required by the API; for perps the profile (and feePolicy) set the per-market rate
    makerFeeRate: fromBps(o.makerBps),
    takerFeeRate: fromBps(o.takerBps),
    tradingProfile: profile,
    schedule: { timezone: 'UTC', dayStartMinute: 0, weekdaysOnly: false },
    marginMode: 'CROSS',
    breachExecution: 'MARK',
    stalePriceGuard: true,
    fundingMode: 'HOURLY',
    advancedTrading: true,
    orderPolicy: { maxOpenOrders: openOk ? maxOpen : Math.min(200, Math.max(1, maxOpen || 50)), marketSlippageRate: dec(slip) },
    programPolicy: funded ? { drawdownAction: 'FAIL_ACCOUNT' } : { drawdownAction: 'FAIL_ACCOUNT', profitTargetBasis: 'BALANCE' },
    payoutsEnabled: false
  };
  if (fees) config.feePolicy = { markets: fees.markets };
  if (num(S.dll) > 0) { config.dailyLossRate = rate('dailyLoss', S.dll, start, unsupported); config.dailyLossAction = 'FAIL_ACCOUNT'; }
  if (!(num(S.maxLoss) > 0)) throw new Error('pte config: no max loss');
  config.maxDrawdownRate = rate('maxDrawdown', S.maxLoss, start, unsupported);
  const trail = funded && S.ddType === 'trailing_lock';
  config.drawdownType = trail ? FUNDED_DRAWDOWN : 'STATIC';
  if (!funded) {
    if (!(num(S.target) > 0)) throw new Error('pte config: an evaluation needs a profit target');
    config.profitTargetRate = rate('profitTarget', S.target, start, unsupported);
  }
  config.maxPositionNotional = dec(o.maxPositionNotional);
  config.maxDepthShare = '1';

  // ---- what the engine cannot express as specified ----
  const ld = levDiffs(lev, S.top10);
  if (ld.length) unsupported.push({ rule: 'leverageByClass', ours: LEV_KEYS.map((k) => `${k} ${Math.floor(num(lev[k]) || 0)}x`).join(', '), engine: `${P.VERSION} (fixed preset): ${ld.join('; ')}`, action: 'The lower cap wins: the engine caps by its group, the proxy caps by our class (instruments.levCap). A cap of ours above the profile is not available on engine accounts; ask the engine team (question 4).' });
  if (!openOk) unsupported.push({ rule: 'maxOpenOrders', ours: String(o.maxOpenOrders), engine: `orderPolicy.maxOpenOrders 1 to 200 (sent ${config.orderPolicy.maxOpenOrders})`, action: 'Fix trade.cfg maxOpenOrders.' });
  unsupported.push({ rule: 'openInterestCap', ours: `${num(S.oiPct) || 1}% of the market's open interest per position`, engine: 'no per-position open-interest cap; maxPositionNotional is aggregate, maxDepthShare is visible depth', action: `Proxy checks open interest (ticker openInterestUsd); engine maxPositionNotional ${config.maxPositionNotional} aggregate and maxDepthShare 1 are loose backstops.` });
  unsupported.push({ rule: 'orderLimits', ours: `$${o.minNotional} minimum order; ${config.orderPolicy.maxOpenOrders} open orders`, engine: `no minimum notional field; orderPolicy.maxOpenOrders ${config.orderPolicy.maxOpenOrders} also counts the reserved TP/SL slots of each order`, action: 'Proxy enforces the minimum. Ask the engine team whether reserved protective slots should count (our engine counts resting orders only).' });
  if (funded) {
    if (!o.fundedOnEngine) unsupported.push({ rule: 'fundedOnEngine', ours: 'funded accounts trade on SkyX', engine: `${FUNDED_DRAWDOWN} config built, not used`, action: 'Off until the owner says (Dec 29 and Dec 31 2026): kv pte.funded and switch.js rule 0.', block: true });
    unsupported.push({ rule: 'payoutFloor', ours: 'a payout never moves the max loss line down (owner Dec 29 2026)', engine: 'payouts are a COUNT_AS_PROFIT balance adjustment (server/pte/payouts.js): by the guide not a capital change, so initialBalance, peak and floor stay (KEEP_LIMITS would move the floor down with the starting balance: 100,000 at 4%, a 10,000 debit takes it 96,000 -> 86,000). Not stated outright for a negative COUNT_AS_PROFIT on CLOSED_BALANCE_TRAILING', action: 'Engine team to confirm questions 1-3 of the payout lane (floor, peak and initialBalance kept by a negative COUNT_AS_PROFIT and its reversal). Funded stays on SkyX until then.', block: true });
    const hi = num(isObj(S.trail) ? S.trail.high : NaN); const line = num(isObj(S.lines) ? S.lines.max : NaN);
    if ((Number.isFinite(hi) && hi > start) || (Number.isFinite(line) && Math.abs(line - (start - num(S.maxLoss))) > 0.005)) unsupported.push({ rule: 'trailingState', ours: `high ${hi}, line ${line}`, engine: 'a new account always starts its trail at initialBalance', action: 'Do not move an account that has already trailed.', block: true });
    unsupported.push({ rule: 'payoutVsDailyLoss', ours: 'a payout is never a daily gain or loss', engine: 'a COUNT_AS_PROFIT debit; "Adjustments and withdrawals are excluded" from daily P&L and "dailyLossBase may change after a correction or payout"', action: 'Confirm a COUNT_AS_PROFIT debit and its reversal never count toward the daily loss or profit (a 5% payout on a 3% limit would fail the account).' });
  }
  if (isObj(S.ovr) && Object.keys(S.ovr).length) unsupported.push({ rule: 'riskOverride', ours: 'staff rule overrides on this account (already in the numbers above)', engine: 'later changes need POST /rules (full currentConfig, rulesVersion, limited with open positions)', action: 'Sent at creation only. Later changes on the engine account: Back Office, Trading Engine, Account Controls, Change Rules (server/pte/rulesedit.js: preview, then POST /rules with the rules version).' });

  // ---- kept by FundedSky on purpose ----
  if (funded) {
    const Pa = isObj(S.payout) ? S.payout : {};
    ours.push({ rule: 'split', ours: `${Pa.split || 80}% (Split Boost, 90% add-on, Fee Back in our ledger); the engine pays nothing (payoutsEnabled false)` });
    ours.push({ rule: 'payoutEligibility', ours: `caps ${Pa.capFirstPct}% x${Pa.capFirstN} then ${Pa.capLaterPct}%, ${Pa.firstDays} profitable days >= ${Pa.profDayPct}%, best day <= ${Pa.bestDayPct}%, $${Pa.payoutMin} minimum, 7 days apart, $20,000 per person per month (payquote)` });
    ours.push({ rule: 'payoutDebit', ours: 'the gross comes off with a balance adjustment and is reversed if denied or cancelled (owner Dec 31 2026); FUNDEDSKY_V1 is not used' });
  }
  if (fees) ours.push({ rule: 'fees', ours: `Back Office fees differ from ${P.VERSION} for ${fees.groups.join(', ')}: feePolicy.markets overrides ${fees.markets.length} markets` });
  ours.push({ rule: 'conduct', ours: 'short holds and latency are riskscan detectors (shortHold, consistencyRate, newsBlackoutSeconds, inactivityDays, minTradingDays, maxPhaseDays omitted: our rules have none)' });

  const problems = validate(config);
  if (problems.length) throw new Error('pte config: ' + problems.join('; '));
  return { initialBalance: dec(start), config, unsupported, ours, resolve };
}

// The keys AccountConfig allows (additionalProperties false, Platform API v1); validate() refuses any other
const CONFIG_KEYS = ['maxLeverage', 'makerFeeRate', 'takerFeeRate', 'phase', 'dailyLossRate', 'maxDrawdownRate', 'drawdownType', 'profitTargetRate', 'minTradingDays', 'payoutsEnabled', 'profitShareRate',
  'feePerContract', 'microFeePerContract', 'schedule', 'dailyLossAction', 'trailingLockProfit', 'maxContracts', 'maxContractsBeforePayout', 'microContractWeight', 'inactivityDays', 'newsBlackoutSeconds',
  'consistencyRate', 'shortHold', 'payoutRules', 'maxDepthShare', 'stalePriceGuard', 'maxPositionNotional', 'tradingProfile', 'advancedTrading', 'dailyLossAmount', 'maxDrawdownAmount',
  'profitTargetAmount', 'uncappedTrailing', 'breachExecution', 'orderPolicy', 'fundingMode', 'competitionWindow', 'fundedPayout', 'programPolicy', 'feePolicy', 'behaviorPolicy', 'entryPolicy', 'marginMode'];
const DEC_RE = /^-?[0-9]+(\.[0-9]+)?$/;
const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const DEC_KEYS = ['makerFeeRate', 'takerFeeRate', 'dailyLossRate', 'maxDrawdownRate', 'profitTargetRate', 'profitShareRate', 'feePerContract', 'microFeePerContract', 'trailingLockProfit',
  'microContractWeight', 'consistencyRate', 'maxDepthShare', 'maxPositionNotional', 'dailyLossAmount', 'maxDrawdownAmount', 'profitTargetAmount'];
const ENUMS = { drawdownType: ['STATIC', 'TRAILING', 'EOD_TRAILING', 'CLOSED_BALANCE_TRAILING'], dailyLossAction: ['FAIL_ACCOUNT', 'PAUSE_DAY'], breachExecution: ['BOOK', 'MARK'],
  fundingMode: ['VENUE', 'HOURLY', 'OFF'], marginMode: ['CROSS', 'ISOLATED'] };
const isDec = (v) => typeof v === 'string' && DEC_RE.test(v);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const set = (v) => v !== undefined && v !== null;
const uniqIds = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && ID_RE.test(x)) && new Set(v).size === v.length;

// Our copy of the v1 rules for an AccountConfig -> [problem sentences] (empty: fine to send)
function validate(c, vo = {}) {
  const out = []; const bad = (m) => out.push(m);
  if (!isObj(c)) return ['config is not an object'];
  for (const k of Object.keys(c)) if (!CONFIG_KEYS.includes(k)) bad('unknown field config.' + k);
  for (const k of ['maxLeverage', 'makerFeeRate', 'takerFeeRate', 'phase']) if (!set(c[k])) bad('config.' + k + ' is required');
  if (set(c.phase) && !(typeof c.phase === 'string' && c.phase.length >= 1 && c.phase.length <= 64)) bad('phase must be a label of 1 to 64 characters');
  if (set(c.maxLeverage) && !isInt(c.maxLeverage, 1, 125)) bad('maxLeverage must be a whole number from 1 to 125');
  for (const k of DEC_KEYS) if (set(c[k]) && !isDec(c[k])) bad(k + ' must be a decimal string');
  for (const k of ['makerFeeRate', 'takerFeeRate']) if (isDec(c[k]) && !(Number(c[k]) >= 0 && Number(c[k]) <= 0.01)) bad(k + ' must be from 0 to 0.01');
  for (const k of ['dailyLossRate', 'maxDrawdownRate']) if (isDec(c[k]) && !(Number(c[k]) > 0 && Number(c[k]) < 1)) bad(k + ' must be between 0 and 1');
  if (isDec(c.profitTargetRate) && !(Number(c.profitTargetRate) > 0)) bad('profitTargetRate must be positive');
  for (const [r, a] of [['dailyLossRate', 'dailyLossAmount'], ['maxDrawdownRate', 'maxDrawdownAmount'], ['profitTargetRate', 'profitTargetAmount']]) if (set(c[r]) && set(c[a])) bad(`send ${r} or ${a}, not both`);
  for (const [k, vals] of Object.entries(ENUMS)) if (set(c[k]) && !vals.includes(c[k])) bad(`${k} must be one of ${vals.join(', ')}`);
  for (const k of ['payoutsEnabled', 'stalePriceGuard', 'advancedTrading', 'uncappedTrailing']) if (set(c[k]) && typeof c[k] !== 'boolean') bad(k + ' must be true or false');
  for (const [k, hi] of [['minTradingDays', 365], ['inactivityDays', 365], ['newsBlackoutSeconds', 3600], ['maxContracts', 1000]]) if (set(c[k]) && !isInt(c[k], 0, hi)) bad(`${k} must be a whole number from 0 to ${hi}`);
  const dd = set(c.maxDrawdownRate) || set(c.maxDrawdownAmount);
  if (c.drawdownType === 'CLOSED_BALANCE_TRAILING') {
    if (!dd) bad('CLOSED_BALANCE_TRAILING needs maxDrawdownRate or maxDrawdownAmount');
    if (set(c.trailingLockProfit) && Number(c.trailingLockProfit) !== 0) bad('CLOSED_BALANCE_TRAILING locks at the initial balance: omit trailingLockProfit');
    if (isObj(c.payoutRules) && set(c.payoutRules.floorAfterPayout) && c.payoutRules.floorAfterPayout !== 'KEEP_FLOOR') bad('CLOSED_BALANCE_TRAILING allows only payoutRules.floorAfterPayout KEEP_FLOOR');
  }
  if (c.uncappedTrailing === true && (c.drawdownType !== 'TRAILING' || set(c.trailingLockProfit))) bad('uncappedTrailing needs TRAILING and no trailingLockProfit');
  if (c.breachExecution === 'MARK' && c.stalePriceGuard !== true) bad('breachExecution MARK needs stalePriceGuard true');
  if (c.payoutsEnabled === true && !(isDec(c.profitShareRate) && Number(c.profitShareRate) > 0 && Number(c.profitShareRate) <= 1)) bad('payoutsEnabled needs profitShareRate in (0, 1]');
  if (isObj(c.payoutRules) && dd && !c.payoutRules.floorAfterPayout && c.drawdownType !== 'CLOSED_BALANCE_TRAILING') bad('payoutRules with a drawdown limit needs floorAfterPayout');
  // payouts stay ours (owner Dec 31 2026): the engine's separate-settlement profile is never sent
  if (set(c.fundedPayout)) bad('fundedPayout (FUNDEDSKY_V1) is not used: payouts stay FundedSky\'s');
  if (set(c.schedule) && !(isObj(c.schedule) && typeof c.schedule.timezone === 'string' && c.schedule.timezone)) bad('schedule.timezone is required');
  if (set(c.tradingProfile)) {
    const t = c.tradingProfile;
    if (!isObj(t)) bad('tradingProfile must be an object');
    else {
      for (const k of Object.keys(t)) if (!['version', 'thinInstrumentIds', 'thinMaxLeverage', 'thinVolumeThresholdUsd', 'thinSnapshotUs', 'volumeThinInstrumentIds'].includes(k)) bad('unknown field tradingProfile.' + k);
      if (t.version !== P.VERSION) bad('tradingProfile.version must be ' + P.VERSION);
      if (t.version === P.VERSION && c.maxLeverage !== P.MAX_LEVERAGE) bad(`${P.VERSION} needs maxLeverage ${P.MAX_LEVERAGE}`);
      if (!uniqIds(t.thinInstrumentIds)) bad('tradingProfile.thinInstrumentIds must be a list of distinct instrument ids (may be empty)');
      if (set(t.thinMaxLeverage) && !isInt(t.thinMaxLeverage, 1, 10)) bad('tradingProfile.thinMaxLeverage must be from 1 to 10');
      if (set(t.thinVolumeThresholdUsd) && !(isDec(t.thinVolumeThresholdUsd) && Number(t.thinVolumeThresholdUsd) > 0 && Number(t.thinVolumeThresholdUsd) < 1e12)) bad('tradingProfile.thinVolumeThresholdUsd must be a positive amount below 1,000,000,000,000');
      if (set(t.thinSnapshotUs) && !Number.isInteger(t.thinSnapshotUs)) bad('tradingProfile.thinSnapshotUs must be a whole number');
      if (set(t.volumeThinInstrumentIds) && !uniqIds(t.volumeThinInstrumentIds)) bad('tradingProfile.volumeThinInstrumentIds must be a list of distinct instrument ids');
      // threshold and snapshot go together; a draft holds the threshold only until provision.js resolves it
      if (vo.final && set(t.thinVolumeThresholdUsd) !== set(t.thinSnapshotUs)) bad('tradingProfile: send thinVolumeThresholdUsd and thinSnapshotUs together (resolve the profile first)');
    }
  }
  if (set(c.orderPolicy)) {
    const op = c.orderPolicy;
    if (!isObj(op)) bad('orderPolicy must be an object');
    else {
      if (set(op.maxOpenOrders) && !isInt(op.maxOpenOrders, 1, 200)) bad('orderPolicy.maxOpenOrders must be from 1 to 200');
      if (set(op.marketSlippageRate) && !(isDec(op.marketSlippageRate) && Number(op.marketSlippageRate) > 0 && Number(op.marketSlippageRate) < 1)) bad('orderPolicy.marketSlippageRate must be between 0 and 1');
    }
  }
  if (set(c.programPolicy)) {
    const pp = c.programPolicy;
    if (!isObj(pp)) bad('programPolicy must be an object');
    else {
      if (set(pp.profitTargetBasis) && !['BALANCE', 'EQUITY'].includes(pp.profitTargetBasis)) bad('programPolicy.profitTargetBasis must be BALANCE or EQUITY');
      if (set(pp.drawdownAction) && !['FAIL_ACCOUNT', 'PAUSE_DAY'].includes(pp.drawdownAction)) bad('programPolicy.drawdownAction must be FAIL_ACCOUNT or PAUSE_DAY');
      if (pp.drawdownAction === 'PAUSE_DAY' && !dd) bad('programPolicy.drawdownAction PAUSE_DAY needs a drawdown limit');
      if (set(pp.maxPhaseDays) && pp.maxPhaseDays > 0 && !(set(c.profitTargetRate) || set(c.profitTargetAmount))) bad('programPolicy.maxPhaseDays needs a profit target');
    }
  }
  if (set(c.feePolicy)) {
    const fp = c.feePolicy; const rows = isObj(fp) ? [].concat(fp.markets || [], fp.kinds || []) : null;
    if (!rows) bad('feePolicy must be an object');
    else {
      for (const r of rows) if (!(isObj(r) && ID_RE.test(String(r.key)) && isDec(r.makerFeeRate) && isDec(r.takerFeeRate) && +r.makerFeeRate >= 0 && +r.makerFeeRate <= 0.01 && +r.takerFeeRate >= 0 && +r.takerFeeRate <= 0.01)) { bad('feePolicy rows need a key and rates from 0 to 0.01'); break; }
      if (Array.isArray(fp.markets) && new Set(fp.markets.map((r) => r && r.key)).size !== fp.markets.length) bad('feePolicy.markets has a market twice');
      if (set(fp.kinds) && !set(fp.accountKind)) bad('feePolicy.kinds needs accountKind');
    }
  }
  return out;
}

module.exports = { configFor, feesByClass, validate, ratio, dec, fromBps, levDiffs, feeOverrides, FUNDED_DRAWDOWN, CONFIG_KEYS, DEF };

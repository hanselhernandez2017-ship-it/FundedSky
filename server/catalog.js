// The futures catalog from before the perps conversion (Essential / Prime / Instant, the "MID" structure from the profit model).
// No longer stored on a fresh database: kept only as the starting point of the old one-time updates (plans2026, keep100,
// lineup2027) and their tests. Remove with the futures clean-up.
const FUTURES_SIZES = [25000, 50000, 100000, 150000];

const FUTURES_CATALOG = {
  version: 1,
  plans: [
    {
      id: 'essential', name: 'Essential Plan', short: 'Essential', kind: 'evaluation', badge: '',
      desc: 'Lowest price to start. One-time activation fee when you pass.',
      sizes: [
        { size: 25000, price: 79, activation: 129 },
        { size: 50000, price: 119, activation: 149 },
        { size: 100000, price: 199, activation: 179 },
        { size: 150000, price: 269, activation: 199 }
      ],
      platforms: ['Tradovate', 'NinjaTrader', 'TradingView', 'Rithmic'],
      addons: ['reset', 'daily'], active: true
    },
    {
      id: 'prime', name: 'Prime Plan', short: 'Prime', kind: 'evaluation', badge: 'Most Popular',
      desc: 'Pass and get funded. No activation fee.',
      sizes: [
        { size: 25000, price: 159, activation: 0 },
        { size: 50000, price: 229, activation: 0 },
        { size: 100000, price: 349, activation: 0 },
        { size: 150000, price: 449, activation: 0 }
      ],
      platforms: ['Tradovate', 'NinjaTrader', 'TradingView', 'Rithmic'],
      addons: ['reset', 'daily'], active: true
    },
    {
      id: 'instant', name: 'Instant Plan', short: 'Instant', kind: 'funded', badge: '',
      desc: 'Skip the evaluation. Trade a funded account today.',
      sizes: [
        { size: 25000, price: 349, activation: 0 },
        { size: 50000, price: 499, activation: 0 },
        { size: 100000, price: 749, activation: 0 }
      ],
      platforms: ['Tradovate', 'NinjaTrader', 'TradingView'],
      addons: ['daily'], active: true
    }
  ],
  // Evaluation rules (Essential and Prime)
  evalRules: {
    25000: { target: 1500, maxLoss: 1000, dll: 500, contracts: 3 },
    50000: { target: 3000, maxLoss: 2000, dll: 1000, contracts: 5 },
    100000: { target: 6000, maxLoss: 3000, dll: 2000, contracts: 10 },
    150000: { target: 9000, maxLoss: 4500, dll: 3000, contracts: 15 }
  },
  evalCommon: { minDays: 2, consistency: 50, drawdown: 'End of day trailing', news: 'No trades 2 minutes before and after high-impact news' },
  // Funded rules (accounts from Essential and Prime)
  fundedCommon: {
    lockAbove: 100, winDays: 5, winDayMin: 100, consistency: 40, payoutMin: 250, split: 90,
    reviewAfter: 6, halfContractsUntilFirstPayout: true, cushion: 100
  },
  fundedCaps: {
    25000: { first: 500, later: 1000, lifetime: 4500 },
    50000: { first: 1000, later: 2000, lifetime: 9000 },
    100000: { first: 1500, later: 2500, lifetime: 12000 },
    150000: { first: 2000, later: 3000, lifetime: 15000 }
  },
  // Instant plan rules
  instantRules: {
    25000: { goal: 1500, maxLoss: 1000, dll: 500, contracts: 2 },
    50000: { goal: 3000, maxLoss: 1750, dll: 875, contracts: 4 },
    100000: { goal: 4500, maxLoss: 2500, dll: 1250, contracts: 8 }
  },
  instantCommon: { consistency: 20, splitFirst: 90, splitLater: 90, splitFirstCount: 3, winDays: 5, winDayMin: 100, payoutMin: 250, reviewAfter: 6, cushion: 100 },
  instantCaps: {
    25000: { first: 500, later: 750, lifetime: 3750 },
    50000: { first: 1000, later: 1500, lifetime: 7500 },
    100000: { first: 1500, later: 2000, lifetime: 10500 }
  },
  addons: {
    reset: { name: 'Free Reset', desc: 'Breach a rule? Restart once at no cost.', pct: 15 },
    daily: { name: 'Daily Payouts', desc: 'Once funded, request payouts daily instead of every 5 winning days.', pct: 25 }
  },
  resetPct: 55,
  promos: [
    { code: 'BLACKFRIDAY', name: 'Black Friday', pct: 30, plans: ['essential', 'prime'], starts: '2026-11-24', ends: '2026-11-30', once: true, active: true, desc: '30% off Essential and Prime evaluations' }
  ],
  bundles: [
    { id: 'duo', buy: 'Buy 2 Accounts', get: 'Save 10% on Both', min: 2, pct: 10 },
    { id: 'trio', buy: 'Buy 3 Accounts', get: 'Save 15% on All', min: 3, pct: 15 }
  ],
  maxPromoPct: 30,
  // the bundle ladder (server/core.js priceCart): codes first, then 1st account full price, 2nd 10% off, 3rd 15%, 4th 20%, 5th free;
  // everything together stops at maxDiscountPct of the accounts' price
  bundleMode: 'ladder', bundleLadder: [0, 10, 15, 20, 100], maxDiscountPct: 50
};


// ---------------------------------------------------------------------------------------------------------------------------
// Default catalog: the perps lineup (docs/plans/perps-conversion.md "Plans (catalog)", summary in docs/plans-perps.md).
// Stored in the catalog table on first boot; the back office edits the stored copy. A database that already has the futures
// catalog gets the same plans once from server/lineupperps.js.
// Three one-step evaluations, all on our own platform (FundedSky Trade): Sprint, Classic (Recommended), Wide.
const SIZES = [5000, 10000, 25000, 50000, 100000, 200000];
const PLATFORM = 'FundedSky Trade';
// Prices (whole USD) per size, and the rules in percent of the starting balance
const PERPS = {
  sprint: { name: 'Sprint Plan', short: 'Sprint', badge: '', desc: 'The lowest price to start. A 9% target with a 3% daily loss and 4% max loss.',
    price: [25, 45, 115, 219, 419, 829], targetPct: 9, dllPct: 3, maxLossPct: 4 },
  classic: { name: 'Classic Plan', short: 'Classic', badge: 'Recommended', desc: 'Balanced rules: a 10% target with a 3% daily loss and 6% max loss.',
    price: [49, 89, 219, 399, 769, 1499], targetPct: 10, dllPct: 3, maxLossPct: 6 },
  wide: { name: 'Wide Plan', short: 'Wide', badge: '', desc: 'The most room: a 10% target with a 4% daily loss and 8% max loss.',
    price: [59, 109, 279, 529, 999, 1949], targetPct: 10, dllPct: 4, maxLossPct: 8 }
};
const PERPS_IDS = Object.keys(PERPS);
// Leverage cap by market class (x). Forex is off (0).
const LEV = { btc_eth: 10, top10: 5, crypto: 3, equity: 4, metals_energy: 8, fx: 0 };
// Open-interest cap: a PERCENT of the market's Hyperliquid open interest (1 = 1%). Per-market overrides in kv trade.markets are
// fractions (0.01 = 1%); server/trade/policy.js converts.
const OI_PCT = 1;
// Funded payouts. capPct*, profDayPct: percent of the starting balance. bestDayPct: a FRACTION of the window's profit (0.4 = 40%).
const PAYOUT = { split: 80, capPctFirst: 5, capPctLater: 8, capFirstN: 3, firstDays: 3, profDayPct: 0.5, bestDayPct: 0.4, newDay: true, payoutMin: 50 };
const usd = (size, pct) => Math.round(size * pct) / 100;

// One plan's rule set at one size: planRules[plan][size] = { version, eval, funded }
function perpsRules(planId, size) {
  const P = PERPS[planId]; if (!P) return null; size = Number(size);
  const both = () => ({ mode: 'perps', dll: usd(size, P.dllPct), dllPct: P.dllPct, maxLoss: usd(size, P.maxLossPct), maxLossPct: P.maxLossPct,
    ddType: 'static', dllMode: 'breach', dllBase: 'dayStartEquity', day: 'UTC', lev: Object.assign({}, LEV), oiPct: OI_PCT, minDays: 0,
    consistency: null, scalp: null, news: null, inactivity: null, overnight: true, weekend: true });
  return {
    version: 1,
    eval: Object.assign(both(), { target: usd(size, P.targetPct), targetPct: P.targetPct }),
    // USD equivalents (cap, winDayMin, buffer, daysBetween, reviewAfter) for the older screens that read them
    funded: Object.assign(both(), PAYOUT, { cap: { first: usd(size, PAYOUT.capPctFirst), later: usd(size, PAYOUT.capPctLater), lifetime: 0 },
      winDayMin: usd(size, PAYOUT.profDayPct), buffer: 0, daysBetween: 0, reviewAfter: 0 })
  };
}
// The plan entries (catalog.plans) in sale order
function perpsPlans() {
  return PERPS_IDS.map((id) => { const P = PERPS[id]; return { id, name: P.name, short: P.short, kind: 'evaluation', badge: P.badge, desc: P.desc,
    sizes: SIZES.map((size, i) => ({ size, price: P.price[i], activation: 0, floor: Math.round(P.price[i] / 2) })),
    platforms: [PLATFORM], addons: ['split90', 'feeBack'], resets: false, active: true }; });
}
function perpsPlanRules() { const out = {}; for (const id of PERPS_IDS) { out[id] = {}; for (const s of SIZES) out[id][s] = perpsRules(id, s); } return out; }
// The add-ons (ids exact): pct of the evaluation fee
const PERPS_ADDONS = {
  split90: { name: '90% Split', desc: 'Keep 90% of your profit on every payout instead of 80%.', pct: 20, split: 90 },
  feeBack: { name: 'Fee Back', desc: 'Get your evaluation fee back with your first payout, paid on top of your share.', pct: 15, refund: 'firstPayout' }
};
// Most a trader may hold at once, in starting balance: evaluations and funded accounts
const TRADER_CAPS = { eval: 400000, funded: 200000 };
// The older shared blocks some screens and the Back Office publish check still read (every size needs evalRules and fundedCaps):
// Classic's numbers at every size
function classicBlocks() {
  const evalRules = {}; const fundedCaps = {};
  for (const s of SIZES) { const r = perpsRules('classic', s); evalRules[s] = { target: r.eval.target, maxLoss: r.eval.maxLoss, dll: r.eval.dll }; fundedCaps[s] = Object.assign({}, r.funded.cap); }
  return {
    evalRules, fundedCaps,
    evalCommon: { minDays: 0, consistency: null, drawdown: 'Static (from the starting balance)', news: 'Allowed' },
    fundedCommon: { split: PAYOUT.split, payoutMin: PAYOUT.payoutMin, consistency: null, winDays: PAYOUT.firstDays, winDayMin: 0, lockAbove: 0, cushion: 0, reviewAfter: 0, halfContractsUntilFirstPayout: false }
  };
}
const isPerpsPlan = (cat, id) => { const r = ((cat && cat.planRules) || {})[id]; return !!r && Object.values(r).some((x) => x && x.eval && x.eval.mode === 'perps'); };
// The catalog sells perps: a plan for sale has perps rule sets
const isPerpsCatalog = (cat) => !!cat && Array.isArray(cat.plans) && cat.plans.some((p) => p.active && isPerpsPlan(cat, p.id));

const DEFAULT_CATALOG = Object.assign({ version: 1, plans: perpsPlans(), planRules: perpsPlanRules() }, classicBlocks(), {
  addons: JSON.parse(JSON.stringify(PERPS_ADDONS)),
  traderCaps: Object.assign({}, TRADER_CAPS),
  resetPct: 55,
  promos: [],
  bundles: [
    { id: 'duo', buy: 'Buy 2 Accounts', get: 'Save 10% on Both', min: 2, pct: 10 },
    { id: 'trio', buy: 'Buy 3 Accounts', get: 'Save 15% on All', min: 3, pct: 15 }
  ],
  maxPromoPct: 30,
  // the bundle ladder (server/core.js priceCart): codes first, then 1st account full price, 2nd 10% off, 3rd 15%, 4th 20%, 5th free;
  // everything together stops at maxDiscountPct of the accounts' price
  bundleMode: 'ladder', bundleLadder: [0, 10, 15, 20, 100], maxDiscountPct: 50
});

const fmtK = (s) => s / 1000 + 'K';
module.exports = { DEFAULT_CATALOG, SIZES, PLATFORM, PERPS, PERPS_IDS, PERPS_ADDONS, TRADER_CAPS, LEV, OI_PCT, PAYOUT, perpsRules, perpsPlans, perpsPlanRules, classicBlocks, isPerpsPlan, isPerpsCatalog, FUTURES_CATALOG, FUTURES_SIZES, fmtK };

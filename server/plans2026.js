// One-time catalog update (Nov 29 2026): the launch plans, built from market research on 25+ futures prop firms and a
// unit-economics model (summary in docs/plans-2026.md). Replaces every plan's prices, fees, rules, add-ons and bundles, and the
// pack economy. Accounts already sold keep their rule snapshot (accounts.rs) and fees, so only new purchases change.
// Rolling back: Back Office › Catalog › Versions keeps the previous catalog; packs keep their previous config in kv
// 'packs.config.before-plans2026'.
const db = require('./db');
const core = require('./core');
const KEY = 'migr.plans2026.v1';
const SIZES = [25000, 50000, 100000, 150000];
const at = (arr, i) => arr[SIZES.indexOf(i)];
// Same conduct rules on every plan: no trades held under 11 seconds for most of the profit, flat by 4:55 PM ET, closed after 29 idle days
const CONDUCT = { scalp: { hold: 11, pct: 50 }, overnight: false, weekend: false, closeAt: '16:55', inactivity: 29 };

// Prices (one-time fees, no activation fee). Resets are about 70% of the price and are never discounted below the floor.
// The floor is half the price: no stack of discounts can take an account below it.
const PRICE = {
  essential: { price: [99, 149, 239, 329], reset: [69, 105, 169, 229] },
  prime: { price: [149, 219, 339, 449], reset: [105, 155, 239, 315] },
  instant: { price: [349, 499, 669, 829], reset: [null, null, null, null] }
};
const TARGET = [1500, 3000, 6000, 9000]; // 6% of the account, the market median
const CONTRACTS = [3, 5, 10, 15]; // minis (10 micros = 1 mini)
const WIN_DAY = [100, 150, 200, 250]; // a winning day for payout purposes
function rulesFor(plan, size) {
  const i = SIZES.indexOf(size);
  if (plan === 'essential') {
    const maxLoss = [1000, 2000, 3000, 4500][i]; const dll = [500, 1000, 1500, 2250][i];
    return {
      eval: Object.assign({ target: TARGET[i], maxLoss, ddType: 'eod', dll, dllMode: 'pause', contracts: CONTRACTS[i], minDays: 2, consistency: 50, news: null }, CONDUCT),
      funded: Object.assign({ maxLoss, ddType: 'eod', lockAt: 100, dll, dllMode: 'pause', contracts: CONTRACTS[i], half: true, minDays: 5, winDayMin: WIN_DAY[i], consistency: 40, split: 90,
        cap: { first: [750, 1500, 2000, 2500][i], later: [1000, 2000, 2500, 3000][i], lifetime: [5000, 10000, 12500, 15000][i] }, payoutMin: 250, daysBetween: 0, buffer: 100, reviewAfter: 5, news: { win: 2 } }, CONDUCT)
    };
  }
  if (plan === 'prime') {
    const maxLoss = [1250, 2500, 3500, 5000][i];
    return {
      eval: Object.assign({ target: TARGET[i], maxLoss, ddType: 'eod', dll: null, dllMode: 'pause', contracts: CONTRACTS[i], minDays: 3, consistency: 40, news: null }, CONDUCT),
      funded: Object.assign({ maxLoss, ddType: 'eod', lockAt: 100, dll: null, dllMode: 'pause', contracts: CONTRACTS[i], half: true, minDays: 5, winDayMin: WIN_DAY[i], consistency: null, split: 90, splitFirst: 100, splitFirstCount: 1,
        cap: { first: [1500, 2500, 3000, 3500][i], later: [1500, 2500, 3000, 3500][i], lifetime: [7500, 12500, 15000, 17500][i] }, payoutMin: 250, daysBetween: 0, buffer: 100, reviewAfter: 5, news: { win: 2 } }, CONDUCT)
    };
  }
  const maxLoss = [1000, 2000, 3000, 4500][i]; const dll = [500, 1000, 1500, 2250][i];
  return { funded: Object.assign({ goal: TARGET[i], maxLoss, ddType: 'eod', lockAt: 100, dll, dllMode: 'pause', contracts: [2, 4, 8, 12][i], half: false, minDays: 5, winDayMin: WIN_DAY[i], consistency: 20, split: 90,
    cap: { first: [1000, 2000, 2500, 3000][i], later: [1500, 2500, 3000, 3500][i], lifetime: [5000, 10000, 12500, 15000][i] }, payoutMin: 250, daysBetween: 0, buffer: 100, reviewAfter: 5, news: { win: 2 } }, CONDUCT) };
}

function buildCatalog(old) {
  const cat = JSON.parse(JSON.stringify(old));
  const keep = (id) => (old.plans || []).find((p) => p.id === id) || {};
  const plan = (id, name, short, kind, badge, desc, platforms, addons, extra) => Object.assign({}, keep(id), { id, name, short, kind, badge, desc, active: true, platforms, addons,
    sizes: SIZES.map((s) => { const pr = at(PRICE[id].price, s); const z = { size: s, price: pr, activation: 0, floor: Math.round(pr / 2) }; const rs = at(PRICE[id].reset, s); if (rs) z.reset = rs; return z; }) }, extra || {});
  const ALL = ['Tradovate', 'NinjaTrader', 'TradingView', 'Rithmic'];
  cat.plans = [
    plan('essential', 'Essential Plan', 'Essential', 'evaluation', '', 'The lowest price to get funded. A daily loss limit that pauses the day, never ends it.', ALL, ['reset', 'daily']),
    plan('prime', 'Prime Plan', 'Prime', 'evaluation', 'Most Popular', 'More room and no daily loss limit. Your first payout is 100% yours.', ALL, ['reset', 'daily']),
    // Instant is already funded: no evaluation, so no reset. This one-time update also left it out of the bundle (bundleOff); since Dec 2
    // Instant is in the bundle (owner): its Catalog › Plans › Bundles switch is on, and core.priceCart follows that switch only
    plan('instant', 'Instant Plan', 'Instant', 'funded', 'Skip the Evaluation', 'Funded from day one. Hit the goal, then get paid.', ['Tradovate', 'NinjaTrader', 'TradingView'], [], { bundleOff: { tier: true } })
  ];
  cat.addons = Object.assign({}, cat.addons, {
    reset: Object.assign({}, (old.addons || {}).reset, { name: 'Free Reset', desc: 'Breach a rule? Restart once at no cost.', pct: 20 }),
    daily: Object.assign({}, (old.addons || {}).daily, { name: 'Daily Payouts', desc: 'Request a payout after any winning day instead of every 5. Caps and the buffer still apply.', pct: 35 })
  });
  cat.bundles = [
    { id: 'duo', buy: 'Buy 2 Accounts', get: 'Save 10% on Both', min: 2, pct: 10 },
    { id: 'trio', buy: 'Buy 3 Accounts', get: 'Save 15% on All', min: 3, pct: 15 },
    { id: 'b5', buy: 'Buy 5 Accounts', get: 'Save 20% on All', min: 5, pct: 20 }
  ];
  cat.resetPct = 70; cat.maxPromoPct = 30;
  // The older shared rule blocks still drive some copy and old snapshots: keep them equal to Essential (evaluations) and Instant
  cat.evalRules = {}; cat.fundedCaps = {}; cat.instantRules = {}; cat.instantCaps = {};
  for (const s of SIZES) {
    const e = rulesFor('essential', s); const n = rulesFor('instant', s).funded;
    cat.evalRules[s] = { target: e.eval.target, maxLoss: e.eval.maxLoss, dll: e.eval.dll, contracts: e.eval.contracts };
    cat.fundedCaps[s] = Object.assign({}, e.funded.cap);
    cat.instantRules[s] = { goal: n.goal, maxLoss: n.maxLoss, dll: n.dll, contracts: n.contracts };
    cat.instantCaps[s] = Object.assign({}, n.cap);
  }
  cat.evalCommon = Object.assign({}, old.evalCommon, { minDays: 2, consistency: 50, drawdown: 'End-of-day trailing', news: 'Allowed during evaluations' });
  cat.fundedCommon = Object.assign({}, old.fundedCommon, { lockAbove: 100, winDays: 5, winDayMin: 150, consistency: 40, payoutMin: 250, split: 90, reviewAfter: 5, halfContractsUntilFirstPayout: true, cushion: 100 });
  cat.instantCommon = Object.assign({}, old.instantCommon, { consistency: 20, splitFirst: 90, splitLater: 90, splitFirstCount: 3, winDays: 5, winDayMin: 150, payoutMin: 250, reviewAfter: 5, cushion: 100 });
  cat.planRules = {};
  for (const p of cat.plans) { cat.planRules[p.id] = {}; for (const s of SIZES) cat.planRules[p.id][s] = rulesFor(p.id, s); }
  cat.version = (old.version || 1) + 1;
  return cat;
}

// Packs: the free packs that come with an order, and the odds and card costs, sized so everything given away costs about
// 3-5% of what the order brings in. Card cost = the expected cost to the firm (a free account costs its expected payouts).
function buildPacks(old) {
  const p = JSON.parse(JSON.stringify(old));
  const COST = { c5: 0.5, cday: 0.3, crs: 0.6, cnews: 0.2, u10: 1, ucons: 1.5, uidle: 0.2, rreset: 8, r15: 2, rcons: 6, e25: 40, esplit: 15, l50: 84, l100: 40, m150: 250, mcash: 450 };
  p.cards = (p.cards || []).map((c) => Object.assign({}, c, COST[c.id] != null ? { cost: COST[c.id] } : {},
    c.id === 'mcash' ? { big: '+$500', name: '$500 Balance Card', desc: 'Adds $500 to a funded account balance.', fx: { t: 'balance', amt: 500 } } : {}));
  const ODDS = { orbit: [0, 0, 84, 12, 3, 1] };
  p.packs = (p.packs || []).map((k) => (ODDS[k.id] ? Object.assign({}, k, { odds: ODDS[k.id] }) : k));
  p.ladder = Object.assign({}, p.ladder, { on: true, tiers: [
    { n: 2, packs: ['takeoff'], credits: 0 }, { n: 3, packs: ['climb'], credits: 0 },
    { n: 4, packs: ['climb', 'takeoff'], credits: 0 }, { n: 5, packs: ['jet', 'climb'], credits: 0 }] });
  // 5 credits back for every $1 spent (5% back at 100 credits = $1)
  p.rules = Object.assign({}, p.rules, { earnPerDollar: 5 });
  return p;
}

async function run() {
  if (await db.one('SELECT 1 FROM kv WHERE k=$1', [KEY])) return false;
  const old = await core.catalog(true);
  const cat = buildCatalog(old);
  await core.saveCatalog(cat, null);
  const vk = await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); const vers = (vk && vk.v) || [];
  const entry = { v: cat.version, text: 'Launch plans: new prices, rules, add-ons and a 5-account bundle', who: 'System update', when: new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }), count: 3, cat };
  await db.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([entry].concat(vers).slice(0, 30))]);
  await db.q("DELETE FROM kv WHERE k='store.catalog.draft'"); // a draft made from the old catalog would bring the old plans back
  const packs = require('./packs'); const pOld = await packs.config();
  await db.q("INSERT INTO kv(k,v) VALUES('packs.config.before-plans2026',$1) ON CONFLICT (k) DO NOTHING", [JSON.stringify(pOld)]);
  await packs.saveConfig(buildPacks(pOld), null);
  await db.q("INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING", [KEY, JSON.stringify({ at: new Date().toISOString(), version: cat.version })]);
  await core.audit(null, 'catalog.plans2026', 'catalog', { version: cat.version });
  return true;
}
module.exports = { run, buildCatalog, buildPacks, rulesFor, PRICE };

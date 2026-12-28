// Packs and credits.
// Credits are the one currency: 100 credits = $1. users.points holds the balance and points_log is the ledger.
// Traders buy credits (or earn them), spend them on packs, and each pack holds three cards drawn with crypto randomness.
// Cards are real perks: checkout discounts, split boosts and balance cards.
// The whole feature is switched by settings.flags.packs (Back Office › Packs, or Settings › Features).
// Perps (Dec 2026, owner decision): the futures-only cards (resets, reset discounts, fewer trading days, rule removals, news passes)
// are retired: never drawn, granted or switched back on (RETIRED_FX), while cards traders already hold stay readable and are refused
// on FundedSky Trade accounts with a plain reason. A split never goes above 90% (SPLIT_MAX). migratePerps updates a saved config once.
const crypto = require('crypto');
const db = require('./db');
const core = require('./core');
const PW = require('./perpsw');
const { bad, clean, round2 } = require('./util');

const RN = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic'];
const KEY = 'packs.config';

// Defaults: what the back office starts with. Everything here is editable in Back Office › Packs.
// Dec 2026 (owner): the Mythic chance is half what it was on every pack, the freed share going to the lowest rarity the pack draws;
// the Mastermind odds and the $500 Balance Card match what live has used since the launch plans (server/plans2026.js).
// migrateOdds applies the halving once to a saved config that still holds the old odds.
const DEF = {
  // Launch odds (owner, Dec 23 2026, from the finance model of that day). Packs already owned keep the odds they were
  // given with (user_packs.odds); packs_launch.migrate moves a saved config still on the earlier built-in odds to these.
  packs: [
    { id: 'takeoff', name: 'Scalper Pack', short: 'Scalper', price: 2500, sub: 'Checkout discounts and collectibles', offerSub: 'Three cards, checkout discounts', tag: 'The everyday pack. Checkout discounts and collectibles, with a shot at something rarer.', odds: [62, 30, 6.5, 1.2, 0.28, 0.02], g: 'Any rarity', on: true, limit: 0 },
    { id: 'climb', name: 'Day Trader Pack', short: 'Day Trader', price: 5000, sub: 'Bigger discounts show up', offerSub: 'Three cards, ready to open', tag: 'One card in eight is Rare or better. Bigger discounts start to show up.', odds: [52, 35, 10.5, 2, 0.45, 0.05], g: 'Any rarity', on: true, limit: 0 },
    { id: 'jet', name: 'Swing Pack', short: 'Swing', price: 9000, sub: 'Better Rare and Epic odds', offerSub: 'Three cards, better Rare and Epic odds', tag: 'Better odds of Rare and Epic cards.', odds: [43, 37, 15, 4, 0.9, 0.1], g: 'Any rarity', on: true, limit: 0 },
    { id: 'strato', name: 'Sniper Pack', short: 'Sniper', price: 12500, sub: 'No Common cards', offerSub: 'Three cards, no Commons', tag: 'No Common cards. The 90% Split card can show up in packs earned with orders, never in packs opened with credits.', odds: [0, 63, 30, 5.5, 1.3, 0.2], g: 'Uncommon or better on all three', on: true, limit: 0 },
    { id: 'orbit', name: 'Mastermind Pack', short: 'Mastermind', price: 15000, sub: 'Rare or better only', offerSub: 'Three cards, Rare or better', tag: 'Rare or better on every card, and the best Mythic odds.', odds: [0, 0, 87, 10, 2.6, 0.4], g: 'Rare or better on all three', on: true, limit: 0 }
  ],
  // fx: what the card does. on: which accounts it can go on. Retired cards (active: false) stay listed so cards already drawn
  // keep their name and art; the free-account cards named retired futures plans (Essential, Prime) are retired too.
  // Launch lineup (owner, Dec 23 2026): 22 active cards. src: the pools a card can be drawn from ('earned': checkout rewards, grants,
  // trade-ups of earned cards; 'shop': packs bought with credits). Cards that change what a funded account pays out are earned only.
  // monthCap: most drawn across all traders in a UTC calendar month; personCap: most one person (identity.personIds) draws in a UTC
  // month; 0 is no limit. A draw that meets a cap falls to another card of the same rarity, then the next rarity down
  // (packs_launch.blockedFor, drawOne). valueCap (dollars): the most extra payout a split card can add over its life, or the most a
  // first payout may be when only Fast Track's eased rules make it possible (rules.cardCaps). set: the collection set ('launch').
  // cost: planning cost per card in dollars (finance model, base case, with the value caps), used by the cost report.
  // Status cards (fx.t 'status', on 'status') are $0 cosmetics with a slot: cardBack, badge, frame, role, foil. They are owned and
  // equipped, never used, and never traded in (a trade-up can give one). Both card backs share the cardBack slot. Ids match the art
  // keys in the design assets (statusart.js: s_back, s_anim, s_badge, s_frame, s_role, s_found).
  cards: [
    { id: 'c5', r: 'Common', kind: 'Discount', big: '5%', name: 'Extra 5% Off', desc: '5% off the evaluations in your next order, up to $50.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 5, maxOff: 50 }, active: true, cost: 2.09, src: ['earned', 'shop'], set: 'launch' },
    { id: 'csprint', r: 'Common', kind: 'Discount', big: '10%', name: '10% Off a Starter Evaluation', desc: '10% off Starter evaluations in your next order, up to $100.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 10, maxOff: 100, plan: 'sprint' }, active: true, cost: 2.6, src: ['earned', 'shop'], set: 'launch' },
    { id: 'caddon15', r: 'Common', kind: 'Add-On', big: '15%', name: '15% Off Add-Ons', desc: '15% off 90% Split and Fee Back in your next order, up to $50.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 15, maxOff: 50, lines: 'addon' }, active: true, cost: 1.66, src: ['earned', 'shop'], set: 'launch' },
    { id: 's_back', r: 'Common', kind: 'Status', big: 'Card Back', name: 'Card Back', desc: 'A Launch Season card back for your collection. Cosmetic only, with no cash value.', uses: 'Collectible', on: 'status', fx: { t: 'status', slot: 'cardBack' }, active: true, cost: 0, src: ['earned', 'shop'], set: 'launch' },
    { id: 'cday', r: 'Common', kind: 'Evaluation', big: '−1 Day', name: 'One Less Trading Day', desc: 'Cuts one day off the minimum trading days on an evaluation.', uses: '1 use', on: 'eval', fx: { t: 'minDays', n: 1 }, active: false, cost: 0.3 },
    { id: 'crs', r: 'Common', kind: 'Checkout', big: '10%', name: '10% Off a Reset', desc: 'Ten percent off your next reset.', uses: '1 use', on: 'checkout', fx: { t: 'resetCoupon', pct: 10 }, active: false, cost: 0.6 },
    { id: 'cnews', r: 'Common', kind: 'Funded', big: 'News', name: 'News Pass', desc: 'Trade through high-impact news windows for one day without a flag.', uses: '1 day', on: 'funded', fx: { t: 'news', days: 1 }, active: false, cost: 0.2 },
    { id: 'u10', r: 'Uncommon', kind: 'Discount', big: '10%', name: 'Extra 10% Off', desc: '10% off the evaluations in your next order, up to $100.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 10, maxOff: 100 }, active: true, cost: 4.18, src: ['earned', 'shop'], set: 'launch' },
    { id: 'uclassic', r: 'Uncommon', kind: 'Discount', big: '15%', name: '15% Off a Classic Evaluation', desc: '15% off Classic evaluations in your next order, up to $150.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 15, maxOff: 150, plan: 'classic' }, active: true, cost: 6.78, src: ['earned', 'shop'], set: 'launch' },
    { id: 'uaddon30', r: 'Uncommon', kind: 'Add-On', big: '30%', name: '30% Off Add-Ons', desc: '30% off 90% Split and Fee Back in your next order, up to $100.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 30, maxOff: 100, lines: 'addon' }, active: true, cost: 3.32, src: ['earned', 'shop'], set: 'launch' },
    { id: 'upriority', r: 'Uncommon', kind: 'Payout', big: '24h', name: 'Priority Payout', desc: 'One payout gets a 24-hour review target. From your second payout on. A target, not a guarantee: every risk check still applies.', uses: '1 payout', on: 'funded', fx: { t: 'priority', hours: 24 }, active: true, cost: 0.42, src: ['earned', 'shop'], monthCap: 200, personCap: 2, set: 'launch' },
    { id: 's_badge', r: 'Uncommon', kind: 'Status', big: 'Badge', name: 'Profile Badge', desc: 'A Launch Season badge for your profile. Cosmetic only, with no cash value.', uses: 'Collectible', on: 'status', fx: { t: 'status', slot: 'badge' }, active: true, cost: 0, src: ['earned', 'shop'], set: 'launch' },
    { id: 'ucons', r: 'Uncommon', kind: 'Evaluation', big: 'No Rule', name: 'Remove Consistency', desc: 'Drops the consistency rule on one evaluation.', uses: '1 use', on: 'eval', fx: { t: 'evalCons' }, active: false, cost: 1.5 },
    { id: 'uidle', r: 'Uncommon', kind: 'Any Account', big: '+30 Days', name: 'Inactivity Shield', desc: 'Adds 30 days before an idle account closes.', uses: '1 use', on: 'any', fx: { t: 'idle', days: 30 }, active: false, cost: 0.2 },
    { id: 'rreset', r: 'Rare', kind: 'Evaluation', big: 'Reset', name: 'Free Reset', desc: 'One free reset on a failed evaluation.', uses: '1 use', on: 'failed', fx: { t: 'reset' }, active: false, cost: 8 },
    { id: 'r15', r: 'Rare', kind: 'Discount', big: '15%', name: 'Extra 15% Off', desc: '15% off the evaluations in your next order, up to $150.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 15, maxOff: 150 }, active: true, cost: 6.27, src: ['earned', 'shop'], set: 'launch' },
    { id: 'rwide', r: 'Rare', kind: 'Discount', big: '20%', name: '20% Off a Pro Evaluation', desc: '20% off Pro evaluations in your next order, up to $200.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 20, maxOff: 200, plan: 'wide' }, active: true, cost: 11.39, src: ['earned', 'shop'], set: 'launch' },
    { id: 'rfeeback', r: 'Rare', kind: 'Add-On', big: 'Free', name: 'Free Fee Back Add-On', desc: 'Fee Back is free on one evaluation in your next order, up to $75. Add Fee Back to it at checkout.', uses: '1 use', on: 'checkout', fx: { t: 'freeAddon', addon: 'feeBack', maxOff: 75 }, active: true, cost: 3.21, src: ['earned', 'shop'], set: 'launch' },
    { id: 'rcomeback', r: 'Rare', kind: 'Second Chance', big: '50%', name: 'Comeback Pass', desc: 'Failed an evaluation you paid for? 50% off the same plan, size and route within 7 days. One per person every 30 days. Verified identity needed.', uses: '1 use', on: 'failed', fx: { t: 'comeback', pct: 50, days: 7 }, active: true, cost: 28.45, src: ['earned', 'shop'], monthCap: 100, set: 'launch' },
    { id: 's_frame', r: 'Rare', kind: 'Status', big: 'Frame', name: 'Leaderboard Frame', desc: 'A Launch Season frame around your name on leaderboards. Cosmetic only, with no cash value.', uses: 'Collectible', on: 'status', fx: { t: 'status', slot: 'frame' }, active: true, cost: 0, src: ['earned', 'shop'], set: 'launch' },
    { id: 'rcons', r: 'Rare', kind: 'Funded', big: 'No Rule', name: 'Skip Consistency Once', desc: 'No consistency check on your next payout.', uses: '1 payout', on: 'funded', fx: { t: 'payCons' }, active: false, cost: 6 },
    { id: 'e25', r: 'Epic', kind: 'New Account', big: 'Free $25K', name: 'Free $25K Essential', desc: 'A $25K Essential evaluation, opened at no cost.', uses: '1 use', on: 'new', fx: { t: 'account', plan: 'essential', size: 25000 }, active: false, cost: 12 },
    { id: 'esplit', r: 'Epic', kind: 'Split', big: '+5%', name: 'Split Boost', desc: '5% more profit split on one funded account, up to 90%, until it has added $100 to your payouts. Then the normal split applies.', uses: 'Up to $100', on: 'funded', fx: { t: 'split', add: 5 }, active: true, cost: 33.64, src: ['earned'], monthCap: 50, personCap: 1, valueCap: 100, set: 'launch' },
    { id: 'efree90', r: 'Epic', kind: 'Add-On', big: 'Free', name: 'Free 90% Split Add-On', desc: '90% Split is free on one evaluation in your next order, up to $100. Add 90% Split to it at checkout.', uses: '1 use', on: 'checkout', fx: { t: 'freeAddon', addon: 'split90', maxOff: 100 }, active: true, cost: 3.53, src: ['earned', 'shop'], set: 'launch' },
    { id: 'efast', r: 'Epic', kind: 'Payout', big: '2 Days', name: 'Fast Track First Payout', desc: 'Your first payout needs 2 profitable days, not 3, and your best day may be up to 50% of the profit. Up to $75 when only these eased rules allow it.', uses: 'First payout', on: 'funded', fx: { t: 'fastTrack', days: 2, bestDay: 50 }, active: true, cost: 12.25, src: ['earned'], monthCap: 50, personCap: 1, valueCap: 75, set: 'launch' },
    { id: 's_anim', r: 'Epic', kind: 'Status', big: 'Animated', name: 'Animated Card Back', desc: 'An animated Launch Season card back. Cosmetic only, with no cash value.', uses: 'Collectible', on: 'status', fx: { t: 'status', slot: 'cardBack', anim: true }, active: true, cost: 0, src: ['earned', 'shop'], set: 'launch' },
    { id: 'l50', r: 'Legendary', kind: 'New Account', big: 'Free $50K', name: 'Free $50K Prime', desc: 'A $50K Prime evaluation, opened at no cost.', uses: '1 use', on: 'new', fx: { t: 'account', plan: 'prime', size: 50000 }, active: false, cost: 20 },
    { id: 'l100', r: 'Legendary', kind: 'Split', big: '90%', name: '90% Split', desc: 'You keep 90% of profits on one funded account until it has added $200 to your payouts. Then the normal split applies.', uses: 'Up to $200', on: 'funded', fx: { t: 'split', to: 90 }, active: true, cost: 67.29, src: ['earned'], monthCap: 20, personCap: 1, valueCap: 200, set: 'launch' },
    { id: 'lpair', r: 'Legendary', kind: 'Add-On', big: 'Free ×2', name: 'Free Add-On Pair', desc: '90% Split and Fee Back are both free on one evaluation in your next order, up to $175. Add both to it at checkout.', uses: '1 use', on: 'checkout', fx: { t: 'freeAddon', addon: 'both', maxOff: 175 }, active: true, cost: 6.74, src: ['earned', 'shop'], set: 'launch' },
    { id: 's_role', r: 'Legendary', kind: 'Status', big: 'Discord', name: 'Discord Role', desc: 'A Launch Season role in the FundedSky Discord, added once Discord rewards are switched on. Cosmetic only, with no cash value.', uses: 'Collectible', on: 'status', fx: { t: 'status', slot: 'role', role: 'launch' }, active: true, cost: 0, src: ['earned', 'shop'], set: 'launch' },
    { id: 'm150', r: 'Mythic', kind: 'New Account', big: 'Free $150K', name: 'Free $150K Prime', desc: 'A $150K Prime evaluation, opened at no cost.', uses: '1 use', on: 'new', fx: { t: 'account', plan: 'prime', size: 150000 }, active: false, cost: 45 },
    // held (owner, Dec 23 2026): never drawn or granted at launch; cards traders already hold stay in their collections and work as drawn
    { id: 'mcash', r: 'Mythic', kind: 'Funded', big: '+$500', name: '$500 Balance Card', desc: 'Adds $500 to a funded account balance.', uses: '1 use', on: 'funded', fx: { t: 'balance', amt: 500 }, active: false, cost: 102.9, src: ['earned'] },
    { id: 's_found', r: 'Mythic', kind: 'Status', big: 'Founder', name: 'Founding Trader', desc: 'The gold Founding Trader card, the rarest card of the launch season. A trophy of its own: cosmetic only, with no cash value.', uses: 'Collectible', on: 'status', fx: { t: 'status', slot: 'foil', style: 'gold' }, active: true, cost: 0, src: ['earned', 'shop'], set: '' }
  ],
  bundles: [
    { usd: 25, cr: 2500, bonus: 0, badge: '', on: true },
    { usd: 50, cr: 5250, bonus: 5, badge: '', on: true },
    { usd: 100, cr: 11000, bonus: 10, badge: 'Most Popular', on: true },
    { usd: 250, cr: 28750, bonus: 15, badge: 'Best Value', on: true }
  ],
  // Free packs with a checkout order: counts every account in the order. min: the order must also come to at least this many
  // dollars (paid, after discounts). Readiness audit (owner, Dec 22 2026): the 5-account step holds no Sniper or Mastermind pack and
  // needs a $500 order, so its packs stay a small share of what was paid (server/rewardprice.js has the numbers); a 5-account order
  // under $500 gets the 4-account step.
  ladder: { on: true, plans: { sprint: true, classic: true, wide: true }, tiers: [
    { n: 2, packs: ['takeoff'], credits: 0, min: 125 }, { n: 3, packs: ['takeoff', 'takeoff'], credits: 0, min: 150 },
    { n: 4, packs: ['climb', 'takeoff'], credits: 0, min: 275 }, { n: 5, packs: ['jet', 'climb'], credits: 0, min: 500 }] },
  // shop: credits can be bought and packs bought with credits (owner, Dec 23 2026: off at launch). Off, both are refused and hidden;
  // credits traders already have stay spendable in the rewards store, and checkout reward packs keep working.
  rules: { perDollar: 100, cryptoBonus: 5, dailyCap: 50000, custom: { on: true, min: 10, max: 2000 }, shop: false },
  // Comeback Pass limits across every sign-up of one person (identity.personIds): perPerson passes used in perDays days, and only
  // with a verified identity (kyc)
  comeback: { perPerson: 1, perDays: 30, kyc: true },
  // Trade-up: n unused cards of one rarity (not status, not retired) for one random card of the next rarity, at most up to top
  tradeUp: { on: true, n: 5, top: 'Epic' },
  // Collection sets: collecting every active card of the set shows its badge (no bonus pack). Launch Season is the 21 launch cards
  // below Mythic (owner, Dec 23 2026): the Founding Trader card is a trophy of its own, outside every set.
  sets: [{ id: 'launch', name: 'Launch Season', badge: 'Launch Season Collector', on: true }],
  // The sections of "Where Each Card Works" on the public Packs page (Back Office › Packs › Cards). The key is the card's kind, the
  // short label on its art; a card moves section by changing its kind. order: the place on the page (jsonb does not keep key order).
  // {items} is written from the cards of that section that can be drawn now, so the text never names a card that is switched off.
  // The sections after Status Items hold the retired and held cards, and show only while one of their cards can be drawn.
  kinds: {
    Discount: { title: 'Evaluation Discounts', text: 'Money off the evaluations in your next order, on top of any live offer. Each card says the plan it covers and the most it takes off.', order: 1 },
    'Add-On': { title: 'Add-On Perks', text: 'Money off add-ons, or add-ons free, in your next order. Each card says which add-on it covers and the most it takes off.', order: 2 },
    'Second Chance': { title: 'Second Chance', text: '{items}: money off another try after a failed evaluation you paid for. The card says how long you have.', order: 3 },
    Payout: { title: 'Payout Perks', text: '{items} for a funded account from a paid evaluation, each with the limits written on it.', order: 4 },
    Split: { title: 'Split Upgrades', text: '{items} for a funded account from a paid evaluation: a bigger share of the profit, up to the amount written on each card.', order: 5 },
    Status: { title: 'Status Items', text: '{items}. Cosmetic only: you equip them, and they have no cash value.', order: 6 },
    Checkout: { title: 'Money Off', text: 'Discounts and free add-ons that come off your next order, on top of any live offer. Each card says the plan or add-on it covers and the most it takes off.', order: 7 },
    Funded: { title: 'Funded Perks', text: '{items} for a funded account from a paid evaluation, each with the limits written on it.', order: 8 },
    Evaluation: { title: 'Evaluation Perks', text: 'Perks for an evaluation you are trading.', order: 9 },
    'Any Account': { title: 'Any Account', text: 'Works on any account you hold.', order: 10 },
    'New Account': { title: 'Free Accounts', text: 'A new account, opened at no cost.', order: 11 }
  }
};
// The sections in page order: by the saved place, then the built-in one; places are renumbered 1, 2, 3...
function kindsOf(saved) {
  const L = Object.entries(DEF.kinds).map(([k, d]) => { const x = (saved || {})[k] || {}; return [k, { title: clean(x.title || d.title, KIND_TITLE_MAX), text: clean(x.text || d.text, KIND_TEXT_MAX), order: num(x.order, d.order) || d.order }, d.order]; });
  L.sort((a, b) => a[1].order - b[1].order || a[2] - b[2]);
  return Object.fromEntries(L.map(([k, x], i) => [k, Object.assign(x, { order: i + 1 })]));
}
// Cards in every pack
const PER_PACK = 3;
// The longest a pack's two short lines and a card type's title and text can be (the public Packs page)
const SUB_MAX = 60; const KIND_TITLE_MAX = 40; const KIND_TEXT_MAX = 300;

// Card effects that only made sense on futures accounts (resets, minimum days, consistency, news): never drawn, granted or switched on
const RETIRED_FX = ['reset', 'resetCoupon', 'minDays', 'evalCons', 'payCons', 'news', 'idle'];
const retiredFx = (fx) => !!fx && RETIRED_FX.includes(fx.t);
// The highest profit split a card can give (perps funded accounts pay 80%, or 90% with the add-on)
const SPLIT_MAX = 90;
// What a retired card would change, in words, for the reason traders and staff read
const RETIRED_WHY = { reset: 'FundedSky Trade accounts cannot be reset', resetCoupon: 'FundedSky Trade accounts cannot be reset', minDays: 'FundedSky Trade accounts have no minimum trading days', evalCons: 'rules cannot be removed on FundedSky Trade accounts', payCons: 'rules cannot be removed on FundedSky Trade accounts', news: 'FundedSky Trade accounts have no news rule', idle: 'FundedSky Trade accounts have no inactivity rule' };
// Why an owned retired card cannot be used: it stays in the trader's collection
const retiredMsg = (cd, fx) => `${cd.name || 'This card'} was retired: ${RETIRED_WHY[fx.t]}, so it can't be used. It stays in your collection.`;
// A free-account card whose plan or size is no longer on sale (the futures plans) is never drawn or granted either
const acctOnSale = (cat, fx) => { const p = core.planDef(cat, fx.plan); return !!(p && p.active !== false && p.forSale !== false && core.sizeDef(cat, fx.plan, fx.size)); };
// A checkout card for one plan (fx.plan) is drawn only while that evaluation plan is on sale
const planOnSale = (cat, id) => { const p = core.planDef(cat, id); return !!(p && p.active !== false && p.forSale !== false && p.kind !== 'funded' && id !== 'instant'); };
function withCatalog(c, cat) { c.cards.forEach((x) => { if ((x.fx.t === 'account' && !acctOnSale(cat, x.fx)) || (CHECKOUT_FX.includes(x.fx.t) && x.fx.plan && !planOnSale(cat, x.fx.plan))) { x.active = false; x.offSale = true; } }); return c; }
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const fmt = (n) => Number(n).toLocaleString('en-US');
// A real number from the request: a number, or a string that is only a number. Anything else (lists, true, '') is NaN.
const strictNum = (v) => (typeof v === 'number' ? (Number.isFinite(v) ? v : NaN) : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN);
// A row id from the request, or null when it is not a whole number above zero
const rowId = (v) => { const n = strictNum(v); return Number.isInteger(n) && n > 0 && n < 2147483647 ? n : null; };
// The guarantee line traders see is written from the odds, so the two can never disagree
const lowest = (odds) => { const i = (odds || []).findIndex((x) => Number(x) > 0); return i < 0 ? 0 : i; };
const gText = (i) => (i > 0 ? `${RN[i]} or better on all three` : 'Any rarity');
const OLD_DESC = { esplit: 'Five points more profit split on one funded account, for good.' };
// Lineup A+ (owner, Dec 2026): checkout cards may be for one plan (fx.plan: sprint, classic, wide) or for the add-on lines
// (fx.lines 'addon'), and every % card has a dollar cap (fx.maxOff). freeAddon makes 90% Split, Fee Back or both free on one
// evaluation (fx.addon split90 | feeBack | both). fastTrack: the first payout of a funded account needs fx.days profitable days and
// the best day may be up to fx.bestDay % (rules.perked). Card coupons are priced in core.priceCart (cardTake).
const CHECKOUT_FX = ['coupon', 'freeAddon'];
const ADDON_OF = { split90: ['split90'], feeBack: ['feeBack'], both: ['split90', 'feeBack'] };
const ADDON_WORDS = { split90: '90% Split', feeBack: 'Fee Back', both: '90% Split and Fee Back' };
// A % card with no cap of its own (saved before caps, or a card already drawn) is capped at $10 for each percent: 5% -> $50
const capOf = (fx) => (num(fx && fx.maxOff) >= 1 ? Math.round(num(fx.maxOff)) : Math.max(1, Math.round(num(fx && fx.pct, 5) * 10)));
// Free add-on cards have a dollar cap too (readiness audit, owner Dec 22 2026): one saved without a cap gets the built-in card's cap.
// Cards traders already drew keep the terms they were drawn with (user_cards.data); only new draws carry the cap.
const FREE_CAP = { feeBack: 75, split90: 100, both: 175 };
const freeCapOf = (fx) => (num(fx && fx.maxOff) >= 1 ? Math.round(num(fx.maxOff)) : FREE_CAP[fx && fx.addon] || 75);
// Cards that pay out through a funded account: only on accounts from a paid order (owner: not competition or prize accounts)
const PAYOUT_FX = ['split', 'balance', 'fastTrack', 'priority'];

// Every effect a card can have, with the values it takes. A save that changes a card's effect must be one of these; an effect left
// as it was is never rewritten (checkInput, saveConfig)
const FX_KEYS = { coupon: ['pct', 'maxOff', 'plan', 'lines'], freeAddon: ['addon', 'maxOff', 'plan'], fastTrack: ['days', 'bestDay'], split: ['add', 'to'], comeback: ['pct', 'days'], priority: ['hours'], status: ['slot', 'anim', 'style', 'role'],
  account: ['plan', 'size'], balance: ['amt'], resetCoupon: ['pct'], minDays: ['n'], evalCons: [], payCons: [], reset: [], news: ['days'], idle: ['days'] };
// Where a card is used: at checkout, on an evaluation, a funded or failed account, any account, a new account, or never (status cards)
const ON_KINDS = ['checkout', 'eval', 'funded', 'failed', 'any', 'new', 'status'];
// The launch lineup's pools, caps, trade-up, sets, Comeback Pass and Priority Payout (loaded on first use: it requires this file)
const LA = () => require('./packs_launch');

// ---------- config ----------
let cache = null; let cacheAt = 0;
// The Sniper blurb saved before Dec 26 2026 says the 90% Split card shows up; it never does in packs opened with credits, so the built-in text replaces it
const OLD_SNIPER_TAG = 'No Common cards. The 90% Split card shows up.';
function normalize(v) {
  const c = Object.assign({}, DEF, v || {});
  const ids = new Set();
  c.packs = (Array.isArray(c.packs) ? c.packs : DEF.packs).filter((p) => p && p.id && !ids.has(p.id) && ids.add(p.id)).map((p) => {
    const d = DEF.packs.find((x) => x.id === p.id) || {};
    const odds = (Array.isArray(p.odds) && p.odds.length === 6 ? p.odds : d.odds || [100, 0, 0, 0, 0, 0]).map((x) => Math.max(0, num(x)));
    return { id: clean(p.id, 30), name: clean(p.name || d.name || p.id, 60), short: clean(p.short || d.short || p.name || p.id, 30), price: Math.max(1, Math.round(num(p.price, d.price || 1000))), tag: clean((p.tag === OLD_SNIPER_TAG && d.id === 'strato' ? d.tag : p.tag) || d.tag || '', 200), sub: clean(p.sub || d.sub || '', SUB_MAX), offerSub: clean(p.offerSub || d.offerSub || '', SUB_MAX), odds, g: gText(lowest(odds)), gmin: Number.isInteger(p.gmin) && p.gmin >= 0 && p.gmin <= 5 ? Math.min(p.gmin, lowest(odds)) : lowest(odds), on: p.on !== false, limit: Math.max(0, Math.round(num(p.limit))), ver: Math.max(1, Math.round(num(p.ver, 1))) };
  });
  const cids = new Set();
  c.cards = (Array.isArray(c.cards) ? c.cards : DEF.cards).filter((x) => x && x.id && !cids.has(x.id) && cids.add(x.id)).map((x) => {
    const d = DEF.cards.find((y) => y.id === x.id) || {};
    const o = { id: clean(x.id, 30), r: RN.includes(x.r) ? x.r : d.r || 'Common', kind: clean(x.kind || d.kind || '', 30), big: clean(x.big || d.big || '', 20), name: clean(x.name || d.name || x.id, 60), desc: clean((x.desc && x.desc !== OLD_DESC[x.id] ? x.desc : d.desc) || '', 200), uses: clean(x.uses || d.uses || '1 use', 20), on: ON_KINDS.includes(x.on) ? x.on : d.on || 'checkout', fx: x.fx && x.fx.t ? x.fx : d.fx || { t: 'coupon', pct: 5 }, active: x.active !== false, cost: num(x.cost, d.cost || 0) };
    // launch fields (packs_launch.js): a saved card without them takes the built-in card's, else the safe default for its effect
    return Object.assign(o, LA().cardFields(x, d, o.fx));
  }).map((x) => {
    // retired effects stay off whatever was saved; a split card never sets more than SPLIT_MAX
    if (retiredFx(x.fx)) { x.active = false; x.retired = true; }
    if (x.fx.t === 'split' && x.fx.to != null && num(x.fx.to) > SPLIT_MAX) x.fx = Object.assign({}, x.fx, { to: SPLIT_MAX });
    // every % checkout card has a dollar cap (owner, Dec 2026): one saved without a cap gets $10 per percent
    if (x.fx.t === 'coupon' && !(num(x.fx.maxOff) >= 1)) x.fx = Object.assign({}, x.fx, { maxOff: capOf(x.fx) });
    if (x.fx.t === 'freeAddon' && !(num(x.fx.maxOff) >= 1)) x.fx = Object.assign({}, x.fx, { maxOff: freeCapOf(x.fx) });
    return x;
  });
  c.bundles = (Array.isArray(c.bundles) ? c.bundles : DEF.bundles).map((b) => ({ usd: Math.max(1, round2(num(b.usd, 10))), cr: Math.max(1, Math.round(num(b.cr, num(b.usd) * 100))), bonus: Math.max(0, num(b.bonus)), badge: clean(b.badge || '', 30), on: b.on !== false }));
  const L = Object.assign({}, DEF.ladder, c.ladder || {});
  c.ladder = { on: L.on !== false, plans: Object.assign({}, DEF.ladder.plans, L.plans || {}), tiers: (Array.isArray(L.tiers) ? L.tiers : DEF.ladder.tiers).map((t) => Object.assign({ n: Math.max(1, Math.round(num(t.n, 2))), packs: (t.packs || []).filter((k) => c.packs.some((p) => p.id === k)), credits: Math.max(0, Math.round(num(t.credits))) }, Math.round(num(t.min)) >= 1 ? { min: Math.round(num(t.min)) } : {})).filter((t) => t.packs.length || t.credits).sort((a, b) => a.n - b.n) };
  c.rules = Object.assign({}, DEF.rules, c.rules || {}); c.rules.custom = Object.assign({}, DEF.rules.custom, (c.rules || {}).custom || {});
  c.rules.perDollar = Math.max(1, Math.round(num(c.rules.perDollar, 100))); c.rules.cryptoBonus = Math.max(0, num(c.rules.cryptoBonus)); c.rules.dailyCap = Math.max(0, Math.round(num(c.rules.dailyCap)));
  c.rules.shop = c.rules.shop === true;
  c.kinds = kindsOf((v || {}).kinds);
  LA().normalizeLaunch(c, v || {});
  return c;
}
// Sections as saved: the place always, a title or text only where staff changed it, so later built-in wording still reaches the rest
function storedKinds(kinds) {
  return Object.fromEntries(Object.entries(kinds).map(([k, x]) => { const d = DEF.kinds[k] || {}; const o = { order: x.order }; if (x.title && x.title !== d.title) o.title = x.title; if (x.text && x.text !== d.text) o.text = x.text; return [k, o]; }));
}
async function config(force) {
  if (!force && cache && Date.now() - cacheAt < 5000) return cache;
  const r = await db.one('SELECT v FROM kv WHERE k=$1', [KEY]);
  cache = withCatalog(normalize(r && r.v), await core.catalog()); cacheAt = Date.now(); NUMS = numbering(cache); return cache;
}
// Card numbers on the card art ("03/15"): the active cards, Common to Mythic, in the order they are set up; retired cards have none
let NUMS = { by: {}, of: 0 };
function numbering(cfg) { const L = cfg.cards.filter((c) => c.active).slice().sort((a, b) => RN.indexOf(a.r) - RN.indexOf(b.r)); return { by: Object.fromEntries(L.map((c, i) => [c.id, i + 1])), of: L.length }; }
const numOf = (id) => (NUMS.by[id] ? { no: NUMS.by[id], of: NUMS.of } : {});
// Settings are checked as they were sent: a bad value is refused with its reason, never quietly changed to something else
function checkInput(v, before) {
  const N = strictNum; const whole = (x) => Number.isInteger(N(x));
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad('Send the pack settings.');
  if (v.kinds !== undefined && v.kinds !== null) {
    if (typeof v.kinds !== 'object' || Array.isArray(v.kinds)) bad('Card types are not valid.');
    Object.entries(v.kinds).forEach(([k, x]) => { if (!DEF.kinds[k] || !x || typeof x !== 'object') bad('Card types are not valid.');
      if (x.title !== undefined && !(typeof x.title === 'string' && x.title.trim().length <= KIND_TITLE_MAX)) bad(`${k} cards: the title must be ${KIND_TITLE_MAX} characters or fewer.`);
      if (x.text !== undefined && !(typeof x.text === 'string' && x.text.trim().length <= KIND_TEXT_MAX)) bad(`${k} cards: the text must be ${KIND_TEXT_MAX} characters or fewer.`);
      if (x.order !== undefined && !(whole(x.order) && N(x.order) >= 1 && N(x.order) <= 99)) bad(`${k} cards: the place on the page must be a whole number from 1 to 99.`); });
  }
  if (v.packs !== undefined) {
    if (!Array.isArray(v.packs)) bad('Packs must be a list.');
    v.packs.forEach((p) => { const nm = clean((p && (p.name || p.id)) || 'A pack', 60); if (!p || typeof p !== 'object' || !p.id) bad('Every pack needs an id.');
      if (p.sub !== undefined && !(typeof p.sub === 'string' && p.sub.trim().length <= SUB_MAX)) bad(`${nm}: the line under the cover must be ${SUB_MAX} characters or fewer.`);
      if (p.offerSub !== undefined && !(typeof p.offerSub === 'string' && p.offerSub.trim().length <= SUB_MAX)) bad(`${nm}: the line in the bundle offer must be ${SUB_MAX} characters or fewer.`);
      if (p.price !== undefined && !(whole(p.price) && N(p.price) >= 1 && N(p.price) <= 10000000)) bad(`${nm}: the price must be a whole number of credits, 1 or more.`);
      if (p.limit !== undefined && !(whole(p.limit) && N(p.limit) >= 0)) bad(`${nm}: the daily limit must be a whole number, 0 for no limit.`);
      if (p.odds !== undefined) { if (!Array.isArray(p.odds) || p.odds.length !== 6) bad(`${nm}: send six odds, one for each rarity from Common to Mythic.`); p.odds.forEach((x, i) => { if (!(N(x) >= 0 && N(x) <= 100)) bad(`${nm}: the ${RN[i]} odds must be a number from 0 to 100.`); }); }
      if (p.gmin !== undefined && p.gmin !== null && !(whole(p.gmin) && N(p.gmin) >= 0 && N(p.gmin) <= 5)) bad(`${nm}: pick the guarantee from the list.`);
      // odds may not break the guarantee the pack states (the one sent, or the one it already has)
      const b = before.packs.find((x) => x.id === p.id); const odds = Array.isArray(p.odds) ? p.odds.map(Number) : b ? b.odds : null; const stated = p.gmin != null ? N(p.gmin) : b ? b.gmin : null;
      if (odds && stated != null) for (let i = 0; i < stated; i++) if (odds[i] > 0) bad(`${nm} promises "${gText(stated)}", but ${RN[i]} is at ${odds[i]}%. Set it to 0% or change the guarantee first.`);
    });
  }
  if (v.cards !== undefined) {
    if (!Array.isArray(v.cards)) bad('Cards must be a list.');
    v.cards.forEach((c) => { if (!c || typeof c !== 'object' || !c.id) bad('Every card needs an id.'); const nm = clean(c.name || c.id, 60); const fx = c.fx;
      if (c.cost !== undefined && !(N(c.cost) >= 0)) bad(`${nm}: the cost must be 0 or more.`);
      if (c.kind !== undefined && c.kind !== null && c.kind !== '' && !Object.prototype.hasOwnProperty.call(DEF.kinds, c.kind)) bad(`${nm}: pick its section from the list.`);
      if (fx === undefined) return; if (!fx || typeof fx !== 'object' || !fx.t) bad(`${nm}: pick what the card does.`);
      const was = before.cards.find((x) => x.id === c.id);
      if (!(was && require('./edu').canon(was.fx) === require('./edu').canon(fx))) {
        const keys = Object.prototype.hasOwnProperty.call(FX_KEYS, fx.t) ? FX_KEYS[fx.t] : null;
        if (!keys || Object.keys(fx).some((k) => k !== 't' && !keys.includes(k))) bad(`${nm}: that is not an effect a card can have. Pick the effect again.`);
      }
      const rng = (x, lo, hi) => N(x) >= lo && N(x) <= hi;
      if (['coupon', 'resetCoupon'].includes(fx.t) && !rng(fx.pct, 1, 100)) bad(`${nm}: the discount must be from 1% to 100%.`);
      if (fx.t === 'coupon' && !(whole(fx.maxOff) && rng(fx.maxOff, 1, 100000))) bad(`${nm}: set the most it can take off, in whole dollars ($1 or more).`);
      if (CHECKOUT_FX.includes(fx.t) && fx.plan != null && fx.plan !== '' && !['sprint', 'classic', 'wide'].includes(fx.plan)) bad(`${nm}: pick the plan from the list, or any evaluation.`);
      if (fx.t === 'coupon' && fx.lines != null && fx.lines !== '' && fx.lines !== 'addon') bad(`${nm}: pick what the discount comes off from the list.`);
      if (fx.t === 'freeAddon' && !ADDON_OF[fx.addon]) bad(`${nm}: pick the add-on it makes free.`);
      if (fx.t === 'freeAddon' && !(whole(fx.maxOff) && rng(fx.maxOff, 1, 100000))) bad(`${nm}: set the most it can take off, in whole dollars ($1 or more).`);
      if (fx.t === 'fastTrack' && !(whole(fx.days) && rng(fx.days, 1, 3) && rng(fx.bestDay, 41, 99))) bad(`${nm}: profitable days must be 1 to 3 and the best day limit 41% to 99%.`);
      if (c.on !== undefined && ((CHECKOUT_FX.includes(fx.t) && c.on !== 'checkout') || (fx.t === 'fastTrack' && c.on !== 'funded'))) bad(`${nm}: this effect works ${fx.t === 'fastTrack' ? 'on a funded account' : 'at checkout'}. Pick the effect again.`);
      if (fx.t === 'minDays' && !(whole(fx.n) && rng(fx.n, 1, 30))) bad(`${nm}: days cut must be a whole number from 1 to 30.`);
      if (['news', 'idle'].includes(fx.t) && !(whole(fx.days) && rng(fx.days, 1, 365))) bad(`${nm}: days must be a whole number from 1 to 365.`);
      if (fx.t === 'split' && !(fx.to != null ? rng(fx.to, 1, SPLIT_MAX) : rng(fx.add, 1, SPLIT_MAX))) bad(`${nm}: the split must be from 1% to ${SPLIT_MAX}%.`);
      if (retiredFx(fx) && c.active !== false) bad(`${nm} is retired (${RETIRED_WHY[fx.t]}), so it cannot be switched on.`);
      if (fx.t === 'balance' && !rng(fx.amt, 1, 1000000)) bad(`${nm}: the amount must be $1 or more.`);
      if (fx.t === 'account' && !(fx.plan && N(fx.size) > 0)) bad(`${nm}: pick the plan and size of the free account.`);
    });
  }
  LA().checkLaunch(v, N);
  if (v.bundles !== undefined) {
    if (!Array.isArray(v.bundles)) bad('Bundles must be a list.');
    v.bundles.forEach((b, i) => { const nm = `Bundle ${i + 1}`; if (!b || typeof b !== 'object') bad(`${nm} is not valid.`);
      if (!(N(b.usd) >= 1 && N(b.usd) <= 100000)) bad(`${nm}: the price must be $1 or more.`);
      if (!(whole(b.cr) && N(b.cr) >= 1)) bad(`${nm}: credits must be a whole number, 1 or more.`);
      if (b.bonus !== undefined && !(N(b.bonus) >= 0 && N(b.bonus) <= 500)) bad(`${nm}: the bonus must be from 0% to 500%.`); });
  }
  if (v.ladder !== undefined && v.ladder !== null) {
    if (typeof v.ladder !== 'object') bad('Checkout rewards are not valid.');
    if (v.ladder.tiers !== undefined) { if (!Array.isArray(v.ladder.tiers)) bad('Checkout reward steps must be a list.');
      v.ladder.tiers.forEach((t) => { if (!t || !(whole(t.n) && N(t.n) >= 1)) bad('Checkout rewards: the number of accounts must be a whole number, 1 or more.'); if (t.credits !== undefined && !(whole(t.credits) && N(t.credits) >= 0)) bad('Checkout rewards: credits must be a whole number, 0 or more.'); if (t.min !== undefined && t.min !== null && t.min !== '' && !(whole(t.min) && N(t.min) >= 0 && N(t.min) <= 1000000)) bad('Checkout rewards: the smallest order must be whole dollars, 0 for none.'); if (t.packs !== undefined && !Array.isArray(t.packs)) bad('Checkout rewards: packs must be a list.'); }); }
  }
  if (v.rules !== undefined && v.rules !== null) {
    const R = v.rules; if (typeof R !== 'object') bad('Credit rules are not valid.');
    if (R.perDollar !== undefined && !(whole(R.perDollar) && N(R.perDollar) >= 1)) bad('Credits per dollar must be a whole number, 1 or more.');
    if (R.cryptoBonus !== undefined && !(N(R.cryptoBonus) >= 0 && N(R.cryptoBonus) <= 100)) bad('The crypto bonus must be from 0% to 100%.');
    if (R.dailyCap !== undefined && !(whole(R.dailyCap) && N(R.dailyCap) >= 0)) bad('The daily limit must be a whole number of credits, 0 for no limit.');
    if (R.custom !== undefined && R.custom !== null) { const cu = Object.assign({}, before.rules.custom, R.custom);
      if (!(N(cu.min) >= 1)) bad('The smallest custom amount must be $1 or more.'); if (!(N(cu.max) >= N(cu.min))) bad(`The largest custom amount ($${cu.max}) must not be below the smallest ($${cu.min}).`); }
  }
}
// What changed, for the audit trail: one line per setting with the old and the new value
function changes(a, b) {
  const flat = (o, pre, out) => { Object.entries(o || {}).forEach(([k, v]) => { const key = pre ? pre + '.' + k : k; if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, key, out); else out[key] = JSON.stringify(v); }); return out; };
  const byId = (c) => ({ packs: Object.fromEntries(c.packs.map((p) => [p.id, Object.assign({}, p, { ver: undefined })])), cards: Object.fromEntries(c.cards.map((x) => [x.id, Object.assign({}, x, { retired: undefined, offSale: undefined })])), bundles: Object.fromEntries(c.bundles.map((x, i) => [i + 1, x])), ladder: { on: c.ladder.on, plans: c.ladder.plans, tiers: c.ladder.tiers.map((t) => `${t.n}: ${t.packs.join('+')}${t.credits ? ' +' + t.credits + ' credits' : ''}${t.min ? ' (orders from $' + t.min + ')' : ''}`) }, rules: c.rules, kinds: c.kinds,
    // launch settings (packs_launch.js); a card's pools and monthly, per-person and value limits are in its cards entry
    tradeUp: c.tradeUp || {}, comeback: c.comeback || {}, sets: Object.fromEntries((c.sets || []).map((x) => [x.id, x])) });
  const A = flat(byId(a), '', {}), B = flat(byId(b), '', {}); const out = [];
  [...new Set(Object.keys(A).concat(Object.keys(B)))].forEach((k) => { if (A[k] !== B[k]) out.push({ what: k, from: A[k] === undefined ? null : JSON.parse(A[k]), to: B[k] === undefined ? null : JSON.parse(B[k]) }); });
  return out;
}
async function saveConfig(v, actorId) {
  const before = await config(true);
  // a card sent without its effect keeps the one it has
  if (v && Array.isArray(v.cards)) v = Object.assign({}, v, { cards: v.cards.map((c) => { const b = before.cards.find((x) => x.id === c.id); return b && c.fx === undefined ? Object.assign({}, c, { fx: b.fx, on: c.on === undefined ? b.on : c.on }) : c; }) });
  checkInput(v, before);
  // a pack sent without a guarantee keeps the one it has
  if (v && Array.isArray(v.packs)) v = Object.assign({}, v, { packs: v.packs.map((p) => { const b = before.packs.find((x) => x.id === p.id); return p.gmin == null && b ? Object.assign({}, p, { gmin: b.gmin }) : p.gmin != null ? Object.assign({}, p, { gmin: Number(p.gmin) }) : p; }) });
  const cat = await core.catalog();
  if (v && Array.isArray(v.cards)) v.cards.forEach((c) => { if (c && c.fx && c.fx.t === 'account' && c.active !== false && !acctOnSale(cat, c.fx)) bad(`${clean(c.name || c.id, 60)}: that plan and size are not on sale, so the card cannot be switched on. Pick a plan that is on sale.`); });
  // A card that is off only because its plan is not on sale (withCatalog) keeps its saved switch, so it comes back with the plan
  if (v && Array.isArray(v.cards)) {
    const raw = ((await db.one('SELECT v FROM kv WHERE k=$1', [KEY])) || {}).v || {};
    v = Object.assign({}, v, { cards: v.cards.map((c) => { const b = before.cards.find((x) => x.id === c.id); if (!b || !b.offSale || b.retired) return c;
      const was = (raw.cards || DEF.cards).find((x) => x && x.id === c.id); return Object.assign({}, c, { active: !!was && was.active !== false }); }) });
  }
  const saved = normalize(v); const next = withCatalog(normalize(v), cat);
  // a pack whose odds or price changed gets a new version; packs already bought keep the odds they were sold with
  next.packs.forEach((p) => { const b = before.packs.find((x) => x.id === p.id); if (b) p.ver = b.ver + (JSON.stringify(b.odds) !== JSON.stringify(p.odds) || b.price !== p.price ? 1 : 0); });
  saved.packs.forEach((p, i) => { p.ver = next.packs[i].ver; });
  next.packs.forEach((p) => { const s = p.odds.reduce((a, b) => a + b, 0); if (Math.abs(s - 100) > 0.01) bad(`${p.name}: the odds add up to ${round2(s)}%, not 100%.`); });
  if (!next.packs.length) bad('Keep at least one pack.');
  for (const p of next.packs) for (let i = 0; i < 6; i++) if (p.odds[i] > 0 && !next.cards.some((c) => c.active && c.r === RN[i])) bad(`${p.name} can draw ${RN[i]} cards, but no ${RN[i]} card is active.`);
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [KEY, JSON.stringify(Object.assign({}, saved, { kinds: storedKinds(saved.kinds) }))]);
  const ch = changes(before, next);
  cache = null; try { require('./landing').clear(); } catch (e) { /* home page refreshes within 30 seconds */ }
  await core.audit(actorId, 'packs.config', 'packs', { changed: ch.length, changes: ch.slice(0, 60) });
  return config(true);
}
// One-time: free-account card names, their card art text and pack blurbs read "$25K" like every other size ("Free 25K Essential" -> "Free $25K Essential").
// Only text still reading "Free 25K…" on the built-in free-account cards and pack blurbs changes, and a flag makes it run once.
async function migrateDollarNames() {
  if (await db.one("SELECT 1 FROM kv WHERE k='mig.packs.dollar'")) return;
  const fix = (s) => String(s).replace(/\bFree (\d+K)\b/g, 'Free $$$1');
  const r = await db.one('SELECT v FROM kv WHERE k=$1', [KEY]);
  if (r && r.v) { const v = r.v; let n = 0;
    (v.cards || []).forEach((c) => { if (c && DEF.cards.some((d) => d.id === c.id && d.fx.t === 'account')) ['name', 'big'].forEach((k) => { if (typeof c[k] === 'string' && fix(c[k]) !== c[k]) { c[k] = fix(c[k]); n++; } }); });
    (v.packs || []).forEach((p) => { if (p && typeof p.tag === 'string' && /^(Free 25K evaluations and split boosts live here\.|No Common cards\. Free 50K evaluations show up\.)$/.test(p.tag)) { p.tag = fix(p.tag); n++; } });
    if (n) { await db.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(v)]); cache = null; } }
  // the cards traders already hold keep a copy of the card as drawn; history lines and saved codes name them too
  await db.q("UPDATE user_cards SET data = data || jsonb_build_object('name', regexp_replace(data->>'name', '^Free ([0-9]+K)', 'Free $\\1')) WHERE data->>'name' ~ '^Free [0-9]+K'");
  await db.q("UPDATE user_cards SET data = data || jsonb_build_object('big', regexp_replace(data->>'big', '^Free ([0-9]+K)', 'Free $\\1')) WHERE data->>'big' ~ '^Free [0-9]+K'");
  await db.q("UPDATE points_log SET label = regexp_replace(label, 'Free ([0-9]+K) (Essential|Prime)', 'Free $\\1 \\2', 'g') WHERE label ~ 'Free [0-9]+K (Essential|Prime)'");
  await db.q("UPDATE coupons SET label = regexp_replace(label, 'Free ([0-9]+K) (Essential|Prime)', 'Free $\\1 \\2', 'g') WHERE label ~ 'Free [0-9]+K (Essential|Prime)'");
  await db.q("INSERT INTO kv(k,v) VALUES('mig.packs.dollar','true'::jsonb) ON CONFLICT (k) DO NOTHING");
}
// One-time (perps, Dec 2026): a saved packs config (kv packs.config) gets the new built-in cards and pack blurbs where it still holds
// the futures defaults exactly (server/perps-olddefaults.json, taken from git). Cards or blurbs staff edited are kept and listed in
// the audit entry and in kv migr.packsperps.v1 for the owner; retired effects and the 90% split cap apply to them anyway (normalize).
// Claimed in the same transaction as the change, so a failed run is tried again on the next start and a second run does nothing.
const PACKS_MIGR = 'migr.packsperps.v1';
async function migratePerps() {
  const canon = require('./edu').canon; const OLD = require('./perps-olddefaults.json').packs;
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [PACKS_MIGR]); if (!claim) return null;
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [KEY]); const rep = { replaced: [], kept: [], packs: [], keptPacks: [], ladder: false };
    if (row && row.v && typeof row.v === 'object') {
      const v = row.v; const strip = (x) => { const o = Object.assign({}, x); delete o.active; delete o.retired; delete o.offSale; if (OLD_DESC[o.id] && o.desc === OLD_DESC[o.id]) o.desc = (OLD.cards.find((y) => y.id === o.id) || {}).desc; return o; };
      v.cards = (Array.isArray(v.cards) ? v.cards : []).map((x) => {
        if (!x || !x.id) return x; const o = OLD.cards.find((y) => y.id === x.id); const d = DEF.cards.find((y) => y.id === x.id);
        if (!o || !d || canon(strip(o)) === canon(strip(d))) return x;
        if (canon(strip(x)) === canon(strip(o))) { rep.replaced.push(x.id); return Object.assign({}, d, { active: d.active && x.active !== false }); }
        if (canon(strip(x)) !== canon(strip(d))) rep.kept.push({ id: x.id, name: x.name || x.id, why: 'edited by staff', retired: retiredFx(x.fx) || undefined });
        return x;
      });
      (Array.isArray(v.packs) ? v.packs : []).forEach((x) => { if (!x || !x.id) return; const d = DEF.packs.find((y) => y.id === x.id); const o = OLD.tags[x.id]; if (!d || o == null || o === d.tag) return;
        if (x.tag === o) { x.tag = d.tag; rep.packs.push(x.id); } else if (x.tag !== d.tag) rep.keptPacks.push({ id: x.id, name: x.name || x.id, tag: x.tag }); });
      if (v.ladder && v.ladder.plans && canon(v.ladder.plans) === canon(OLD.ladderPlans)) { v.ladder.plans = Object.assign({}, DEF.ladder.plans); rep.ladder = true; }
      if (rep.replaced.length || rep.packs.length || rep.ladder) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [KEY, JSON.stringify(v)]);
    }
    const result = !row ? 'none' : rep.kept.length || rep.keptPacks.length ? 'partial' : rep.replaced.length || rep.packs.length || rep.ladder ? 'replaced' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'report', $3::jsonb), updated_at=now() WHERE k=$1", [PACKS_MIGR, result, JSON.stringify(rep)]);
    if (result !== 'none') await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['packs.perps', 'packs', JSON.stringify(Object.assign({ migration: PACKS_MIGR, result }, rep))]);
    return Object.assign({ result }, rep);
  });
  if (res) { cache = null; try { require('./landing').clear(); } catch (e) { /* refreshes within 30 seconds */ } if (res.kept.length || res.keptPacks.length) console.log(`[migr] packs: ${res.kept.length} edited card(s) and ${res.keptPacks.length} edited pack blurb(s) kept (${PACKS_MIGR})`); }
  return res;
}
// One-time (Dec 2026, owner): the Mythic chance is halved on every pack and the freed share goes to the lowest rarity that pack
// draws, so the expected cash cost per pack is halved with the $500 card kept (owner decision). Only a saved pack whose odds still equal a known old default changes:
// the futures-era DEF odds (origin/main) and the launch-plans Mastermind odds (server/plans2026.js buildPacks). Odds staff set
// themselves are left alone and listed. A changed pack gets a new version (packs already bought keep the odds they were sold with,
// user_packs.odds). Claimed in the same transaction as the change: a failed run is tried again on the next start, a second does nothing.
const ODDS_MIGR = 'migr.packsodds.v1';
const OLD_ODDS = {
  takeoff: [[60, 30, 7.5, 2, 0.45, 0.05]], climb: [[50, 35, 11, 3, 0.85, 0.15]], jet: [[42, 36, 15, 5, 1.6, 0.4]],
  strato: [[0, 62, 28, 7, 2.2, 0.8]], orbit: [[0, 0, 80, 14, 4.5, 1.5], [0, 0, 84, 12, 3, 1]]
};
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const sameOdds = (a, b) => Array.isArray(a) && a.length === 6 && a.every((x, i) => typeof x === 'number' && Math.abs(x - b[i]) < 1e-9);
// Mythic halved; the lowest drawn rarity takes whatever makes the six add up to exactly 100 (six decimals at most)
function halveMythic(odds) {
  const o = odds.map(Number); const lo = lowest(o); o[5] = r6(o[5] / 2);
  o[lo] = r6(100 - o.reduce((a, x, i) => (i === lo ? a : a + x), 0)); return o;
}
async function migrateOdds() {
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [ODDS_MIGR]); if (!claim) return null;
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [KEY]); const rep = { halved: [], already: [], kept: [] };
    if (row && row.v && typeof row.v === 'object' && Array.isArray(row.v.packs)) {
      const v = row.v;
      v.packs.forEach((p) => {
        if (!p || !p.id) return; const olds = OLD_ODDS[p.id] || [];
        const old = olds.find((o) => sameOdds(p.odds, o));
        if (old) { const to = halveMythic(old); rep.halved.push({ id: p.id, name: p.name || p.id, from: old, to }); p.odds = to; p.ver = Math.max(1, Math.round(num(p.ver, 1))) + 1; return; }
        if (olds.some((o) => sameOdds(p.odds, halveMythic(o)))) { rep.already.push(p.id); return; }
        rep.kept.push({ id: p.id, name: p.name || p.id, odds: p.odds, why: OLD_ODDS[p.id] ? 'odds edited by staff' : 'pack added by staff' });
      });
      if (rep.halved.length) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [KEY, JSON.stringify(v)]);
    }
    const result = !row ? 'none' : rep.kept.length ? 'partial' : rep.halved.length ? 'halved' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'report', $3::jsonb), updated_at=now() WHERE k=$1", [ODDS_MIGR, result, JSON.stringify(rep)]);
    if (result !== 'none') await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['packs.odds', 'packs', JSON.stringify(Object.assign({ migration: ODDS_MIGR, result }, rep))]);
    return Object.assign({ result }, rep);
  });
  if (res) { cache = null; try { require('./landing').clear(); } catch (e) { /* refreshes within 30 seconds */ } if (res.kept.length) console.log(`[migr] packs odds: ${res.kept.length} pack(s) with staff odds kept (${ODDS_MIGR})`); }
  return res;
}
// One-time (lineup A+, owner Dec 2026): a saved packs config gets the A+ cards and the dollar caps. Cards new to A+ are added (their
// ids were never used before); the three % cards (c5, u10, r15) take their A+ text, cap and planning cost where they still hold the
// pre-A+ defaults exactly (PRE_APLUS). Split Boost, 90% Split and the $500 Balance Card are unchanged in A+. A card staff edited is kept and listed
// in the audit entry 'packs.aplus' and in kv migr.packsaplus.v1; a kept % card without a cap gets $10 per percent (the owner wants
// every coupon card capped). Odds are not touched. Claimed in the same transaction as the change: a failed run is tried again on the
// next start, a second run does nothing.
const APLUS_MIGR = 'migr.packsaplus.v1';
const APLUS_IDS = ['c5', 'csprint', 'caddon15', 'u10', 'uclassic', 'uaddon30', 'r15', 'rwide', 'rfeeback', 'esplit', 'efree90', 'efast', 'l100', 'lpair', 'mcash'];
const PRE_APLUS = {
  c5: { id: 'c5', r: 'Common', kind: 'Checkout', big: '5%', name: 'Extra 5% Off', desc: 'Five percent off your next account, on top of any live offer.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 5 }, cost: 0.5 },
  u10: { id: 'u10', r: 'Uncommon', kind: 'Checkout', big: '10%', name: 'Extra 10% Off', desc: 'Ten percent off your next purchase, on top of any live offer.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 10 }, cost: 1 },
  r15: { id: 'r15', r: 'Rare', kind: 'Checkout', big: '15%', name: 'Extra 15% Off', desc: 'Fifteen percent off your next purchase.', uses: '1 use', on: 'checkout', fx: { t: 'coupon', pct: 15 }, cost: 2 }
};
async function migrateAplus() {
  const canon = require('./edu').canon; const strip = (x) => { const o = Object.assign({}, x); delete o.active; delete o.retired; delete o.offSale; return o; };
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [APLUS_MIGR]); if (!claim) return null;
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [KEY]); const rep = { added: [], replaced: [], already: [], kept: [] };
    if (row && row.v && typeof row.v === 'object') {
      const v = row.v; v.cards = Array.isArray(v.cards) ? v.cards : [];
      // the A+ cards as A+ shipped them (server/packs-prelaunch.json): DEF has the launch lineup since, which packs_launch.migrate applies next
      const APLUS = require('./packs-prelaunch.json').cards;
      for (const id of APLUS_IDS) {
        const d = APLUS.find((y) => y.id === id); const i = v.cards.findIndex((x) => x && x.id === id); const x = i >= 0 ? v.cards[i] : null;
        if (!x) { v.cards.push(JSON.parse(JSON.stringify(d))); rep.added.push(id); continue; }
        if (canon(strip(x)) === canon(strip(d))) { rep.already.push(id); continue; }
        const pre = PRE_APLUS[id];
        // still the pre-A+ default: the A+ card, keeping whether staff had it switched on
        if (pre && canon(strip(x)) === canon(pre)) { v.cards[i] = Object.assign(JSON.parse(JSON.stringify(d)), { active: x.active !== false }); rep.replaced.push(id); continue; }
        // edited by staff: kept as it is; a % card still gets a cap (normalize applies the same $10 per percent when it is read)
        const k = { id, name: x.name || id, why: pre ? 'edited by staff' : 'a card with this id was added by staff' };
        if (x.fx && x.fx.t === 'coupon' && !(num(x.fx.maxOff) >= 1)) { x.fx = Object.assign({}, x.fx, { maxOff: capOf(x.fx) }); k.capped = x.fx.maxOff; }
        rep.kept.push(k);
      }
      // a % card staff added themselves (not in A+) is capped the same way
      v.cards.forEach((x) => { if (x && x.id && !APLUS_IDS.includes(x.id) && x.fx && x.fx.t === 'coupon' && x.active !== false && !retiredFx(x.fx) && !(num(x.fx.maxOff) >= 1)) { x.fx = Object.assign({}, x.fx, { maxOff: capOf(x.fx) }); rep.kept.push({ id: x.id, name: x.name || x.id, why: 'card added by staff', capped: x.fx.maxOff }); } });
      if (rep.added.length || rep.replaced.length || rep.kept.some((k) => k.capped)) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [KEY, JSON.stringify(v)]);
    }
    const result = !row ? 'none' : rep.kept.length ? 'partial' : rep.added.length || rep.replaced.length ? 'replaced' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'report', $3::jsonb), updated_at=now() WHERE k=$1", [APLUS_MIGR, result, JSON.stringify(rep)]);
    if (result !== 'none') await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['packs.aplus', 'packs', JSON.stringify(Object.assign({ migration: APLUS_MIGR, result }, rep))]);
    return Object.assign({ result }, rep);
  });
  if (res) { cache = null; try { require('./landing').clear(); } catch (e) { /* refreshes within 30 seconds */ } if (res.kept.length) console.log(`[migr] packs A+: ${res.kept.length} staff-edited card(s) kept (${APLUS_MIGR})`); }
  return res;
}
// One-time (owner, Dec 2026: "Money Off" held most cards): the public page's sections are split. A card in a saved config that is
// still in its old built-in section moves to the new one and the new sections are written; a card staff moved, a card staff added and
// a title or text staff edited are kept and listed in the audit entry 'packs.kinds' and in kv migr.packskinds.v1. Cards traders
// already hold are not touched. Claimed in the same transaction as the change: a failed run is tried again on the next start.
const KINDS_MIGR = 'migr.packskinds.v1';
const OLD_KIND = { c5: 'Checkout', csprint: 'Checkout', u10: 'Checkout', uclassic: 'Checkout', r15: 'Checkout', rwide: 'Checkout', caddon15: 'Checkout', uaddon30: 'Checkout', rfeeback: 'Checkout', efree90: 'Checkout', lpair: 'Checkout', rcomeback: 'Checkout', upriority: 'Funded', efast: 'Funded', esplit: 'Funded', l100: 'Funded' };
const OLD_SECTIONS = {
  Checkout: { title: 'Money Off', text: DEF.kinds.Checkout.text }, Funded: { title: 'Funded Perks', text: DEF.kinds.Funded.text }, 'Any Account': { title: 'Any Account', text: DEF.kinds['Any Account'].text },
  Status: { title: 'Status Items', text: DEF.kinds.Status.text }, Evaluation: { title: 'Evaluation Perks', text: DEF.kinds.Evaluation.text }, 'New Account': { title: 'Free Accounts', text: DEF.kinds['New Account'].text }
};
async function migrateKinds() {
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [KINDS_MIGR]); if (!claim) return null;
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [KEY]); const rep = { moved: [], already: [], kept: [], added: [], keptSections: [] };
    if (row && row.v && typeof row.v === 'object') {
      const v = row.v; let changed = false;
      (Array.isArray(v.cards) ? v.cards : []).forEach((x) => {
        if (!x || !x.id) return; const d = DEF.cards.find((y) => y.id === x.id); const old = OLD_KIND[x.id];
        // a card staff added stays where they put it
        if (!d) { if (x.active !== false) rep.kept.push({ id: x.id, name: x.name || x.id, kind: x.kind || '', why: 'card added by staff' }); return; }
        if (!old) return;
        if (x.kind === old) { x.kind = d.kind; rep.moved.push({ id: x.id, from: old, to: d.kind }); changed = true; }
        else if (!x.kind || x.kind === d.kind) rep.already.push(x.id);
        else rep.kept.push({ id: x.id, name: x.name || x.id, kind: x.kind, why: 'moved by staff' });
      });
      const K = v.kinds && typeof v.kinds === 'object' ? v.kinds : {};
      Object.entries(OLD_SECTIONS).forEach(([k, d]) => { const x = K[k]; if (x && ((x.title && x.title !== d.title) || (x.text && x.text !== d.text))) rep.keptSections.push({ kind: k, title: x.title || d.title, text: x.text || d.text }); });
      Object.entries(DEF.kinds).forEach(([k, d]) => { if (!K[k]) { K[k] = { order: d.order }; rep.added.push(k); changed = true; return; }
        if (K[k].order === undefined) { K[k].order = d.order; changed = true; }
        ['title', 'text'].forEach((f) => { if (K[k][f] === d[f]) { delete K[k][f]; changed = true; } }); });
      v.kinds = K;
      if (changed) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [KEY, JSON.stringify(v)]);
    }
    const result = !row ? 'none' : rep.kept.length || rep.keptSections.length ? 'partial' : rep.moved.length || rep.added.length ? 'moved' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'report', $3::jsonb), updated_at=now() WHERE k=$1", [KINDS_MIGR, result, JSON.stringify(rep)]);
    if (result !== 'none') await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['packs.kinds', 'packs', JSON.stringify(Object.assign({ migration: KINDS_MIGR, result }, rep))]);
    return Object.assign({ result }, rep);
  });
  if (res) { cache = null; try { require('./landing').clear(); } catch (e) { /* refreshes within 30 seconds */ } if (res.kept.length || res.keptSections.length) console.log(`[migr] packs sections: ${res.kept.length} staff card(s) and ${res.keptSections.length} edited section(s) kept (${KINDS_MIGR})`); }
  return res;
}
async function enabled() { const f = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; return f.packs !== false; }
async function setEnabled(on, actorId) {
  await db.q("INSERT INTO kv(k,v) VALUES('settings.flags', $1) ON CONFLICT (k) DO UPDATE SET v = kv.v || $1, updated_at=now()", [JSON.stringify({ packs: !!on })]);
  try { require('./landing').clear(); } catch (e) { /* refreshes within 30 seconds */ }
  await core.audit(actorId, on ? 'packs.on' : 'packs.off', 'packs', {});
}
async function need() { if (!(await enabled())) bad('Packs are switched off right now.', 403); }

// ---------- ledger ----------
// Every credit movement goes through here so the balance and the ledger never drift apart.
async function credit(c, userId, delta, label, kind, ref, actorId) {
  delta = Math.round(delta); if (!delta) return;
  if (delta < 0) { const u = await c.one('SELECT points FROM users WHERE id=$1 FOR UPDATE', [userId]); const has = u ? u.points : 0;
    if (!u || has + delta < 0) { if (actorId) bad(has > 0 ? `This trader has ${fmt(has)} credits, so you can take back up to ${fmt(has)}.` : 'This trader has no credits to take back.'); bad(`You need ${fmt(-delta)} credits for this. You have ${fmt(has)}.`, 402); } }
  await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref,actor_id) VALUES($1,$2,$3,$4,$5,$6)', [userId, clean(label, 160), delta, kind || '', ref || '', actorId || null]);
  await c.q('UPDATE users SET points=points+$1 WHERE id=$2', [delta, userId]);
}
// Take back up to `delta` credits without going below zero (refunds of packs already spent)
async function clawback(c, userId, amount, label, ref) {
  const u = await c.one('SELECT points FROM users WHERE id=$1 FOR UPDATE', [userId]); const take = Math.min(Math.max(0, u ? u.points : 0), Math.round(amount));
  if (take > 0) await credit(c, userId, -take, label, 'refund', ref); return take;
}

// ---------- drawing ----------
// Secure random float in [0, 100)
const roll = () => crypto.randomInt(0, 1e9) / 1e7;
// ctx (launch): src, the pool the pack draws from ('earned' or 'shop': only cards listing it); blocked, card ids that met a monthly
// or per-person cap (packs_launch.capState). Without ctx every active card is in the pool, as before.
function drawOne(cfg, odds, ctx) {
  let x = roll(); let k = 0; for (; k < 6; k++) { x -= odds[k]; if (x < 0) break; } k = Math.min(k, 5);
  // a rarity with odds must have a card; walk down, then up, to the nearest rarity that has one
  const ok = (c) => !ctx || ((!ctx.src || (c.src || LA().SOURCES).includes(ctx.src)) && !(ctx.blocked && ctx.blocked.has(c.id)));
  const pool = (r) => cfg.cards.filter((c) => c.active && c.r === RN[r] && ok(c));
  // ctx.exact (trade-up): only the rarity asked for
  if (ctx && ctx.exact && !pool(k).length) bad(`No ${RN[k]} card can be given right now. Your cards are unchanged; try again later.`, 409);
  let r = k; while (r >= 0 && !pool(r).length) r--; if (r < 0) { r = k; while (r < 6 && !pool(r).length) r++; }
  const L = pool(r); if (!L.length) bad('No cards are active. Add cards in the back office.', 500);
  return L[crypto.randomInt(0, L.length)];
}
async function openPack(c, userId, packRow, cfg) {
  const cards = []; const src = LA().packSrc(packRow.source); const st = await LA().capState(c, userId, cfg);
  for (let i = 0; i < PER_PACK; i++) {
    const cd = drawOne(cfg, packRow.odds && packRow.odds.length === 6 ? packRow.odds : (cfg.packs.find((p) => p.id === packRow.pack) || {}).odds, { src, blocked: LA().blocked(st) }); LA().took(st, cd.id);
    // drawn now and never again, but not revealed: the card joins the collection when the trader flips it over
    const row = await c.one('INSERT INTO user_cards(user_id,card,rarity,data,pack_id,revealed_at,src) VALUES($1,$2,$3,$4,$5,NULL,$6) RETURNING id', [userId, cd.id, cd.r, JSON.stringify(cd), packRow.id, src]);
    cards.push({ uid: row.id, revealed: false });
  }
  await c.q("UPDATE user_packs SET status='opened', opened_at=now() WHERE id=$1", [packRow.id]);
  return cards;
}
const pub = (cd) => Object.assign({ uid: cd.uid, id: cd.id, r: cd.r, kind: cd.kind, big: cd.big, name: cd.name, desc: cd.desc, uses: cd.uses, on: cd.on, t: (cd.fx || {}).t }, (cd.fx || {}).t === 'status' ? { slot: cd.fx.slot, anim: !!cd.fx.anim, style: cd.fx.style || '' } : {}, cd.set ? { set: cd.set } : {},
  // the numbers the use sheet words its effect with: a Comeback Pass's % and days, a Priority Payout's hours
  (cd.fx || {}).t === 'comeback' ? { pct: num(cd.fx.pct, 50), days: num(cd.fx.days, 7) } : (cd.fx || {}).t === 'priority' ? { hours: num(cd.fx.hours, 24) } : {}, numOf(cd.id));
// A card row as its owner may see it: what the card is only once it is revealed, before that just its id
const seen = (x) => (x.revealed_at ? Object.assign(pub(Object.assign({ uid: x.id }, x.data || {}, { id: x.card, r: x.rarity })), { revealed: true }) : { uid: x.id, revealed: false });
const hidden = (x) => x.status === 'ready' && !x.revealed_at;

// Buying credits and packs with credits is switched off (rules.shop, Back Office › Packs › Launch Rules)
const SHOP_OFF = 'Packs can\'t be bought with credits right now. Packs come free with checkout orders, and your credits still work in the rewards store.';
// Buy a pack with credits and open it
async function buy(user, packId) {
  await require('./payments').maintGuard(user, 'pack');
  await need(); const cfg = await config(); const p = cfg.packs.find((x) => x.id === packId && x.on);
  if (!cfg.rules.shop) bad(SHOP_OFF, 403);
  if (!p) bad('That pack is not on sale.');
  return db.tx(async (c) => {
    // the trader's row is locked before the daily count, so two buys at once cannot both pass the limit
    await c.one('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user.id]);
    if (p.limit) { const n = (await c.one("SELECT count(*)::int n FROM user_packs WHERE user_id=$1 AND pack=$2 AND source='bought' AND created_at >= date_trunc('day', now())", [user.id, p.id])).n; if (n >= p.limit) bad(`You can open up to ${p.limit} ${p.name}${p.limit === 1 ? '' : 's'} a day. Come back tomorrow.`); }
    await credit(c, user.id, -p.price, 'Opened ' + p.name, 'spent', p.id);
    const row = await c.one("INSERT INTO user_packs(user_id,pack,name,odds,source,price) VALUES($1,$2,$3,$4,'bought',$5) RETURNING *", [user.id, p.id, p.name, JSON.stringify(p.odds), p.price]);
    const cards = await openPack(c, user.id, row, cfg);
    const bal = (await c.one('SELECT points FROM users WHERE id=$1', [user.id])).points;
    return { pack: row.id, cards, left: cards.length, balance: bal };
  });
}
// Open a pack the trader already owns (from checkout or a grant)
async function openOwned(user, id) {
  await need(); const cfg = await config();
  return db.tx(async (c) => {
    if (id != null && rowId(id) == null) bad('Pack not found', 404);
    const row = id != null ? await c.one("SELECT * FROM user_packs WHERE id=$1 AND user_id=$2 FOR UPDATE", [rowId(id), user.id]) : await c.one("SELECT * FROM user_packs WHERE user_id=$1 AND status='unopened' ORDER BY id LIMIT 1 FOR UPDATE", [user.id]);
    if (!row) bad('Pack not found', 404); if (row.status === 'revoked') bad('This pack was removed' + (row.note ? ': ' + row.note.charAt(0).toLowerCase() + row.note.slice(1).replace(/\.$/, '') : '') + '.');
    if (row.status !== 'unopened') {
      // opened before but not every card was flipped: carry on with the same cards, never a new draw
      const mine = (await c.all('SELECT * FROM user_cards WHERE pack_id=$1 AND user_id=$2 ORDER BY id', [row.id, user.id])).filter((x) => x.status !== 'revoked');
      if (!mine.some(hidden)) bad('This pack has already been opened.');
      return { pack: row.id, cards: mine.map(seen), left: mine.filter(hidden).length, resumed: true };
    }
    const cards = await openPack(c, user.id, row, cfg);
    await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [user.id, 'Opened ' + row.name, 'spent', row.pack]);
    return { pack: row.id, cards, left: cards.length };
  });
}
// Flip cards over: one card, or every card still face down in a pack. This is the moment a card becomes the trader's.
// Asking again for a card already revealed returns the same card and changes nothing.
async function reveal(user, by) {
  await need(); await config(); const cardId = by.card != null ? rowId(by.card) : null; const packId = by.pack != null ? rowId(by.pack) : null;
  if (by.card != null && cardId == null) bad('Card not found', 404); if (by.card == null && packId == null) bad('Pack not found', 404);
  return db.tx(async (c) => {
    let pid = packId;
    if (cardId != null) { const x = await c.one('SELECT * FROM user_cards WHERE id=$1 AND user_id=$2', [cardId, user.id]); if (!x) bad('Card not found', 404); if (x.status === 'revoked') bad('This card was removed.');
      if (x.pack_id == null) return { card: seen(x), cards: [seen(x)], left: 0 }; pid = x.pack_id; }
    // the pack row is the lock: two flips at once wait for each other
    const p = await c.one('SELECT * FROM user_packs WHERE id=$1 AND user_id=$2 FOR UPDATE', [pid, user.id]); if (!p) bad('Pack not found', 404);
    const rows = await c.all('SELECT * FROM user_cards WHERE pack_id=$1 AND user_id=$2 ORDER BY id FOR UPDATE', [p.id, user.id]);
    const one = cardId != null ? rows.find((x) => x.id === cardId) : null; if (cardId != null && (!one || one.status === 'revoked')) bad('This card was removed.');
    const live = rows.filter((x) => x.status !== 'revoked'); if (!live.length) bad(p.status === 'unopened' ? 'Open this pack first.' : 'This pack was removed.');
    const fresh = (one ? [one] : live).filter(hidden);
    if (fresh.length) {
      const at = (await c.one('UPDATE user_cards SET revealed_at=now() WHERE id = ANY($1) RETURNING revealed_at', [fresh.map((x) => x.id)])).revealed_at; fresh.forEach((x) => { x.revealed_at = at; });
      // one history line for the pack, listing its cards as they are revealed
      const label = `Revealed ${p.name}: ` + live.filter((x) => x.revealed_at).map((x) => (x.data || {}).name || x.card).join(' · '); const ref = 'reveal:' + p.id;
      const l = await c.one("SELECT id FROM points_log WHERE user_id=$1 AND kind='card' AND ref=$2 ORDER BY id LIMIT 1", [user.id, ref]);
      if (l) await c.q('UPDATE points_log SET label=$2 WHERE id=$1', [l.id, clean(label, 160)]); else await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [user.id, clean(label, 160), 'card', ref]);
      await LA().setCheck(c, user.id, await config());
    }
    return Object.assign({ pack: p.id, cards: live.map(seen), left: live.filter(hidden).length, fresh: fresh.length }, one ? { card: seen(one) } : {});
  });
}

// ---------- using a card ----------
const ACC_LABEL = (a) => `${a.kind === 'funded' ? (a.plan === 'instant' ? 'Instant' : 'Funded') : 'Evaluation'} · $${a.size / 1000}K`;
// Competition accounts (a.comp) and competition prize accounts (steps.prize) never take a card (owner, Dec 2026)
const prizeOrComp = (a) => !!(a.comp || (a.steps && a.steps.prize));
function eligible(on, a) {
  if (!a || prizeOrComp(a)) return false;
  if (on === 'eval') return a.kind === 'evaluation' && a.phase === 'active';
  if (on === 'failed') return a.kind === 'evaluation' && a.phase === 'breached' && !(a.sim && a.sim.staffClosed);
  if (on === 'funded') return a.kind === 'funded' && ['active', 'review'].includes(a.phase);
  if (on === 'any') return ['active', 'passed', 'review'].includes(a.phase);
  return false;
}
// Funded accounts that came from a PAID order: the evaluation it grew from (parent_id), or the account itself when bought funded,
// was sold on an order that is paid with money (total above 0), and neither is a competition or prize account. Staff, competition,
// prize and free-code accounts are left out: payout cards (split, balance, Fast Track) work on paid accounts only (owner, Dec 2026).
async function paidIds(q, accts) {
  const L = (accts || []).filter((a) => a && a.id); if (!L.length) return new Set();
  const src = [...new Set(L.map((a) => String(a.parent_id || a.id)))];
  const rows = await q.all("SELECT a.id, a.comp, a.steps FROM accounts a JOIN orders o ON o.id=a.order_id WHERE a.id = ANY($1) AND o.status='paid' AND o.total > 0", [src]);
  const ok = new Set(rows.filter((r) => !prizeOrComp(r)).map((r) => r.id));
  return new Set(L.filter((a) => !prizeOrComp(a) && ok.has(String(a.parent_id || a.id))).map((a) => String(a.id)));
}
const couponCode = (pfx) => 'FS-' + pfx + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
async function useCard(user, cardUid, body) {
  await need(); if (rowId(cardUid) == null) bad('Card not found', 404);
  // A balance card on a FundedSky Trade (perps) account: the balance changes through the engine, so the whole card use runs in the
  // engine's transaction (trade_accounts locked first, then accounts), with the card marked used in that same transaction
  const pre = await db.one('SELECT data FROM user_cards WHERE id=$1 AND user_id=$2', [rowId(cardUid), user.id]); const pd = (pre && pre.data) || {};
  const tgt = clean(body && body.account, 40); let ta = null;
  const ta0 = pre && !['checkout', 'new'].includes(pd.on) && (pd.fx || {}).t === 'balance' && tgt ? await PW.tradeOf(tgt) : null;
  // a Paper Trading Engine account: the boost is a balance adjustment on the engine (server/pte/adjust.js), sent after the commit
  if (ta0 && ta0.engine === 'pte') return useCardPte(user, cardUid, tgt);
  const viaEngine = !!ta0;
  const run = viaEngine ? (fn) => PW.eng().withFs(tgt, (t, x) => { ta = x; return fn(t); }) : (fn) => db.tx(fn);
  return run(async (c) => {
    const uc = await c.one('SELECT * FROM user_cards WHERE id=$1 AND user_id=$2 FOR UPDATE', [rowId(cardUid), user.id]);
    if (!uc) bad('Card not found', 404); if (uc.status === 'revoked') bad('This card was removed from your collection.'); if (uc.status !== 'ready') bad('This card has already been used.');
    if (!uc.revealed_at) bad('Flip this card over first. Its pack is waiting on the Packs page.');
    const cd = uc.data || {}; const fx = cd.fx || {}; const cat = await core.catalog();
    let usedOn = ''; let done = ''; let extra = {}; let coupon = null; let extraAudit = {}; let said = '';
    if (fx.t === 'status') bad(`${cd.name || 'This card'} is a status item: it stays in your collection. Equip it from your collection instead.`);
    if (fx.t === 'comeback') {
      // a code for 50% off the same evaluation, from a failed paid one (packs_launch.useComeback has every rule)
      const r = await LA().useComeback(c, user, uc, cd, body && body.account); usedOn = r.usedOn; coupon = r.coupon; done = r.done; extra = r.extra; extraAudit = r.audit;
    } else if (cd.on === 'checkout') {
      // a reset discount is only worth anything on an old futures evaluation that can still be reset
      if (fx.t === 'resetCoupon') { const ev = await c.all("SELECT * FROM accounts WHERE user_id=$1 AND kind='evaluation' AND phase NOT IN ('closed')", [user.id]); let any = false; for (const a of ev) if (!(await PW.isPerps(a, cat, c))) { any = true; break; } if (!any) bad(retiredMsg(cd, fx)); }
      // a card for one plan is saved only while that plan is on sale, so it is never turned into a code that cannot be used
      if (CHECKOUT_FX.includes(fx.t) && fx.plan && !planOnSale(cat, fx.plan)) bad(`${(core.planDef(cat, fx.plan) || {}).name || 'That plan'} evaluations are not on sale right now, so this card stays in your collection.`);
      if (fx.t === 'freeAddon' && !ADDON_OF[fx.addon]) bad('This card cannot be used yet.');
      const code = couponCode('CARD');
      const kind = fx.t === 'resetCoupon' ? 'reset_discount' : fx.t === 'freeAddon' ? 'free_addon' : 'discount';
      // what the code covers travels with it (core.priceCart cardTake): the plan, the add-on lines, the add-on made free and the dollar cap
      const meta = Object.assign({ card: cd.id }, fx.plan ? { plan: fx.plan } : {}, fx.t === 'coupon' ? Object.assign({ maxOff: capOf(fx) }, fx.lines === 'addon' ? { lines: 'addon' } : {}) : {},
        fx.t === 'freeAddon' ? Object.assign({ addon: fx.addon }, num(fx.maxOff) >= 1 ? { maxOff: Math.round(num(fx.maxOff)) } : {}) : {});
      // a free add-on card drawn before the caps (no fx.maxOff in its saved copy) keeps its terms: no cap, as it was drawn
      await c.q("INSERT INTO coupons(code,user_id,pct,label,kind,source,expires_at,meta) VALUES($1,$2,$3,$4,$5,'card', now() + interval '365 days',$6)", [code, user.id, kind === 'free_addon' ? 0 : num(fx.pct, 5), 'Card: ' + cd.name, kind, JSON.stringify(meta)]);
      coupon = code; usedOn = kind === 'reset_discount' ? 'your next reset' : 'your next checkout'; extra = { code };
      done = kind === 'reset_discount' ? `${cd.name} comes off your next reset automatically.` : kind === 'free_addon' ? `${cd.name} comes off your next checkout automatically when ${ADDON_WORDS[fx.addon]} ${fx.addon === 'both' ? 'are' : 'is'} on an evaluation in your cart.` : `${cd.name} comes off your next checkout automatically.`;
    } else if (cd.on === 'new') {
      const p = core.planDef(cat, fx.plan); const s = p && core.sizeDef(cat, fx.plan, fx.size);
      if (!p || !s || p.active === false) bad('That account is not on sale right now. Contact support and we will set it up for you.');
      // a free account counts toward the same account limits as a bought one; the card stays unused when a limit is reached
      try { await require('./payments').checkLimits(user, [{ plan: fx.plan, size: Number(fx.size), qty: 1 }]); } catch (e) { if (e.status && e.status < 500) bad(`${String(e.message).replace(/\.$/, '')}. Your card stays in your collection until there is room.`, e.status); throw e; }
      const id = await core.createAccount(c, { userId: user.id, plan: fx.plan, size: Number(fx.size), platform: (body && body.platform && p.platforms.includes(body.platform)) ? body.platform : (p.defPlatform && p.platforms.includes(p.defPlatform) ? p.defPlatform : p.platforms[0]), addons: [],
        // a free account never owes an activation fee when it passes; resets keep today's price
        fees: Object.assign({}, core.feesNow(cat, fx.plan, Number(fx.size)), { activation: 0 }) });
      await c.q("UPDATE accounts SET perks = perks || $2 WHERE id=$1", [id, JSON.stringify({ fromCard: cd.name })]);
      await core.notify(c, user.id, `Your account ${id} is ready`, `Opened free with your ${cd.name} card.`, 'account?acct=' + id);
      usedOn = id; done = `${id} is open on your dashboard.`; extra = { account: id };
    } else {
      const id = clean(body && body.account, 40); const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [id, user.id]);
      if (!a) bad('Pick one of your accounts.');
      if (prizeOrComp(a)) bad(`${a.id} is a competition ${a.comp ? '' : 'prize '}account, so cards can't be used on it. Keep the card for an account from a paid evaluation.`);
      if (!eligible(cd.on, a)) bad('This card does not work on that account.');
      // payout cards: funded accounts from a paid order only (not staff, competition, prize or free-code accounts); the card is kept
      if (PAYOUT_FX.includes(fx.t) && !(await paidIds(c, [a])).has(String(a.id))) bad(`${cd.name || 'This card'} works on funded accounts from a paid evaluation, and ${a.id} was not paid for. Keep the card for another funded account.`);
      // retired futures cards: refused on a FundedSky Trade account, and the card stays unused (a reset keeps the words every reset refusal uses)
      const perps = await PW.isPerps(a, cat, c);
      if (perps && retiredFx(fx)) { if (fx.t === 'reset') await PW.refuseReset(a, cat, c); bad(retiredMsg(cd, fx)); }
      const perks = Object.assign({}, a.perks || {}); const used = perks.cards || [];
      // a card that would change nothing is refused, so it is not burned
      const RU = require('./rules'); const now = RU.rulesFor(cat, a); const plain = RU.rulesFor(cat, Object.assign({}, a, { perks: {} }));
      // a rule FundedSky set for this one account (accounts.ovr, listed in now.ovr) replaces any card perk for it, so the card is refused
      const OVR_OF = { minDays: 'minDays', evalCons: 'consistency', payCons: 'consistency' };
      if (OVR_OF[fx.t] && now.ovr && now.ovr[OVR_OF[fx.t]] != null) bad('This account has custom rules set by FundedSky, so this card wouldn\'t change anything.');
      if (fx.t === 'minDays') { if (!(now.minDays > 0)) bad('This evaluation has no minimum trading days left to cut. Keep the card for another one.'); perks.minDaysOff = (perks.minDaysOff || 0) + num(fx.n, 1); }
      else if (fx.t === 'evalCons') { if (perks.evalCons) bad('Consistency is already off on this account.'); perks.evalCons = true; }
      else if (fx.t === 'news') { if (!plain.news) bad('This account has no news rule, so the card would change nothing.'); perks.newsUntil = new Date(Math.max(Date.now(), perks.newsUntil ? Date.parse(perks.newsUntil) : 0) + num(fx.days, 1) * 864e5).toISOString(); }
      else if (fx.t === 'idle') { if (!plain.inactivity) bad('This account has no inactivity rule, so the card would change nothing.'); perks.idleDays = (perks.idleDays || 0) + num(fx.days, 30); }
      else if (fx.t === 'payCons') { if (perks.payCons) bad('Your next payout already skips consistency.'); perks.payCons = true; }
      // one split card at a time on an account, so its dollar limit (perks.splitCap) is clear; another can go on once it is used up
      else if (fx.t === 'split' && LA().splitTaken(perks)) bad(`${a.id} already has a split card on it. Keep this one for another funded account${perks.splitCap ? ', or for this one once the first has added its ' + '$' + fmt(perks.splitCap.cap) : ''}.`);
      // a permanent +split card is pointless only if the split stays 100% after a first-payouts run too (Prime's first payout, Keep 100%)
      else if (fx.t === 'split' && perps) {
        // FundedSky Trade: never above SPLIT_MAX (rules.perpsFinish caps it too); a card that would not raise the split is refused
        if ((now.split || 0) >= SPLIT_MAX) bad(`${a.id} already pays ${SPLIT_MAX}%, the highest split on FundedSky Trade accounts. Keep the card for another account.`);
        if (fx.to) { const to = Math.min(SPLIT_MAX, num(fx.to, SPLIT_MAX)); if ((now.split || 0) >= to) bad(`${a.id} already pays ${now.split}%.`); perks.splitTo = to; } else perks.splitAdd = (perks.splitAdd || 0) + num(fx.add, 5); }
      else if (fx.t === 'split') { if (fx.to) { if (perks.splitTo >= fx.to) bad('This account already has that split.'); perks.splitTo = num(fx.to, 100); } else { if ((now.split || 0) >= 100 && (RU.rulesFor(cat, Object.assign({}, a, { payout_count: Math.max(Number(a.payout_count) || 0, Number(now.splitFirstCount) || 0), perks: Object.assign({}, a.perks || {}, { splitOnce: undefined }) })).split || 0) >= 100) bad('This account already keeps 100% of profits.'); perks.splitAdd = (perks.splitAdd || 0) + num(fx.add, 5); } }
      else if (fx.t === 'balance') {
        // perps: once per card (key), and the day's starting equity moves with it, so the boost is not a day's trading gain
        if (ta && ta.fs_account === a.id && ta.user_id === user.id) await PW.eng().adjust(c, ta, { amount: num(fx.amt), key: 'card:' + uc.id, reason: 'Card: ' + cd.name, actor: user.id, shiftDay: true });
        else if (await PW.isPerps(a, cat, c)) bad('This account changed while the card was being used. Try again.', 409);
        else await c.q('UPDATE accounts SET balance=balance+$2 WHERE id=$1', [a.id, num(fx.amt)]); }
      else if (fx.t === 'reset') { await PW.refuseReset(a, cat, c); await core.resetAccount(c, a.id, user.id, 0); }
      else if (fx.t === 'fastTrack') {
        // the first payout only, on a FundedSky Trade funded account; refused (card kept) when it could not change that payout
        if (!perps) bad('Fast Track works on FundedSky Trade funded accounts only. Keep the card for one of those.');
        if (perks.fastTrack) bad(`Fast Track is already on ${a.id}.`);
        if (Number(a.payout_count) > 0 || (await c.one("SELECT 1 FROM payouts WHERE account_id=$1 AND status IN ('approved','paid') LIMIT 1", [a.id]))) bad(`${a.id} already had its first payout, so Fast Track would change nothing. Keep the card for another funded account.`);
        if (await c.one('SELECT 1 FROM payouts WHERE account_id=$1 AND status = ANY($2) LIMIT 1', [a.id, core.OPEN_PAY])) bad(`A payout is in progress on ${a.id}. Fast Track can't change it, so the card stays in your collection.`);
        if (now.ovr && now.ovr.consistency != null) bad('This account has custom rules set by FundedSky, so this card wouldn\'t change anything.');
        const ft = { days: Math.max(1, Math.min(3, Math.round(num(fx.days, 2)))), bestDay: Math.max(41, Math.min(99, num(fx.bestDay, 50))), card: cd.name, at: new Date().toISOString() };
        const after = RU.rulesFor(cat, Object.assign({}, a, { perks: Object.assign({}, perks, { fastTrack: ft }) }));
        if (after.firstDays === now.firstDays && after.bestDayPct === now.bestDayPct) bad(`${a.id}'s first payout rules are already this easy, so Fast Track would change nothing. Keep the card for another funded account.`);
        perks.fastTrack = ft; extraAudit = { firstDays: [now.firstDays, after.firstDays], bestDayPct: [now.bestDayPct, after.bestDayPct] };
      }
      else if (fx.t === 'priority') { const r = await LA().usePriority(c, a, cd, perks); said = r.msg; extraAudit = r.audit; }
      else bad('This card cannot be used yet.');
      // the dollar limit the card was drawn with (card.valueCap) goes onto the account with it
      LA().capPerk(perks, cd); if (perks.splitCap && fx.t === 'split') extraAudit = Object.assign({}, extraAudit, { valueCap: perks.splitCap.cap }); if (fx.t === 'fastTrack' && perks.fastTrack && perks.fastTrack.cap) extraAudit = Object.assign({}, extraAudit, { valueCap: perks.fastTrack.cap });
      used.push({ card: cd.id, name: cd.name, at: new Date().toISOString() }); perks.cards = used;
      await c.q('UPDATE accounts SET perks=$2 WHERE id=$1', [a.id, JSON.stringify(perks)]);
      usedOn = a.id; const usd = (v) => '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
      done = fx.t === 'reset' ? `${a.id} is reset to ${usd(a.start_bal)}. Fresh balance, same rules.` : fx.t === 'balance' ? `${usd(num(fx.amt))} added to ${a.id}.` : fx.t === 'split' && perps ? `${cd.name} is on ${a.id}: it now pays you ${RU.rulesFor(cat, Object.assign({}, a, { perks })).split}%.` : fx.t === 'fastTrack' ? `Fast Track is on ${a.id}: its first payout needs ${RU.rulesFor(cat, Object.assign({}, a, { perks })).firstDays} profitable days and the best day may be up to ${RU.rulesFor(cat, Object.assign({}, a, { perks })).bestDayPct}% of the profit.` : `${cd.name} is on ${a.id}.`; // say what the card did
      if (said) done = said;
      if (fx.t === 'split' && perks.splitCap) done += ` It stops once it has added $${fmt(perks.splitCap.cap)} to your payouts, then the normal split applies.`;
      if (fx.t === 'fastTrack' && perks.fastTrack && perks.fastTrack.cap) done += ` A first payout that only these eased rules allow can be up to $${fmt(perks.fastTrack.cap)}.`;
    }
    await c.q("UPDATE user_cards SET status='used', used_on=$2, used_at=now(), coupon=$3 WHERE id=$1", [uc.id, usedOn, coupon]);
    await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [user.id, `Used ${cd.name}`, 'card', usedOn]);
    await core.audit(user.id, 'card.use', String(uc.id), Object.assign({ card: cd.id, name: cd.name, on: usedOn }, coupon ? { code: coupon } : {}, extraAudit));
    return Object.assign({ ok: true, usedOn, msg: done }, extra);
  });
}

// The Balance Card on a Paper Trading Engine account (plan lane 17). One transaction (trade_accounts, then accounts, then the card,
// the same lock order as engine.withFs) checks the card and the account, marks the card used, puts it on the account's perks and
// records the adjustment intent (id fs-card-<user_cards.id>, mode kv pte.cardMode); after the commit it is sent once
// (pte/adjust.send). Applied: done. Unconfirmed (timeout, 202): the card stays used and the adjustment is looked up, never resent; the
// balance follows when the engine's BALANCE_ADJUSTED arrives. Refused: the card goes back to the collection (pteCardBack).
async function useCardPte(user, cardUid, tgt) {
  const ADJ = require('./pte/adjust'); const ids = require('./pte/ids');
  const usd = (v) => '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const it = await db.tx(async (c) => {
    const ta = await c.one('SELECT * FROM trade_accounts WHERE fs_account=$1 FOR UPDATE', [tgt]);
    const a = await c.one('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [tgt, user.id]);
    const uc = await c.one('SELECT * FROM user_cards WHERE id=$1 AND user_id=$2 FOR UPDATE', [rowId(cardUid), user.id]);
    if (!uc) bad('Card not found', 404); if (uc.status === 'revoked') bad('This card was removed from your collection.'); if (uc.status !== 'ready') bad('This card has already been used.');
    if (!uc.revealed_at) bad('Flip this card over first. Its pack is waiting on the Packs page.');
    const cd = uc.data || {}; const fx = cd.fx || {};
    if (fx.t !== 'balance' || ['checkout', 'new'].includes(cd.on)) bad('This card cannot be used yet.');
    if (!a) bad('Pick one of your accounts.');
    if (prizeOrComp(a)) bad(`${a.id} is a competition ${a.comp ? '' : 'prize '}account, so cards can't be used on it. Keep the card for an account from a paid evaluation.`);
    if (!eligible(cd.on, a)) bad('This card does not work on that account.');
    if (!ta || ta.engine !== 'pte' || ta.user_id !== user.id || ta.fs_account !== a.id) bad('This account changed while the card was being used. Try again.', 409);
    const amt = num(fx.amt); if (!(amt > 0)) bad('This card cannot be used yet.');
    const why = ADJ.refusal(ta); if (why) bad(`${why} Your card stays in your collection.`, 409);
    const mode = await ADJ.cardMode(c);
    const r = await ADJ.intent(c, ta, { adjustmentId: ids.card(uc.id), kind: 'card', amount: amt, mode, reason: 'Card: ' + (cd.name || 'Balance Card'), actor: user.id, ref: { card: uc.id, user: user.id, name: cd.name || 'Balance Card' } });
    const perks = Object.assign({}, a.perks || {}); const used = perks.cards || [];
    LA().capPerk(perks, cd);
    used.push({ card: cd.id, name: cd.name, at: new Date().toISOString(), uc: uc.id }); perks.cards = used;
    await c.q('UPDATE accounts SET perks=$2 WHERE id=$1', [a.id, JSON.stringify(perks)]);
    await c.q("UPDATE user_cards SET status='used', used_on=$2, used_at=now(), coupon=NULL WHERE id=$1", [uc.id, a.id]);
    await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [user.id, `Used ${cd.name}`, 'card', a.id]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [user.id, 'card.use', String(uc.id), JSON.stringify({ card: cd.id, name: cd.name, on: a.id, engine: 'pte', adjustmentId: r.id, mode, amount: amt })]);
    return { id: r.id, acct: a.id, amt, name: cd.name || 'This card' };
  });
  const out = await ADJ.send(it.id, { sync: true });
  if (out.state === 'applied') return { ok: true, usedOn: it.acct, msg: `${usd(it.amt)} added to ${it.acct}.` };
  if (out.state === 'pending') return { ok: true, usedOn: it.acct, pending: true, msg: `${usd(it.amt)} is being added to ${it.acct}. The balance updates as soon as the trading engine confirms it.` };
  if (out.state === 'refused') bad(`${it.name} was not added: ${String(out.message || 'the trading engine refused it.').replace(/\.?$/, '.')} Your card stays in your collection.`, 409);
  bad(`We could not confirm ${it.name} on ${it.acct}. Our team has been alerted and will sort it out; the card is on hold until then.`, 409);
}
// A Balance Card adjustment the engine refused (pte/adjust 'refused' outcome): the card is ready again and comes off the account's
// perks, once (only while it is still used on that account). quiet: the trader was told in the answer to their request.
async function pteCardBack(m, o = {}) {
  const ref = m.ref || {}; if (!ref.card) return { none: true };
  const r = await db.tx(async (c) => {
    const a = await c.one('SELECT id, perks FROM accounts WHERE id=$1 FOR UPDATE', [m.account]);
    const uc = await c.one("SELECT id, user_id, data FROM user_cards WHERE id=$1 AND status='used' AND used_on=$2 FOR UPDATE", [ref.card, m.account]);
    if (!uc) return null;
    await c.q("UPDATE user_cards SET status='ready', used_on=NULL, used_at=NULL WHERE id=$1", [uc.id]);
    if (a) { const perks = Object.assign({}, a.perks || {}); const L = perks.cards || []; const i = L.map((x) => x && x.uc).lastIndexOf(uc.id);
      if (i >= 0) { L.splice(i, 1); perks.cards = L; await c.q('UPDATE accounts SET perks=$2 WHERE id=$1', [a.id, JSON.stringify(perks)]); } }
    const nm = (uc.data || {}).name || ref.name || 'Your card';
    await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [uc.user_id, `${nm} returned to your collection`, 'card', m.account]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['card.use.undone', String(uc.id), JSON.stringify({ on: m.account, engine: 'pte', why: o.why || null })]);
    if (!o.quiet) await core.notify(c, uc.user_id, `${nm} is back in your collection`, `It could not be added to ${m.account}${o.why ? ': ' + String(o.why).replace(/\.$/, '') : ''}. You can use it again.`, 'packs');
    return { back: uc.id };
  });
  return r || { none: true };
}

// ---------- checkout free packs ----------
// A plan with no switch of its own (a 2-Step plan: classic2) follows its family's switch (classic)
const ladderOn = (cfg, plan) => { const P = cfg.ladder.plans || {}; const v = P[plan] != null ? P[plan] : P[require('./catalog').familyOf(plan)]; return v !== false; };
// total: what the order comes to (paid, after discounts). A step with a smallest order (t.min) counts only when the total is known
// and reaches it; otherwise the order gets the highest step below it. Without a total (a caller that does not pass one) a step
// with a minimum is never promised, so the line shown can only be less than what the paid order gets, never more.
function ladderFor(cfg, items, total) {
  if (!cfg.ladder.on) return null;
  const n = (items || []).filter((i) => ladderOn(cfg, i.plan)).reduce((s, i) => s + (Number(i.qty) || 1), 0);
  const paid = Number(total); const minOk = (t) => !t.min || (total != null && Number.isFinite(paid) && paid + 1e-9 >= t.min);
  return cfg.ladder.tiers.filter((t) => n >= t.n && minOk(t)).pop() || null;
}
// "The Full Pack Stack": a step that gives one of every pack on sale
const fullStack = (cfg, t) => { const on = cfg.packs.filter((p) => p.on).map((p) => p.id); return on.length >= 3 && t.packs.length === on.length && on.every((k) => t.packs.includes(k)); };
// The summary line for the free packs an order earns, in the same words as checkout step 1 (null when nothing is earned). Shown only: never stored on the order.
async function ladderLine(items, total) {
  if (!(await enabled())) return null; const cfg = await config(); const t = ladderFor(cfg, items, total); if (!t || !(t.packs.length || t.credits)) return null;
  const full = fullStack(cfg, t);
  const what = full ? 'The Full Pack Stack' : [summarize(cfg, t.packs)].concat(t.credits ? [t.credits.toLocaleString('en-US') + ' Credits'] : []).filter(Boolean).join(' + ');
  return { label: what, amount: 0, kind: 'packs', free: true };
}
// Called inside fulfilOrder's transaction for paid account orders
async function grantForOrder(c, o) {
  if (!(await enabled())) return null; const cfg = await config(); const t = ladderFor(cfg, o.items, Number(o.total));
  if (!t || (o.meta && o.meta.packsGranted)) return null;
  const ids = [];
  for (const k of t.packs) { const p = cfg.packs.find((x) => x.id === k); if (!p) continue; const r = await c.one("INSERT INTO user_packs(user_id,pack,name,odds,source,order_id) VALUES($1,$2,$3,$4,'checkout',$5) RETURNING id", [o.user_id, p.id, p.name, JSON.stringify(p.odds), o.id]); ids.push(r.id); }
  if (t.credits) await credit(c, o.user_id, t.credits, `Checkout reward: ${o.code}`, 'reward', o.code);
  const names = summarize(cfg, t.packs);
  await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [o.user_id, `Checkout reward ${o.code}: ${names}`, 'reward', o.code]);
  await core.notify(c, o.user_id, 'Free packs are waiting', `${names} from order ${o.code}. Open them on the Packs page.`, 'packs');
  await c.q("UPDATE orders SET meta = meta || $2 WHERE id=$1", [o.id, JSON.stringify({ packsGranted: { packs: ids, credits: t.credits || 0, label: names } })]);
  return { packs: ids, label: names };
}
function summarize(cfg, list) { const m = {}; list.forEach((k) => { m[k] = (m[k] || 0) + 1; }); return Object.entries(m).map(([k, n]) => { const p = cfg.packs.find((x) => x.id === k) || { short: k }; return (n > 1 ? n + ' ' : '') + p.short + (n > 1 ? ' Packs' : ' Pack'); }).join(' + '); }

// ---------- buying credits ----------
// Credits a custom amount buys: the bonus of the biggest bundle it reaches
function customCredits(cfg, usd) { const tb = cfg.bundles.filter((x) => x.on && x.usd <= usd).sort((a, b) => b.usd - a.usd)[0]; const bonus = tb ? tb.bonus : 0; return { bonus, cr: Math.round(usd * cfg.rules.perDollar * (1 + bonus / 100)) }; }
// Credits the trader can still buy today under the daily limit (null when there is no limit)
async function capLeft(cfg, userId) {
  if (!cfg.rules.dailyCap) return null;
  const today = (await db.one("SELECT COALESCE(sum(delta),0)::int n FROM points_log WHERE user_id=$1 AND kind='bought' AND created_at >= date_trunc('day', now())", [userId])).n;
  return Math.max(0, cfg.rules.dailyCap - today);
}
// The largest custom amount (whole dollars) that fits what is left of the daily limit: this is the maximum the page shows
function customMax(cfg, left) {
  const R = cfg.rules; let hi = Math.floor(Number(R.custom.max) || 0); const lo = Math.ceil(Number(R.custom.min) || 1);
  if (left == null) return hi; if (customCredits(cfg, lo).cr > left) return 0;
  let a = lo; while (a < hi) { const m = Math.ceil((a + hi) / 2); if (customCredits(cfg, m).cr <= left) a = m; else hi = m - 1; }
  while (a > lo && customCredits(cfg, a).cr > left) a--; // a bonus step can push an amount over the limit
  return a;
}
async function createCreditsOrder(user, body) {
  await require('./payments').maintGuard(user, 'credits order');
  await need(); const cfg = await config(); const R = cfg.rules;
  if (!R.shop) bad('Credits can\'t be bought right now. Credits you already have still work in the rewards store.', 403);
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('Pick a bundle or enter an amount.');
  const hasB = body.bundle !== undefined && body.bundle !== null, hasC = body.custom !== undefined && body.custom !== null;
  if (hasB && hasC) bad('Pick a bundle or enter an amount, not both.'); if (!hasB && !hasC) bad('Pick a bundle or enter an amount.');
  const left = await capLeft(cfg, user.id); const cmax = customMax(cfg, left);
  const capMsg = () => (left <= 0 ? `You can buy up to ${fmt(R.dailyCap)} credits a day, and you have reached that today. Come back tomorrow.` : `You can buy up to ${fmt(R.dailyCap)} credits a day. You can still buy ${fmt(left)} today${R.custom.on && cmax >= R.custom.min ? `, so the largest custom amount right now is $${fmt(cmax)}` : ''}.`);
  let usd, cr, bonus = 0, label;
  if (hasC) {
    if (!R.custom.on) bad('Pick one of the bundles.');
    if (typeof body.custom !== 'number' || !Number.isFinite(body.custom)) bad('Enter the amount as a number, like 75.');
    usd = body.custom; if (Math.round(usd * 100) !== usd * 100 && Math.abs(Math.round(usd * 100) - usd * 100) > 1e-6) bad('Enter the amount in dollars and cents, like 75 or 75.50.'); usd = round2(usd);
    if (usd < R.custom.min) bad(`The smallest custom amount is $${fmt(R.custom.min)}.`);
    if (usd > R.custom.max) bad(`The largest custom amount is $${fmt(R.custom.max)}.`);
    ({ bonus, cr } = customCredits(cfg, usd)); label = `${fmt(cr)} Credits${bonus ? ` (includes ${bonus}% bonus)` : ''}`;
  } else {
    if (typeof body.bundle !== 'number' || !Number.isInteger(body.bundle)) bad('Pick a bundle.');
    const b = cfg.bundles.filter((x) => x.on)[body.bundle]; if (!b || body.bundle < 0) bad('Pick a bundle.');
    usd = b.usd; cr = b.cr; bonus = b.bonus; label = `${fmt(cr)} Credits${b.bonus ? ` (includes ${b.bonus}% bonus)` : ''}`;
  }
  if (left != null && cr > left) bad(capMsg());
  const code = await core.ordCode();
  const o = await db.one(`INSERT INTO orders(code,user_id,kind,lines,items,subtotal,discount,total,meta) VALUES($1,$2,'credits',$3,'[]',$4,0,$4,$5) RETURNING *`,
    [code, user.id, JSON.stringify([{ label, amount: usd, kind: 'plan' }]), usd, JSON.stringify({ credits: cr, bonus })]);
  return { code: o.code, total: Number(o.total) };
}
// Called before a pending order is charged: with Packs switched off a credits order cannot be paid. It is cancelled and the trader is told.
async function payGuard(o) {
  if (!o || o.kind !== 'credits' || o.status !== 'pending') return;
  if ((await enabled()) && !(await config()).rules.shop) {
    await db.q("UPDATE orders SET status='canceled', meta = meta || $2 WHERE id=$1 AND status='pending'", [o.id, JSON.stringify({ canceledWhy: 'Buying credits is switched off' })]);
    bad('Credits can\'t be bought right now, so this order was cancelled and you were not charged.', 403);
  }
  if (await enabled()) return;
  await db.q("UPDATE orders SET status='canceled', meta = meta || $2 WHERE id=$1 AND status='pending'", [o.id, JSON.stringify({ canceledWhy: 'Packs are switched off' })]);
  bad('Packs are switched off right now, so credits cannot be bought. This order was cancelled and you were not charged.', 403);
}
// Called by fulfilOrder for kind 'credits'
async function fulfilCredits(c, o) {
  const cfg = await config(); let cr = Number(o.meta.credits) || 0;
  if (o.provider === 'confirmo' && cfg.rules.cryptoBonus) cr += Math.round(cr * cfg.rules.cryptoBonus / 100);
  await credit(c, o.user_id, cr, `Bought ${fmt(cr)} credits · ${o.code}`, 'bought', o.code);
  await c.q("UPDATE orders SET meta = meta || $2 WHERE id=$1", [o.id, JSON.stringify({ creditsAdded: cr })]);
  const on = await enabled(); await core.notify(c, o.user_id, `${fmt(cr)} credits added`, on ? 'Spend them on packs from the Packs page.' : 'They are in your balance.', on ? 'packs' : 'rewards');
}
// ---------- refunds ----------
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
// A card can be taken back while it is unused, or saved for checkout with its discount still unused
const takeable = (x) => x.status === 'ready' || x.status === 'revoked' || (x.status === 'used' && x.coupon && x.coupon_used === false);
async function removeCards(c, cards, why) {
  let n = 0; const keep = new Set(cards.map((x) => x.id));
  for (const x of cards) { if (x.status === 'revoked') continue;
    // a card traded in: what it became goes too while that is unused, and the other cards traded in with it come back (packs_launch)
    if (x.status === 'traded') { const r = await LA().takeBackTrade(c, x, why, keep); if (r) n += r.revoked; continue; }
    if (x.status === 'used') { if (!(x.coupon && x.coupon_used === false)) continue; await c.q("UPDATE coupons SET used=true WHERE code=$1 AND used=false", [x.coupon]); }
    await c.q("UPDATE user_cards SET status='revoked', used_on=$2 WHERE id=$1", [x.id, why]); n++; }
  return n;
}
const cardsOf = (c, packIds) => (packIds.length ? c.all('SELECT x.*, k.used AS coupon_used FROM user_cards x LEFT JOIN coupons k ON k.code=x.coupon WHERE x.pack_id = ANY($1) ORDER BY x.id', [packIds]) : []);
// What refunding a credits order would do. Only the unspent share of the credits can be refunded as money, unless
// staff take back what the spent credits bought: packs opened with them are undone while every card from them is still unused.
async function refundInfo(o, c) {
  if (!o || o.kind !== 'credits') return null; const q = c || db;
  const credits = Number((o.meta && (o.meta.creditsAdded || o.meta.credits)) || 0); const total = Number(o.total);
  const u = await q.one('SELECT points FROM users WHERE id=$1' + (c ? ' FOR UPDATE' : ''), [o.user_id]); const bal = Math.max(0, u ? u.points : 0);
  const unspent = Math.min(bal, credits); const spent = credits - unspent; const refundable = credits ? round2(total * unspent / credits) : total;
  // packs opened with credits since this order was paid, newest first, until they cover what was spent
  const rows = spent ? await q.all("SELECT * FROM user_packs WHERE user_id=$1 AND source='bought' AND status='opened' AND price > 0 AND created_at >= $2 ORDER BY id DESC", [o.user_id, o.paid_at || o.created_at]) : [];
  const packs = []; let cover = 0; for (const p of rows) { if (cover >= spent) break; packs.push(p); cover += p.price; }
  const cards = await cardsOf(q, packs.map((p) => p.id)); const usedCards = cards.filter((x) => !takeable(x));
  let block = '';
  if (spent && cover < spent) block = `${plural(spent - cover, 'credit', 'credits')} from this order went on something other than packs, so a full refund is not possible. Refund the unspent share instead.`;
  else if (usedCards.length) block = `${plural(usedCards.length, 'card', 'cards')} bought with these credits ${usedCards.length === 1 ? 'was' : 'were'} already used (${[...new Set(usedCards.map((x) => (x.data || {}).name || x.card))].join(', ')}), so a full refund is not possible. Refund the unspent share instead.`;
  return { order: o.code, total, credits, spent, unspent, refundable, balance: bal, packs: packs.map((p) => ({ id: p.id, name: p.name, price: p.price })), cards: cards.filter((x) => x.status !== 'revoked').map((x) => ({ id: x.id, name: (x.data || {}).name || x.card, status: x.status === 'ready' ? (x.revealed_at ? 'unused' : 'not revealed') : takeable(x) ? 'saved for checkout' : 'used' })), cover,
    canTakeBack: !!spent && !block, block,
    msg: spent ? `${fmt(spent)} of ${fmt(credits)} credits already spent; refundable $${refundable.toFixed(2)}` : '' };
}
// Checked before any money is sent back. Returns the amount to refund; refuses a full refund that cannot be done.
async function refundPlan(o, opt = {}) {
  const info = await refundInfo(o); if (!info) return null;
  if (opt.external || !info.spent) return Object.assign(info, { amount: info.total, takeBack: !!opt.external && !!info.spent });
  if (opt.takeBack) { if (info.block) bad(info.block); return Object.assign(info, { amount: info.total, takeBack: true }); }
  if (!(info.refundable > 0)) bad(`All ${fmt(info.credits)} credits from this order were spent, so there is nothing to refund. A full refund is possible only by taking back what was bought with them.`);
  return Object.assign(info, { amount: info.refundable, takeBack: false });
}
// Cards from a refunded or charged-back order's packs that were already used. What can be undone is undone: an account opened
// free with a card is closed (with the funded account that grew from it), and a balance boost comes back off the account while it
// stays above its floor. Everything else (a split boost, fewer minimum days, a used reset, a discount spent on another order, an
// account with an open payout) cannot be undone safely by itself, so it is listed for staff on the order (meta.refundFlags), which
// shows as a Risk alert (riskscan.js 'review').
async function reverseUsed(c, o, cards) {
  const res = { closed: [], balance: 0, flags: [], accounts: [], later: [] }; const why = `Order ${o.code} refunded: opened with a card from its packs`;
  // a card traded in whose trade-up result was used: the result is looked at like any used card from the order
  cards = cards.concat(await LA().tradedEnds(c, cards));
  // FundedSky Trade (perps) accounts change only through the engine, after this transaction commits (onRefund runs res.later)
  for (const x of cards) { if (x.status !== 'used' || takeable(x)) continue; const d = x.data || {}; const fx = d.fx || {}; const nm = d.name || x.card; const on = x.used_on || '';
    if (d.on === 'new' && /^FS-/.test(on)) {
      const ids = (await c.all("SELECT id FROM accounts WHERE user_id=$1 AND (id=$2 OR parent_id=$2)", [o.user_id, on])).map((r) => r.id); res.accounts.push(...ids);
      if (ids.length && (await c.one('SELECT 1 FROM payouts WHERE account_id = ANY($1) AND status = ANY($2) LIMIT 1', [ids, core.OPEN_PAY]))) { res.flags.push({ card: nm, on, what: 'Free account has an open payout: deny it and close the account by hand' }); continue; }
      const tm = await PW.tradeMap(ids, c); const px = ids.filter((i) => tm.has(i) && !['closed'].includes(tm.get(i).status));
      for (const i of px) res.later.push({ op: 'close', id: i, card: nm, key: `refund:${o.code}:${i}`, reason: why });
      const shut = (await c.all("UPDATE accounts SET phase='closed', closed_at=now(), breach_reason=$3 WHERE user_id=$1 AND id = ANY($2) AND NOT (id = ANY($4)) AND phase IN ('active','passed','review') RETURNING id", [o.user_id, ids, why, [...tm.keys()]])).map((r) => r.id).concat(px);
      res.closed.push(...shut); if (!shut.length) res.flags.push({ card: nm, on, what: 'Free account was already closed (check whether it paid out)' });
    } else if (fx.t === 'balance' && /^FS-/.test(on)) {
      const amt = num(fx.amt); const tb = await PW.tradeOf(on, c);
      if (tb) { if (tb.user_id === o.user_id && ['active', 'paused'].includes(tb.status) && amt > 0) { res.later.push({ op: 'take', id: on, card: nm, cardId: x.id, amt, key: `refund:${o.code}:card:${x.id}`, reason: `Order ${o.code} refunded: balance boost from ${nm} taken back` }); res.balance += amt; res.accounts.push(on); } else res.flags.push({ card: nm, on, what: `Balance boost of $${fmt(amt)} could not be taken back (account closed or too near its loss limit)` }); continue; }
      const a = await c.one('SELECT id, balance, floor, phase FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [on, o.user_id]);
      if (a && ['active', 'passed', 'review'].includes(a.phase) && amt > 0 && Number(a.balance) - amt > Number(a.floor)) { await c.q('UPDATE accounts SET balance=balance-$2 WHERE id=$1', [a.id, amt]); res.balance += amt; res.accounts.push(a.id); }
      else res.flags.push({ card: nm, on, what: `Balance boost of $${fmt(amt)} could not be taken back (account closed or too near its floor)` });
    } else if (d.on === 'checkout') res.flags.push({ card: nm, on: on || 'checkout', what: 'Discount card already used on another order' });
    else if (fx.t === 'comeback') res.flags.push({ card: nm, on, what: 'Comeback Pass already used on another order' });
    else res.flags.push({ card: nm, on, what: 'Perk already used and kept' });
  }
  return res;
}
// Refunds: take back bought credits (and, when chosen, what they bought), remove unopened checkout packs and unused cards from them,
// and give back a discount card the refunded order used
async function onRefund(o, opt = {}) {
  const plan = o.refundPlan || null; const full = Number(o.fullTotal || o.total); const later = [];
  const res = await db.tx(async (c) => {
    const out = {}; const why = 'Order refunded'; const used = []; // cards already used, from packs this order paid for (reverseUsed)
    if (o.kind === 'credits') {
      const info = await refundInfo(Object.assign({}, o, { total: full }), c); const takeBack = plan ? plan.takeBack : !!opt.external;
      let undone = [];
      if (takeBack && info.spent) {
        // undo the packs: their cards go and their price comes back, then the order's credits are taken out in full.
        // After a refund the processor already made (or a chargeback) a pack with a used card stays as it is.
        const cards = await cardsOf(c, info.packs.map((p) => p.id));
        for (const p of info.packs) { const mine = cards.filter((x) => x.pack_id === p.id); if (!mine.every(takeable)) { if (opt.external) used.push(...mine); continue; }
          out.cards = (out.cards || 0) + await removeCards(c, mine, why); await c.q("UPDATE user_packs SET status='revoked', note=$2 WHERE id=$1", [p.id, why]);
          await credit(c, o.user_id, p.price, `Refund ${o.code}: ${p.name} returned`, 'refund', o.code); undone.push(p); }
        out.undone = undone.length;
      }
      out.credits = await clawback(c, o.user_id, takeBack ? info.credits : Math.min(info.unspent, plan ? plan.unspent : info.unspent), `Refund ${o.code}: credits taken back`, o.code);
      const amount = plan ? plan.amount : full;
      const note = info.spent ? (takeBack ? `Taken back what the credits bought: ${plural(undone.length, 'pack', 'packs')} undone, ${plural(out.cards || 0, 'card', 'cards')} removed` : `${fmt(info.spent)} of ${fmt(info.credits)} credits already spent; refunded $${amount.toFixed(2)} of $${full.toFixed(2)}`) : '';
      await c.q("UPDATE orders SET meta = meta || $2 WHERE id=$1", [o.id, JSON.stringify({ refundAmount: amount, refundCredits: { credits: info.credits, spent: info.spent, takenBack: out.credits, tookBack: takeBack && !!info.spent, note } })]);
      out.amount = amount; out.note = info.spent && takeBack ? (undone.length ? `${plural(undone.length, 'pack', 'packs')} opened with these credits undone` : '') : note; // the trader's wording; the staff note is kept on the order
    }
    const g = o.meta && o.meta.packsGranted;
    if (g) {
      const ids = g.packs || [];
      if (ids.length) {
        const r1 = await c.all("UPDATE user_packs SET status='revoked', note='Order refunded' WHERE id = ANY($1) AND status='unopened' RETURNING id", [ids]); out.packs = (out.packs || 0) + r1.length;
        // unused cards from these packs, and cards saved for checkout whose discount was not used yet
        out.cards = (out.cards || 0) + await removeCards(c, await cardsOf(c, ids), why);
        // a pack that was torn open but had no card flipped yet goes back whole, like an unopened one
        const r2 = await c.all("UPDATE user_packs p SET status='revoked', note='Order refunded' WHERE p.id = ANY($1) AND p.status='opened' AND NOT EXISTS (SELECT 1 FROM user_cards x WHERE x.pack_id=p.id AND x.revealed_at IS NOT NULL) RETURNING p.id", [ids]); out.packs += r2.length;
        used.push(...(await cardsOf(c, ids)));
      }
      if (g.credits) out.rewardCredits = await clawback(c, o.user_id, g.credits, `Refund ${o.code}: reward credits taken back`, o.code);
    }
    // what used cards gave is undone where it safely can be; the rest is listed for staff on the order
    if (used.length) { const rv = await reverseUsed(c, o, used); out.freeClosed = rv.closed; out.balanceBack = rv.balance; later.push(...rv.later);
      out.reversed = [rv.closed.length ? `${plural(rv.closed.length, 'free account', 'free accounts')} from its packs closed (${rv.closed.join(', ')})` : '', rv.balance ? `$${fmt(rv.balance)} balance boost taken back` : ''].filter(Boolean).join(' · ');
      if (rv.flags.length) { out.flags = rv.flags.length; await c.q('UPDATE orders SET meta = meta || $2 WHERE id=$1', [o.id, JSON.stringify({ refundFlags: { at: new Date().toISOString(), chargeback: !!opt.chargeback, items: rv.flags, accounts: [...new Set(rv.accounts)] } })]); } }
    // the order used a discount card: the trader got nothing for it, so it is saved for the next checkout again
    const code = o.meta && o.meta.coupon;
    if (code && !opt.chargeback) { const k = await c.one("UPDATE coupons SET used=false, order_id=NULL WHERE code=$1 AND user_id=$2 AND source='card' AND used=true RETURNING label", [code, o.user_id]);
      if (k) { out.cardBack = k.label; await c.q('INSERT INTO points_log(user_id,label,delta,kind,ref) VALUES($1,$2,0,$3,$4)', [o.user_id, `Refund ${o.code}: ${String(k.label).replace(/^Card: /, '')} is saved for your next ${/reset/i.test(k.label) ? 'reset' : 'checkout'} again`, 'refund', o.code]); } }
    return out;
  });
  if (later.length) await perpsLater(o, later, opt);
  return res;
}
// After the refund's transaction: close the FundedSky Trade accounts opened with its cards and take back balance boosts, through the
// engine (unique keys, so a repeat does nothing). What cannot be done (no live price, too near the max loss line) is added to the
// order's refundFlags for staff, as reverseUsed does for anything else it cannot undo.
async function perpsLater(o, later, opt = {}) {
  const flags = [];
  for (const j of later) {
    try {
      if (j.op === 'close') await PW.close(j.id, { key: j.key, reason: j.reason });
      else if (j.op === 'take' && (await PW.tradeOf(j.id) || {}).engine === 'pte') {
        // Paper Trading Engine: a reversal of the card's own adjustment (fs-card-<id>:back), once; only when the boost was applied
        const r = await ptePackTake(j);
        if (r) flags.push({ card: j.card, on: j.id, what: r });
      } else if (j.op === 'take') {
        const r = await PW.eng().withFs(j.id, async (t, ta) => {
          const R = require('./rules'); const max = R.perpsLines(ta.rules || {}, null).max;
          if (!['active', 'paused'].includes(ta.status) || (max != null && Number(ta.balance) - j.amt <= max)) return { skipped: true };
          return PW.eng().adjust(t, ta, { amount: -j.amt, key: j.key, reason: j.reason, shiftDay: true });
        });
        if (r && r.skipped) flags.push({ card: j.card, on: j.id, what: `Balance boost of $${fmt(j.amt)} could not be taken back (account closed or too near its loss limit)` });
      }
    } catch (e) {
      console.error('packs refund perps', o.code, j.id, e && e.message);
      flags.push({ card: j.card, on: j.id, what: j.op === 'close' ? `FundedSky Trade account could not be closed (${String((e && e.message) || e).slice(0, 120)}): close it by hand` : `Balance boost of $${fmt(j.amt)} could not be taken back (${String((e && e.message) || e).slice(0, 120)})` });
    }
  }
  if (flags.length) {
    await db.q(`UPDATE orders SET meta = jsonb_set(meta, '{refundFlags}', COALESCE(meta->'refundFlags', jsonb_build_object('at', now()::text, 'chargeback', $3::boolean, 'accounts', '[]'::jsonb)) || jsonb_build_object('items', COALESCE(meta->'refundFlags'->'items', '[]'::jsonb) || $2::jsonb)) WHERE id=$1`, [o.id, JSON.stringify(flags), !!opt.chargeback]);
    await core.audit(null, 'packs.refund_perps', o.code, { flags });
  }
}

// A refunded order's Balance Card on a Paper Trading Engine account: reverse the card's adjustment (same mode, opposite amount),
// sent once by server/pte/adjust.js. -> '' when done or on its way, else the words for the order's refundFlags.
async function ptePackTake(j) {
  const ADJ = require('./pte/adjust'); const ids = require('./pte/ids'); const orig = ids.card(j.cardId);
  const st = await ADJ.load(orig);
  if (!st.outcome || st.outcome.action !== 'pte.adjust.applied') return `Balance boost of $${fmt(j.amt)} could not be taken back (the trading engine has not confirmed the boost yet): check ${orig} and take it back by hand`;
  const it = await db.tx(async (t) => {
    const ta = await t.one('SELECT * FROM trade_accounts WHERE fs_account=$1 FOR UPDATE', [j.id]);
    const max = require('./rules').perpsLines((ta && ta.rules) || {}, null).max;
    if (!ta || ADJ.refusal(ta) || (max != null && Number(ta.balance) - j.amt <= max)) return null;
    const back = await ADJ.load(orig + ':back', t);
    if (back.intent && (!back.outcome || back.outcome.action === 'pte.adjust.applied')) return { id: orig + ':back' };
    return ADJ.intent(t, ta, { adjustmentId: orig + ':back', kind: 'refund', reverses: orig, reason: j.reason, ref: { card: j.cardId, key: j.key } });
  });
  if (!it) return `Balance boost of $${fmt(j.amt)} could not be taken back (account closed or too near its loss limit)`;
  const r = await ADJ.send(it.id);
  if (r.state === 'applied' || r.state === 'pending') return '';
  return `Balance boost of $${fmt(j.amt)} could not be taken back (${String(r.message || r.state).slice(0, 120)})`;
}

// ---------- reads ----------
async function traderData(userId) {
  if (!(await enabled())) return null;
  const cfg = await config();
  const [u, packs, cards, log, accts] = await Promise.all([
    db.one('SELECT points FROM users WHERE id=$1', [userId]),
    // packs waiting: first the ones torn open with cards still face down, then the sealed ones
    db.all("SELECT p.id, p.pack, p.name, p.status, p.odds, p.source FROM user_packs p WHERE p.user_id=$1 AND (p.status='unopened' OR (p.status='opened' AND EXISTS (SELECT 1 FROM user_cards x WHERE x.pack_id=p.id AND x.status='ready' AND x.revealed_at IS NULL))) ORDER BY (p.status='unopened'), p.opened_at, p.id", [userId]),
    // the collection: every card ready to use (newest 600) and the 200 used most recently; the counts cover all of them
    db.all("(SELECT id, card, rarity, data, status, used_on, used_at, created_at FROM user_cards WHERE user_id=$1 AND status='ready' AND revealed_at IS NOT NULL ORDER BY id DESC LIMIT 600) UNION ALL (SELECT id, card, rarity, data, status, used_on, used_at, created_at FROM user_cards WHERE user_id=$1 AND status IN ('used','traded') ORDER BY used_at DESC NULLS LAST, id DESC LIMIT 200) ORDER BY id DESC", [userId]),
    db.all("SELECT id, label, delta, kind, created_at FROM points_log WHERE user_id=$1 ORDER BY id DESC LIMIT $2", [userId, HIST_PAGE + 1]),
    db.all("SELECT id, plan, size, kind, phase, balance, perks, comp, steps, parent_id, breached_at FROM accounts WHERE user_id=$1 AND phase NOT IN ('closed') ORDER BY created_at DESC", [userId])
  ]);
  const cnt = await db.one("SELECT count(*) FILTER (WHERE status='ready' AND revealed_at IS NOT NULL)::int ready, count(*) FILTER (WHERE status='used')::int used FROM user_cards WHERE user_id=$1", [userId]);
  // cards of the packs torn open but not fully revealed: face-down ones go out as an id only
  const part = packs.filter((p) => p.status === 'opened').map((p) => p.id);
  const inPart = part.length ? await db.all("SELECT id, pack_id, card, rarity, data, status, revealed_at FROM user_cards WHERE user_id=$1 AND pack_id = ANY($2) AND status<>'revoked' ORDER BY id", [userId, part]) : [];
  const left = await capLeft(cfg, userId); const paid = await paidIds(db, accts.filter((a) => a.kind === 'funded'));
  const [status, sets, col] = await Promise.all([LA().statusOf(userId, cfg), LA().setProgress(userId, cfg), LA().collection(userId)]); const shop = !!cfg.rules.shop;
  return {
    bal: u ? u.points : 0, perDollar: cfg.rules.perDollar, earnPerDollar: earnRate(cfg), cryptoBonus: cfg.rules.cryptoBonus,
    // launch: shop false means credits and packs can't be bought (bundles empty, packs.buy false); packs still come with orders
    shop, status, sets, tradeUp: Object.assign({}, cfg.tradeUp, { spares: LA().spareCounts(cfg, col) }), comeback: cfg.comeback,
    // what the daily limit still allows today, so the pages can show the real maximum
    dailyCap: cfg.rules.dailyCap, capLeft: left, customMax: customMax(cfg, left), ownN: cnt,
    packs: cfg.packs.filter((p) => p.on).map((p) => ({ id: p.id, name: p.name, short: p.short, price: p.price, tag: p.tag, odds: p.odds, g: p.g, buy: shop })),
    // pools: where each card can come from; limited: it has a monthly or per-person limit (the draw moves on to another card when it is met)
    cards: cfg.cards.filter((c) => c.active).map((c) => Object.assign({ id: c.id, r: c.r, kind: c.kind, big: c.big, name: c.name, desc: c.desc, uses: c.uses, on: c.on, t: c.fx.t, pools: c.src, limited: c.monthCap > 0 || c.personCap > 0 }, c.fx.t === 'status' ? { slot: c.fx.slot } : {}, c.set ? { set: c.set } : {}, c.valueCap ? { valueCap: c.valueCap } : {}, numOf(c.id), { found: !!(col[c.id] && col[c.id].found), have: col[c.id] ? col[c.id].have : 0, spare: col[c.id] ? col[c.id].spare : 0 })),
    bundles: shop ? cfg.bundles.filter((b) => b.on).map((b) => ({ usd: b.usd, cr: b.cr, bonus: b.bonus, badge: b.badge })) : [],
    // odds and pool: what this pack was given with, so the chances can be shown before it is opened
    waiting: packs.map((p) => { const w = { uid: p.id, id: p.pack, name: p.name, odds: p.odds && p.odds.length === 6 ? p.odds : (cfg.packs.find((x) => x.id === p.pack) || {}).odds, pool: LA().packSrc(p.source) }; if (p.status !== 'opened') return w; const cs = inPart.filter((x) => x.pack_id === p.id); return Object.assign(w, { pending: true, left: cs.filter(hidden).length, cards: cs.map(seen) }); }),
    own: cards.map((c) => Object.assign(pub(Object.assign({ uid: c.id }, c.data || {}, { id: c.card, r: c.rarity })), { st: c.status, usedOn: c.used_on || '', usedAt: c.used_at })),
    hist: log.slice(0, HIST_PAGE).map(histRow), histMore: log.length > HIST_PAGE,
    accts: accts.map((a) => Object.assign({ id: a.id, det: `${ACC_LABEL(a)} · ${a.phase === 'breached' ? 'Failed' : a.phase === 'active' ? '$' + fmt(Math.round(a.balance)) : String(a.phase || '').replace(/^./, (c) => c.toUpperCase())}`, t: ['eval', 'failed', 'funded', 'any'].filter((on) => eligible(on, a) && (on !== 'funded' || paid.has(String(a.id)))) }, a.phase === 'breached' && a.breached_at ? { failedAt: new Date(a.breached_at).toISOString() } : {}))
  };
}
const HIST_PAGE = 60;
const histRow = (l) => ({ id: l.id, d: new Date(l.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' }), what: l.label, delta: l.delta, kind: l.kind });
// Older history, a page at a time: rows before the given row id
async function history(userId, before) {
  await need(); const b = before == null || before === '' ? null : rowId(before); if (before != null && before !== '' && b == null) bad('That page of history was not found', 404);
  const log = await db.all('SELECT id, label, delta, kind, created_at FROM points_log WHERE user_id=$1 AND ($2::int IS NULL OR id < $2) ORDER BY id DESC LIMIT $3', [userId, b, HIST_PAGE + 1]);
  return { rows: log.slice(0, HIST_PAGE).map(histRow), more: log.length > HIST_PAGE };
}
// What the checkout needs: the ladder with pack names and art ids (null when packs are off)
async function publicLadder() {
  if (!(await enabled())) return null; const cfg = await config(); if (!cfg.ladder.on || !cfg.ladder.tiers.length) return null;
  return { plans: cfg.ladder.plans, tiers: cfg.ladder.tiers, packs: cfg.packs.map((p) => ({ id: p.id, short: p.short, usd: round2(p.price / cfg.rules.perDollar) })) };
}
// Credits a purchase earns per $1: the same rate core.fulfilOrder pays (1 when it is not set)
const earnRate = (cfg) => Math.max(0, Number((cfg.rules || {}).earnPerDollar) || 1);
async function publicCredits() {
  if (!(await enabled())) return null; const cfg = await config();
  // earnPerDollar: credits back for every $1 spent on an order (core.fulfilOrder). shop false: credits can't be bought (no bundles)
  const shop = !!cfg.rules.shop;
  return { shop, perDollar: cfg.rules.perDollar, earnPerDollar: earnRate(cfg), cryptoBonus: cfg.rules.cryptoBonus, custom: shop ? cfg.rules.custom : Object.assign({}, cfg.rules.custom, { on: false }), bundles: shop ? cfg.bundles.filter((b) => b.on).map((b) => ({ usd: b.usd, cr: b.cr, bonus: b.bonus, badge: b.badge })) : [] };
}

// ---------- back office ----------
async function adminData() {
  const cfg = await config(true); const on = await enabled();
  const [opened, perPack, drawn, used, bought, outstanding, act, daily, ladderOrders, granted, src] = await Promise.all([
    db.one("SELECT count(*)::int n FROM user_packs WHERE status='opened' AND opened_at > now() - interval '30 days'"),
    // sold and free count packs handed out in the last 30 days; opened counts packs opened in the last 30 days, the same window as the cards drawn from them
    db.all("SELECT pack, count(*) FILTER (WHERE source='bought' AND created_at > now() - interval '30 days')::int sold, count(*) FILTER (WHERE source='checkout' AND created_at > now() - interval '30 days')::int free, count(*) FILTER (WHERE status='opened' AND opened_at > now() - interval '30 days')::int opened, COALESCE(sum(price) FILTER (WHERE created_at > now() - interval '30 days'),0)::int credits FROM user_packs WHERE created_at > now() - interval '30 days' OR opened_at > now() - interval '30 days' GROUP BY pack"),
    db.all("SELECT c.card, c.rarity, count(*)::int n FROM user_cards c JOIN user_packs p ON p.id=c.pack_id WHERE p.opened_at > now() - interval '30 days' GROUP BY c.card, c.rarity"),
    db.all("SELECT card, count(*)::int n FROM user_cards WHERE status='used' AND used_at > now() - interval '30 days' GROUP BY card"),
    db.one("SELECT COALESCE(sum(total),0)::numeric usd, count(*)::int n FROM orders WHERE kind='credits' AND status='paid' AND paid_at > now() - interval '30 days'"),
    db.one("SELECT COALESCE(sum(points),0)::bigint n FROM users WHERE points > 0"),
    db.all("SELECT l.id, l.created_at, l.label, l.delta, l.kind, u.first, u.last, u.tid, a.first AS by FROM points_log l JOIN users u ON u.id=l.user_id LEFT JOIN users a ON a.id=l.actor_id WHERE l.kind IN ('bought','spent','grant','reward','refund','card') ORDER BY l.id DESC LIMIT 200"),
    db.all("SELECT to_char(date_trunc('day', opened_at AT TIME ZONE 'America/New_York'), 'YYYY-MM-DD') d, count(*) FILTER (WHERE source='bought')::int paid, count(*) FILTER (WHERE source<>'bought')::int free FROM user_packs WHERE status='opened' AND opened_at > now() - interval '30 days' GROUP BY 1 ORDER BY 1"),
    db.all("SELECT (meta->'packsGranted'->>'label') label, count(*)::int n FROM orders WHERE meta ? 'packsGranted' AND paid_at > now() - interval '30 days' GROUP BY 1"),
    db.one("SELECT count(*)::int n FROM user_cards WHERE pack_id IS NULL AND created_at > now() - interval '30 days'"),
    // how much of all credits ever given out were bought for cash (the rest are grants and rewards)
    db.one("SELECT COALESCE(sum(delta) FILTER (WHERE kind='bought'),0)::float bought, COALESCE(sum(delta) FILTER (WHERE delta > 0),0)::float given FROM points_log")
  ]);
  const byPack = Object.fromEntries(perPack.map((r) => [r.pack, r]));
  const byRar = {}; drawn.forEach((r) => { byRar[r.rarity] = (byRar[r.rarity] || 0) + r.n; });
  const totalDrawn = Object.values(byRar).reduce((a, b) => a + b, 0);
  // expected rarity mix given what was actually opened
  const exp = RN.map(() => 0); let expN = 0;
  cfg.packs.forEach((p) => { const n = ((byPack[p.id] || {}).opened || 0) * 3; expN += n; p.odds.forEach((o, i) => { exp[i] += n * o / 100; }); });
  const cat = await core.catalog();
  // launch reports: expected planning cost per pack against its price, this month's draws of every card with a limit, pass and payout
  // figures with free and Comeback accounts apart from paid ones, and the one-time update's report
  const [capUse, origins, launchMigr] = await Promise.all([
    db.all("SELECT card, count(*)::int n FROM user_cards WHERE status <> 'revoked' AND created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') GROUP BY card"),
    LA().originStats(365), db.one('SELECT v FROM kv WHERE k=$1', [LA().LAUNCH_MIGR])]);
  return {
    costs: LA().costReport(cfg), origins, launch: launchMigr ? launchMigr.v : null,
    caps: cfg.cards.filter((c) => c.active && (c.monthCap > 0 || c.personCap > 0)).map((c) => ({ id: c.id, name: c.name, monthCap: c.monthCap, personCap: c.personCap, month: (capUse.find((r) => r.card === c.id) || {}).n || 0 })),
    on, cfg, rarities: RN, plans: cat.plans.filter((p) => p.active !== false && p.id !== 'instant' && p.kind !== 'funded').map((p) => ({ id: p.id, name: p.short || p.name, sizes: p.sizes.map((z) => z.size) })),
    stats: { opened30: opened.n, creditsSold30: Number(bought.usd), creditsOrders30: bought.n, outstanding: Number(outstanding.n), boughtShare: src.given ? Math.min(1, src.bought / src.given) : 0, drawn30: totalDrawn, granted30: granted.n },
    perPack: byPack, drawn: Object.fromEntries(drawn.map((r) => [r.card, r.n])), used: Object.fromEntries(used.map((r) => [r.card, r.n])),
    fair: RN.map((r, i) => ({ r, got: totalDrawn ? (byRar[r] || 0) / totalDrawn * 100 : 0, want: expN ? exp[i] / expN * 100 : 0, n: byRar[r] || 0 })),
    daily, ladderOrders,
    act: act.map((a) => ({ id: a.id, at: a.created_at, who: `${a.first} ${(a.last || '').slice(0, 1)}.`, tid: a.tid, what: a.label, delta: a.delta, kind: a.kind, by: a.by || '' }))
  };
}
async function findTrader(q) {
  q = clean(q, 80).trim(); if (!q) return [];
  return db.all("SELECT id, tid, first, last, email, points FROM users WHERE tid ILIKE $1 OR email ILIKE $1 OR (first || ' ' || last) ILIKE $1 ORDER BY id DESC LIMIT 10", ['%' + q + '%']);
}
async function traderAdmin(uid) {
  if (rowId(uid) == null) bad('Trader not found', 404);
  const u = await db.one('SELECT id, tid, first, last, email, points FROM users WHERE id=$1', [rowId(uid)]); if (!u) bad('Trader not found', 404);
  const [packs, cards, spent] = await Promise.all([
    db.all('SELECT id, pack, name, source, status, note, created_at, opened_at FROM user_packs WHERE user_id=$1 ORDER BY id DESC LIMIT 100', [u.id]),
    db.all('SELECT id, card, rarity, data, status, used_on, created_at, pack_id, revealed_at, src, origin, from_cards, traded_to FROM user_cards WHERE user_id=$1 ORDER BY id DESC LIMIT 200', [u.id]),
    db.one("SELECT COALESCE(-sum(delta),0)::int n FROM points_log WHERE user_id=$1 AND kind='spent'", [u.id])
  ]);
  // a pack that is opened but still has face-down cards says how many
  const down = {}; (await db.all("SELECT pack_id, count(*)::int n FROM user_cards WHERE user_id=$1 AND status='ready' AND revealed_at IS NULL AND pack_id IS NOT NULL GROUP BY pack_id", [u.id])).forEach((r) => { down[r.pack_id] = r.n; });
  const cfg = await config(); const st = await LA().statusOf(u.id, cfg);
  return { u, packs: packs.map((p) => Object.assign({}, p, { hidden: down[p.id] || 0 })), cards: cards.map((c) => ({ id: c.id, card: c.card, name: (c.data || {}).name || c.card, r: c.rarity, status: c.status, usedOn: c.used_on, at: c.created_at, pack: c.pack_id, revealed: !!c.revealed_at, src: c.src || null, origin: c.origin || null, from: c.from_cards || null, tradedTo: c.traded_to || null })), spent: spent.n,
    // status items and what they entitle the trader to (a Discord role: recorded only, no Discord sync yet), and set badges
    entitlements: st.entitlements, badges: st.badges, equipped: st.equipped };
}
// What a grant is worth in credits: a pack at its price, a card at what it gives (the account's price, the cash it adds, or its cost)
const GRANT_CAP = 100000;
function cardValue(cfg, cat, cd) {
  const fx = cd.fx || {}; let usd = num(cd.cost);
  if (fx.t === 'balance') usd = Math.max(usd, num(fx.amt));
  if (fx.t === 'account') { const z = core.sizeDef(cat, fx.plan, fx.size); if (z) usd = Math.max(usd, core.priceOf(z) || 0); }
  return Math.round(usd * cfg.rules.perDollar);
}
async function grant(actor, uid, body) {
  const cfg = await config(); const reason = clean(body.reason, 160); if (!reason) bad('Add a reason.');
  if (rowId(uid) == null) bad('Trader not found', 404);
  const u = await db.one('SELECT id FROM users WHERE id=$1', [rowId(uid)]); if (!u) bad('Trader not found', 404);
  const on = await enabled();
  // Staff other than admins can grant up to 100,000 credits of value to one trader in a day, counting credits, packs and cards together
  let cx = null; const capCheck = async (value) => {
    if (actor.role === 'admin') return;
    if (value > GRANT_CAP) bad(`Grants worth over ${fmt(GRANT_CAP)} credits need an admin. This one is worth ${fmt(value)}.`, 403);
    const day = (await (cx || db).one("SELECT COALESCE(sum((meta->>'value')::numeric),0)::float n FROM audit WHERE actor_id=$1 AND action IN ('packs.grant','user.points') AND target=$2 AND created_at > now() - interval '24 hours' AND (meta->>'value') ~ '^[0-9]+$'", [actor.id, String(u.id)])).n;
    if (day + value > GRANT_CAP) bad(`You have already granted this trader ${fmt(day)} credits of value today. With this grant (${fmt(value)}) it would pass ${fmt(GRANT_CAP)}, which needs an admin.`, 403);
  };
  return db.tx(async (c) => {
    // one grant at a time per staff member and trader, so parallel requests cannot all pass the daily cap check
    await c.q('SELECT pg_advisory_xact_lock(hashtext($1))', ['packs.grant:' + actor.id + ':' + u.id]); cx = c;
    let value = 0;
    if (body.type === 'credits') {
      const n = body.credits; if (typeof n !== 'number' || !Number.isInteger(n) || n === 0) bad('Enter a whole number of credits, like 500 or -200.');
      if (Math.abs(n) > 10000000) bad('That is more credits than one grant can hold (10,000,000).');
      if (Math.abs(n) > GRANT_CAP && actor.role !== 'admin') bad(`Grants over ${fmt(GRANT_CAP)} credits need an admin.`, 403);
      if (n > 0) { await capCheck(n); value = n; }
      if (n > 0) await credit(c, u.id, n, `Granted by support: ${reason}`, 'grant', '', actor.id); else await credit(c, u.id, n, `Removed by support: ${reason}`, 'grant', '', actor.id);
      await core.notify(c, u.id, n > 0 ? `${fmt(n)} credits added` : `${fmt(-n)} credits removed`, reason, on ? 'packs' : 'rewards');
    } else if (body.type === 'pack') {
      if (!on) bad('Packs are switched off, so traders cannot open them. Switch Packs on before granting one.');
      const p = cfg.packs.find((x) => x.id === body.pack); if (!p) bad('Pick a pack.');
      const qty = body.qty === undefined ? 1 : body.qty; if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 10) bad('Enter how many packs, from 1 to 10.');
      value = p.price * qty; await capCheck(value);
      for (let i = 0; i < qty; i++) await c.q("INSERT INTO user_packs(user_id,pack,name,odds,source,note) VALUES($1,$2,$3,$4,'grant',$5)", [u.id, p.id, p.name, JSON.stringify(p.odds), reason]);
      await c.q('INSERT INTO points_log(user_id,label,delta,kind,actor_id) VALUES($1,$2,0,$3,$4)', [u.id, `Granted ${qty} ${p.short} Pack${qty > 1 ? 's' : ''}: ${reason}`, 'grant', actor.id]);
      await core.notify(c, u.id, `${qty === 1 ? 'A' : qty} free ${p.short} Pack${qty > 1 ? 's' : ''} for you`, reason + (qty > 1 ? ' Open them on the Packs page.' : ' Open it on the Packs page.'), 'packs');
    } else if (body.type === 'card') {
      if (!on) bad('Packs are switched off, so traders cannot use cards. Switch Packs on before granting one.');
      const cd = cfg.cards.find((x) => x.id === body.card); if (!cd) bad('Pick a card.');
      if (cd.retired) bad(`${cd.name} is retired (${RETIRED_WHY[cd.fx.t]}). Pick another card.`);
      if (cd.offSale) bad(`${cd.name} opens a plan that is not on sale any more. Pick another card.`);
      if (!cd.active) bad(`${cd.name} is switched off, so it can't be granted. Switch it on in Cards first.`);
      // a card that adds cash to an account balance is a balance adjustment: like Adjust Balance, only an admin can grant it
      if ((cd.fx || {}).t === 'balance' && actor.role !== 'admin') bad('Cards that add to an account balance can only be granted by an admin.', 403);
      value = cardValue(cfg, await core.catalog(), cd); await capCheck(value);
      await c.q("INSERT INTO user_cards(user_id,card,rarity,data,src,origin) VALUES($1,$2,$3,$4,'earned','grant')", [u.id, cd.id, cd.r, JSON.stringify(cd)]);
      await c.q('INSERT INTO points_log(user_id,label,delta,kind,actor_id) VALUES($1,$2,0,$3,$4)', [u.id, `Granted card ${cd.name}: ${reason}`, 'grant', actor.id]);
      await core.notify(c, u.id, `You got a ${cd.name} card`, reason + ' It is in your collection.', 'packs');
    } else bad('Pick what to grant.');
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor.id, 'packs.grant', String(u.id), { type: body.type, reason, value, credits: body.type === 'credits' ? body.credits : undefined, pack: body.type === 'pack' ? body.pack : undefined, qty: body.type === 'pack' ? (body.qty === undefined ? 1 : body.qty) : undefined, card: body.type === 'card' ? body.card : undefined }]);
    return { ok: true, value };
  });
}
async function revokeCard(actor, cardId, reason) {
  if (rowId(cardId) == null) bad('Card not found', 404);
  const r = await db.one("UPDATE user_cards SET status='revoked', used_on=$2 WHERE id=$1 AND status='ready' RETURNING user_id, data, revealed_at", [rowId(cardId), 'Removed: ' + (clean(reason, 120) || 'by support')]);
  if (!r) { if (!(await db.one('SELECT 1 FROM user_cards WHERE id=$1', [rowId(cardId)]))) bad('Card not found', 404); bad('Only unused cards can be removed.'); }
  // the trader's history never names a card they have not flipped over
  await db.q('INSERT INTO points_log(user_id,label,delta,kind,actor_id) VALUES($1,$2,0,$3,$4)', [r.user_id, r.revealed_at ? `Card removed: ${(r.data || {}).name || ''}` : 'Card removed: a card that was not revealed yet', 'grant', actor.id]);
  await core.audit(actor.id, 'packs.revoke', String(cardId), { card: (r.data || {}).id, user: r.user_id, reason: clean(reason, 120) }); return { ok: true };
}
// Take back a pack staff granted: while it is unopened, or opened with cards the trader has not flipped over yet (those cards go with it)
async function revokePack(actor, packId, reason) {
  if (rowId(packId) == null) bad('Pack not found', 404); const why = 'Taken back: ' + (clean(reason, 120) || 'by support');
  return db.tx(async (c) => {
    const p = await c.one('SELECT id, user_id, name, source, status FROM user_packs WHERE id=$1 FOR UPDATE', [rowId(packId)]); if (!p) bad('Pack not found', 404);
    if (p.source !== 'grant') bad(p.source === 'checkout' ? 'This pack came with an order. Refund the order to take it back.' : 'Only packs granted by staff can be taken back.');
    if (p.status === 'revoked') bad('This pack was already taken back.');
    let cards = 0; let kept = 0;
    if (p.status === 'opened') {
      const mine = await c.all("SELECT id, status, revealed_at FROM user_cards WHERE pack_id=$1 AND status<>'revoked' FOR UPDATE", [p.id]); const down = mine.filter(hidden); kept = mine.length - down.length;
      if (!down.length) bad('This pack was already opened. Remove its unused cards instead.');
      await c.q("UPDATE user_cards SET status='revoked', used_on=$2 WHERE id = ANY($1)", [down.map((x) => x.id), why]); cards = down.length;
    }
    // with a card already revealed the pack stays opened: only what was still face down is taken back
    if (!kept) await c.q("UPDATE user_packs SET status='revoked', note=$2 WHERE id=$1", [p.id, why]);
    await c.q('INSERT INTO points_log(user_id,label,delta,kind,actor_id) VALUES($1,$2,0,$3,$4)', [p.user_id, kept ? `Pack taken back: ${p.name} (${plural(cards, 'card', 'cards')} not revealed yet)` : `Pack taken back: ${p.name}`, 'grant', actor.id]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor.id, 'packs.revokePack', String(p.id), { user: p.user_id, pack: p.name, reason: clean(reason, 120), cards, kept }]);
    return Object.assign({ ok: true, cards }, kept ? { kept, note: `${plural(cards, 'card', 'cards')} not revealed yet ${cards === 1 ? 'was' : 'were'} taken back. ${plural(kept, 'revealed card stays', 'revealed cards stay')}: remove ${kept === 1 ? 'it' : 'them'} one by one if needed.` } : {});
  });
}

module.exports = { pteCardBack, _ptePackTake: ptePackTake, RN, DEF, RETIRED_FX, SPLIT_MAX, migrateDollarNames, migratePerps, config, saveConfig, normalize, enabled, setEnabled, credit, buy, openOwned, useCard, ladderFor, ladderLine, grantForOrder, createCreditsOrder, fulfilCredits, onRefund, traderData, publicLadder, publicCredits, adminData, findTrader, traderAdmin, grant, revokeCard, eligible, drawOne };
Object.assign(module.exports, { PER_PACK, rowId, need, pub, takeable, prizeOrComp, SHOP_OFF, ON_KINDS, numbering, checkInput, paidIds, capOf, FREE_CAP, freeCapOf, fullStack, KEY, ADDON_OF, migrateAplus, migrateKinds, KINDS_MIGR, APLUS_MIGR, PRE_APLUS, APLUS_IDS, reveal, revokePack, refundInfo, refundPlan, payGuard, history, customMax, capLeft, gText, withCatalog, PACKS_MIGR, migrateOdds, halveMythic, OLD_ODDS, ODDS_MIGR });

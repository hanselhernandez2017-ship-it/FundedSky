// Rewards store pricing and the one-time fix of the stored rewards and pack settings (readiness audit, owner Dec 22 2026).
// The audit found the store sold big upside for few credits, and credits can be bought with cash (100 credits = $1, up to 15%
// bonus on the biggest bundle, 5% more paying by crypto: about 121 credits per $1 at best, RATE below). The owner approved:
//
// - Payout Split reward (type split): priced by the funded account's size (bySize: { "50000": 48500, ... }). What it is worth is
//   (value - the account's split)% of one payout, and a trader redeems it knowing the payout to come, so it is priced at its most:
//   the largest payout the size allows (catalog payout cap: 8% of the size on FundedSky Trade, $16,000 on $200K). The price never
//   goes below that value bought at the best credit rate (splitFloor): 80% -> 90% on $50K = 10% of $4,000 = $400 = 48,300 credits.
//   A size missing from the table cannot take the reward.
// - Discount rewards (type discount) have a dollar cap (maxOff), sent with the code (coupons.meta.maxOff; core.priceCart honours it).
//   A saved reward without one gets $4 per percent; a cap may be at most 4x what the credits cost in cash at the best rate.
// - Free evaluation reward (type free_eval): costs at least 85% of the account's list price in cash at the best rate (no deeper
//   than a bundle or code would take it), 22,500 credits for the $25K Classic ($186 at the best rate, list $219).
// The same floors apply when the store is read (priced), so a reward saved before this change, or kept as staff edited it, is never
// sold below them: the price traders see is the price they pay. Saving in the Back Office below a floor is refused with the numbers.
//
// Pack side (server/packs.js): free add-on cards carry a dollar cap (FREE_CAP), the 5-account checkout step holds no Sniper or
// Mastermind pack and needs a $500 order (DEF.ladder). Cards and codes traders already hold keep the terms they were given.
//
// migrate(): once (kv migr.rewardsfix.v1, claimed in the same transaction as the changes, audit row 'rewards.fix'). Saved rewards
// (kv content.rewards) and the saved pack settings (kv packs.config) still holding a known earlier built-in version take the new one;
// entries staff edited are kept and listed (the read-time floors and caps still apply to them). Codes and cards traders already hold
// are counted in the report, not changed.
const db = require('./db');
const { bad } = require('./util');

const RATE_DEF = 120.75;
const CAP_PCT_DEF = 8;
const BASE_SPLIT_DEF = 80;
const OFF_PER_PCT = 4;
const OFF_X = 4;
const FREE_SHARE = 0.85;
const SIZES = [5000, 10000, 25000, 50000, 100000, 200000];
const up = (x, step) => Math.ceil(x / step - 1e-9) * step;
const fmt = (n) => Number(n).toLocaleString('en-US');
const K = (s) => '$' + Number(s) / 1000 + 'K';

// Credits one dollar buys at best: the biggest bundle bonus, then the crypto bonus on top (packs.fulfilCredits)
function rateOf(pcfg) {
  const R = (pcfg && pcfg.rules) || {}; const per = Number(R.perDollar) || 100;
  const bon = Math.max(0, ...((pcfg && pcfg.bundles) || []).filter((b) => b && b.on !== false).map((b) => Number(b.bonus) || 0));
  return Math.round(per * (1 + bon / 100) * (1 + Math.max(0, Number(R.cryptoBonus) || 0) / 100) * 1e6) / 1e6;
}
// The largest single payout a funded account of this size can request (any plan, past or present), and the lowest split it pays
function payCapOf(cat, size) {
  let m = 0; const PR = (cat && cat.planRules) || {};
  Object.values(PR).forEach((bs) => { const f = bs && bs[size] && bs[size].funded; if (f && f.cap) m = Math.max(m, Number(f.cap.first) || 0, Number(f.cap.later) || 0); });
  const fc = cat && cat.fundedCaps && cat.fundedCaps[size]; if (!m && fc) m = Math.max(Number(fc.first) || 0, Number(fc.later) || 0);
  return m || (Number(size) * CAP_PCT_DEF) / 100;
}
function baseSplitOf(cat, size) {
  let lo = null; const PR = (cat && cat.planRules) || {};
  (cat && cat.plans || []).filter((p) => p.active !== false && p.kind !== 'funded').forEach((p) => { const f = PR[p.id] && PR[p.id][size] && PR[p.id][size].funded; if (f && Number(f.split) > 0) lo = lo == null ? Number(f.split) : Math.min(lo, Number(f.split)); });
  return lo != null ? lo : BASE_SPLIT_DEF;
}
// The fewest credits a split reward may cost on this size: its most value (value - split)% of the largest payout, at the best rate
function splitFloor(cat, pcfg, size, value) {
  const pts = Math.max(0, Number(value) - baseSplitOf(cat, size)) / 100 * payCapOf(cat, size) * rateOf(pcfg);
  return Math.max(1, Math.ceil(pts - 1e-9));
}
// The built-in table: the floor rounded up to 500 credits. Without a catalog (rewardDef reading a reward saved without a table) the
// FundedSky Trade numbers are used: payouts up to 8% of the size, 80% split, about 121 credits per $1.
function splitTable(value, cat, pcfg) {
  return Object.fromEntries(SIZES.map((s) => [String(s), up(cat ? splitFloor(cat, pcfg, s, value) : Math.max(0, Number(value) - BASE_SPLIT_DEF) / 100 * (s * CAP_PCT_DEF / 100) * RATE_DEF, 500) || 500]));
}
// A discount reward's cap: the one saved, else $4 per percent; never more than 4x what its credits cost in cash at the best rate
const offMax = (pts, pcfg) => Math.max(1, Math.floor((OFF_X * Number(pts)) / (pcfg ? rateOf(pcfg) : RATE_DEF) + 1e-9));
const offDefault = (pct) => Math.max(1, Math.round(Number(pct) * OFF_PER_PCT));
// A free evaluation reward's fewest credits: 85% of the list price in cash at the best rate
function freeFloor(cat, pcfg, plan, size) {
  const p = (cat && cat.plans || []).find((x) => x.id === plan); const z = p && (p.sizes || []).find((x) => Number(x.size) === Number(size));
  const list = z ? Number(z.price) || 0 : 0; return list > 0 ? Math.ceil(list * FREE_SHARE * rateOf(pcfg) - 1e-9) : 0;
}

// The rewards as the store sells them: the floors above applied, and a split reward's "from" price (pts) the cheapest size
async function priced(list) {
  const core = require('./core'); const cat = await core.catalog(); const pcfg = await require('./packs').config();
  return (list || []).map((r) => {
    if (r.type === 'discount') { const cap = Math.min(r.maxOff >= 1 ? r.maxOff : offDefault(r.value), offMax(r.pts, pcfg)); return Object.assign({}, r, { maxOff: cap }); }
    if (r.type === 'free_eval') return Object.assign({}, r, { pts: Math.max(r.pts, freeFloor(cat, pcfg, r.plan, r.value)) });
    if (r.type === 'split') {
      const by = {}; Object.entries(r.bySize || {}).forEach(([s, v]) => { by[s] = Math.max(Math.round(Number(v)), splitFloor(cat, pcfg, Number(s), r.value)); });
      const vals = Object.values(by); return vals.length ? Object.assign({}, r, { bySize: by, pts: Math.min(...vals) }) : null;
    }
    return r;
  }).filter(Boolean);
}
// Back Office save (content.checkRewards): the same floors, refused with the reason and the numbers
async function check(r, at, cat) {
  const pcfg = await require('./packs').config(); const rate = rateOf(pcfg); const usd = (pts) => '$' + fmt(Math.round((pts / rate) * 100) / 100);
  if (r.type === 'discount') {
    if (!(Number.isInteger(r.maxOff) && r.maxOff >= 1 && r.maxOff <= 100000)) bad(`${at}: set the most it takes off, in whole dollars ($1 or more).`);
    const mx = offMax(r.pts, pcfg); if (r.maxOff > mx) bad(`${at}: ${fmt(r.pts)} credits cost about ${usd(r.pts)} at the best credit rate, so it can take off at most $${fmt(mx)} (4 times that). Lower the cap or raise the cost.`);
  }
  if (r.type === 'free_eval') { const fl = freeFloor(cat, pcfg, r.plan, r.value); if (fl && r.pts < fl) bad(`${at}: a free ${K(r.value)} account must cost at least ${fmt(fl)} credits (85% of its list price at the best credit rate, about ${usd(fl)}).`); }
  if (r.type === 'split') {
    const by = r.bySize || {}; const keys = Object.keys(by); if (!keys.length) bad(`${at}: set the credits for at least one account size.`);
    for (const s of keys) { const v = by[s]; if (!/^\d+$/.test(s) || !(Number.isInteger(v) && v >= 1 && v <= 10000000)) bad(`${at}: the credits for each size must be a whole number above zero.`);
      const fl = splitFloor(cat, pcfg, Number(s), r.value); if (v < fl) bad(`${at}: on a ${K(s)} account it must cost at least ${fmt(fl)} credits. Its largest payout is $${fmt(payCapOf(cat, Number(s)))}, so ${Math.max(0, r.value - baseSplitOf(cat, Number(s)))}% more of it is worth about ${usd(fl)}.`); }
  }
}

// ---------- the built-in versions ----------
// Rewards (server/content-seed.json) as they were before this change: the deployed seed (Dec 21) and the current one (r4 names Classic)
const PRE_RW = {
  r1: [{ id: 'r1', n: '10% Off Any Evaluation', d: 'One use, any plan, any size.', pts: 1500, type: 'discount', value: 10 }],
  r2: [{ id: 'r2', n: '15% Off Any Evaluation', d: 'One use, any plan, any size.', pts: 3000, type: 'discount', value: 15 }],
  r3: [{ id: 'r3', n: '25% Off Any Evaluation', d: 'One use, any plan, any size.', pts: 4000, type: 'discount', value: 25 }],
  r4: [{ id: 'r4', n: 'Free $25K Evaluation', d: 'Any plan, $25K size.', pts: 6000, type: 'free_eval', value: 25000 }, { id: 'r4', n: 'Free $25K Evaluation', d: 'Any plan, $25K size.', pts: 6000, type: 'free_eval', value: 25000, plan: 'classic' },
    { id: 'r4', n: 'Free $25K Classic Evaluation', d: 'Classic plan, $25K size.', pts: 6000, type: 'free_eval', value: 25000, plan: 'classic' }, { id: 'r4', n: 'Free $25K Classic Evaluation', d: 'Any plan, $25K size.', pts: 6000, type: 'free_eval', value: 25000, plan: 'classic' }],
  r5: [{ id: 'r5', n: 'Payout Split Up to 90%', d: 'For one payout on any funded account.', pts: 9000, type: 'split', value: 90 }]
};
// Free add-on cards as lineup A+ made them (before their caps)
const PRE_CARDS = {
  rfeeback: { id: 'rfeeback', r: 'Rare', kind: 'Checkout', big: 'Free', name: 'Free Fee Back Add-On', desc: 'Fee Back is free on one evaluation in your next order. Add Fee Back to it at checkout.', uses: '1 use', on: 'checkout', fx: { t: 'freeAddon', addon: 'feeBack' }, cost: 15 },
  efree90: { id: 'efree90', r: 'Epic', kind: 'Checkout', big: 'Free', name: 'Free 90% Split Add-On', desc: '90% Split is free on one evaluation in your next order. Add 90% Split to it at checkout.', uses: '1 use', on: 'checkout', fx: { t: 'freeAddon', addon: 'split90' }, cost: 20 },
  lpair: { id: 'lpair', r: 'Legendary', kind: 'Checkout', big: 'Free ×2', name: 'Free Add-On Pair', desc: '90% Split and Fee Back are both free on one evaluation in your next order. Add both to it at checkout.', uses: '1 use', on: 'checkout', fx: { t: 'freeAddon', addon: 'both' }, cost: 35 }
};
// The 5-account checkout step as it was: the futures-era default (all five packs) and the launch plans' (server/plans2026.js)
const PRE_TOP = [['takeoff', 'climb', 'jet', 'strato', 'orbit'], ['jet', 'climb']];
const BIG_PACKS = ['strato', 'orbit'];

const KEY = 'migr.rewardsfix.v1';
async function migrate() {
  const canon = require('./edu').canon; const PK = require('./packs'); const SEED = require('./content-seed.json').rewards;
  const stripC = (x) => { const o = Object.assign({}, x); delete o.active; delete o.retired; delete o.offSale; return o; };
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [KEY]); if (!claim) return null;
    const rep = { rewards: { replaced: [], already: [], kept: [], saved: false }, cards: { replaced: [], already: [], kept: [] }, ladder: { changed: null, kept: null }, held: {} };
    // rewards (kv content.rewards); none saved means the store reads the new seed directly
    const rw = await c.one("SELECT v FROM kv WHERE k='content.rewards' FOR UPDATE");
    if (rw && Array.isArray(rw.v)) {
      rep.rewards.saved = true; let n = 0;
      const next = rw.v.map((x) => {
        if (!x || typeof x !== 'object' || !PRE_RW[x.id]) return x; const d = SEED.find((y) => y.id === x.id);
        if (d && canon(x) === canon(d)) { rep.rewards.already.push(x.id); return x; }
        if (d && PRE_RW[x.id].some((o) => canon(x) === canon(o))) { rep.rewards.replaced.push(x.id); n++; return JSON.parse(JSON.stringify(d)); }
        rep.rewards.kept.push({ id: x.id, name: x.n || x.id, why: 'edited by staff', pts: x.pts, type: x.type, value: x.value, applies: x.type === 'discount' ? 'cap' : x.type === 'split' ? 'priced by size' : x.type === 'free_eval' ? 'credit floor' : undefined });
        return x;
      });
      // a reward staff added (not built in) that gives a discount, a split or a free account: listed, the read-time floors apply
      rw.v.forEach((x) => { if (x && typeof x === 'object' && !PRE_RW[x.id] && ['discount', 'split', 'free_eval'].includes(x.type)) rep.rewards.kept.push({ id: x.id, name: x.n || x.id, why: 'added by staff', pts: x.pts, type: x.type, value: x.value }); });
      if (n) await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='content.rewards'", [JSON.stringify(next)]);
    }
    // pack settings (kv packs.config): free add-on cards and the 5-account step
    const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [PK.KEY]); let pc = false;
    if (row && row.v && typeof row.v === 'object') {
      const v = row.v;
      if (Array.isArray(v.cards)) v.cards = v.cards.map((x) => {
        if (!x || !PRE_CARDS[x.id]) return x; const d = PK.DEF.cards.find((y) => y.id === x.id);
        if (canon(stripC(x)) === canon(stripC(d))) { rep.cards.already.push(x.id); return x; }
        if (canon(stripC(x)) === canon(PRE_CARDS[x.id])) { rep.cards.replaced.push(x.id); pc = true; return Object.assign(JSON.parse(JSON.stringify(d)), { active: x.active !== false }); }
        const k = { id: x.id, name: x.name || x.id, why: 'edited by staff' };
        if (x.fx && x.fx.t === 'freeAddon' && !(Number(x.fx.maxOff) >= 1)) { x.fx = Object.assign({}, x.fx, { maxOff: PK.freeCapOf(x.fx) }); k.capped = x.fx.maxOff; pc = true; }
        rep.cards.kept.push(k); return x;
      });
      const L = v.ladder && Array.isArray(v.ladder.tiers) ? v.ladder.tiers : null;
      if (L) {
        const NEW = PK.DEF.ladder.tiers.find((t) => t.n === 5); const i = L.findIndex((t) => t && Number(t.n) === 5);
        const t = i >= 0 ? L[i] : null; const packs = t && Array.isArray(t.packs) ? t.packs : [];
        const pre = t && !(Number(t.min) >= 1) && !(Number(t.credits) > 0) && PRE_TOP.some((p) => p.length === packs.length && p.every((k, j) => packs[j] === k));
        if (pre) { L[i] = JSON.parse(JSON.stringify(NEW)); rep.ladder.changed = { from: packs, to: NEW.packs, min: NEW.min }; pc = true; }
        else if (t && (canon((({ full, ...o }) => o)(t)) === canon(NEW) || (Number(t.min) >= 1 && !packs.some((k) => BIG_PACKS.includes(k))))) rep.ladder.changed = 'already';
        else if (t) rep.ladder.kept = { n: t.n, packs, credits: Number(t.credits) || 0, min: Number(t.min) || 0, why: 'edited by staff', big: packs.filter((k) => BIG_PACKS.includes(k)) };
        // a step above 5 accounts staff added is listed too
        L.forEach((x) => { if (x && Number(x.n) > 5) (rep.ladder.above = rep.ladder.above || []).push({ n: x.n, packs: x.packs, min: Number(x.min) || 0 }); });
      }
      if (pc) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [PK.KEY, JSON.stringify(v)]);
    }
    // what traders already hold keeps its terms (no retroactive change): counted so the owner can see the exposure
    rep.held.rewardCodesNoCap = (await c.one("SELECT count(*)::int n FROM coupons WHERE source='reward' AND kind='discount' AND used=false AND NOT (meta ? 'maxOff') AND (expires_at IS NULL OR expires_at > now()) AND created_at > now() - interval '90 days'")).n;
    rep.held.freeAddonCodesNoCap = (await c.one("SELECT count(*)::int n FROM coupons WHERE source='card' AND kind='free_addon' AND used=false AND NOT (meta ? 'maxOff') AND NOT (meta ? 'revoked') AND (expires_at IS NULL OR expires_at > now())")).n;
    rep.held.freeAddonCardsNoCap = (await c.one("SELECT count(*)::int n FROM user_cards WHERE status='ready' AND data->'fx'->>'t'='freeAddon' AND NOT (data->'fx' ? 'maxOff')")).n;
    rep.held.splitBoostsPending = (await c.one("SELECT count(*)::int n FROM accounts WHERE perks ? 'splitOnce' AND kind='funded'")).n;
    rep.held.freeEvalCodes = (await c.one("SELECT count(*)::int n FROM coupons WHERE source='reward' AND kind='free_eval' AND used=false AND created_at > now() - interval '90 days'")).n;
    const touched = rep.rewards.replaced.length || rep.cards.replaced.length || rep.cards.kept.some((k) => k.capped) || (rep.ladder.changed && rep.ladder.changed !== 'already');
    const kept = rep.rewards.kept.length || rep.cards.kept.length || rep.ladder.kept;
    const result = kept ? 'partial' : touched ? 'replaced' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'report', $3::jsonb), updated_at=now() WHERE k=$1", [KEY, result, JSON.stringify(rep)]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['rewards.fix', 'rewards', JSON.stringify(Object.assign({ migration: KEY, result }, rep))]);
    return Object.assign({ result }, rep);
  });
  if (res) {
    try { require('./content').reset(); } catch (e) { /* the content cache expires within 20 seconds */ }
    try { await require('./packs').config(true); require('./landing').clear(); } catch (e) { /* the packs cache expires within 5 seconds */ }
    const k = res.rewards.kept.length + res.cards.kept.length + (res.ladder.kept ? 1 : 0); if (k) console.log(`[migr] rewards fix: ${k} staff-edited item(s) kept and listed (${KEY})`);
  }
  return res;
}

module.exports = { KEY, SIZES, RATE_DEF, OFF_PER_PCT, OFF_X, FREE_SHARE, rateOf, payCapOf, baseSplitOf, splitFloor, splitTable, offMax, offDefault, freeFloor, priced, check, migrate, PRE_RW, PRE_CARDS, PRE_TOP };

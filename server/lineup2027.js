// One-time catalog update (Dec 2026, owner approved): the 2027 lineup, for NEW purchases only. Built from the research report
// "Futures prop firm plans and add-ons" (recommended lineup) plus the owner's Starter plan; summary in docs/plans-2026.md (2027).
//   - New plan Starter, shown first: low evaluation price, a one-time activation fee charged only after passing (the existing
//     activation flow: agreement, then payments.createActivationOrder, then core.activateFunded), Essential's rules with lower caps.
//   - Essential 50K $159 (first-3 cap $1,250), Prime 50K $229 with tiered caps, Instant first-3 caps one step lower, Instant out of
//     the bundle, new resets (about 70% of the price).
//   - Every funded rule set: each payout takes at most 50% of the account's profit (funded.profitPct, rules.payoutQuote).
//   - Add-ons: Free Reset and Daily Payouts retired (forSale: false, definitions kept: accounts that bought them keep them);
//     Keep 100% on every plan with a percent per plan (addons.split100.pctBy).
// Only what changes is touched: everything else in the catalog (promos, platforms, conduct rules, descriptions of other add-ons, any
// owner edit) is kept as it is. Accounts already sold keep their rule snapshot (accounts.rs) and fees (accounts.fees), so nothing
// changes for them.
// Runs once: kv KEY is claimed before anything changes (two servers starting together during a deploy: only one applies it), and is
// never released after the catalog was saved, so a later owner edit (or a rollback) is never overwritten on the next start. If the
// change fails before saving, the claim is given back so the next start tries again.
// Rolling back: Back Office › Catalog › Changes and Publishing › Version History keeps the catalog from before this update (an
// entry is added for it when the history does not have it yet) and the new one.
const db = require('./db');
const core = require('./core');
const KEY = 'migr.lineup2027.v1';
const SIZES = [25000, 50000, 100000, 150000];
const STALE_MS = 10 * 60 * 1000; // a claim with no saved version older than this is from a server that stopped part way

// Prices, resets and activation fees (whole dollars). Resets are about 70% of the price; the floor is half the price.
const PRICE = {
  starter: { price: [49, 79, 129, 179], reset: [35, 55, 90, 125], activation: [129, 149, 199, 249] },
  essential: { price: [99, 159, 239, 329], reset: [69, 111, 169, 229] },
  prime: { price: [149, 229, 339, 449], reset: [105, 160, 239, 315] },
  instant: { price: [349, 499, 669, 829] }
};
// Payout caps: first 3 payouts, payout 4 onward, and the total paid before the live review (lifetime).
// Starter (owner): first 3 $500 / $1,000 / $1,500 / $2,000. Later payouts follow the report's tiering of one step up per size
// (as Instant: +$250 at 25K, +$500 above), and the live-review total is Essential's scaled by the later-cap ratio.
const CAPS = {
  starter: { first: [500, 1000, 1500, 2000], later: [750, 1500, 2000, 2500], lifetime: [3750, 7500, 10000, 12500] },
  essential: { first: [750, 1250, 2000, 2500], later: [1000, 2000, 2500, 3000], lifetime: [5000, 10000, 12500, 15000] },
  prime: { first: [1000, 1750, 2500, 3000], later: [1500, 2500, 3000, 3500], lifetime: [7500, 12500, 15000, 17500] },
  instant: { first: [750, 1500, 2000, 2500], later: [1000, 2000, 2500, 3000], lifetime: [5000, 10000, 12500, 15000] }
};
const PROFIT_PCT = 50;
// Keep 100%: a percent of the size price per plan (the add-on's own pct stays as the default for any other plan)
const KEEP_PCT = { starter: 20, essential: 20, prime: 15, instant: 25 };
const RETIRE = ['reset', 'daily'];
const STARTER = { id: 'starter', name: 'Starter Plan', short: 'Starter', kind: 'evaluation', badge: 'Lowest Upfront Price',
  desc: 'The lowest price to start. A one-time activation fee only when you pass.' };

const clone = (x) => JSON.parse(JSON.stringify(x));
const alreadyDone = (c) => !!((c.plans || []).some((p) => p.id === 'starter') && c.addons && c.addons.split100 && c.addons.split100.pctBy && typeof c.addons.split100.pctBy === 'object');
const at = (arr, size) => arr[SIZES.indexOf(Number(size))];

// The new catalog (a copy) from the current one, and a list of what changed; null when there is nothing to do
// notes: everything it drops or overwrites that was not the launch value (owner edits, scheduled prices, compare-at prices,
// descriptions), kept in the kv record, the audit entry and the Versions entry, so nothing is lost without a trace.
function buildCatalog(old, now = new Date()) {
  const cat = clone(old); const did = []; const notes = [];
  const P26 = require('./plans2026');
  const planOf = (id) => (cat.plans || []).find((p) => p.id === id);
  const ess = planOf('essential');
  if (!ess) return null;
  // already the 2027 lineup (Starter is there and Keep 100% has its per-plan prices): done, never applied again over later edits
  if (alreadyDone(old)) return null;
  cat.planRules = cat.planRules || {};

  // ---- Starter: Essential's rule sets at each size (evaluation and funded), with its own caps; listed first
  if (!planOf('starter')) {
    const sp = Object.assign(clone(ess), STARTER, { active: true, addons: [], bundleOff: undefined });
    delete sp.bundleOff;
    sp.sizes = SIZES.filter((s) => (ess.sizes || []).some((z) => z.size === s)).map((s) => ({ size: s, price: at(PRICE.starter.price, s), activation: at(PRICE.starter.activation, s), reset: at(PRICE.starter.reset, s), floor: Math.round(at(PRICE.starter.price, s) / 2) }));
    cat.plans = [sp].concat(cat.plans.filter((p) => p.id !== 'starter'));
    cat.planRules.starter = {};
    for (const z of sp.sizes) { const src = (cat.planRules.essential || {})[z.size]; if (src) cat.planRules.starter[z.size] = Object.assign(clone(src), { version: 1 }); }
    did.push('starter');
  }
  // the x copy the Catalog page keeps (sort order, slugs): Starter first
  if (cat.x && cat.x.plans) { const xp = cat.x.plans; xp.starter = Object.assign({ slug: 'starter', billing: 'one-time', status: 'live' }, xp.starter || {}, { sort: 1 }); let k = 2; for (const p of cat.plans) if (p.id !== 'starter' && xp[p.id]) xp[p.id].sort = k++; }

  // ---- prices, resets, floors, activation fees
  for (const [pid, pr] of Object.entries(PRICE)) {
    const p = planOf(pid); if (!p) continue;
    const launch = (P26.PRICE || {})[pid] || null;
    for (const z of p.sizes || []) { const i = SIZES.indexOf(Number(z.size)); if (i < 0) continue;
      // an owner's price, reset or activation fee that differed from the launch value is overwritten: noted
      if (launch && (Number(z.price) !== launch.price[i] || (z.reset != null && Number(z.reset) !== launch.reset[i]) || Number(z.activation || 0) !== 0)) notes.push({ what: 'price overwritten', plan: pid, size: z.size, was: { price: z.price, reset: z.reset == null ? null : z.reset, activation: z.activation || 0 } });
      z.price = pr.price[i]; z.floor = Math.round(pr.price[i] / 2); z.activation = pr.activation ? pr.activation[i] : 0;
      if (pr.reset) z.reset = pr.reset[i]; else delete z.reset;
      // A scheduled price: one already in force was the old effective price, so it goes (noted). One still to come is kept when it
      // fits the new lineup (at or above the new floor); otherwise it goes too (noted).
      if (z.sched && z.sched.price) { const when = new Date(z.sched.at); const ok = when > now && Number(z.sched.price) >= z.floor;
        if (!ok) { notes.push({ what: when > now ? 'scheduled price dropped (below the new floor)' : 'scheduled price already in force replaced', plan: pid, size: z.size, sched: z.sched }); delete z.sched; } else notes.push({ what: 'scheduled price kept', plan: pid, size: z.size, sched: z.sched }); } else delete z.sched;
      if (z.compare && !(Number(z.compare) > z.price)) { notes.push({ what: 'compare-at price dropped (not above the new price)', plan: pid, size: z.size, compare: z.compare }); delete z.compare; } }
  }
  did.push('prices');
  // the Catalog page's own copy of prices and fees (x.plans[...].sizes, x.fees) follows, so a draft opened later shows the same numbers
  if (cat.x) { for (const [pid, pr] of Object.entries(PRICE)) { const xs = (((cat.x.plans || {})[pid]) || {}).sizes; if (xs) for (const s of SIZES) { if (!xs[s]) continue; xs[s].price = at(pr.price, s); xs[s].floor = Math.round(at(pr.price, s) / 2); xs[s].act = pr.activation ? at(pr.activation, s) : 0; xs[s].rst = pr.reset ? at(pr.reset, s) : null; const zl = ((planOf(pid) || {}).sizes || []).find((y) => y.size === s); if (zl && zl.sched) xs[s].sched = clone(zl.sched); else delete xs[s].sched; }
    const xf = ((cat.x.fees || {})[pid]); if (xf) for (const s of SIZES) { if (!xf[s]) continue; xf[s].activation = pr.activation ? at(pr.activation, s) : 0; if (pr.reset) xf[s].reset = at(pr.reset, s); } } }

  // ---- funded rules: tiered caps and the 50%-of-profit limit, on every plan and size
  for (const pid of Object.keys(CAPS)) {
    const p = planOf(pid); if (!p) continue;
    for (const z of p.sizes || []) { const rs = (cat.planRules[pid] || {})[z.size]; if (!rs || !rs.funded) continue; const c = CAPS[pid];
      { const was = rs.funded.cap || {}; let l0 = null; try { if (pid !== 'starter') l0 = P26.rulesFor(pid, z.size).funded.cap; } catch (e) { l0 = null; }
        if (l0 && JSON.stringify({ first: was.first, later: was.later, lifetime: was.lifetime }) !== JSON.stringify(l0)) notes.push({ what: 'payout caps overwritten', plan: pid, size: z.size, was }); }
      rs.funded.cap = { first: at(c.first, z.size), later: at(c.later, z.size), lifetime: at(c.lifetime, z.size) };
      rs.funded.profitPct = PROFIT_PCT;
      rs.version = (Number(rs.version) || 1) + (pid === 'starter' && did.includes('starter') ? 0 : 1); }
  }
  did.push('caps');
  // the older shared blocks (fallbacks some screens read): Essential's caps for evaluations, Instant's for Instant
  for (const s of SIZES) {
    if (cat.fundedCaps && cat.fundedCaps[s]) cat.fundedCaps[s] = { first: at(CAPS.essential.first, s), later: at(CAPS.essential.later, s), lifetime: at(CAPS.essential.lifetime, s) };
    if (cat.instantCaps && cat.instantCaps[s]) cat.instantCaps[s] = { first: at(CAPS.instant.first, s), later: at(CAPS.instant.later, s), lifetime: at(CAPS.instant.lifetime, s) };
  }

  // ---- add-ons: retire Free Reset and Daily Payouts (kept, not for sale); Keep 100% on every plan, priced per plan
  cat.addons = cat.addons || {};
  for (const id of RETIRE) if (cat.addons[id]) { cat.addons[id] = Object.assign({}, cat.addons[id], { forSale: false }); did.push('retire:' + id); }
  const k = cat.addons.split100 || { name: 'Keep 100%', desc: 'Keep 100% of your profit on your first 3 payouts instead of 90%.', pct: 25 };
  // its description follows the new wording only when it is still the one the Keep 100% update wrote; an owner's own text is kept
  const KDESC = [require('./keep100').DEF.desc, 'Keep 100% of your profit on your first 3 payouts instead of 90%.'];
  const desc = !k.desc || KDESC.includes(k.desc) ? 'Keep 100% of your profit on your first 3 payouts.' : k.desc; if (desc === k.desc && k.desc) notes.push({ what: 'Keep 100% description kept (owner text)', desc: k.desc });
  if (k.pctBy) notes.push({ what: 'Keep 100% per-plan prices overwritten', was: k.pctBy });
  cat.addons.split100 = Object.assign({}, k, { desc, pctBy: Object.assign({}, KEEP_PCT) });
  for (const p of cat.plans) { if (!KEEP_PCT[p.id]) continue; p.addons = (p.addons || []).filter((x) => !RETIRE.includes(x)); if (!p.addons.includes('split100')) p.addons.push('split100'); }
  // the Catalog page's add-on copy (x.addons): retired ones show as Retired
  if (cat.x && Array.isArray(cat.x.addons)) cat.x.addons = cat.x.addons.map((a) => (RETIRE.includes(a.id) ? Object.assign({}, a, { status: 'retired' }) : a));
  did.push('keep100');

  // ---- Instant leaves the bundle (owner agreed); its other bundle switches stay as they are
  const ip = planOf('instant'); if (ip) { ip.bundleOff = Object.assign({}, ip.bundleOff, { tier: true }); if (cat.x && cat.x.plans && cat.x.plans.instant) cat.x.plans.instant.bundles = Object.assign({}, cat.x.plans.instant.bundles, { tier: false }); did.push('instantBundleOff'); }

  // ---- descriptions that the new plan made untrue ("the lowest price")
  if (/lowest price/i.test(ess.desc || '')) { notes.push({ what: 'Essential description replaced', was: ess.desc }); ess.desc = 'No activation fee. A daily loss limit that pauses the day, never ends it.'; did.push('essentialDesc'); }

  cat.version = (old.version || 1) + 1;
  return { cat, did, notes };
}

const stamp = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
async function run() {
  // claimed first, so two servers starting together (a deploy) apply it once; given back only if nothing was saved
  const mine = { at: new Date().toISOString(), started: true };
  let claim = await db.one('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k', [KEY, JSON.stringify(mine)]);
  // a claim left by a server that stopped part way (started, no version saved, older than STALE_MS) can be taken over, by one
  // server only (the update matches the old claim exactly)
  if (!claim) { const cur = await db.one('SELECT v FROM kv WHERE k=$1', [KEY]); const v = (cur && cur.v) || {};
    if (v.started && v.version == null && !v.skipped && Date.now() - Date.parse(v.at || 0) > STALE_MS) claim = await db.one("UPDATE kv SET v=$2 WHERE k=$1 AND v->>'at'=$3 AND NOT (v ? 'version') RETURNING k", [KEY, JSON.stringify(Object.assign({}, mine, { retried: v.at })), String(v.at)]); }
  if (!claim) return false;
  let saved = false;
  try {
    const old = await core.catalog(true); const got = buildCatalog(old);
    if (!got) { await db.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify({ at: new Date().toISOString(), version: old.version || 1, skipped: alreadyDone(old) ? 'the catalog already has the 2027 lineup' : 'no Essential plan in the catalog' })]); return false; }
    const { cat, did, notes } = got;
    await core.saveCatalog(cat, null); saved = true;
    const vk = await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); let vers = (vk && vk.v) || [];
    // the catalog from before, so Catalog › Versions can roll back to it even when the history does not have that version yet
    if (!vers.some((x) => x && Number(x.v) === Number(old.version || 1) && x.cat)) vers = [{ v: old.version || 1, text: 'Catalog before the 2027 lineup (kept for roll back)', who: 'System update', when: stamp(), count: 0, cat: old }].concat(vers.filter((x) => !(x && Number(x.v) === Number(old.version || 1))));
    const entry = { v: cat.version, text: '2027 lineup: Starter plan with activation fee, new prices and caps, 50% of profit per payout, Keep 100% on all plans, Free Reset and Daily Payouts retired' + (notes.length ? ` (${notes.length} earlier setting${notes.length > 1 ? 's' : ''} overwritten or dropped: see notes)` : ''), who: 'System update', when: stamp(), count: did.length, notes, cat };
    await db.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([entry].concat(vers).slice(0, 30))]);
    // a draft started from the old catalog would bring the old lineup back on publish: set aside by the Catalog page (Older Draft Set
    // Aside), and loading it brings back only its own changes
    await db.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify({ at: new Date().toISOString(), from: old.version || 1, version: cat.version, did, notes })]);
    await core.audit(null, 'catalog.lineup2027', 'catalog', { from: old.version || 1, version: cat.version, did, notes });
    return true;
  } catch (e) {
    // nothing saved: the next start tries again. Saved: the claim stays (never applied twice), the error is logged by the caller.
    if (!saved) await db.q('DELETE FROM kv WHERE k=$1', [KEY]).catch(() => {});
    throw e;
  }
}
// One-off backfill (reviewer, Dec 2026): an account with no saved fees (accounts.fees) gets the fees it was sold with, from the
// record of its sale: its order line (unit price, activation fee and reset price, as priceCart saved them), or for a funded account
// opened from an evaluation, that evaluation's saved fees. With neither, it is skipped and listed (kv FEES_KEY, audit), never
// guessed from today's catalog. Only rows still without fees are written, so it is safe to run again and from two servers at once.
const FEES_KEY = 'migr.feesbackfill.v1';
async function backfillFees() {
  const rows = await db.all('SELECT a.id, a.plan, a.size, a.parent_id, o.items FROM accounts a LEFT JOIN orders o ON o.id=a.order_id WHERE a.fees IS NULL ORDER BY a.created_at');
  const filled = []; const skipped = [];
  for (const a of rows) {
    const line = Array.isArray(a.items) ? a.items.find((it) => it && it.plan === a.plan && Number(it.size) === Number(a.size) && it.unit != null && it.activation != null && it.reset != null) : null;
    let fees = line ? { price: Number(line.unit), activation: Number(line.activation), reset: Number(line.reset) } : null; let from = line ? 'order line' : '';
    if (!fees && a.parent_id) { const p = await db.one('SELECT fees FROM accounts WHERE id=$1', [a.parent_id]); if (p && p.fees) { fees = p.fees; from = 'evaluation ' + a.parent_id; } }
    if (!fees) { skipped.push(a.id); continue; }
    if (await db.one('UPDATE accounts SET fees=$2 WHERE id=$1 AND fees IS NULL RETURNING id', [a.id, JSON.stringify(fees)])) filled.push({ id: a.id, from });
  }
  // kv and audit only when something changed: an account filled, or a different list of accounts that could not be filled
  const prev = ((await db.one('SELECT v FROM kv WHERE k=$1', [FEES_KEY])) || {}).v || {};
  if (filled.length || JSON.stringify(skipped) !== JSON.stringify(prev.skipped || [])) {
    await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [FEES_KEY, JSON.stringify({ at: new Date().toISOString(), filled: filled.length, skipped })]);
    await core.audit(null, 'accounts.fees_backfill', 'accounts', { filled: filled.slice(0, 200), filledCount: filled.length, skipped: skipped.slice(0, 500), skippedCount: skipped.length });
  }
  return { filled, skipped };
}
module.exports = { run, buildCatalog, backfillFees, FEES_KEY, KEY, STALE_MS, PRICE, CAPS, KEEP_PCT, PROFIT_PCT, RETIRE, SIZES };

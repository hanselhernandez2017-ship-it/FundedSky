// One-time catalog update (Dec 2026, owner decision): FundedSky becomes a perps prop firm (docs/plans/perps-conversion.md,
// summary in docs/plans-perps.md). For NEW purchases only:
//   - the perps plans Sprint, Classic (Recommended) and Wide go in first, with their rule sets (planRules, mode 'perps'), the add-ons
//     90% Split (split90) and Fee Back (feeBack), and the per-trader caps (traderCaps); all trade on FundedSky Trade
//   - every futures plan (Starter, Essential, Prime, Instant) is retired: active false, nothing else about it changes
//   - Keep 100% (split100) is retired too (forSale: false, taken off the retired plans, which the Back Office publish check
//     requires); Free Reset and Daily Payouts stay retired. Definitions are kept: accounts that bought them still read them.
//   - the older shared blocks (evalRules, fundedCaps, evalCommon, fundedCommon) carry Classic's numbers at every perps size, so the
//     Back Office publish check finds a rule set and payout limits for every size; sizes only the futures plans had (150K) keep theirs
// Accounts already sold keep their rule snapshot (accounts.rs) and fees (accounts.fees). An account still without a snapshot gets one
// from the catalog before the update, in the same transaction, so nothing changes for it either.
// Saved directly, not through core.saveCatalog: its syncPhases would copy the changed shared values (evalRules, fundedCommon...)
// into the retired plans' rule sets.
// Runs once: kv KEY is claimed before anything changes (two servers starting together during a deploy: only one applies it) and is
// never released after the catalog was saved, so a later owner edit (or a roll back) is never overwritten. If the change fails
// before saving, the claim is given back so the next start tries again; a claim left by a server that stopped part way is taken over
// after STALE_MS.
// Rolling back: Back Office › Catalog › Changes and Publishing › Version History has the catalog from before and the new one.
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const C = require('./catalog');
const KEY = 'migr.lineupperps.v1';
const STALE_MS = 10 * 60 * 1000;
const RETIRED_ADDONS = ['split100', 'reset', 'daily'];

const clone = (x) => JSON.parse(JSON.stringify(x));
const alreadyDone = (c) => C.isPerpsCatalog(c);

// The new catalog (a copy) from the current one, with what changed (did) and what it overwrote (notes); null when already perps
function buildCatalog(old) {
  if (!old || !Array.isArray(old.plans) || alreadyDone(old)) return null;
  const cat = clone(old); const did = []; const notes = [];
  const fresh = C.perpsPlans(); const ids = C.PERPS_IDS;

  // ---- retire every plan that is not a perps plan (the futures lineup); only active changes
  const retired = [];
  for (const p of cat.plans) if (!ids.includes(p.id) && p.active !== false) { p.active = false; retired.push(p.id); }
  if (retired.length) did.push('retire:' + retired.join(','));

  // ---- the perps plans, first and in sale order (one with the same id already there is replaced: noted)
  for (const p of cat.plans) if (ids.includes(p.id)) notes.push({ what: 'plan replaced', plan: p.id, was: p });
  cat.plans = fresh.concat(cat.plans.filter((p) => !ids.includes(p.id)));
  cat.planRules = cat.planRules || {};
  for (const id of ids) { if (cat.planRules[id]) notes.push({ what: 'rule sets replaced', plan: id, was: cat.planRules[id] }); cat.planRules[id] = {}; for (const s of C.SIZES) cat.planRules[id][s] = C.perpsRules(id, s); }
  did.push('plans:' + ids.join(','));

  // ---- add-ons: Keep 100%, Free Reset, Daily Payouts retired (kept, not for sale, off every plan); 90% Split and Fee Back in
  cat.addons = cat.addons || {};
  for (const id of RETIRED_ADDONS) if (cat.addons[id] && cat.addons[id].forSale !== false) { cat.addons[id] = Object.assign({}, cat.addons[id], { forSale: false }); did.push('retire:' + id); }
  for (const p of cat.plans) if (!ids.includes(p.id) && Array.isArray(p.addons) && p.addons.some((x) => RETIRED_ADDONS.includes(x))) p.addons = p.addons.filter((x) => !RETIRED_ADDONS.includes(x));
  for (const [id, def] of Object.entries(C.PERPS_ADDONS)) { if (cat.addons[id]) notes.push({ what: 'add-on replaced', addon: id, was: cat.addons[id] }); cat.addons[id] = clone(def); }
  did.push('addons');
  if (cat.traderCaps) notes.push({ what: 'trader caps replaced', was: cat.traderCaps });
  cat.traderCaps = Object.assign({}, C.TRADER_CAPS);

  // ---- the older shared blocks: Classic's numbers at every perps size; a size only the futures plans have keeps its own
  const B = C.classicBlocks();
  cat.evalRules = Object.assign({}, cat.evalRules, B.evalRules);
  cat.fundedCaps = Object.assign({}, cat.fundedCaps, B.fundedCaps);
  cat.evalCommon = B.evalCommon; cat.fundedCommon = B.fundedCommon;
  did.push('sharedBlocks');

  // ---- the Catalog page's own copy (x), when there is one: perps plans first and live, the retired plans hidden, retired add-ons
  if (cat.x && typeof cat.x === 'object') {
    if (cat.x.plans && typeof cat.x.plans === 'object') { const xp = cat.x.plans;
      fresh.forEach((p, i) => { xp[p.id] = { slug: p.id, billing: 'one-time', status: 'live', sort: i + 1, bundles: { tier: true }, sizes: Object.fromEntries(p.sizes.map((z) => [z.size, { compare: null, floor: z.floor, sched: null, price: z.price, act: 0, rst: null }])) }; });
      let k = fresh.length + 1; for (const p of cat.plans) if (!ids.includes(p.id) && xp[p.id]) { xp[p.id].sort = k++; if (retired.includes(p.id)) xp[p.id].status = 'hidden'; } }
    if (cat.x.fees && typeof cat.x.fees === 'object') for (const p of fresh) cat.x.fees[p.id] = Object.fromEntries(p.sizes.map((z) => [z.size, { activation: 0 }]));
    if (Array.isArray(cat.x.addons)) cat.x.addons = cat.x.addons.map((a) => (a && RETIRED_ADDONS.includes(a.id) ? Object.assign({}, a, { status: 'retired' }) : a));
  }

  cat.version = (Number(old.version) || 1) + 1;
  return { cat, did, notes, retired };
}

const stamp = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
async function run() {
  // claimed first, so two servers starting together (a deploy) apply it once; given back only if nothing was saved
  const mine = { at: new Date().toISOString(), started: true };
  let claim = await db.one('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k', [KEY, JSON.stringify(mine)]);
  // a claim left by a server that stopped part way (started, nothing saved, older than STALE_MS) is taken over by one server only
  if (!claim) { const cur = await db.one('SELECT v FROM kv WHERE k=$1', [KEY]); const v = (cur && cur.v) || {};
    if (v.started && v.version == null && !v.skipped && Date.now() - Date.parse(v.at || 0) > STALE_MS) claim = await db.one("UPDATE kv SET v=$2 WHERE k=$1 AND v->>'at'=$3 AND NOT (v ? 'version') RETURNING k", [KEY, JSON.stringify(Object.assign({}, mine, { retried: v.at })), String(v.at)]); }
  if (!claim) return false;
  let saved = false;
  try {
    const got = await db.tx(async (c) => {
      // the catalog row is locked for the whole change, so a Back Office publish at the same moment waits for it
      const old = (await c.one('SELECT data FROM catalog WHERE id=1 FOR UPDATE')).data; const b = buildCatalog(old);
      if (!b) { await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify({ at: new Date().toISOString(), version: Number(old && old.version) || 1, skipped: alreadyDone(old) ? 'the catalog already sells the perps plans' : 'no catalog plans' })]); return null; }
      const { cat, did, notes, retired } = b;
      // accounts still without a rule snapshot keep the rules they were sold under (the catalog before this update)
      const loose = await c.all('SELECT id, plan, size FROM accounts WHERE rs IS NULL');
      for (const a of loose) await c.q('UPDATE accounts SET rs=$2 WHERE id=$1 AND rs IS NULL', [a.id, R.snapshot(old, a.plan, a.size)]);
      if (loose.length) did.push('snapshots:' + loose.length);
      await c.q('UPDATE catalog SET data=$1, updated_by=NULL, updated_at=now() WHERE id=1', [cat]);
      const vk = await c.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); let vers = (vk && Array.isArray(vk.v) && vk.v) || [];
      // the catalog from before, so Version History can roll back to it even when the history does not have that version yet
      const ov = Number(old.version) || 1;
      if (!vers.some((x) => x && Number(x.v) === ov && x.cat)) vers = [{ v: ov, text: 'Catalog before the perps plans (kept for roll back)', who: 'System update', when: stamp(), count: 0, cat: old }].concat(vers.filter((x) => !(x && Number(x.v) === ov)));
      const entry = { v: cat.version, text: 'Perps plans: Sprint, Classic and Wide on FundedSky Trade with 90% Split and Fee Back; futures plans and Keep 100% retired' + (notes.length ? ` (${notes.length} earlier setting${notes.length > 1 ? 's' : ''} replaced: see notes)` : ''), who: 'System update', when: stamp(), count: did.length, notes, cat };
      await c.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([entry].concat(vers).slice(0, 30))]);
      const rec = { at: new Date().toISOString(), from: ov, version: cat.version, did, retired, notes: notes.map((n) => ({ what: n.what, plan: n.plan, addon: n.addon })) };
      await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(rec)]);
      await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['catalog.lineupperps', 'catalog', rec]);
      return rec;
    });
    if (!got) return false;
    saved = true;
    // the cached catalog and the home page follow at once (as core.saveCatalog does)
    await core.catalog(true);
    try { require('./landing').clear(); } catch (e) { /* the home page refreshes on its own within 30 seconds */ }
    return true;
  } catch (e) {
    // nothing saved (the transaction rolled back): the next start tries again. Saved: the claim stays, the caller logs the error.
    if (!saved) await db.q('DELETE FROM kv WHERE k=$1', [KEY]).catch(() => {});
    throw e;
  }
}
// The catalog sells perps, or the update already ran: the old futures one-time updates must not run any more
async function done() {
  const k = await db.one('SELECT v FROM kv WHERE k=$1', [KEY]);
  if (k && k.v && (k.v.version != null || k.v.skipped)) return true;
  return alreadyDone(await core.catalog(true));
}
module.exports = { run, done, buildCatalog, alreadyDone, KEY, STALE_MS, RETIRED_ADDONS };

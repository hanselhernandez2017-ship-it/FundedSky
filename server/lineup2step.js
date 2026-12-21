// One-time catalog update (Dec 21 2026, owner decision; docs/plans/two-step-plan.md sections 1 and 6, lane twostep-catalog):
//   - the three two-step plans Starter 2-Step (sprint2), Classic 2-Step (classic2) and Pro 2-Step (wide2) go in as DRAFT (active false,
//     draft true): saved and checked by the Back Office, never sold, not in /api/catalog or priceCart until staff set them Live.
//     Their rule sets (planRules[id][size] = { version, mode, steps: 2, eval, eval2, funded }) come from server/catalog.js.
//   - the three one-step plans get their family and step type (family = own id, steps 1) and the new display names Starter / Classic /
//     Pro (ids unchanged), but only while a plan still has its old default names; names staff changed are kept and listed in the notes.
// Nothing else changes: prices and rules of the one-step plans, add-ons, promos, accounts and their snapshots are untouched.
// A plan or rule set already there under a two-step id is kept as it is (noted), never replaced.
// Runs once, in ONE transaction: the catalog row is locked, then kv KEY is claimed; a failure rolls the claim back with everything else,
// so the next start tries again. A catalog that does not sell perps yet (server/lineupperps.js has not run) is left alone, unclaimed.
// A fresh database already starts with these plans (catalog.js DEFAULT_CATALOG): the claim records "skipped", nothing is saved.
// Rolling back: Back Office › Catalog › Changes and Publishing › Version History has the catalog from before and the new one.
const db = require('./db');
const core = require('./core');
const C = require('./catalog');
const KEY = 'migr.lineup2step.v1';

const clone = (x) => JSON.parse(JSON.stringify(x));

// The new catalog (a copy) from the current one, with what changed (did) and what was kept (notes); null when nothing changes
function buildCatalog(old) {
  if (!old || !Array.isArray(old.plans) || !C.isPerpsCatalog(old)) return null;
  const cat = clone(old); const did = []; const notes = [];
  cat.planRules = cat.planRules || {};

  // ---- one-step plans: family and step type; the new names only over the old default names
  for (const p of cat.plans) {
    if (!p || !C.PERPS_IDS.includes(p.id)) continue;
    const ch = [];
    if (p.family == null) { p.family = p.id; ch.push('family'); }
    if (p.steps == null) { p.steps = 1; ch.push('steps'); }
    const was = C.OLD_NAMES[p.id]; const now = C.PERPS[p.id];
    if (p.name === was.name && p.short === was.short) { if (p.name !== now.name || p.short !== now.short) { p.name = now.name; p.short = now.short; ch.push('name'); } }
    else if (p.name !== now.name || p.short !== now.short) notes.push({ what: 'name kept (changed by staff)', plan: p.id, name: p.name, short: p.short });
    if (ch.length) did.push(p.id + ':' + ch.join('+'));
  }

  // ---- the retired futures plan "starter" shared the new Starter name: label it, only while it still has its default name
  for (const p of cat.plans) {
    if (!p || p.id !== 'starter' || p.active) continue;
    if (p.name === 'Starter Plan' && (p.short == null || p.short === 'Starter')) { p.name = 'Starter (Futures) Plan'; p.short = 'Starter (Futures)'; did.push('starter:retired-name'); }
  }

  // ---- two-step plans, as Draft, right after the last one-step perps plan (sale order)
  const add = [];
  for (const np of C.twoStepPlans()) {
    if (cat.plans.some((p) => p && p.id === np.id)) { notes.push({ what: 'plan kept (already there)', plan: np.id }); continue; }
    if (cat.planRules[np.id]) notes.push({ what: 'rule sets kept (already there)', plan: np.id });
    else { cat.planRules[np.id] = {}; for (const s of C.SIZES) cat.planRules[np.id][s] = C.twoStepRules(np.id, s); }
    add.push(np);
  }
  if (add.length) {
    let at = -1; cat.plans.forEach((p, i) => { if (p && C.PERPS_IDS.includes(p.id)) at = i; });
    cat.plans.splice(at + 1, 0, ...add);
    did.push('draft:' + add.map((p) => p.id).join(','));
    // the Catalog page's own copy (x), when there is one: Draft status, sorted after the plans it has
    if (cat.x && typeof cat.x === 'object') {
      if (cat.x.plans && typeof cat.x.plans === 'object') { const xp = cat.x.plans; let k = Math.max(0, ...Object.values(xp).map((v) => Number(v && v.sort) || 0)) + 1;
        for (const p of add) if (!xp[p.id]) xp[p.id] = { slug: p.id, billing: 'one-time', status: 'draft', sort: k++, bundles: { tier: true }, sizes: Object.fromEntries(p.sizes.map((z) => [z.size, { compare: null, floor: z.floor, sched: null, price: z.price, act: 0, rst: null }])) }; }
      if (cat.x.fees && typeof cat.x.fees === 'object') for (const p of add) if (!cat.x.fees[p.id]) cat.x.fees[p.id] = Object.fromEntries(p.sizes.map((z) => [z.size, { activation: 0 }]));
    }
  }
  if (!did.length) return null;
  cat.version = (Number(old.version) || 1) + 1;
  return { cat, did, notes, added: add.map((p) => p.id) };
}

const stamp = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
// -> the record kept in kv KEY when this run applied it (or recorded a skip), null when it had already run or the catalog is not perps yet
async function run() {
  const got = await db.tx(async (c) => {
    // the catalog row first (a Back Office publish or a second server at the same moment waits), then the claim, in this transaction
    const row = await c.one('SELECT data FROM catalog WHERE id=1 FOR UPDATE');
    const old = row && row.data;
    if (!old || !C.isPerpsCatalog(old)) return null;
    const claim = await c.one('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k', [KEY, JSON.stringify({ at: new Date().toISOString(), started: true })]);
    if (!claim) return null;
    const b = buildCatalog(old); const ov = Number(old.version) || 1;
    if (!b) { const rec = { at: new Date().toISOString(), version: ov, skipped: 'the catalog already has the two-step plans and the plan names' }; await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(rec)]); return rec; }
    const { cat, did, notes, added } = b;
    await c.q('UPDATE catalog SET data=$1, updated_by=NULL, updated_at=now() WHERE id=1', [cat]);
    const vk = await c.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); let vers = (vk && Array.isArray(vk.v) && vk.v) || [];
    // the catalog from before, so Version History can roll back to it even when the history does not have that version yet
    if (!vers.some((x) => x && Number(x.v) === ov && x.cat)) vers = [{ v: ov, text: 'Catalog before the two-step plans (kept for roll back)', who: 'System update', when: stamp(), count: 0, cat: old }].concat(vers.filter((x) => !(x && Number(x.v) === ov)));
    const names = added.map((id) => C.displayName(id, { cat }));
    const text = (added.length ? `Two-step plans added as Draft, not sold: ${names.join(', ')}` : 'Plan families and step types')
      + (did.some((d) => /name/.test(d)) ? '; plan names Starter, Classic and Pro' : '') + (notes.length ? ` (${notes.length} kept as they were: see notes)` : '');
    const entry = { v: cat.version, text, who: 'System update', when: stamp(), count: did.length, notes, cat };
    await c.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([entry].concat(vers).slice(0, 30))]);
    const rec = { at: new Date().toISOString(), from: ov, version: cat.version, did, added, notes };
    await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(rec)]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['catalog.lineup2step', 'catalog', rec]);
    return rec;
  });
  if (got && got.version != null && !got.skipped) {
    // the cached catalog and the home page follow at once (as core.saveCatalog does)
    await core.catalog(true);
    try { require('./landing').clear(); } catch (e) { /* the home page refreshes on its own within 30 seconds */ }
  }
  return got;
}
module.exports = { run, buildCatalog, KEY };

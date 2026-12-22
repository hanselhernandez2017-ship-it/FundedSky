// One-time catalog update (owner decision, Dec 22 2026; docs/plans/perps-conversion.md "Owner decisions — readiness audit"):
// funded max loss trails the highest balance and locks at the starting balance, on every perps plan (1-Step and 2-Step).
//   - every saved perps rule set (planRules[plan][size]) gets funded.maxLossType 'trailing_lock' (rules.js perpsRules reads it).
//     A funded block staff already set to a type (static or trailing_lock) is kept as it is and listed in the notes.
//   - nothing else changes. Accounts keep their purchase snapshot (accounts.rs, trade_accounts.rules): only evaluations and funded
//     accounts bought after this run trail. An evaluation bought before keeps the static funded max loss it was sold with.
// Runs once, in ONE transaction: the catalog row is locked, then kv KEY is claimed (a failure rolls both back; the next start tries
// again). A catalog that does not sell perps yet is left alone, unclaimed. A fresh database already has it (catalog.js DEFAULT_CATALOG):
// the claim records "skipped". Roll back: Back Office › Catalog › Changes and Publishing › Version History has the catalog from before.
const db = require('./db');
const core = require('./core');
const C = require('./catalog');
const KEY = 'migr.fundedtrail.v1';
const clone = (x) => JSON.parse(JSON.stringify(x));

// The new catalog (a copy) and what changed, or null when nothing changes
function buildCatalog(old) {
  if (!old || !Array.isArray(old.plans) || !C.isPerpsCatalog(old)) return null;
  const cat = clone(old); const did = []; const notes = [];
  for (const [pid, bySize] of Object.entries(cat.planRules || {})) {
    if (!bySize || typeof bySize !== 'object') continue;
    for (const [size, o] of Object.entries(bySize)) {
      if (!o || typeof o !== 'object') continue;
      const perps = o.mode === 'perps' || (o.eval && o.eval.mode === 'perps') || (o.funded && o.funded.mode === 'perps');
      if (!perps || !o.funded || typeof o.funded !== 'object') continue;
      if (o.funded.maxLossType != null) { if (o.funded.maxLossType !== C.FUNDED_ML) notes.push({ what: 'max loss type kept (set by staff)', plan: pid, size: Number(size), type: o.funded.maxLossType }); continue; }
      o.funded.maxLossType = C.FUNDED_ML; did.push(pid + ':' + size);
    }
  }
  if (!did.length) return null;
  cat.version = (Number(old.version) || 1) + 1;
  return { cat, did, notes };
}

const stamp = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
// -> the record kept in kv KEY when this run applied it (or recorded a skip), null when it had already run or the catalog is not perps yet
async function run() {
  const got = await db.tx(async (c) => {
    const row = await c.one('SELECT data FROM catalog WHERE id=1 FOR UPDATE');
    const old = row && row.data;
    if (!old || !C.isPerpsCatalog(old)) return null;
    const claim = await c.one('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k', [KEY, JSON.stringify({ at: new Date().toISOString(), started: true })]);
    if (!claim) return null;
    const b = buildCatalog(old); const ov = Number(old.version) || 1;
    if (!b) { const rec = { at: new Date().toISOString(), version: ov, skipped: 'every perps funded rule set already has a max loss type' }; await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(rec)]); return rec; }
    const { cat, did, notes } = b;
    await c.q('UPDATE catalog SET data=$1, updated_by=NULL, updated_at=now() WHERE id=1', [cat]);
    const vk = await c.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); let vers = (vk && Array.isArray(vk.v) && vk.v) || [];
    if (!vers.some((x) => x && Number(x.v) === ov && x.cat)) vers = [{ v: ov, text: 'Catalog before the trailing funded max loss (kept for roll back)', who: 'System update', when: stamp(), count: 0, cat: old }].concat(vers.filter((x) => !(x && Number(x.v) === ov)));
    const entry = { v: cat.version, text: `Funded max loss: trailing, locks at the starting balance (${did.length} rule sets, new purchases only)` + (notes.length ? ` (${notes.length} kept as they were: see notes)` : ''), who: 'System update', when: stamp(), count: did.length, notes, cat };
    await c.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([entry].concat(vers).slice(0, 30))]);
    const rec = { at: new Date().toISOString(), from: ov, version: cat.version, did, notes };
    await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(rec)]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['catalog.fundedtrail', 'catalog', rec]);
    return rec;
  });
  if (got && got.version != null && !got.skipped) {
    await core.catalog(true);
    try { require('./landing').clear(); } catch (e) { /* the home page refreshes on its own within 30 seconds */ }
  }
  return got;
}
module.exports = { run, buildCatalog, KEY };

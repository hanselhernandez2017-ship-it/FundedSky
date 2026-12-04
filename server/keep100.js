// One-time catalog update (Dec 2026, owner approved): the Keep 100% add-on for the Instant plan. The trader keeps 100% of the profit
// on the first 3 payouts instead of 90%, then the plan's split (rules.KEEP100, written into each account's snapshot at purchase).
// Priced like the other add-ons: a share of the size price (pct 25, rounded to whole dollars as core.priceCart rounds every add-on).
// Adds only what is missing: an add-on 'split100' already in the catalog keeps its name, description and price as Back Office ›
// Catalog has them, and the Instant plan's add-on list is changed only if it does not list it yet. It runs once (kv KEY, claimed
// before the change), so removing the add-on from Instant in the Catalog later is never undone on the next start. Accounts already
// sold keep their rule snapshot. A catalog draft started from the previous version is set aside by the Catalog page (Older Draft
// Set Aside), and loading it brings back only its own changes, so it cannot drop the add-on.
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const KEY = 'migr.keep100.v1';
const DEF = { name: 'Keep 100%', desc: 'Keep 100% of your profit on your first 3 payouts instead of 90%.', pct: 25 };

// The catalog with Keep 100% added where it is missing (a copy), and what was added; null when nothing is missing
function addTo(old) {
  const cat = JSON.parse(JSON.stringify(old)); const id = R.KEEP100.id; const did = [];
  if (!cat.addons || !cat.addons[id]) { cat.addons = Object.assign({}, cat.addons, { [id]: Object.assign({}, DEF) }); did.push('addon'); }
  const ip = (cat.plans || []).find((p) => p.id === 'instant');
  if (ip && R.keep100Ok(ip) && !(ip.addons || []).includes(id)) { ip.addons = (ip.addons || []).concat([id]); did.push('instant'); }
  if (!did.length) return null;
  cat.version = (old.version || 1) + 1;
  return { cat, did };
}

async function run() {
  // claimed first, so two servers starting together (a deploy) add it once; given back if the change fails
  const claim = await db.one("INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k", [KEY, JSON.stringify({ at: new Date().toISOString(), started: true })]);
  if (!claim) return false;
  try {
    const old = await core.catalog(true); const got = addTo(old);
    if (!got) { await db.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify({ at: new Date().toISOString(), version: old.version || 1, added: [] })]); return false; }
    const { cat, did } = got;
    await core.saveCatalog(cat, null);
    const vk = await db.one("SELECT v FROM kv WHERE k='store.catalog.versions'"); const vers = (vk && vk.v) || [];
    const entry = { v: cat.version, text: 'Keep 100% add-on for the Instant plan', who: 'System update', when: new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }), count: did.length, cat };
    await db.q("INSERT INTO kv(k,v) VALUES('store.catalog.versions',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([entry].concat(vers).slice(0, 30))]);
    await db.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify({ at: new Date().toISOString(), version: cat.version, added: did })]);
    await core.audit(null, 'catalog.keep100', 'catalog', { version: cat.version, added: did });
    return true;
  } catch (e) { await db.q('DELETE FROM kv WHERE k=$1', [KEY]).catch(() => {}); throw e; }
}
module.exports = { run, addTo, KEY, DEF };

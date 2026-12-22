// One-time help-article update for the readiness-audit rules (owner, Dec 22 2026): funded max loss trails and locks at the starting
// balance, payouts at least 7 days apart, at most $20,000 per trader per month, and every paid payout starts a new payout window.
// Saved help articles (kv content.articles) that still EXACTLY match the text before this change (server/contenttrail-old.json)
// get the new built-in text from server/content-seed.json, matched by title. Anything staff edited is kept and listed in the report
// (kv migr.contenttrail.v1 and an audit entry 'content.fundedtrail'), so the owner can review it. The built-in course lessons need
// nothing here: they follow the seed until staff edit them (server/edu.js withSeed).
// Runs once: the claim is written in the same transaction as the change (a failed run is tried again on the next start). Without a
// saved article list (a fresh database reads the seed) the claim records "skipped".
const db = require('./db');
const EDU = require('./edu');
const KEY = 'migr.contenttrail.v1';
const same = (a, b) => EDU.canon(a) === EDU.canon(b);

// -> { value (the new list), rep { replaced, kept } } for a saved article list
function plan(stored, oldL, newL) {
  const rep = { replaced: [], kept: [] };
  const value = stored.map((s) => {
    if (!Array.isArray(s)) return s;
    const o = oldL.find((x) => x[1] === s[1]); const n = newL.find((x) => x[1] === s[1]); if (!o || !n) return s;
    if (same(s, o)) { rep.replaced.push(s[1]); return n; }
    if (!same(s, n)) rep.kept.push(s[1]);
    return s;
  });
  return { value, rep };
}
async function run() {
  const OLD = require('./contenttrail-old.json').articles; const NEW = require('./content-seed.json').articles;
  const got = await db.tx(async (c) => {
    const claim = await c.one('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING RETURNING k', [KEY, JSON.stringify({ at: new Date().toISOString(), started: true })]);
    if (!claim) return null;
    const row = await c.one("SELECT v FROM kv WHERE k='content.articles' FOR UPDATE");
    if (!row || !Array.isArray(row.v)) { const rec = { at: new Date().toISOString(), skipped: 'no saved help articles (the built-in text is read from the seed)' }; await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(rec)]); return rec; }
    const p = plan(row.v, OLD, NEW);
    if (p.rep.replaced.length) await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='content.articles'", [JSON.stringify(p.value)]);
    const rec = Object.assign({ at: new Date().toISOString() }, p.rep);
    await c.q('UPDATE kv SET v=$2 WHERE k=$1', [KEY, JSON.stringify(rec)]);
    await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['content.fundedtrail', 'content', JSON.stringify(rec)]);
    return rec;
  });
  if (got && !got.skipped) { try { require('./content').reset(); } catch (e) { /* the content cache refreshes on its own within 20 seconds */ } }
  return got;
}
module.exports = { run, plan, KEY };

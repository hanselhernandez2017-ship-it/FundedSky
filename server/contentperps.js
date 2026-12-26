// One-time content update for the perps conversion (Dec 2026, owner decision: "one-time update at deploy; staff-edited entries
// kept and listed"). Saved site content in kv content.* (help articles, support topics, the macro events calendar, rewards,
// sample competitions, the built-in education course) still holds the futures-era built-in text wherever staff never changed it.
// Each saved entry that EXACTLY matches the old futures default (server/perps-olddefaults.json, taken from git origin/main) is
// replaced by the new perps default from server/content-seed.json; anything staff edited or added is kept and listed in the
// report (kv migr.contentperps.v1 and an audit entry 'content.perps') so the owner can review it.
//
// - Lists are matched entry by entry: articles, topics and news by position in the old and new built-in lists (the perps lists
//   were written slot for slot), rewards and competitions by id. An old default with no new counterpart is removed.
// - A new help article or topic whose old counterpart staff edited or deleted is added at the end (the edited futures entry is kept
//   and listed), unless a kept article already has its title (then it is listed as skipped); a new news event or reward in that case is not added (listed as skipped): staff replace the calendar weekly, and
//   a reward staff removed is their pricing choice.
// - Competitions: the two old sample entries (C-08, C-09) are removed when unchanged (their status and player count are ignored:
//   the competitions code rewrites them) and no real (non-mock) account entered them.
// - The education course "pass-eval": the course card and its lessons change together, only when the card is the old default
//   and every lesson is still a built-in one (its text matches its hash, or the old default) in the old order.
// - Saved replies are handled by perpsw.macrosOnce (kv migr.supportmacros.perps.v1), not here.
// Runs once: the claim (kv migr.contentperps.v1) is written in the same transaction as the changes, so a failed run is tried
// again on the next start, a second run does nothing, and two servers starting together cannot both run it. Safe when keys are missing.
//
// legalOnce(): when the legal texts change (legaldocs.VERSION), the new version is
// recorded in Compliance > Legal Documents (kv list.docs) once (kv migr.legal.<version>): traders who must accept it (legal.js
// pending: terms and, for traders with a funded account, the Funded Trader Agreement, as the board's defaults say) are
// asked again on their dashboard before they can buy or request a payout. Funded accounts and their signed agreements
// (accounts.steps.agreement) are not touched.
const db = require('./db');
const EDU = require('./edu');

const KEY = 'migr.contentperps.v1';
// one claim per legal version, so a later VERSION is recorded once too (3.0 was claimed as migr.legalperps.v1)
const LEGAL_KEY = 'migr.legal.' + require('./legaldocs').VERSION;
const same = (a, b) => EDU.canon(a) === EDU.canon(b);
const SAMPLE_COMPS = ['C-08', 'C-09'];

// What to call an entry in the report
const LABEL = {
  articles: (a) => (Array.isArray(a) ? `${a[0]}: ${a[1]}` : String(a)),
  topics: (a) => String(a),
  news: (a) => (Array.isArray(a) ? `${a[0]} ${a[1]} ${a[2]}` : String(a)),
  rewards: (a) => (a && typeof a === 'object' ? `${a.id} ${a.n}` : String(a)),
  competitions: (a) => (a && typeof a === 'object' ? `${a.id} ${a.n}` : String(a))
};

// A list matched slot by slot (old[i] -> seed[i]; an old slot past the end of the new list is removed). Returns the new list and
// what happened to each entry.
// titleOf: an entry's title; a new default is never added beside a kept entry with the same title (listed as skipped instead)
function byPosition(stored, oldL, newL, label, addMissing, titleOf) {
  const rep = { replaced: [], removed: [], kept: [], skipped: [], added: [] }; const used = new Set(); const out = [];
  for (const s of stored) {
    const i = oldL.findIndex((o, k) => !used.has(k) && same(s, o));
    if (i >= 0) { used.add(i); if (i < newL.length) { out.push(newL[i]); if (!same(oldL[i], newL[i])) rep.replaced.push(label(newL[i])); } else rep.removed.push(label(s)); continue; }
    out.push(s); if (!newL.some((n) => same(n, s))) rep.kept.push(label(s));
  }
  // a new default whose old slot was edited or deleted by staff: added (help articles, topics: new perps content the edited futures
  // entry does not cover) or only listed (the news calendar, where staff replace the sample events every week)
  oldL.forEach((o, i) => { if (!used.has(i) && i < newL.length && !same(o, newL[i]) && !out.some((x) => same(x, newL[i]))) { if (addMissing && !(titleOf && out.some((x) => titleOf(x) === titleOf(newL[i])))) { out.push(newL[i]); rep.added.push(label(newL[i])); } else rep.skipped.push(label(newL[i])); } });
  // slots the new list has beyond the old one are new entries
  newL.slice(oldL.length).forEach((n) => { if (!out.some((x) => same(x, n))) { out.push(n); rep.added.push(label(n)); } });
  return { value: out, rep };
}
// A list matched by id. eq(saved, oldDefault) says whether the saved entry is still the old default.
function byId(stored, oldL, newL, label, eq) {
  const rep = { replaced: [], removed: [], kept: [], skipped: [], added: [] }; const out = []; const seen = new Set();
  for (const s of stored) {
    const id = s && typeof s === 'object' ? s.id : undefined; const o = id != null ? oldL.find((x) => x.id === id) : null; const n = id != null ? newL.find((x) => x.id === id) : null;
    if (id != null) seen.add(id);
    if (o && eq(s, o)) { if (n) { out.push(n); if (!same(o, n)) rep.replaced.push(label(n)); } else rep.removed.push(label(s)); continue; }
    out.push(s); if (!(n && same(s, n))) rep.kept.push(label(s) + (o ? '' : ' (added by staff)'));
  }
  newL.forEach((n) => { if (!seen.has(n.id)) { if (oldL.some((o) => o.id === n.id)) { if (!same(oldL.find((o) => o.id === n.id), n)) rep.skipped.push(label(n)); } else { out.push(n); rep.added.push(label(n)); } } });
  return { value: out, rep };
}
const changed = (rep) => rep.replaced.length + rep.removed.length + rep.added.length > 0;

// Everything the update would do, from the saved rows (k -> value) and the old and new defaults. Pure: tests call it directly.
// realEntrants: competition ids that real (non-mock) accounts entered.
function plan(rows, OLD, SEED, realEntrants = new Set()) {
  const out = { writes: {}, report: {} };
  for (const k of ['articles', 'topics', 'news']) {
    if (!(k in rows) || !Array.isArray(rows[k]) || !Array.isArray(OLD[k])) continue;
    const r = byPosition(rows[k], OLD[k], SEED[k], LABEL[k], k !== 'news', k === 'articles' ? (a) => (Array.isArray(a) ? String(a[1]) : null) : null); out.report[k] = r.rep; if (changed(r.rep)) out.writes[k] = r.value;
  }
  if (Array.isArray(rows.rewards) && Array.isArray(OLD.rewards)) {
    const r = byId(rows.rewards, OLD.rewards, SEED.rewards, LABEL.rewards, same); out.report.rewards = r.rep; if (changed(r.rep)) out.writes.rewards = r.value;
  }
  if (Array.isArray(rows.competitions) && Array.isArray(OLD.competitions)) {
    const strip = (c) => { const o = Object.assign({}, c); delete o.st; delete o.players; return o; };
    const eq = (s, o) => SAMPLE_COMPS.includes(o.id) && !realEntrants.has(o.id) && same(strip(s), strip(o));
    const r = byId(rows.competitions, OLD.competitions, SEED.competitions, LABEL.competitions, eq);
    // only the old samples are worth listing: other competitions are staff's own and are not futures defaults
    r.rep.kept = r.rep.kept.filter((x) => SAMPLE_COMPS.some((id) => x.startsWith(id + ' '))).map((x) => x + (realEntrants.has(x.split(' ')[0]) ? ' (real traders entered it)' : ' (edited by staff)'));
    out.report.competitions = r.rep; if (changed(r.rep)) out.writes.competitions = r.value;
  }
  // the built-in course and its lessons, together
  const CID = 'pass-eval'; const oc = (OLD.courses || []).find((c) => c.id === CID); const nc = (SEED.courses || []).find((c) => c.id === CID);
  const hasC = Array.isArray(rows.courses); const hasL = rows.lessons && typeof rows.lessons === 'object' && !Array.isArray(rows.lessons) && Array.isArray(rows.lessons[CID]);
  if (oc && nc && (hasC || hasL)) {
    const rep = { replaced: [], removed: [], kept: [], skipped: [], added: [] };
    const sc = hasC ? rows.courses.find((c) => c && c.id === CID) : null;
    const courseOk = !hasC || !sc || same(sc, oc) || same(sc, nc);
    const OL = ((OLD.lessons || {})[CID]) || []; const oldByK = new Map(OL.map((l) => [l.k, l]));
    const SL = hasL ? rows.lessons[CID] : null;
    const builtIn = (l) => !!l && typeof l === 'object' && ((l.h && l.h === EDU.lessonHash(l)) || (l.k && oldByK.has(l.k) && same(l, oldByK.get(l.k))));
    const editedL = SL ? SL.filter((l) => !builtIn(l)).map((l) => (l && l.t) || String(l)) : [];
    const orderOk = !SL || (SL.length === OL.length && SL.every((l, i) => l && l.k === OL[i].k));
    const alreadyNew = SL && same(SL, ((SEED.lessons || {})[CID]) || []);
    if (courseOk && (!SL || alreadyNew || (!editedL.length && orderOk))) {
      if (hasC && sc && !same(sc, nc)) { out.writes.courses = rows.courses.map((c) => (c && c.id === CID ? nc : c)); rep.replaced.push('Course: ' + nc.n); }
      if (SL && !alreadyNew) { out.writes.lessons = Object.assign({}, rows.lessons, { [CID]: SEED.lessons[CID] }); rep.replaced.push(`Lessons of ${nc.n}: ${OL.length} futures lessons replaced by ${SEED.lessons[CID].length} perps lessons`); }
    } else {
      rep.kept.push(`Course ${CID} (${(sc && sc.n) || oc.n}) and its lessons kept: ` + [!courseOk ? 'the course card was edited' : '', editedL.length ? `${editedL.length} lesson(s) edited or added (${editedL.slice(0, 8).join('; ')}${editedL.length > 8 ? '; …' : ''})` : '', !orderOk && !editedL.length ? 'lessons were removed or reordered' : ''].filter(Boolean).join(', '));
    }
    out.report.education = rep;
  }
  return out;
}

async function run() {
  const OLD = require('./perps-olddefaults.json').content; const SEED = require('./content-seed.json');
  const res = await db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [KEY]); if (!claim) return null;
    const keys = ['articles', 'topics', 'news', 'rewards', 'competitions', 'courses', 'lessons'];
    const rows = {}; (await c.all('SELECT k, v FROM kv WHERE k = ANY($1) FOR UPDATE', [keys.map((k) => 'content.' + k)])).forEach((r) => { rows[r.k.slice(8)] = r.v; });
    const M = require('./mock');
    const real = new Set((await c.all(`SELECT DISTINCT a.comp FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.comp = ANY($2) AND NOT (${M.MOCK_WHERE})`, [M.LIKE, SAMPLE_COMPS])).map((r) => r.comp));
    const p = plan(rows, OLD, SEED, real);
    for (const [k, v] of Object.entries(p.writes)) await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', ['content.' + k, JSON.stringify(v)]);
    const kept = Object.values(p.report).reduce((n, r) => n + r.kept.length + r.skipped.length, 0);
    const result = !Object.keys(rows).length ? 'none' : kept ? 'partial' : Object.keys(p.writes).length ? 'replaced' : 'unchanged';
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text, 'wrote', $3::jsonb, 'report', $4::jsonb), updated_at=now() WHERE k=$1", [KEY, result, JSON.stringify(Object.keys(p.writes)), JSON.stringify(p.report)]);
    if (result !== 'none') await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['content.perps', 'content', JSON.stringify({ migration: KEY, result, wrote: Object.keys(p.writes), report: p.report, note: 'Saved content that still matched the futures defaults was replaced by the perps defaults. Entries listed as kept were edited or added by staff: review them in Back Office > Content.' })]);
    return { result, wrote: Object.keys(p.writes), report: p.report, kept };
  });
  if (res) { try { require('./content').reset(); } catch (e) { /* the content cache expires within 20 seconds */ } if (res.kept) console.log(`[migr] content: ${res.kept} staff-edited entr${res.kept === 1 ? 'y' : 'ies'} kept for review (${KEY})`); }
  return res;
}

// The legal documents recorded at this version (server/legal/*.txt), by legal.js key; they share one version number
// the documents whose text changed in each version: 4.0 the readiness audit; 4.1 the packs launch (Terms: credits and packs; Refund
// Policy: cards made in a trade-up); 4.3 the credits shop (Terms and Refund Policy). Only these get the new version, so traders are asked again for what changed and nothing else.
const LEGAL_CHANGED_BY = { '4.0': ['terms', 'privacy', 'risk', 'refund', 'funded'], '4.1': ['terms', 'refund'], '4.2': ['terms'], '4.3': ['terms', 'refund'] };
const LEGAL_CHANGED = LEGAL_CHANGED_BY[require('./legaldocs').VERSION] || LEGAL_CHANGED_BY['4.0'];
async function legalOnce() {
  const LD = require('./legaldocs'); const L = require('./legal');
  return db.tx(async (c) => {
    const claim = await c.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [LEGAL_KEY]); if (!claim) return null;
    const row = await c.one("SELECT v FROM kv WHERE k='list.docs' FOR UPDATE"); let list = row && Array.isArray(row.v) ? row.v : [];
    const at = new Date().toISOString(); const rec = [];
    for (const [key, name, url] of L.DOCS) {
      if (!LEGAL_CHANGED.includes(key)) continue;
      const cur = list.find((x) => x && x.n === name) || {}; if (cur.v === LD.VERSION) continue;
      // ask again as the board would (its default per document, or what staff set before)
      const ask = cur.ask !== undefined ? !!cur.ask : !['refund', 'risk', 'cookies'].includes(key);
      list = list.filter((x) => !(x && x.n === name)).concat([{ n: name, v: LD.VERSION, at, ask, url: cur.url || url, prev: cur.v || '1.0' }]);
      rec.push({ doc: name, v: LD.VERSION, prev: cur.v || '1.0', ask });
    }
    if (rec.length) await c.q("INSERT INTO kv(k,v) VALUES('list.docs',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(list)]);
    await c.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'recorded', $2::jsonb, 'effective', $3::text), updated_at=now() WHERE k=$1", [LEGAL_KEY, JSON.stringify(rec), LD.EFFECTIVE]);
    if (rec.length) await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['list.docs', 'legal', JSON.stringify({ migration: LEGAL_KEY, effective: LD.EFFECTIVE, recorded: rec, note: 'New legal text versions recorded; traders are asked to accept the documents marked ask' })]);
    return rec;
  });
}

module.exports = { run, plan, legalOnce, KEY, LEGAL_KEY, LEGAL_CHANGED, SAMPLE_COMPS };

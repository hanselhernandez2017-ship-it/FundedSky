// Education: pure helpers for courses with modules (the built-in "Pass Your Evaluation", made from
// docs/education/... by tools/edu/build-course.js). No database here, so the converter can use the same hash.
//
// A lesson is { t: title, x: text }. A lesson of a course with modules also has:
//   k     its own key (stable, used in links and progress), m the module id, min minutes,
//   draft true while it still has open questions (hidden from traders, shown in the Back Office),
//   dia   numbers for the diagrams its text names with [[diagram:NAME]], h the hash of the built-in version.
// Lesson text is light markup (## headings, lists, pipe tables, > [!KEY] callouts, [[quiz]] blocks). It is stored as text and
// the dashboard escapes every piece of it when it draws the lesson, so nothing in it is ever used as HTML.
const crypto = require('crypto');

const KEY = /^[a-z0-9][a-z0-9-]{0,59}$/;
const DIAGRAMS = ['eval-path', 'drawdown-trail', 'daily-loss', 'consistency', 'trading-day', 'news-window'];
const COVERS = ['path', 'trail', 'daily', 'consistency', 'rules', 'funded', 'payout'];
const X_MAX = 20000;

// JSON with sorted keys: Postgres jsonb reorders object keys, so the hash must not depend on their order
const canon = (v) => (Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v === undefined ? null : v));
const lessonHash = (l) => crypto.createHash('sha1').update(canon([l.t || '', l.x || '', l.m || '', l.min || 0, l.draft ? 1 : 0, l.dia || {}])).digest('hex').slice(0, 12);

const str = (s, n) => (s == null || typeof s === 'object' ? '' : String(s)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, n);
const slug = (s) => str(s, 200).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

// Diagram numbers: plain data only (numbers, short strings, true/false, lists, objects), small, for known diagrams only
function diaOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const ok = (x, d) => d < 5 && (typeof x === 'number' ? isFinite(x) : typeof x === 'string' ? x.length <= 300 : typeof x === 'boolean' || x === null ? true : Array.isArray(x) ? x.length <= 40 && x.every((y) => ok(y, d + 1)) : x && typeof x === 'object' ? Object.keys(x).length <= 40 && Object.values(x).every((y) => ok(y, d + 1)) : false);
  const out = {}; for (const n of DIAGRAMS) if (v[n] && typeof v[n] === 'object' && ok(v[n], 0) && JSON.stringify(v[n]).length <= 4000) out[n] = v[n];
  return Object.keys(out).length ? out : undefined;
}

// One lesson in its stored shape. Older saves hold only the title as a string.
function lessonOf(v, i) {
  const o = v && typeof v === 'object' ? v : { t: v };
  const l = { t: str(o.t, 120) || 'Lesson ' + (i + 1), x: str(o.x, X_MAX) };
  if (KEY.test(String(o.k || ''))) l.k = String(o.k);
  if (KEY.test(String(o.m || ''))) l.m = String(o.m);
  const min = parseInt(o.min, 10); if (min > 0) l.min = Math.min(120, min);
  if (o.draft === true) l.draft = true;
  const dia = diaOf(o.dia); if (dia) l.dia = dia;
  if (/^[a-f0-9]{12}$/.test(String(o.h || ''))) l.h = String(o.h);
  return l;
}

// A list of lessons: in a keyed list (a course with modules) every lesson gets its own key, so one added in the Back Office
// can be opened and marked done too.
function lessonsOf(a) {
  const L = a.slice(0, 60).map(lessonOf); if (!L.some((l) => l.k)) return L;
  const seen = new Set();
  return L.map((l) => { let k = l.k && !seen.has(l.k) ? l.k : ''; if (!k) { const b = 'l-' + (slug(l.t) || 'lesson'); k = b; for (let n = 2; seen.has(k); n++) k = b.slice(0, 55) + '-' + n; } seen.add(k); return { ...l, k }; });
}

// Modules of a course: [{ id, t, d, cover }]
function modulesOf(v) {
  if (!Array.isArray(v)) return undefined; const seen = new Set();
  const out = v.slice(0, 20).map((m) => (m && typeof m === 'object' ? { id: String(m.id || ''), t: str(m.t, 80), d: str(m.d, 300), cover: COVERS.includes(m.cover) ? m.cover : '' } : null))
    .filter((m) => m && KEY.test(m.id) && m.t && !seen.has(m.id) && seen.add(m.id));
  return out.length ? out : undefined;
}

// The built-in course follows the seed until staff change it: a stored lesson whose text still matches its hash takes the
// seed's current version (same key), so rerunning the converter reaches sites that saved the course in the Back Office.
// A course with no stored lesson list takes the seed's list. Anything staff edited stays exactly as they saved it.
function withSeed(stored, seedL) {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return seedL;
  const out = { ...stored };
  for (const [id, sl] of Object.entries(seedL || {})) {
    if (!Array.isArray(sl) || !sl.some((x) => x && x.k)) continue;
    const cur = stored[id];
    if (!Array.isArray(cur)) { out[id] = sl; continue; }
    const byK = new Map(sl.map((x) => [x.k, x]));
    out[id] = cur.map((v) => (v && typeof v === 'object' && v.h && v.h === lessonHash(v) && byK.has(v.k) ? byK.get(v.k) : v));
  }
  return out;
}

// What traders see of a course with modules: lessons that are not drafts, numbered from that set ("2.3": module 2 of the modules
// traders can see, lesson 3 in it), so the numbers never have gaps; l and min are worked out from them. Lesson text refers to
// lessons by the numbers they were written with (counting drafts): those references are changed to the numbers traders see,
// and a reference to a hidden lesson is taken out ("See Lesson 5.3." goes, "(Lesson 5.3)" goes, anything else reads "another lesson").
function liveModular(c, list) {
  const mods = c.modules; const ids = new Set(mods.map((m) => m.id)); let mod = mods[0].id; const per = {};
  const all = list.map((v, i) => { const l = lessonOf(v, i); if (l.m && ids.has(l.m)) mod = l.m; per[mod] = (per[mod] || 0) + 1;
    return { ...l, k: l.k || 'i' + i, m: mod, ref: (mods.findIndex((m) => m.id === mod) + 1) + '.' + per[mod] }; });
  const vis = all.filter((l) => !l.draft); const liveMods = mods.filter((m) => vis.some((l) => l.m === m.id));
  const live = {}; liveMods.forEach((m, mi) => vis.filter((l) => l.m === m.id).forEach((l, li) => { live[l.ref] = (mi + 1) + '.' + (li + 1); }));
  const fix = (x) => String(x || '')
    .replace(/(^|[ \t])See Lessons? (\d+\.\d+)[^.\n]*\.(?=\s|$)/g, (m, pre, n) => (live[n] ? m : pre))
    .replace(/[ \t]*\(Lessons? (\d+\.\d+)\)/g, (m, n) => (live[n] ? m : ''))
    .replace(/\bLesson (\d+\.\d+)\b/g, (m, n) => (live[n] ? 'Lesson ' + live[n] : 'another lesson'))
    .replace(/[ \t]+$/gm, '');
  const lessons = vis.map(({ h, draft, ref, ...l }) => ({ ...l, no: live[ref], x: fix(l.x) }));
  const min = lessons.reduce((s, l) => s + (l.min || 0), 0);
  return { ...c, l: lessons.length, min: min || c.min, modules: liveMods, lessons };
}

// Progress on a keyed course: the keys of the lessons the trader marked done, kept to lessons that still exist
const doneKeys = (settings, c) => { const s = new Set((((settings || {}).courseLessons || {})[c.id]) || []); return c.lessons.filter((l) => s.has(l.k)).map((l) => l.k); };

module.exports = { KEY, DIAGRAMS, COVERS, X_MAX, canon, lessonHash, lessonOf, lessonsOf, modulesOf, withSeed, liveModular, doneKeys, slug };

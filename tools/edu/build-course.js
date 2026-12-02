#!/usr/bin/env node
// Turns the course folder (docs/education/<course>/: course.md and one .md file per lesson) into the built-in course in
// server/content-seed.json (the "courses" and "lessons" lists; everything else in that file is left as it is).
// Rerun it whenever the course text changes:
//   node tools/edu/build-course.js                       (docs/education/pass-your-evaluation)
//   node tools/edu/build-course.js <folder> [--check]    (--check: only validate and print, write nothing)
// What it does with the lesson markup:
//   - front matter (module, title, minutes) becomes the lesson's module, title and minutes
//   - [[TODO: ...]] lines are removed and the lesson is marked draft (traders do not see drafts; the Back Office does)
//   - <!-- diagram data: ... --> after a [[diagram:NAME]] becomes structured numbers in lesson.dia[NAME]; other comments are dropped
//   - [[quiz]] blocks are checked (each question: Q:, at least two options, exactly one [x], Why:)
// It stops with an error when anything does not parse, so a text change can never ship a broken diagram or quiz.
const fs = require('fs'); const path = require('path');
const EDU = require('../../server/edu');

const ROOT = path.join(__dirname, '..', '..');
const args = process.argv.slice(2); const CHECK = args.includes('--check');
const DIR = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(ROOT, 'docs/education/pass-your-evaluation'));
const SEED = path.join(ROOT, 'server/content-seed.json');
const COURSE_ID = 'pass-eval';

const fail = (f, msg) => { console.error(`${f}: ${msg}`); process.exit(1); };
const num = (s) => Number(String(s).replace(/[$,]/g, ''));
const SMALL = new Set(['a', 'an', 'and', 'the', 'of', 'to', 'or', 'in', 'on', 'at', 'by', 'for', 'per', 'vs']);
const title = (s) => String(s).trim().split(/\s+/).map((w, i) => (i && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
const cap = (s) => { s = String(s).trim().replace(/\.$/, ''); return s ? s[0].toUpperCase() + s.slice(1) : s; };

function frontMatter(src, f) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src); if (!m) fail(f, 'no front matter');
  const o = {}; let list = null;
  m[1].split('\n').forEach((ln) => { const kv = /^(\w+):\s*(.*)$/.exec(ln); if (kv) { o[kv[1]] = kv[2].trim(); list = kv[2].trim() ? null : (o[kv[1]] = []); return; } const it = /^\s+-\s+(.*)$/.exec(ln); if (it && list) list.push(it[1].trim()); });
  return { fm: o, body: src.slice(m[0].length) };
}

// ---------- diagram data: one parser per diagram, each checks its own numbers ----------
const DIA = {
  'eval-path': (t, f) => {
    const [main, rest = ''] = t.split(/\.\s*Side branch from\s+/);
    const steps = main.split(/\s*->\s*/).map((s) => { const m = /^(.*?)(?:\s*\((.*)\))?\.?$/.exec(s.trim()); return m[2] ? { t: title(m[1]), d: cap(m[2]) } : { t: title(m[1]) }; });
    const bm = /^(\w[\w ]*?):\s*(.*?)\.\s*Sample label:\s*(.*)$/.exec(rest); if (!bm) fail(f, 'eval-path: side branch or sample label missing');
    const at = steps.findIndex((s) => s.t.toLowerCase() === bm[1].trim().toLowerCase()); if (at < 0) fail(f, `eval-path: branch starts at unknown step "${bm[1]}"`);
    if (steps.length < 3 || steps.length > 8) fail(f, 'eval-path: expected 3 to 8 steps');
    return { label: cap(bm[3].replace(/^Example:\s*/i, '')), steps, branch: { at, steps: bm[2].split(/\s*->\s*/).map(title) } };
  },
  'drawdown-trail': (t, f) => {
    const g = (re, what) => { const m = re.exec(t); if (!m) fail(f, 'drawdown-trail: missing ' + what); return m; };
    const label = g(/^Example\s+([^,.]+)/, 'example label')[1].trim(); const maxLoss = num(g(/maximum loss \$(\d{1,3}(?:,\d{3})*)/i, 'maximum loss')[1]);
    const start = num(g(/Starting balance \$(\d{1,3}(?:,\d{3})*)/i, 'starting balance')[1]); const floor0 = num(g(/starting floor \$(\d{1,3}(?:,\d{3})*)/i, 'starting floor')[1]);
    if (floor0 !== start - maxLoss) fail(f, 'drawdown-trail: starting floor is not starting balance minus maximum loss');
    const days = []; let lockDay = 0; let lockNote = '';
    for (const m of t.matchAll(/Day (\d+) \$(\d{1,3}(?:,\d{3})*) \(floor (?:stays )?\$(\d{1,3}(?:,\d{3})*)([^)]*)\)/g)) {
      if (+m[1] !== days.length + 1) fail(f, 'drawdown-trail: days out of order');
      days.push({ bal: num(m[2]), floor: num(m[3]) }); if (/locks/.test(m[4]) && !lockDay) { lockDay = +m[1]; lockNote = cap(m[4].replace(/^,?\s*locks\s*/, '')); }
    }
    if (days.length < 3) fail(f, 'drawdown-trail: expected at least 3 days');
    // check every floor against the rule: highest close minus the maximum loss, held once it locks
    let hi = start; let lockAt = null;
    days.forEach((d, i) => { hi = Math.max(hi, d.bal); const want = lockAt != null ? lockAt : hi - maxLoss; if (d.floor !== want) fail(f, `drawdown-trail: Day ${i + 1} floor should be $${want}`); if (i + 1 === lockDay) lockAt = d.floor; });
    return { label, start, maxLoss, days, lockDay, lockNote };
  },
  'daily-loss': (t, f) => {
    const lm = /^Example\s+([^,.]+),\s*daily loss limit \$(\d{1,3}(?:,\d{3})*)/i.exec(t); if (!lm) fail(f, 'daily-loss: missing example or limit');
    const line = /P&L line:\s*(.*?)\.\s/.exec(t); if (!line) fail(f, 'daily-loss: missing P&L line');
    const pts = [...line[1].matchAll(/([+-])\$(\d{1,3}(?:,\d{3})*)/g)].map((m) => (m[1] === '-' ? -1 : 1) * num(m[2]));
    const limit = num(lm[2]); if (pts[pts.length - 1] !== -limit) fail(f, 'daily-loss: the line must end at the limit');
    const rs = /Marker at ([\d:]+ [AP]M ET)/.exec(t); if (!rs) fail(f, 'daily-loss: missing reset marker');
    return { label: lm[1].trim(), limit, pts, reset: rs[1] };
  },
  consistency: (t, f) => {
    const em = /^Example\s+([^,.]+),\s*target \$(\d{1,3}(?:,\d{3})*)/i.exec(t); if (!em) fail(f, 'consistency: missing example or target');
    const ds = /Daily profits:\s*(.*?)\.\s*Total/.exec(t); if (!ds) fail(f, 'consistency: missing daily profits');
    const days = [...ds[1].matchAll(/Day \d+ \$(\d{1,3}(?:,\d{3})*)/g)].map((m) => num(m[1]));
    const total = num((/Total \$(\d{1,3}(?:,\d{3})*)/.exec(t) || fail(f, 'consistency: missing total'))[1]);
    const limitPct = +((/Limit line at (\d+)%/.exec(t) || fail(f, 'consistency: missing limit'))[1]);
    const need = num((/needs total profit of \$(\d{1,3}(?:,\d{3})*)/i.exec(t) || fail(f, 'consistency: missing callout'))[1]);
    const best = Math.max(...days); if (days.reduce((s, x) => s + x, 0) !== total) fail(f, 'consistency: days do not add up to the total');
    if (Math.round(best * 100 / limitPct) !== need) fail(f, 'consistency: callout total does not match the best day and limit');
    const pm = /\((\w+)\)/.exec(t.slice(t.indexOf('Limit line')));
    return { label: em[1].trim(), target: num(em[2]), days, total, limitPct, need, plan: pm ? pm[1] : '' };
  },
  'trading-day': (t, f) => {
    const g = (re, what) => (re.exec(t) || fail(f, 'trading-day: missing ' + what))[1];
    return { open: g(/opens ([\d:]+ [AP]M) ET/, 'open'), flat: g(/closed by ([\d:]+ [AP]M) ET/, 'flat time'), close: g(/day ends ([\d:]+ [AP]M) ET/, 'end'),
      reset: g(/resets at ([\d:]+ [AP]M) ET/, 'daily loss reset'), floor: /floor recalculated at the end of the trading day/i.test(t) };
  },
  'news-window': (t, f) => {
    const g = (re, what) => (re.exec(t) || fail(f, 'news-window: missing ' + what));
    const rel = g(/release at ([\d:]+ [AP]M) ET/, 'release time')[1]; const w = g(/from ([\d:]+ [AP]M) ET to ([\d:]+ [AP]M) ET \((\d+) minutes before to (\d+) minutes after\)/, 'window');
    const inside = g(/Inside window:\s*(.*?)\.?\s*(?:$|\n)/, 'inside rule')[1].split(/;\s*/).map(cap);
    const outside = cap(g(/:\s*(new orders allowed)/i, 'outside rule')[1]);
    const toMin = (s) => { const m = /^(\d+):(\d+) ([AP]M)$/.exec(s); return ((+m[1] % 12) + (m[3] === 'PM' ? 12 : 0)) * 60 + +m[2]; };
    if (toMin(w[1]) !== toMin(rel) - +w[3] || toMin(w[2]) !== toMin(rel) + +w[4]) fail(f, 'news-window: window does not match the minutes before and after');
    return { release: rel, from: w[1], to: w[2], before: +w[3], after: +w[4], inside, outside, sample: /sample time/i.test(t) };
  }
};

// ---------- course ----------
const cfile = path.join(DIR, 'course.md'); if (!fs.existsSync(cfile)) fail(cfile, 'missing');
const { fm: cfm, body: cbody } = frontMatter(fs.readFileSync(cfile, 'utf8'), 'course.md');
const note = cbody.split(/\n## /)[0].trim().replace(/\s+/g, ' ');
const modules = [...cbody.matchAll(/^\d+\.\s+\*\*(.+?)\.\*\*\s+(.+)$/gm)].map((m, i) => ({ id: EDU.slug(m[1]), t: m[1].trim(), d: m[2].trim(), cover: EDU.COVERS[i] || '' }));
if (!modules.length) fail('course.md', 'no modules found under ## Modules');

// ---------- lessons ----------
const files = fs.readdirSync(DIR).filter((f) => /^\d{2}-\d{2}-.+\.md$/.test(f)).sort();
const lessons = []; const drafts = [];
for (const f of files) {
  const { fm, body } = frontMatter(fs.readFileSync(path.join(DIR, f), 'utf8'), f);
  const mod = modules.find((m) => m.t.toLowerCase() === String(fm.module || '').toLowerCase()); if (!mod) fail(f, `module "${fm.module}" is not in course.md`);
  if (!fm.title) fail(f, 'no title'); const min = parseInt(fm.minutes, 10); if (!(min > 0)) fail(f, 'minutes missing');
  const k = f.replace(/^\d{2}-\d{2}-/, '').replace(/\.md$/, ''); if (!EDU.KEY.test(k)) fail(f, 'file name does not make a usable key');
  let draft = false; const dia = {}; const names = [];
  const lines = body.replace(/\r/g, '').split('\n'); const out = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^\s*\[\[TODO\b/.test(ln)) { draft = true; continue; }
    const dm = /^\[\[diagram:([a-z-]+)\]\]\s*$/.exec(ln.trim());
    if (dm) { if (!DIA[dm[1]]) fail(f, `unknown diagram ${dm[1]}`); names.push(dm[1]); out.push(ln.trim()); continue; }
    const cm = /^<!--\s*diagram data:\s*([\s\S]*?)\s*-->\s*$/.exec(ln.trim());
    if (cm) { const n = names[names.length - 1]; if (!n || dia[n]) fail(f, 'diagram data without its [[diagram:NAME]] line above it'); dia[n] = DIA[n](cm[1], f); continue; }
    if (/^\s*<!--/.test(ln)) { while (i < lines.length && !/-->/.test(lines[i])) i++; continue; }
    out.push(ln.replace(/\s+$/, ''));
  }
  names.forEach((n) => { if (!dia[n]) fail(f, `[[diagram:${n}]] has no diagram data comment`); });
  const x = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (/\[\[(?!diagram:|quiz\]\]|\/quiz\]\])/.test(x)) fail(f, 'unknown [[...]] marker left in the text');
  // quiz blocks
  const qb = [...x.matchAll(/\[\[quiz\]\]\n([\s\S]*?)\n\[\[\/quiz\]\]/g)]; if ((x.match(/\[\[quiz\]\]/g) || []).length !== qb.length) fail(f, 'a [[quiz]] block is not closed');
  qb.forEach((b) => b[1].trim().split(/\n\s*\n/).forEach((q, qi) => {
    const L = q.split('\n'); const opts = L.filter((l) => /^- \[[ x]\] /.test(l));
    if (!/^Q: /.test(L[0]) || opts.length < 2 || opts.filter((l) => l.startsWith('- [x]')).length !== 1 || !L.some((l) => /^Why: /.test(l))) fail(f, `quiz question ${qi + 1} needs Q:, two or more options, exactly one [x] and Why:`);
  }));
  if (x.length > EDU.X_MAX) fail(f, `text is ${x.length} characters; the limit is ${EDU.X_MAX}`);
  const l = { k, t: fm.title.trim(), m: mod.id, min, x };
  if (draft) { l.draft = true; drafts.push(f); }
  if (Object.keys(dia).length) l.dia = dia;
  // the lesson goes through the same tidy as a Back Office save, so its hash matches what the server stores
  const norm = EDU.lessonOf(l, lessons.length); if (EDU.canon(norm) !== EDU.canon(l)) fail(f, 'the lesson changes when the server tidies it (too long, or a bad key)');
  lessons.push({ ...l, h: EDU.lessonHash(l) });
}
if (new Set(lessons.map((l) => l.k)).size !== lessons.length) fail(DIR, 'two lessons share a key (file name after the number)');

const course = { id: COURSE_ID, n: cfm.title, d: cfm.description, note, tag: 'Start Here', l: lessons.length, min: lessons.filter((l) => !l.draft).reduce((s, l) => s + l.min, 0), hue: 0, status: 'Published', modules };
const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
seed.courses = [course]; seed.lessons = { [COURSE_ID]: lessons };
console.log(`${course.n}: ${modules.length} modules, ${lessons.length} lessons, ${course.min} min for traders; ${lessons.length - drafts.length} for traders, ${drafts.length} draft (hidden):`);
drafts.forEach((f) => console.log('  draft ' + f));
if (CHECK) { console.log('--check: nothing written'); process.exit(0); }
fs.writeFileSync(SEED, JSON.stringify(seed, null, 1));
console.log('wrote ' + path.relative(ROOT, SEED));

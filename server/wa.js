// Web analytics reports for Back Office › Analytics › Traffic: /api/admin/wa/* (docs/plans/web-analytics.md, section 4).
// Mounted by wa_track.mount() behind auth.needStaff; every route is for admin, support, risk and finance (as Analytics).
//
// Ranges are ET dates (from, to: YYYY-MM-DD, inclusive; default the last 30 days). compare=prev adds the period of the same
// length just before. Filters f_<dim>=<value> narrow every number to the visits that match (dims below; '(not set)' matches an
// empty value; f_path keeps visits that saw that page, and on page lists keeps that page's rows). limit: 1 to 500, default 50.
// Numbers: visitors add up across days (a visitor id never outlives its day). bounceRate is a percent (0 to 100, one decimal).
// avgDuration and avgTime are seconds. Keys with no value come back as '(not set)'.
// Finished days are read from the nightly rollup (wa_daily) and today (and any day not rolled up yet) from the raw rows.
// The rollup holds no hours, no filters and no page-to-page paths: with a filter, an hourly series or on /paths, every day comes
// from the raw rows, which are kept 90 days (older days then count as empty).
const express = require('express');
const pg = require('./db');
const { bad } = require('./util');

const TZ = 'America/New_York';
const NS = '(not set)';
let T = null;
const track = () => T || (T = require('./wa_track'));
const need = (u, ...roles) => { if (!(u && (u.role === 'admin' || roles.includes(u.role)))) bad('Your role cannot do this.', 403); };
const STAFF = ['support', 'risk', 'finance'];
// DB-IP's licence (CC BY 4.0) asks for this link wherever places from its data are shown: /audience and /realtime carry it for
// the UI's footer note under places
const ATTRIBUTION = { text: 'IP Geolocation by DB-IP', url: 'https://db-ip.com', licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' };

// ---------- dates ----------
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
const okDay = (s) => DAY_RE.test(s) && !isNaN(Date.parse(s + 'T12:00:00Z')) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
function rangeOf(q) {
  const today = track().etDay();
  const to = q.to == null || q.to === '' ? today : String(q.to); const from = q.from == null || q.from === '' ? addDays(to, -29) : String(q.from);
  if (!okDay(from) || !okDay(to)) bad('Dates must look like 2026-12-01.');
  if (from > to) bad('The start date must be on or before the end date.');
  if (daysBetween(from, to) > 800) bad('Pick a range of 25 months or less.');
  return { from, to, n: daysBetween(from, to) + 1 };
}
const prevOf = (r) => ({ from: addDays(r.from, -r.n), to: addDays(r.from, -1), n: r.n });
// The last day the nightly rollup has made (cached a minute). Rollups go oldest first, so every day up to it is in wa_daily.
const RT = { at: 0, day: null };
async function rolledThrough() {
  if (Date.now() - RT.at < 60000) return RT.day;
  const x = await db.one("SELECT max(day)::text d FROM wa_daily WHERE dim = '' AND key = ''"); RT.at = Date.now(); RT.day = x && x.d; return RT.day;
}
// A range in two parts: old (days already rolled up, read from wa_daily) and raw (the rest, read from the raw rows).
// With filters (or rollupOk false) everything comes from the raw rows, which go back 90 days.
async function split(r, F, rollupOk = true) {
  if (rollupOk && !Object.keys(F).length) {
    const rt = await rolledThrough();
    if (rt && rt >= r.from) { const ot = rt < r.to ? rt : r.to; const rf = addDays(ot, 1); return { old: { from: r.from, to: ot }, raw: rf <= r.to ? { from: rf, to: r.to } : null }; }
  }
  const cut = addDays(track().etDay(), -track().RAW_DAYS); const rf = r.from > cut ? r.from : cut;
  return { old: null, raw: rf <= r.to ? { from: rf, to: r.to } : null };
}

// ---------- filters ----------
const FILTER_DIMS = ['channel', 'source', 'medium', 'campaign', 'term', 'referrer', 'path', 'entry', 'exit', 'country', 'region', 'city', 'device', 'browser', 'os', 'lang', 'host', 'screen', 'newret'];
function filtersOf(q) {
  const F = {};
  FILTER_DIMS.forEach((d) => { const v = q['f_' + d]; if (typeof v === 'string' && v !== '') F[d] = v.slice(0, 300); });
  return F;
}
const limitOf = (q) => { const n = parseInt(q.limit, 10); return n > 0 ? Math.min(500, n) : 50; };
// SQL parameters
class Args { constructor() { this.v = []; } p(x) { this.v.push(x); return '$' + this.v.length; } }
const dimExpr = (d) => track().SESSION_DIMS[d];
// visit conditions (alias s) for the filters; r (the raw range) bounds the page filter's lookup
function sessWhere(F, A, r) {
  return Object.entries(F).map(([d, v]) => {
    if (d === 'path') return `AND s.sid IN (SELECT fh.sid FROM wa_hits fh WHERE fh.path = ${A.p(v)}${r ? ` AND fh.day BETWEEN ${A.p(r.from)} AND ${A.p(r.to)}` : ''})`;
    // a plain comparison (not COALESCE) so the planner can use the column's statistics
    const e = dimExpr(d); const col = /^s\.\w+$/.test(e);
    if (v === NS) return col ? `AND (${e} IS NULL OR ${e} = '')` : `AND COALESCE((${e})::text, '') = ''`;
    return col ? `AND ${e} = ${A.p(v)}` : `AND (${e}) = ${A.p(v)}`;
  }).join(' ');
}
const noPath = (F) => { const o = Object.assign({}, F); delete o.path; return o; };
const needsSess = (F) => Object.keys(F).some((d) => d !== 'path');

// ---------- numbers ----------
// Every report query: at most 2 at once across all /api/admin/wa requests (the pool has 10 connections, shared with checkout
// and sign-in), 200 waiting at most, each stopped after 5 seconds. Each runs in its own transaction so these settings stay
// local to it. big: large raw aggregations also get more sort memory.
let G = null;
const gate = () => G || (G = track().gate(2, 200));
async function run(sql, args, wide) {
  const out = await gate().run(() => pg.tx(async (c) => {
    await c.q("SET LOCAL statement_timeout = '5s'"); if (wide) await c.q("SET LOCAL work_mem = '32MB'");
    return c.all(sql, args);
  }).catch((e) => { if (e && e.code === '57014') bad('This report took too long. Pick a shorter date range or remove a filter.', 503); throw e; }));
  if (out === track().gate.FULL) bad('Traffic reports are busy right now. Try again in a moment.', 503);
  return out;
}
const db = { all: (sql, args) => run(sql, args, false), one: async (sql, args) => (await run(sql, args, false))[0] || null };
const big = (sql, args) => run(sql, args, true);
const r1 = (x) => Math.round(x * 10) / 10; const r2 = (x) => Math.round(x * 100) / 100;
const N = (x) => Number(x) || 0;
const zero = () => ({ v: 0, n: 0, pv: 0, b: 0, d: 0, su: 0, co: 0, pu: 0, nv: 0, rv: 0 });
const addInto = (a, b) => { Object.keys(a).forEach((k) => { if (typeof a[k] === 'number') a[k] += N(b[k]); }); return a; };
const sessOut = (x) => ({ visitors: x.v, sessions: x.n, pageviews: x.pv, bounceRate: x.n ? r1(x.b / x.n * 100) : 0, avgDuration: x.n ? r1(x.d / x.n) : 0, pagesPerSession: x.n ? r2(x.pv / x.n) : 0 });
const keyOut = (k) => (k == null || k === '' ? NS : k);

// ---------- visits by one dimension ----------
const CONV = (A, r) => `LEFT JOIN (SELECT sid, count(*) FILTER (WHERE name='signup_start') su, count(*) FILTER (WHERE name='checkout_start') co, count(*) FILTER (WHERE name='purchase') pu
  FROM wa_events WHERE day BETWEEN ${A.p(r.from)} AND ${A.p(r.to)} AND sid IS NOT NULL GROUP BY sid) e ON e.sid = s.sid`;
const AGG = (conv) => `count(DISTINCT s.vid)::int v, count(*)::int n, COALESCE(sum(s.pages), 0)::int pv, (count(*) FILTER (WHERE s.bounce))::int b, COALESCE(sum(s.dur_s), 0)::bigint d,
  (count(DISTINCT s.vid) FILTER (WHERE NOT s.is_returning))::int nv, (count(DISTINCT s.vid) FILTER (WHERE s.is_returning))::int rv` + (conv ? ', COALESCE(sum(e.su), 0)::int su, COALESCE(sum(e.co), 0)::int co, COALESCE(sum(e.pu), 0)::int pu' : '');
const geoDim = (d) => d === 'region' || d === 'city';
// dim: a SESSION_DIMS name, or null for the totals. Returns Map key -> sums (region and city: key 'CC|name').
async function sessAgg(r, F, dim, { conv } = {}) {
  const { raw, old } = await split(r, F); const out = new Map();
  const put = (k, x) => { const m = out.get(k) || zero(); addInto(m, x); out.set(k, m); };
  if (raw) {
    const A = new Args();
    const key = !dim ? "''" : geoDim(dim) ? `COALESCE(s.country, '') || '|' || COALESCE(${dimExpr(dim)}, '')` : `COALESCE((${dimExpr(dim)})::text, '')`;
    const rows = await big(`SELECT ${key} AS k, ${AGG(conv)} FROM wa_sessions s ${conv ? CONV(A, raw) : ''}
      WHERE s.day BETWEEN ${A.p(raw.from)} AND ${A.p(raw.to)} ${sessWhere(F, A, raw)} GROUP BY 1`, A.v);
    rows.forEach((x) => put(x.k, x));
  }
  if (old) {
    const rows = await db.all(`SELECT key k, sum(visitors)::int v, sum(sessions)::int n, sum(pageviews)::int pv, sum(bounces)::int b, sum(dur_s)::bigint d, sum(signups)::int su, sum(checkouts)::int co, sum(purchases)::int pu
      FROM wa_daily WHERE dim = $1 AND day BETWEEN $2 AND $3 GROUP BY key`, [dim || '', old.from, old.to]);
    rows.forEach((x) => put(x.k, x));
    if (!dim) {
      // new and returning visitors of the rolled-up days
      const nr = await db.all("SELECT key, sum(visitors)::int v FROM wa_daily WHERE dim = 'newret' AND day BETWEEN $1 AND $2 GROUP BY key", [old.from, old.to]);
      const t = out.get('') || zero(); nr.forEach((x) => { if (x.key === 'returning') t.rv += x.v; else t.nv += x.v; }); out.set('', t);
    }
  }
  return out;
}
const sorted = (m) => [...m.entries()].sort((a, b) => b[1].v - a[1].v || b[1].n - a[1].n || String(a[0]).localeCompare(String(b[0])));
// rows for /acquisition, /audience and /tech
async function breakdown(q, dims, def, extra) {
  const by = q.by == null || q.by === '' ? def : String(q.by); if (!dims.includes(by)) bad('Choose what to group by: ' + dims.join(', ') + '.');
  const r = rangeOf(q); const F = filtersOf(q); const lim = limitOf(q); const conv = !!(extra && extra.conv);
  const dim = by === 'referrer' ? 'referrer' : by;
  const [m, tot] = await Promise.all([sessAgg(r, F, dim, { conv }), sessAgg(r, F, null, { conv })]);
  const row = (k, x) => { const o = Object.assign({ key: k }, sessOut(x)); if (conv) o.conversions = { signup: x.su, checkout: x.co, purchase: x.pu }; return o; };
  const rows = sorted(m).slice(0, lim).map(([k, x]) => {
    if (geoDim(dim)) { const i = k.indexOf('|'); const o = row(keyOut(k.slice(i + 1)), x); o.country = k.slice(0, i) || null; return o; }
    return row(keyOut(k), x);
  });
  const t = tot.get('') || zero(); const totals = sessOut(t); if (conv) totals.conversions = { signup: t.su, checkout: t.co, purchase: t.pu };
  return { by, from: r.from, to: r.to, rows, totals };
}

// ---------- overview ----------
const INTERVALS = ['hour', 'day', 'week', 'month'];
// bucket labels of a range: hour 'YYYY-MM-DDTHH:00', day 'YYYY-MM-DD', week (starts Monday) and month (the 1st) as dates
function buckets(r, iv) {
  const out = [];
  if (iv === 'hour') { for (let d = r.from; d <= r.to; d = addDays(d, 1)) for (let h = 0; h < 24; h++) out.push(d + 'T' + String(h).padStart(2, '0') + ':00'); return out; }
  const seen = new Set();
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) { const b = bucketOfDay(d, iv); if (!seen.has(b)) { seen.add(b); out.push(b); } }
  return out;
}
function bucketOfDay(d, iv) {
  if (iv === 'month') return d.slice(0, 8) + '01';
  if (iv === 'week') { const wd = new Date(d + 'T12:00:00Z').getUTCDay(); return addDays(d, -((wd + 6) % 7)); }
  return d;
}
async function series(r, F, iv) {
  const { raw, old } = await split(r, F, iv !== 'hour'); const m = new Map();
  const put = (k, x) => { const o = m.get(k) || zero(); addInto(o, x); m.set(k, o); };
  if (raw) {
    const A = new Args();
    const b = iv === 'hour' ? `to_char(date_trunc('hour', s.started_at AT TIME ZONE '${TZ}'), 'YYYY-MM-DD"T"HH24:00')` : iv === 'day' ? 's.day::text' : `date_trunc('${iv}', s.day)::date::text`;
    (await big(`SELECT ${b} AS k, ${AGG(false)} FROM wa_sessions s WHERE s.day BETWEEN ${A.p(raw.from)} AND ${A.p(raw.to)} ${sessWhere(F, A, raw)} GROUP BY 1`, A.v)).forEach((x) => put(x.k, x));
  }
  if (old) (await db.all("SELECT day::text d, visitors v, sessions n, pageviews pv, bounces b, dur_s d2 FROM wa_daily WHERE dim = '' AND day BETWEEN $1 AND $2", [old.from, old.to])).forEach((x) => put(bucketOfDay(x.d, iv), { v: x.v, n: x.n, pv: x.pv, b: x.b, d: x.d2 }));
  return buckets(r, iv).map((t) => { const x = m.get(t) || zero(); const o = sessOut(x); return { t, visitors: o.visitors, sessions: o.sessions, pageviews: o.pageviews, bounceRate: o.bounceRate, avgDuration: o.avgDuration }; });
}
const totalsOut = (x) => { const o = sessOut(x); return { visitors: o.visitors, sessions: o.sessions, pageviews: o.pageviews, viewsPerSession: o.pagesPerSession, bounceRate: o.bounceRate, avgDuration: o.avgDuration, newVisitors: x.nv, returningVisitors: x.rv }; };
// events in a range: Map name -> { count, visitors }
// Conditions on events (alias ev): the page filter looks up the visits directly; other filters join the visit
function evConds(F, A, raw) {
  const rest = Object.assign({}, F); delete rest.path; const w = [];
  if (F.path) w.push(`AND ev.sid IN (SELECT fh.sid FROM wa_hits fh WHERE fh.path = ${A.p(F.path)} AND fh.day BETWEEN ${A.p(raw.from)} AND ${A.p(raw.to)})`);
  const join = Object.keys(rest).length ? 'JOIN wa_sessions s ON s.sid = ev.sid AND s.day = ev.day' : '';
  return { join, where: w.join(' ') + (join ? ' ' + sessWhere(rest, A, raw) : '') };
}
async function eventAgg(r, F, name) {
  const { raw, old } = await split(r, F); const m = new Map();
  const put = (k, c, v) => { const o = m.get(k) || { count: 0, visitors: 0 }; o.count += N(c); o.visitors += N(v); m.set(k, o); };
  if (raw) {
    const A = new Args(); const a = A.p(raw.from); const b = A.p(raw.to); const nm = name ? 'AND ev.name = ' + A.p(name) : ''; const c = evConds(F, A, raw);
    (await db.all(`SELECT ev.name, count(*)::int c, count(DISTINCT ev.vid)::int v FROM wa_events ev ${c.join}
      WHERE ev.day BETWEEN ${a} AND ${b} ${nm} ${c.where} GROUP BY ev.name`, A.v)).forEach((x) => put(x.name, x.c, x.v));
  }
  if (old) (await db.all(`SELECT key, sum(pageviews)::int c, sum(visitors)::int v FROM wa_daily WHERE dim = 'event' AND day BETWEEN $1 AND $2 ${name ? 'AND key = $3' : ''} GROUP BY key`, name ? [old.from, old.to, name] : [old.from, old.to])).forEach((x) => put(x.key, x.c, x.v));
  return m;
}
async function overview(q) {
  const r = rangeOf(q); const F = filtersOf(q); const iv = q.interval == null || q.interval === '' ? 'day' : String(q.interval);
  if (!INTERVALS.includes(iv)) bad('Choose the interval: hour, day, week or month.');
  if (iv === 'hour' && r.n > 31) bad('Hourly charts cover 31 days at most. Pick day, week or month.');
  const cmp = q.compare === 'prev'; const p = cmp ? prevOf(r) : null;
  const [t, s, ev, pt, ps] = await Promise.all([sessAgg(r, F, null), series(r, F, iv), eventAgg(r, F), cmp ? sessAgg(p, F, null) : null, cmp ? series(p, F, iv) : null]);
  return { from: r.from, to: r.to, interval: iv, totals: totalsOut(t.get('') || zero()), prev: cmp ? totalsOut(pt.get('') || zero()) : null, series: s, prevSeries: cmp ? ps : null,
    events: [...ev.entries()].map(([name, x]) => ({ name, count: x.count, visitors: x.visitors })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) };
}

// ---------- pages ----------
// Conditions on page views (alias h). The visitor's place and device are on each view, so those filters need no join; the
// traffic source and the entry and exit pages are the visit's, so those join wa_sessions (same day: a visit never spans midnight).
const HIT_DIMS = ['country', 'region', 'city', 'lang', 'device', 'browser', 'os', 'screen'];
function hitConds(F, A, raw) {
  const rest = {}; const w = [];
  Object.entries(F).forEach(([d, v]) => {
    if (d === 'path') w.push(`AND h.path = ${A.p(v)}`);
    else if (HIT_DIMS.includes(d)) w.push(v === NS ? `AND (h.${d} IS NULL OR h.${d} = '')` : `AND h.${d} = ${A.p(v)}`);
    else rest[d] = v;
  });
  const join = Object.keys(rest).length ? 'JOIN wa_sessions s ON s.sid = h.sid AND s.day = h.day' : '';
  return { join, where: w.join(' ') + (join ? ' ' + sessWhere(rest, A, raw) : '') };
}
const PAGE_BY = ['page', 'entry', 'exit', 'notfound'];
// page views per path in the range: Map path -> { v, pv, nd (views with a time), ms (their time) }; status 200 or 404
async function hitAgg(r, F, status, paths) {
  const { raw, old } = await split(r, F); const m = new Map();
  const put = (k, x) => { const o = m.get(k) || { v: 0, pv: 0, nd: 0, ms: 0 }; o.v += N(x.v); o.pv += N(x.pv); o.nd += N(x.nd); o.ms += N(x.ms); m.set(k, o); };
  if (raw) {
    const A = new Args(); const a = A.p(raw.from); const b = A.p(raw.to); const st = A.p(status); const c = hitConds(F, A, raw);
    (await big(`SELECT h.path k, count(DISTINCT h.vid)::int v, count(*)::int pv, count(h.dur_ms)::int nd, COALESCE(sum(h.dur_ms), 0)::bigint ms FROM wa_hits h ${c.join}
      WHERE h.day BETWEEN ${a} AND ${b} AND h.status = ${st} ${paths ? 'AND h.path = ANY(' + A.p(paths) + ')' : ''} ${c.where} GROUP BY h.path`, A.v)).forEach((x) => put(x.k, x));
  }
  if (old) {
    const args = [status === 404 ? 'notfound' : 'page', old.from, old.to]; if (paths) args.push(paths);
    (await db.all(`SELECT key k, sum(visitors)::int v, sum(pageviews)::int pv, sum(bounces)::int nd, sum(dur_s)::bigint * 1000 ms FROM wa_daily WHERE dim = $1 AND day BETWEEN $2 AND $3 ${paths ? 'AND key = ANY($4)' : ''} GROUP BY key`, args)).forEach((x) => put(x.k, x));
  }
  return m;
}
// each page's latest title, from the last 7 days of the range (titles are not in the rollup)
async function titles(r, paths) {
  if (!paths.length) return new Map();
  const f = addDays(r.to, -6) > r.from ? addDays(r.to, -6) : r.from;
  const rows = await db.all(`SELECT DISTINCT ON (path) path, title FROM wa_hits WHERE path = ANY($1) AND day BETWEEN $2 AND $3 AND status = 200 AND title IS NOT NULL AND title <> '' ORDER BY path, at DESC`, [paths, f, r.to]);
  return new Map(rows.map((x) => [x.path, x.title]));
}
const visitorsOf = async (r, F, status) => {
  const { raw, old } = await split(r, F); let v = 0; let pv = 0;
  if (raw) { const A = new Args(); const a = A.p(raw.from); const b = A.p(raw.to); const st = A.p(status); const c = hitConds(F, A, raw);
    const x = (await big(`SELECT count(DISTINCT h.vid)::int v, count(*)::int pv FROM wa_hits h ${c.join} WHERE h.day BETWEEN ${a} AND ${b} AND h.status = ${st} ${c.where}`, A.v))[0]; v += x.v; pv += x.pv; }
  if (old) {
    // rolled-up days: the sum over paths (a visitor who hit two missing pages on one day counts twice there)
    const x = await db.one("SELECT COALESCE(sum(visitors), 0)::int v, COALESCE(sum(pageviews), 0)::int pv FROM wa_daily WHERE dim = $3 AND day BETWEEN $1 AND $2", [old.from, old.to, status === 404 ? 'notfound' : 'page']);
    v += x.v; pv += x.pv;
  }
  return { visitors: v, pageviews: pv };
};
async function pages(q) {
  const by = q.by == null || q.by === '' ? 'page' : String(q.by); if (!PAGE_BY.includes(by)) bad('Choose what to list: page, entry, exit or notfound.');
  const r = rangeOf(q); const F = filtersOf(q); const lim = limitOf(q);
  if (by === 'page' || by === 'notfound') {
    const st = by === 'page' ? 200 : 404;
    // page list totals: the visitors of the overview (same filters) and the views of every page in the list (none cut off)
    const [m, tot] = await Promise.all([hitAgg(r, F, st), by === 'page' ? sessAgg(r, F, null).then((x) => ({ visitors: (x.get('') || zero()).v, pageviews: 0 })) : visitorsOf(r, F, st)]);
    if (by === 'page') { let pv = 0; m.forEach((x) => { pv += x.pv; }); tot.pageviews = pv; }
    const top = [...m.entries()].sort((a, b) => b[1].pv - a[1].pv || b[1].v - a[1].v || a[0].localeCompare(b[0])).slice(0, lim);
    const tt = by === 'page' ? await titles(r, top.map((x) => x[0])) : new Map();
    const rows = top.map(([path, x]) => (by === 'page' ? { path, title: tt.get(path) || null, visitors: x.v, pageviews: x.pv, avgTime: x.nd ? r1(x.ms / x.nd / 1000) : 0 } : { path, title: 'Page Not Found', visitors: x.v, pageviews: x.pv, count: x.pv }));
    let nd = 0; let ms = 0; m.forEach((x) => { nd += x.nd; ms += x.ms; });
    return { by, from: r.from, to: r.to, rows, totals: by === 'page' ? Object.assign(tot, { avgTime: nd ? r1(ms / nd / 1000) : 0 }) : Object.assign(tot, { count: tot.pageviews }) };
  }
  // entry and exit pages come from the visits
  const dim = by; const [m, tot] = await Promise.all([sessAgg(r, F, dim), sessAgg(r, F, null)]);
  const top = sorted(m).slice(0, lim); const paths = top.map((x) => x[0]).filter(Boolean);
  const [tt, views] = await Promise.all([titles(r, paths), hitAgg(r, noPath(F), 200, paths)]);
  const rows = top.map(([path, x]) => {
    const pv = views.get(path) || { v: 0, pv: 0, nd: 0, ms: 0 }; const s = sessOut(x);
    const o = { path: keyOut(path), title: tt.get(path) || null, visitors: x.v, pageviews: pv.pv, avgTime: pv.nd ? r1(pv.ms / pv.nd / 1000) : 0, sessions: x.n };
    if (by === 'entry') { o.bounceRate = s.bounceRate; o.avgDuration = s.avgDuration; } else o.exits = x.n;
    return o;
  });
  const t = tot.get('') || zero(); const totals = { visitors: t.v, sessions: t.n, pageviews: t.pv };
  if (by === 'entry') { totals.bounceRate = sessOut(t).bounceRate; totals.avgDuration = sessOut(t).avgDuration; } else totals.exits = t.n;
  return { by, from: r.from, to: r.to, rows, totals };
}

// ---------- paths: the page before and after one page ('(entry)' when it opened the visit, '(exit)' when it ended it) ----------
async function paths(q) {
  const p = typeof q.path === 'string' ? q.path.slice(0, 300) : ''; if (!p || p[0] !== '/') bad('Choose a page, like /checkout.');
  const r = rangeOf(q); const F = filtersOf(q); const lim = limitOf(q); const { raw } = await split(r, F, false);
  if (!raw) return { path: p, from: r.from, to: r.to, before: [], after: [] };
  const A = new Args(); const F2 = Object.assign({}, F); delete F2.path;
  const pp = A.p(p); const a = A.p(raw.from); const b = A.p(raw.to);
  const visits = `SELECT DISTINCT h.sid FROM wa_hits h ${needsSess(F2) ? 'JOIN wa_sessions s ON s.sid = h.sid AND s.day = h.day' : ''} WHERE h.path = ${pp} AND h.status = 200 AND h.day BETWEEN ${a} AND ${b} ${needsSess(F2) ? sessWhere(F2, A) : ''}`;
  const rows = await db.all(`WITH seq AS (SELECT h.sid, h.path, lag(h.path) OVER w AS prev, lead(h.path) OVER w AS next FROM wa_hits h WHERE h.sid IN (${visits}) WINDOW w AS (PARTITION BY h.sid ORDER BY h.at, h.id))
    SELECT 'b' side, COALESCE(prev, '(entry)') k, count(DISTINCT sid)::int n FROM seq WHERE path = ${pp} GROUP BY 2
    UNION ALL SELECT 'a', COALESCE(next, '(exit)'), count(DISTINCT sid)::int FROM seq WHERE path = ${pp} GROUP BY 2`, A.v);
  const side = (s) => rows.filter((x) => x.side === s).sort((x, y) => y.n - x.n || x.k.localeCompare(y.k)).slice(0, lim).map((x) => ({ path: x.k, sessions: x.n }));
  return { path: p, from: r.from, to: r.to, before: side('b'), after: side('a') };
}

// ---------- events ----------
async function events(q) {
  const r = rangeOf(q); const F = filtersOf(q); const name = typeof q.name === 'string' && q.name ? q.name.slice(0, 40) : null; const lim = limitOf(q);
  const m = await eventAgg(r, F, name);
  const names = [...m.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).slice(0, lim).map((x) => x[0]);
  const byDay = new Map(names.map((n) => [n, new Map()]));
  if (names.length) {
    const { raw, old } = await split(r, F);
    const put = (n, d, c) => { const x = byDay.get(n); if (x) x.set(d, (x.get(d) || 0) + N(c)); };
    if (raw) { const A = new Args(); const a = A.p(raw.from); const b = A.p(raw.to); const nm = A.p(names); const c = evConds(F, A, raw);
      (await db.all(`SELECT ev.name, ev.day::text d, count(*)::int c FROM wa_events ev ${c.join} WHERE ev.day BETWEEN ${a} AND ${b} AND ev.name = ANY(${nm}) ${c.where} GROUP BY 1, 2`, A.v)).forEach((x) => put(x.name, x.d, x.c)); }
    if (old) (await db.all("SELECT key, day::text d, pageviews c FROM wa_daily WHERE dim = 'event' AND key = ANY($1) AND day BETWEEN $2 AND $3", [names, old.from, old.to])).forEach((x) => put(x.key, x.d, x.c));
  }
  const days = []; for (let d = r.from; d <= r.to; d = addDays(d, 1)) days.push(d);
  return { from: r.from, to: r.to, rows: names.map((n) => ({ name: n, count: m.get(n).count, visitors: m.get(n).visitors, byDay: days.map((d) => ({ d, count: byDay.get(n).get(d) || 0 })) })) };
}

// ---------- realtime ----------
async function realtime(q) {
  const F = filtersOf(q); const lim = Math.min(limitOf(q), 50);
  // live visits: active in the last minutes, and started today or yesterday (ET), so wa_sessions_day narrows the scan
  const A = new Args(); const y = A.p(addDays(track().etDay(), -1)); const w = sessWhere(F, A); const args = A.v;
  const live = (min) => `s.day >= ${y} AND s.last_at > now() - interval '${min} minutes'`;
  const [now, per, pg, src, cc, feed] = await Promise.all([
    db.one(`SELECT count(DISTINCT s.vid)::int v FROM wa_sessions s WHERE ${live(5)} ${w}`, args),
    db.all(`SELECT date_trunc('minute', h.at) m, count(DISTINCT h.vid)::int v FROM wa_hits h JOIN wa_sessions s ON s.sid = h.sid WHERE s.day >= ${y} AND h.at > now() - interval '30 minutes' ${w} GROUP BY 1`, args),
    db.all(`SELECT h.path, count(DISTINCT h.vid)::int v FROM wa_hits h JOIN wa_sessions s ON s.sid = h.sid WHERE s.day >= ${y} AND h.at > now() - interval '30 minutes' AND h.status = 200 ${w} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${lim}`, args),
    db.all(`SELECT COALESCE(s.source, '') k, count(DISTINCT s.vid)::int v FROM wa_sessions s WHERE ${live(30)} ${w} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${lim}`, args),
    db.all(`SELECT COALESCE(s.country, '') k, count(DISTINCT s.vid)::int v FROM wa_sessions s WHERE ${live(30)} ${w} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${lim}`, args),
    db.all(`SELECT h.at, h.path, h.country, h.device, s.source FROM wa_hits h JOIN wa_sessions s ON s.sid = h.sid WHERE s.day >= ${y} AND h.at > now() - interval '30 minutes' ${w} ORDER BY h.at DESC, h.id DESC LIMIT 20`, args)
  ]);
  const pm = new Map(per.map((x) => [new Date(x.m).getTime(), x.v])); const end = Math.floor(Date.now() / 60000) * 60000;
  return {
    attribution: ATTRIBUTION,
    now: { visitors: now.v },
    perMinute: Array.from({ length: 30 }, (_, i) => { const t = end - (29 - i) * 60000; return { m: new Date(t).toISOString(), visitors: pm.get(t) || 0 }; }),
    pages: pg.map((x) => ({ path: x.path, visitors: x.v })),
    sources: src.map((x) => ({ source: keyOut(x.k), visitors: x.v })),
    countries: cc.map((x) => ({ country: keyOut(x.k), visitors: x.v })),
    feed: feed.map((x) => ({ at: x.at, path: x.path, country: x.country || null, device: x.device || null, source: x.source || null }))
  };
}

// ---------- routes ----------
const ACQ = ['channel', 'source', 'medium', 'campaign', 'referrer', 'term'];
const AUD = ['country', 'region', 'city', 'lang', 'newret'];
const TECH = ['device', 'browser', 'os', 'screen'];
function router(h) {
  const r = express.Router();
  r.use((req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  const get = (p, fn) => r.get(p, h(async (req) => { need(req.user, ...STAFF); return fn(req.query || {}); }));
  get('/realtime', realtime);
  get('/overview', overview);
  get('/acquisition', (q) => breakdown(q, ACQ, 'channel', { conv: true }));
  get('/pages', pages);
  get('/paths', paths);
  get('/audience', async (q) => Object.assign(await breakdown(q, AUD, 'country'), { attribution: ATTRIBUTION }));
  get('/tech', (q) => breakdown(q, TECH, 'device'));
  get('/events', events);
  return r;
}

module.exports = { ATTRIBUTION, query: run, router, realtime, overview, breakdown, pages, paths, events, rangeOf, filtersOf };

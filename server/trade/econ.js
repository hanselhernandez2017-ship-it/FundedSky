// SkyX Economic Calendar tab. Events come from providers, each { id, name, events() -> [event] }, where an event is
//   { time (ms), impact 'high' | 'medium' | 'low', currency, country, event, actual, forecast, previous }  (the last three '' when unknown)
// Two providers (docs/areas/trade.md "News and calendar sources"):
//   owner  the owner-maintained list in kv 'trade.calendar' ({ events: [...] }, times as ISO text with a zone). It may give actual,
//          forecast and previous figures; an event with the same name on the same day as a BLS one replaces it.
//   bls    the release schedule the US Bureau of Labor Statistics publishes as a calendar file (a US government work). It gives the
//          date and time only: no forecast, no actual, no previous. The impact level is our own grading (IMPACT below).
// A licensed data provider is added as one more object in PROVIDERS; nothing else changes.
'use strict';

const PULL = require('./pull');
const { clean } = require('../util');

const KV = 'trade.calendar';
const KV_BLS = 'trade.calendar.bls';
const BEHIND_MS = 7 * 86400e3;
const AHEAD_MS = 45 * 86400e3;
const IMPACTS = ['high', 'medium', 'low'];

const BLS = { id: 'bls.ics', name: 'US Bureau of Labor Statistics', domain: 'bls.gov', url: 'https://www.bls.gov/schedule/news_release/bls.ics' };
const IMPACT = [
  [/^(employment situation\b|consumer price index)/i, 'high'],
  [/^(producer price index|job openings and labor turnover|employment cost index|real earnings|productivity and costs|u\.?s\.? import and export price)/i, 'medium']
];
const impactOf = (name) => (IMPACT.find(([re]) => re.test(name)) || [null, 'low'])[1];

// ---------- the BLS calendar file (iCalendar) ----------
// the ms of a wall-clock time in a zone
function zonedMs(y, mo, d, h, mi, zone) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const want = Date.UTC(y, mo - 1, d, h, mi); let t = want;
  for (let i = 0; i < 2; i++) {
    const p = {}; for (const x of fmt.formatToParts(new Date(t))) p[x.type] = +x.value;
    t += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return t;
}
const unescape = (s) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');
function parseIcs(text) {
  // long lines are folded: a line starting with a space or tab continues the one before
  const lines = String(text || '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out = []; let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') ev = {};
    else if (line === 'END:VEVENT') { if (ev && ev.time && ev.name) out.push(ev); ev = null; }
    else if (ev) {
      const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(line); if (!m) continue;
      if (m[1] === 'SUMMARY') ev.name = clean(unescape(m[3]), 160);
      if (m[1] === 'DTSTART') {
        const d = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)\d\d(Z?)$/.exec(m[3].trim()); if (!d) continue;
        // times without a Z are New York time (the file's TZID is US-Eastern)
        ev.time = zonedMs(+d[1], +d[2], +d[3], +d[4], +d[5], d[6] ? 'UTC' : 'America/New_York');
      }
    }
  }
  return out;
}
const blsEvent = (x) => ({ time: x.time, impact: impactOf(x.name), currency: 'USD', country: 'US', event: x.name, actual: '', forecast: '', previous: '' });

// ---------- the owner's list ----------
// one row of the owner's list, or null when it cannot be shown (no name, or a time without a zone)
function ownerEvent(x) {
  if (!x || typeof x !== 'object') return null;
  const text = (v, n) => (typeof v === 'string' || typeof v === 'number' ? clean(String(v), n) : '');
  const when = String(x.time || '');
  const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(when) ? Date.parse(when) : NaN;
  const event = text(x.event, 160);
  if (!Number.isFinite(time) || !event) return null;
  return { time, impact: IMPACTS.includes(x.impact) ? x.impact : 'low', currency: text(x.currency, 3).toUpperCase(), country: text(x.country, 2).toUpperCase(), event,
    actual: text(x.actual, 24), forecast: text(x.forecast, 24), previous: text(x.previous, 24) };
}

// ---------- the service ----------
const db = () => require('../db');
const kv = async (k) => ((await db().one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v || null;
let held = null; const state = new Map(); let timer = null; let busy = false;

const PROVIDERS = [
  { id: 'owner', name: 'FundedSky', events: async () => { const v = await kv(KV); return (Array.isArray(v && v.events) ? v.events : []).slice(0, 2000).map(ownerEvent).filter(Boolean); } },
  { id: 'bls', name: BLS.name, events: async () => {
    if (!held) { const v = await kv(KV_BLS); held = Array.isArray(v && v.events) ? v.events : []; }
    return held.map(blsEvent);
  } }
];

// earlier providers win: the same event name on the same New York day is listed once
const dayNY = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(t);
function combine(lists, now = Date.now()) {
  const seen = new Set(); const out = [];
  for (const { id, events } of lists) {
    const mine = [];
    for (const e of events) {
      if (e.time < now - BEHIND_MS || e.time > now + AHEAD_MS) continue;
      const k = dayNY(e.time) + '|' + e.event.toLowerCase();
      if (seen.has(k)) continue;
      mine.push(k); out.push(Object.assign({}, e, { provider: id }));
    }
    mine.forEach((k) => seen.add(k));
  }
  return out.sort((a, b) => a.time - b.time);
}

async function list(now = Date.now()) {
  const lists = await Promise.all(PROVIDERS.map(async (p) => ({ id: p.id, name: p.name, events: await p.events().catch((e) => { console.error('[feeds] calendar ' + p.id, e.message); return []; }) })));
  const events = combine(lists, now);
  return { events, providers: lists.filter((l) => events.some((e) => e.provider === l.id)).map((l) => ({ id: l.id, name: l.name })) };
}

async function tick(opts = {}) {
  if (busy) return 0; busy = true;
  try {
    let got = null;
    const changed = await PULL.runDue([BLS], state, { everyMs: 6 * 3600e3, ...opts, onBody: (src, text) => { const l = parseIcs(text); if (!l.length) return false; got = l; return true; } });
    if (got) { held = got; if (!opts.noSave) await db().q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2', [KV_BLS, JSON.stringify({ events: got, at: Date.now() })]).catch((e) => console.error('[feeds] calendar save', e.message)); }
    return changed;
  } finally { busy = false; }
}

function start() {
  if (timer || !PULL.enabled()) return;
  const run = () => tick().catch((e) => console.error('[feeds] calendar', e.message));
  run(); timer = setInterval(run, 60000); timer.unref();
}
function stop() { clearInterval(timer); timer = null; }
const reset = () => { held = null; state.clear(); };

module.exports = { PROVIDERS, KV, KV_BLS, parseIcs, ownerEvent, impactOf, combine, list, tick, start, stop, _reset: reset, _held: () => held };

/* Trading Hours: the exchanges' session tables and the arithmetic on them. Pure (no page, no network); tested by
   tools/qa/trade_feeds.test.js. Times are written in each exchange's own zone and turned into moments with Intl, so daylight
   saving is right on both sides. Holidays are computed only where a fixed rule gives them: US (NYSE, CME), London and Euronext.
   Tokyo, Hong Kong and Sydney have only their fixed New Year / Christmas closures; their other holidays follow lunar, equinox
   or yearly announcements and are NOT here (the tab says so). One-off closures are never known here. */

const MIN = 60000;
const DAY = 86400000;

const fmts = new Map();
function partsOf(ms, zone) {
  if (!fmts.has(zone)) fmts.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  const p = {};
  for (const x of fmts.get(zone).formatToParts(new Date(ms))) p[x.type] = Number(x.value);
  return p;
}
/* the moment of a wall-clock time in a zone; day may run past the month's end */
export function zonedMs(y, m, d, hhmm, zone) {
  const [h, mi] = hhmm.split(':').map(Number);
  const want = Date.UTC(y, m - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const p = partsOf(t, zone);
    t += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return t;
}

/* ---------- calendar arithmetic (days as UTC midnights) ---------- */
const day = (y, m, d) => Date.UTC(y, m - 1, d);
const dow = (t) => new Date(t).getUTCDay();
const weekend = (t) => dow(t) === 0 || dow(t) === 6;
/* n-th (1..) or last (-1) given weekday of a month */
function nth(y, m, wd, n) {
  if (n > 0) { const first = day(y, m, 1); return first + (((wd - dow(first) + 7) % 7) + (n - 1) * 7) * DAY; }
  const last = day(y, m + 1, 0);
  return last - ((dow(last) - wd + 7) % 7) * DAY;
}
/* Easter Sunday (Gregorian, anonymous algorithm) */
export function easter(y) {
  const a = y % 19; const b = Math.floor(y / 100); const c = y % 100; const d = Math.floor(b / 4); const e = b % 4;
  const f = Math.floor((b + 8) / 25); const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4); const k = c % 4; const l = (32 + 2 * e + 2 * i - h - k) % 7; const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return day(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}
/* a Saturday holiday moves to Friday, a Sunday one to Monday (US) */
const observed = (t) => (dow(t) === 6 ? t - DAY : dow(t) === 0 ? t + DAY : t);

/* US exchange holidays of a year: Map day -> { name, full }. full: CME is shut too (else its index futures halt early). */
function usHolidays(y) {
  const out = new Map();
  const add = (t, name, full) => out.set(t, { name, full: !!full });
  const ny = day(y, 1, 1);
  /* New Year's Day on a Saturday is not taken the Friday before */
  if (dow(ny) !== 6) add(observed(ny), 'New Year\u2019s Day', true);
  add(nth(y, 1, 1, 3), 'Martin Luther King Jr. Day');
  add(nth(y, 2, 1, 3), 'Presidents\u2019 Day');
  add(easter(y) - 2 * DAY, 'Good Friday', true);
  add(nth(y, 5, 1, -1), 'Memorial Day');
  add(observed(day(y, 6, 19)), 'Juneteenth');
  add(observed(day(y, 7, 4)), 'Independence Day');
  add(nth(y, 9, 1, 1), 'Labor Day');
  add(nth(y, 11, 4, 4), 'Thanksgiving');
  add(observed(day(y, 12, 25)), 'Christmas Day', true);
  return out;
}
/* US early closes: the Friday after Thanksgiving, and July 3 / December 24 when they are a Monday to Thursday */
function usEarly(y) {
  const out = new Set([nth(y, 11, 4, 4) + DAY]);
  for (const t of [day(y, 7, 3), day(y, 12, 24)]) if (dow(t) >= 1 && dow(t) <= 4) out.add(t);
  return out;
}
function ukHolidays(y) {
  const out = new Map();
  const next = (t) => { while (weekend(t) || out.has(t)) t += DAY; return t; };
  out.set(next(day(y, 1, 1)), 'New Year\u2019s Day');
  out.set(easter(y) - 2 * DAY, 'Good Friday');
  out.set(easter(y) + DAY, 'Easter Monday');
  out.set(nth(y, 5, 1, 1), 'Early May Bank Holiday');
  out.set(nth(y, 5, 1, -1), 'Spring Bank Holiday');
  out.set(nth(y, 8, 1, -1), 'Summer Bank Holiday');
  /* a day that is itself a weekday is placed first, so a weekend Christmas moves past Boxing Day */
  for (const [t, name] of [[day(y, 12, 25), 'Christmas Day'], [day(y, 12, 26), 'Boxing Day']].sort((a, b) => weekend(a[0]) - weekend(b[0]))) out.set(next(t), name);
  return out;
}
const euHolidays = (y) => new Map([[day(y, 1, 1), 'New Year\u2019s Day'], [easter(y) - 2 * DAY, 'Good Friday'], [easter(y) + DAY, 'Easter Monday'], [day(y, 5, 1), 'Labour Day'], [day(y, 12, 25), 'Christmas Day'], [day(y, 12, 26), 'Boxing Day']]);
const fixed = (list) => (y) => new Map(list.map(([m, d, name]) => [day(y, m, d), name]));
/* the last weekday before (or on) a date that is not a holiday */
function lastTrading(t, hol) { while (weekend(t) || hol.has(t)) t -= DAY; return t; }

/* ---------- the exchanges ---------- */
/* hours(t, y): the day's sessions [kind, from, to, dayOffset] ('open' regular, 'ext' extended); [] when shut. */
const plain = (regular, holidays, early) => (t, y) => {
  if (weekend(t)) return { list: [] };
  const hol = holidays(y);
  if (hol.has(t)) return { list: [], holiday: hol.get(t) };
  const cut = early && early(t, y, hol);
  if (!cut) return { list: regular.map(([a, b]) => ['open', a, b]) };
  return { list: regular.filter(([a]) => a < cut).map(([a, b]) => ['open', a, b < cut ? b : cut]), early: true };
};

export const EXCHANGES = [
  {
    id: 'cme', name: 'CME', note: 'Equity index futures', zone: 'America/Chicago', holidayData: 'full', continuous: true,
    /* one trade date runs from 17:00 the evening before to 16:00 */
    hours: (t, y) => {
      if (weekend(t)) return { list: [] };
      const hol = usHolidays(y).get(t);
      if (hol && hol.full) return { list: [], holiday: hol.name };
      const eve = ['ext', '17:00', '24:00', -1];
      const night = ['ext', '00:00', '08:30'];
      if (hol) return { list: [eve, ['ext', '00:00', '12:00']], holiday: hol.name, early: true };
      if (usEarly(y).has(t)) return { list: [eve, night, ['open', '08:30', '12:15']], early: true };
      return { list: [eve, night, ['open', '08:30', '15:00'], ['ext', '15:00', '16:00']] };
    }
  },
  {
    id: 'nyse', name: 'NYSE', zone: 'America/New_York', holidayData: 'full',
    hours: (t, y) => {
      if (weekend(t)) return { list: [] };
      const hol = usHolidays(y).get(t);
      if (hol) return { list: [], holiday: hol.name };
      if (usEarly(y).has(t)) return { list: [['ext', '04:00', '09:30'], ['open', '09:30', '13:00'], ['ext', '13:00', '17:00']], early: true };
      return { list: [['ext', '04:00', '09:30'], ['open', '09:30', '16:00'], ['ext', '16:00', '20:00']] };
    }
  },
  { id: 'lse', name: 'LSE', note: 'London', zone: 'Europe/London', holidayData: 'full', hours: plain([['08:00', '16:30']], ukHolidays, (t, y, hol) => ((t === lastTrading(day(y, 12, 24), hol) || t === lastTrading(day(y, 12, 31), hol)) ? '12:30' : null)) },
  { id: 'euronext', name: 'Euronext', note: 'Paris', zone: 'Europe/Paris', holidayData: 'full', hours: plain([['09:00', '17:30']], euHolidays, (t, y) => ((t === day(y, 12, 24) || t === day(y, 12, 31)) ? '14:05' : null)) },
  { id: 'tse', name: 'TSE', note: 'Tokyo', zone: 'Asia/Tokyo', holidayData: 'part', hours: plain([['09:00', '11:30'], ['12:30', '15:30']], fixed([[1, 1, 'New Year Holiday'], [1, 2, 'New Year Holiday'], [1, 3, 'New Year Holiday'], [12, 31, 'New Year Holiday']])) },
  { id: 'hkex', name: 'HKEX', note: 'Hong Kong', zone: 'Asia/Hong_Kong', holidayData: 'part', hours: plain([['09:30', '12:00'], ['13:00', '16:00']], fixed([[1, 1, 'New Year\u2019s Day'], [12, 25, 'Christmas Day']]), (t, y) => ((t === day(y, 12, 24) || t === day(y, 12, 31)) ? '12:00' : null)) },
  { id: 'asx', name: 'ASX', note: 'Sydney', zone: 'Australia/Sydney', holidayData: 'part', hours: plain([['10:00', '16:00']], fixed([[1, 1, 'New Year\u2019s Day'], [12, 25, 'Christmas Day']]), (t, y) => ((t === day(y, 12, 24) || t === day(y, 12, 31)) ? '14:10' : null)) }
];

/* The exchange's local date of a moment, as a UTC-midnight day number */
export function localDay(ms, zone) {
  const p = partsOf(ms, zone);
  return day(p.year, p.month, p.day);
}

/* The sessions of the local days first..last as moments [{ kind, start, end }], in order, neighbours of one kind joined
   (CME's evening and night are one stretch) */
export function sessions(ex, first, last) {
  const out = [];
  for (let t = first; t <= last; t += DAY) {
    const d = new Date(t);
    const y = d.getUTCFullYear();
    for (const [kind, from, to, off = 0] of ex.hours(t, y).list) {
      const at = (hhmm, extra) => zonedMs(y, d.getUTCMonth() + 1, d.getUTCDate() + off + extra, hhmm, ex.zone);
      out.push({ kind, start: at(from, 0), end: to === '24:00' ? at('00:00', 1) : at(to, 0) });
    }
  }
  out.sort((a, b) => a.start - b.start);
  const joined = [];
  for (const s of out) {
    const prev = joined[joined.length - 1];
    if (prev && prev.kind === s.kind && prev.end >= s.start) prev.end = Math.max(prev.end, s.end);
    else joined.push({ ...s });
  }
  return joined;
}

/* The end of the unbroken stretch of trading that holds session i */
function stretchEnd(list, i) {
  let end = list[i].end;
  for (let k = i + 1; k < list.length && list[k].start <= end; k++) end = Math.max(end, list[k].end);
  return end;
}

/* What the exchange is doing at a moment: { state: 'open' | 'ext' | 'pre' | 'post' | 'lunch' | 'holiday' | 'closed', label,
   verb: 'Closes' | 'Opens', at, holiday } (at: when that happens) */
export function statusAt(ex, now) {
  const today = localDay(now, ex.zone);
  const list = sessions(ex, today - DAY, today + 14 * DAY);
  const info = ex.hours(today, new Date(today).getUTCFullYear());
  const holiday = info.holiday || null;
  const i = list.findIndex((s) => s.start <= now && now < s.end);
  const nextRegular = list.find((s) => s.kind === 'open' && s.start > now);
  const out = (state, label, verb, at) => ({ state, label, verb, at, holiday });
  if (i >= 0) {
    const s = list[i];
    if (ex.continuous) return out(s.kind === 'open' ? 'open' : 'ext', s.kind === 'open' ? 'Open' : 'Extended Hours', 'Closes', stretchEnd(list, i));
    if (s.kind === 'open') return out('open', 'Open', 'Closes', s.end);
    if (nextRegular && nextRegular.start <= stretchEnd(list, i)) return out('pre', 'Pre-Market', 'Opens', nextRegular.start);
    return out('post', 'After Hours', 'Closes', s.end);
  }
  const next = ex.continuous ? list.find((s) => s.start > now) : nextRegular;
  const at = next ? next.start : null;
  const before = list.some((s) => s.end <= now && localDay(s.end - MIN, ex.zone) === today && s.kind === 'open');
  if (!ex.continuous && before && next && localDay(next.start, ex.zone) === today) return out('lunch', 'Lunch Break', 'Opens', at);
  if (holiday) return out('holiday', 'Holiday', 'Opens', at);
  return out('closed', 'Closed', 'Opens', at);
}

/* The parts of the exchange's sessions inside [from, to) as fractions of it: [{ kind, left, width }] */
export function bars(ex, from, to) {
  const list = sessions(ex, localDay(from, ex.zone) - DAY, localDay(to, ex.zone) + DAY);
  const out = [];
  for (const s of list) {
    const a = Math.max(from, s.start);
    const b = Math.min(to, s.end);
    if (b > a) out.push({ kind: s.kind, left: (a - from) / (to - from), width: (b - a) / (to - from), start: s.start, end: s.end });
  }
  return out;
}

/* ms -> "2d 4h" / "5h 48m" / "12m" (rounded up, so "0m" is never shown) */
export function until(ms) {
  const m = Math.max(1, Math.ceil(ms / MIN));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d) return d + 'd ' + h + 'h';
  return h ? h + 'h ' + (m % 60) + 'm' : m + 'm';
}

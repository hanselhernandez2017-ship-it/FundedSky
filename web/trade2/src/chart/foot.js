/* The chart's bottom bar and its time formatting: range buttons and Go To on the left, the clock (the trader's own time zone,
   or UTC from its menu) and the %, log and auto scale toggles on the right. Desktop only; phones keep the compact layout.
   The time axis and crosshair follow the same zone as the clock. Daily bars and longer are UTC days, so they keep UTC dates. */

import { CI } from './ui.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const DAY = 86400;

/* [button, seconds shown, interval, spoken] */
export const RANGES = [['1d', DAY, '1m', '1 Day'], ['5d', 5 * DAY, '5m', '5 Days'], ['1m', 30 * DAY, '30m', '1 Month'], ['3m', 91 * DAY, '1h', '3 Months'],
  ['6m', 182 * DAY, '2h', '6 Months'], ['1y', 365 * DAY, '1d', '1 Year'], ['5y', 1826 * DAY, '1w', '5 Years']];

/* The interval a custom date range is shown in: the finest that keeps it under about 1500 candles. */
export function tfFor(span) {
  const r = RANGES.find((x) => span <= x[1]);
  return r ? r[2] : '1w';
}

function parts(sec, utc) {
  const d = new Date(sec * 1000);
  return utc ? { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }
    : { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), wd: d.getDay(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
}

/* "UTC", "UTC-5", "UTC+5:30" */
export function zoneName(ms, zone) {
  const off = zone === 'utc' ? 0 : -new Date(ms).getTimezoneOffset();
  if (!off) return 'UTC';
  const a = Math.abs(off);
  return 'UTC' + (off > 0 ? '+' : '-') + Math.floor(a / 60) + (a % 60 ? ':' + pad(a % 60) : '');
}

export const daily = (tf) => tf === '1d' || tf === '3d' || tf === '1w' || tf === '1M';

/* Crosshair label on the time axis. */
export function crossTime(t, tf, zone) {
  const p = parts(t, zone === 'utc' || daily(tf));
  const day = DAYS[p.wd] + ' ' + p.d + ' ' + MON[p.mo];
  return daily(tf) ? day + " '" + String(p.y).slice(2) : day + ' ' + pad(p.h) + ':' + pad(p.mi);
}

/* Time-axis labels. type: 0 year, 1 month, 2 day, 3 and 4 time of day (Lightweight Charts TickMarkType). */
export function tickLabel(t, type, tf, zone) {
  if (daily(tf)) {
    const p = parts(t, true);
    return type === 0 ? String(p.y) : type === 1 ? MON[p.mo] : String(p.d);
  }
  /* the library says what each tick is: a date (year, month, day: types 0 to 2) or a time of day. A date tick sits at UTC
     midnight, so it is read in the trader's zone, never guessed from the hour */
  const p = parts(t, zone === 'utc');
  if (type > 2) return pad(p.h) + ':' + pad(p.mi);
  if (p.d > 1) return String(p.d);
  return p.mo ? MON[p.mo] : String(p.y);
}

export function footHtml() {
  const sc = (k, text, name) => '<button class="ch-fb" data-sc="' + k + '" aria-pressed="false" aria-label="' + name + '" title="' + name + '">' + text + '</button>';
  return '<div class="ch-ranges" role="group" aria-label="Date Range">' + RANGES.map(([k, , , word]) => '<button class="ch-fb" data-range="' + k + '" aria-label="Show ' + word + '" title="Show ' + word + '">' + k + '</button>').join('') + '</div>'
    + '<span class="ch-div"></span><button class="ch-fb ch-goto" data-act="goto" aria-haspopup="dialog" aria-label="Go To Date Range" title="Go To Date Range">' + CI.calendar + '</button>'
    + '<span class="ch-sp"></span><button class="ch-fb ch-clock" data-act="tz" aria-haspopup="menu" title="Time Zone"><span class="ch-ct"></span><span class="ch-cz"></span></button><span class="ch-div"></span>'
    + sc('pct', '%', 'Percent Scale') + sc('log', 'log', 'Log Scale') + sc('auto', 'auto', 'Auto Fit Price Scale');
}

export function clockText(ms, zone) {
  const p = parts(Math.floor(ms / 1000), zone === 'utc');
  return pad(p.h) + ':' + pad(p.mi) + ':' + pad(p.s);
}

/* The Go To form: two dates, filled with the dates on screen now. */
export function gotoHtml(from, to, zone) {
  const iso = (t) => { const p = parts(t, zone === 'utc'); return p.y + '-' + pad(p.mo + 1) + '-' + pad(p.d); };
  return '<form class="ch-goform" novalidate><h3>Go To Date Range</h3><label class="ch-f"><span>From</span><input type="date" name="from" value="' + iso(from) + '"></label>'
    + '<label class="ch-f"><span>To</span><input type="date" name="to" value="' + iso(to) + '"></label><p class="ch-goerr" role="alert" hidden></p><button type="submit" class="btn sm">Go To</button></form>';
}

/* "2026-12-29" at the start (or end) of that day, in seconds; null when empty or not a date. */
export function dateSec(v, zone, end) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
  if (!m) return null;
  const a = [Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (end ? 1 : 0)];
  const ms = zone === 'utc' ? Date.UTC(a[0], a[1], a[2]) : new Date(a[0], a[1], a[2]).getTime();
  return ms / 1000 - (end ? 1 : 0);
}

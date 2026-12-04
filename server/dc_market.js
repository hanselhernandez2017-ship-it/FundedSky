// Discord bot plugin (dc_market): market data posts run by the 1-minute clock (see server/discord.js, section 6).
//   1. Pre-market brief (channel market): trading weekdays from 8:45 AM ET until the 9:30 open, for ES, NQ, CL and GC: the overnight
//      high and low, the prior session's close and the change since that close.
//   2. Closing recap (channel market): 15 minutes after the close (4:15 PM ET, or 15 minutes after an early close, calendar.js) until
//      75 minutes after it: each market's day change in points and %, and the day's high and low.
// OFF UNTIL A PRICE FEED IS CONNECTED. No price is ever invented: with no feed, nothing is posted and the mod log gets one note a
// week ("Market Brief Is Waiting for a Price Feed"). A market whose numbers are missing, not finite or older than they should be is
// left out; with every market left out nothing is posted, and when a feed is connected the mod log gets one note a day instead
// ("Market Brief Skipped: Price Data Was Stale").
// The feed plugs in through an adapter (setFeed, or I.priceFeed() once the Price Feed integration exists):
//   getQuotes(symbols)       -> { ES: { last: number, at: Date|ms } }                       the latest trade for each symbol
//   getSession(symbol, day)  -> { open, high, low, close, at, final } | null                the session labelled day ('YYYY-MM-DD', ET),
//                               which starts the evening before at 6:00 PM ET. For today it is the session so far; at is when the
//                               numbers were last updated; final is true once the session has closed.
// Every post is claimed with postOnce. An unset channel is skipped quietly. Embeds are #7CC4FF with Title Case titles.
const DC = () => require('./discord');
const SYMS = [['ES', 'E-mini S&P 500'], ['NQ', 'E-mini Nasdaq-100'], ['CL', 'Crude Oil'], ['GC', 'Gold']];
const FEED_MS = 8000;
// How old a number may be when it is read: the brief's live numbers, the recap's closing numbers
const FRESH_BRIEF = 10 * 60000, FRESH_RECAP = 45 * 60000;
let override = null;
// Posts made by this process (kind:day), so a later stale minute in the same window sends no note after a good post
const did = new Set();
// Plug a feed in (or null to remove it). Used by the Price Feed integration when it exists, and by tests with a fake feed.
const setFeed = (f) => { override = f || null; };
function feed() {
  const f = override || (() => { try { const I = require('./integrations'); return typeof I.priceFeed === 'function' ? I.priceFeed() : null; } catch (e) { return null; } })();
  return f && typeof f.getQuotes === 'function' && typeof f.getSession === 'function' ? f : null;
}
const guard = (p) => Promise.race([Promise.resolve().then(() => p), new Promise((_, rej) => setTimeout(() => rej(new Error('price feed timed out')), FEED_MS).unref())]);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const ms = (x) => { const t = x instanceof Date ? x.getTime() : typeof x === 'number' ? x : NaN; return Number.isFinite(t) ? t : null; };
const price = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n) => (n > 0 ? '+' : n < 0 ? '-' : '') + price(Math.abs(n));
const arrow = (n) => (n > 0 ? '🟢' : n < 0 ? '🔴' : '⚪');
const pct = (n, base) => (n >= 0 ? '+' : '-') + Math.abs((n / base) * 100).toFixed(2) + '%';
const plusDays = (day, n) => new Date(new Date(day + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
const HMn = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
const addMin = (hm, n) => { const t = HMn(hm) + n; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
const T = () => require('./dc_content')._t;
// The trading day before day, skipping weekends and full closes
function prevDay(day, cal) { let d = plusDays(day, -1); for (let i = 0; i < 10 && !T().sessionOf(d, cal).open; i++) d = plusDays(d, -1); return d; }

// Fresh, sane numbers for each market. read(sym) returns the market's figures or null; any throw leaves that market out.
async function collect(f, day, prev, now, maxAge, need) {
  let quotes = {}; try { quotes = (await guard(f.getQuotes(SYMS.map((s) => s[0])))) || {}; } catch (e) { console.error('[discord] dc_market quotes', e.message); }
  const out = [];
  for (const [sym, name] of SYMS) {
    try {
      const q = quotes[sym]; const last = q && num(q.last); const qat = q && ms(q.at);
      const [s, p] = await Promise.all([guard(f.getSession(sym, day)), guard(f.getSession(sym, prev))]);
      const hi = s && num(s.high), lo = s && num(s.low), sat = s && ms(s.at), pc = p && num(p.close);
      const fresh = (t) => t != null && t <= now.getTime() + 60000 && now.getTime() - t <= maxAge;
      if (last == null || hi == null || lo == null || pc == null || !(pc > 0) || !(lo > 0) || hi < lo || !fresh(qat) || !fresh(sat)) continue;
      if (need === 'final') { if (!s.final) continue; }
      const close = need === 'final' ? num(s.close) : last; if (close == null || !(close > 0)) continue;
      out.push({ sym, name, last: close, hi, lo, pc, chg: close - pc });
    } catch (e) { console.error('[discord] dc_market ' + sym, e.message); }
  }
  return out;
}
const line = (m) => `${arrow(m.chg)} **${m.sym}** · ${m.name}`;

// The Monday of the ET week holding day
const mondayOf = (day) => plusDays(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));
// Why nothing was posted, to the mod log: no feed at most once a week; a connected feed with no fresh prices at most once a day
async function waitingNote(c, at, f, what) {
  const D = DC(); const mod = D.chan(c, 'mod_log'); if (!mod) return 0;
  if (!f) return (await D.postOnce('dc:mkt:nudge:' + mondayOf(at.day), 'Market data nudge', () => D.send(mod, { embeds: [D.embed({ title: 'Market Brief Is Waiting for a Price Feed', description: 'The pre-market brief and the closing recap are switched off until a price feed is connected in Settings › Integrations › Price Feed. Nothing was posted to the market channel. This note comes at most once a week.' })] }))) === 'posted' ? 1 : 0;
  return (await D.postOnce('dc:mkt:stale:' + at.day, 'Market data stale note', () => D.send(mod, { embeds: [D.embed({ title: 'Market Brief Skipped: Price Data Was Stale', description: `The ${what} was not posted: the price feed is connected but gave no fresh, complete prices for ES, NQ, CL or GC. Nothing was posted to the market channel. Check the feed in Settings › Integrations › Price Feed.` })] }))) === 'posted' ? 1 : 0;
}
async function briefPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'market'); if (!ch || !at.weekday || at.hm < '08:45' || at.hm >= '09:30') return 0;
  const cal = require('./calendar').calendar(at.now); if (!T().sessionOf(at.day, cal).open) return 0;
  const f = feed(); const rows = f ? await collect(f, at.day, prevDay(at.day, cal), at.now, FRESH_BRIEF, 'live') : [];
  if (!rows.length) return did.has('brief:' + at.day) ? 0 : waitingNote(c, at, f, 'pre-market brief');
  const body = rows.map((m) => `${line(m)}\nOvernight High ${price(m.hi)} · Low ${price(m.lo)}\nPrior Close ${price(m.pc)} · Now ${price(m.last)} (${signed(m.chg)}, ${pct(m.chg, m.pc)})`).join('\n\n');
  return (await D.postOnce('dc:mkt:brief:' + at.day, 'Pre-market brief post', () => D.send(ch, { embeds: [D.embed({ title: 'Pre-Market Brief', description: `Overnight action before the ${D.tstamp(T().etInstant(at.day, '09:30'), 't')} open.\n\n${body}` })] }))) === 'posted' ? (did.add('brief:' + at.day), 1) : 0;
}
async function recapPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'market'); if (!ch || !at.weekday) return 0;
  const cal = require('./calendar').calendar(at.now); const s = T().sessionOf(at.day, cal); if (!s.open) return 0;
  const from = addMin(s.close, 15); if (at.hm < from || at.hm >= addMin(s.close, 75)) return 0;
  const f = feed(); const rows = f ? await collect(f, at.day, prevDay(at.day, cal), at.now, FRESH_RECAP, 'final') : [];
  if (!rows.length) return did.has('recap:' + at.day) ? 0 : waitingNote(c, at, f, 'closing recap');
  const body = rows.map((m) => `${line(m)}\nClose ${price(m.last)} · ${signed(m.chg)} (${pct(m.chg, m.pc)})\nDay High ${price(m.hi)} · Low ${price(m.lo)}`).join('\n\n');
  return (await D.postOnce('dc:mkt:recap:' + at.day, 'Closing recap post', () => D.send(ch, { embeds: [D.embed({ title: s.early ? 'Early Close Recap' : 'Closing Recap', description: `How the markets finished on ${D.tstamp(T().etInstant(at.day, '12:00'), 'D')}.\n\n${body}` })] }))) === 'posted' ? (did.add('recap:' + at.day), 1) : 0;
}
async function clock(c, at) {
  let n = 0;
  for (const f of [briefPost, recapPost]) { try { n += (await f(c, at)) || 0; } catch (e) { console.error('[discord] dc_market ' + f.name, e.message); } }
  return n;
}
module.exports = { clock, setFeed, _t: { did, feed, collect, briefPost, recapPost, waitingNote, prevDay, SYMS } };

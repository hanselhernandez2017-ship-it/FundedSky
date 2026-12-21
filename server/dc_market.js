// Discord bot plugin (dc_market): market data posts run by the 1-minute clock (see server/discord.js, section 6).
// FundedSky Trade markets are perpetuals and run 24 hours a day, 7 days a week: no holidays, no opens, no closes. Every schedule
// here is UTC and runs on weekends too. The trading day is the UTC day (it starts at 00:00 UTC).
//   1. Daily Market Brief (channel market): 08:00 to 09:00 UTC every day, for the markets in MARKETS (the top crypto perps, then a
//      commodity, an index and a stock from the other classes in server/trade/instruments.js): the prior UTC day's close, the price
//      now, the change since that close, and the day's high and low so far; plus the next hourly funding time (calendar.js).
//   2. Daily Recap (channel market): 00:15 to 01:15 UTC, for the UTC day that just ended: open, close, change, high and low.
// OFF UNTIL A PRICE FEED IS AVAILABLE. No price is ever invented: with no feed, nothing is posted and the mod log gets one note a
// week ("Market Brief Is Waiting for a Price Feed"). A market whose numbers are missing, not finite or older than they should be is
// left out; with every market left out nothing is posted, and when a feed is connected the mod log gets one note a day instead
// ("Market Brief Skipped: Price Data Was Stale").
// The feed plugs in through an adapter (setFeed, or the FundedSky Trade feed, server/trade/feed.js, only when it runs on
// Hyperliquid: the local replay feed makes up prices, so it is never used here):
//   getQuotes(ids)       -> { 'BTC-PERP': { last: number, at: Date|ms } }          the latest price for each market id
//   getSession(id, day)  -> { open, high, low, close, at, final } | null           the UTC day 'YYYY-MM-DD'. For today it is the day
//                           so far; at is when the numbers were last updated; final is true once the day has ended.
// Every post is claimed with postOnce. An unset channel is skipped quietly. Embeds are #7CC4FF with Title Case titles.
const DC = () => require('./discord');
// Market ids as FundedSky Trade names them (server/trade/instruments.js idOf). Markets the feed does not list are simply left out.
const MARKETS = ['BTC-PERP', 'ETH-PERP', 'SOL-PERP', 'XRP-PERP', 'DOGE-PERP', 'HYPE-PERP', 'XYZ-GOLD-PERP', 'XYZ-CL-PERP', 'XYZ-SPX-PERP', 'XYZ-NVDA-PERP'];
const symOf = (id) => String(id).replace(/-PERP$/, '').replace(/^XYZ-/, '');
const nameOf = (id) => { const sym = symOf(id); return (require('./trade/instruments').NAMES || {})[sym] || sym; };
const SYMS = MARKETS.map((id) => [id, nameOf(id)]);
const FEED_MS = 8000;
// How old a number may be when it is read: the brief's live numbers, the recap's closing numbers
const FRESH_BRIEF = 10 * 60000, FRESH_RECAP = 45 * 60000;
let override = null;
// Posts made by this process (kind:day), so a later stale minute in the same window sends no note after a good post
const did = new Set();
// Plug a feed in (or null to remove it). Used by tests with a fake feed.
const setFeed = (f) => { override = f || null; };
// FundedSky Trade's own feed as an adapter: the mid for the price, hourly candles grouped by UTC day for the sessions
function tradeFeed() {
  try {
    const F = require('./trade/feed'); if (!F.enabled() || F.mode() !== 'hyperliquid') return null; const feed = F.get();
    return {
      getQuotes: async (ids) => { const out = {}; for (const id of ids) { const q = feed.quote(id); if (q && !q.halted && q.mid > 0) out[id] = { last: q.mid, at: q.midAt }; } return out; },
      getSession: async (id, day) => {
        const bars = (await feed.candles(id, '1h')).filter((b) => new Date(b.t).toISOString().slice(0, 10) === day); if (!bars.length) return null;
        const last = bars[bars.length - 1];
        return { open: bars[0].o, high: Math.max(...bars.map((b) => b.h)), low: Math.min(...bars.map((b) => b.l)), close: last.c, at: Date.now(), final: last.t + 3600e3 <= Date.now() && new Date(last.t + 3600e3).toISOString().slice(0, 10) !== day };
      }
    };
  } catch (e) { return null; }
}
function feed() {
  const f = override || tradeFeed();
  return f && typeof f.getQuotes === 'function' && typeof f.getSession === 'function' ? f : null;
}
const guard = (p) => Promise.race([Promise.resolve().then(() => p), new Promise((_, rej) => setTimeout(() => rej(new Error('price feed timed out')), FEED_MS).unref())]);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const ms = (x) => { const t = x instanceof Date ? x.getTime() : typeof x === 'number' ? x : NaN; return Number.isFinite(t) ? t : null; };
// Crypto prices run from 0.0001 to 100,000: more decimals for small numbers
const price = (n) => n.toLocaleString('en-US', n >= 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : n >= 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 4 } : { minimumFractionDigits: 4, maximumFractionDigits: 6 });
const signed = (n) => (n > 0 ? '+' : n < 0 ? '-' : '') + price(Math.abs(n));
const arrow = (n) => (n > 0 ? '🟢' : n < 0 ? '🔴' : '⚪');
const pct = (n, base) => (n >= 0 ? '+' : '-') + Math.abs((n / base) * 100).toFixed(2) + '%';
const plusDays = (day, n) => new Date(new Date(day + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
// The UTC clock for a minute (the plugins get the Eastern clock from the core; FundedSky Trade runs on UTC)
const U = (at) => DC().utcParts(at.now);

// Fresh, sane numbers for each market. any throw leaves that market out.
// need 'live': the price now, against the prior UTC day's close (prev). need 'final': the day's own session, once it has ended,
// against its own open.
async function collect(f, day, prev, now, maxAge, need) {
  let quotes = {}; if (need === 'live') { try { quotes = (await guard(f.getQuotes(MARKETS))) || {}; } catch (e) { console.error('[discord] dc_market quotes', e.message); } }
  const out = [];
  for (const [id, name] of SYMS) {
    try {
      const fresh = (t) => t != null && t <= now.getTime() + 60000 && now.getTime() - t <= maxAge;
      const [s, p] = await Promise.all([guard(f.getSession(id, day)), need === 'live' ? guard(f.getSession(id, prev)) : null]);
      const hi = s && num(s.high), lo = s && num(s.low), sat = s && ms(s.at);
      if (hi == null || lo == null || !(lo > 0) || hi < lo || !fresh(sat)) continue;
      if (need === 'final') {
        const op = num(s.open), cl = num(s.close); if (!s.final || op == null || cl == null || !(op > 0) || !(cl > 0)) continue;
        out.push({ id, sym: symOf(id), name, last: cl, hi, lo, pc: op, chg: cl - op }); continue;
      }
      const q = quotes[id]; const last = q && num(q.last); const qat = q && ms(q.at); const pc = p && num(p.close);
      if (last == null || pc == null || !(pc > 0) || !fresh(qat)) continue;
      out.push({ id, sym: symOf(id), name, last, hi: Math.max(hi, last), lo: Math.min(lo, last), pc, chg: last - pc });
    } catch (e) { console.error('[discord] dc_market ' + id, e.message); }
  }
  return out;
}
const line = (m) => `${arrow(m.chg)} **${m.sym}** · ${m.name}`;

// The Monday of the UTC week holding day
const mondayOf = (day) => plusDays(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));
// Why nothing was posted, to the mod log: no feed at most once a week; a connected feed with no fresh prices at most once a day
async function waitingNote(c, at, f, what) {
  const D = DC(); const mod = D.chan(c, 'mod_log'); if (!mod) return 0; const u = U(at);
  if (!f) return (await D.postOnce('dc:mkt:nudge:' + mondayOf(u.day), 'Market data nudge', () => D.send(mod, { embeds: [D.embed({ title: 'Market Brief Is Waiting for a Price Feed', description: 'The daily market brief and the daily recap are switched off until the FundedSky Trade price feed is running. Nothing was posted to the market channel. This note comes at most once a week.' })] }))) === 'posted' ? 1 : 0;
  return (await D.postOnce('dc:mkt:stale:' + u.day, 'Market data stale note', () => D.send(mod, { embeds: [D.embed({ title: 'Market Brief Skipped: Price Data Was Stale', description: `The ${what} was not posted: the price feed is connected but gave no fresh, complete prices for the listed markets (${MARKETS.slice(0, 4).map(symOf).join(', ')} and others). Nothing was posted to the market channel. Check Trade Health in the back office.` })] }))) === 'posted' ? 1 : 0;
}
async function briefPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'market'); const u = U(at); if (!ch || u.hm < '08:00' || u.hm >= '09:00') return 0;
  const f = feed(); const rows = f ? await collect(f, u.day, plusDays(u.day, -1), at.now, FRESH_BRIEF, 'live') : [];
  if (!rows.length) return did.has('brief:' + u.day) ? 0 : waitingNote(c, at, f, 'daily market brief');
  const body = rows.map((m) => `${line(m)}\nPrior Day Close ${price(m.pc)} · Now ${price(m.last)} (${signed(m.chg)}, ${pct(m.chg, m.pc)})\nDay High ${price(m.hi)} · Low ${price(m.lo)}`).join('\n\n');
  const nf = require('./calendar').nextFunding(at.now);
  return (await D.postOnce('dc:mkt:brief:' + u.day, 'Daily market brief post', () => D.send(ch, { embeds: [D.embed({ title: 'Daily Market Brief', description: `Markets trade 24/7. The UTC trading day started at ${D.tstamp(require('./calendar').dayStart(at.now), 't')}; next funding ${D.tstamp(nf, 'R')}.\n\n${body}` })] }))) === 'posted' ? (did.add('brief:' + u.day), 1) : 0;
}
async function recapPost(c, at) {
  const D = DC(); const ch = D.chan(c, 'market'); const u = U(at); if (!ch || u.hm < '00:15' || u.hm >= '01:15') return 0;
  const day = plusDays(u.day, -1);
  const f = feed(); const rows = f ? await collect(f, day, null, at.now, FRESH_RECAP, 'final') : [];
  if (!rows.length) return did.has('recap:' + day) ? 0 : waitingNote(c, at, f, 'daily recap');
  const body = rows.map((m) => `${line(m)}\nOpen ${price(m.pc)} · Close ${price(m.last)} (${signed(m.chg)}, ${pct(m.chg, m.pc)})\nDay High ${price(m.hi)} · Low ${price(m.lo)}`).join('\n\n');
  return (await D.postOnce('dc:mkt:recap:' + day, 'Daily recap post', () => D.send(ch, { embeds: [D.embed({ title: 'Daily Recap', description: `How the markets finished on ${D.tstamp(new Date(day + 'T12:00:00Z'), 'D')} (UTC day, 00:00 to 24:00).\n\n${body}` })] }))) === 'posted' ? (did.add('recap:' + day), 1) : 0;
}
async function clock(c, at) {
  let n = 0;
  for (const f of [briefPost, recapPost]) { try { n += (await f(c, at)) || 0; } catch (e) { console.error('[discord] dc_market ' + f.name, e.message); } }
  return n;
}
module.exports = { clock, setFeed, _t: { did, feed, collect, briefPost, recapPost, waitingNote, SYMS, MARKETS, tradeFeed } };

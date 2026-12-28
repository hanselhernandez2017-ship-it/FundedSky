// Which trading page trade.<base> serves: Trade 2 (web/dist/trade2.html) or the current FundedSky Trade (web/dist/trade.html).
// Used by the /trade page route in server/index.js; the switch is written by GET/POST /api/admin/trade/v2 (server/trade/adminapi.js).
//
//   kv trade.v2  { mode: 'off' | 'staff' | 'all', beta: [users.id, ...], by?, at? }   (no row = mode 'off', the kill switch)
//   off:   everyone gets the current page (staff can still open Trade 2 with ?v=2)
//   staff: admin, support, risk and finance users (auth.STAFF, not suspended or banned) plus the users in beta get Trade 2
//   all:   everyone gets Trade 2, signed out too
// Overrides, in this order:
//   engine      a signed-in trader whose page would open an engine account (trade_accounts.engine = 'pte': ?acct= names one of theirs,
//               or, with no ?acct=, their newest active evaluation or funded account is one, as /api/trade/boot picks) always gets
//               Trade 2, whatever the mode, ?v=1 or the cookie: the current page reads our own feed and lists markets the engine
//               does not trade. (?v=1 still sets the cookie, which then applies to their other accounts.) web/trade/trade.js
//               sends an engine account chosen there (or remembered by the browser) back here with ?acct=.
//   ?v=1        the current page, and sets the cookie fs_tv=1 (30 days) so it stays the current page ("Use the Old Platform")
//   ?v=2        clears fs_tv; staff get Trade 2 whatever the mode, anyone else follows the mode
//   fs_tv=1     the current page
// /api/trade/* is shared by both pages, so this only picks an HTML file. If the setting cannot be read, the current page is served.
'use strict';

const KEY = 'trade.v2';
const MODES = ['off', 'staff', 'all'];
const COOKIE = 'fs_tv';
const MAX_BETA = 500;
const TTL = 5000;

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// a stored value as { mode, beta }: an unknown mode is 'off', beta keeps positive whole numbers only, without repeats
function norm(v) {
  const o = obj(v); const mode = MODES.includes(o.mode) ? o.mode : 'off';
  const beta = [...new Set((Array.isArray(o.beta) ? o.beta : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, MAX_BETA);
  return { mode, beta };
}

// the page route reads it on every load, so it is kept for a few seconds; the admin route calls clear() after a change
let cache = null;
async function read(db) {
  if (cache && Date.now() - cache.at < TTL) return cache.v;
  const r = await (db || require('../db')).one('SELECT v FROM kv WHERE k=$1', [KEY]);
  const v = Object.assign(norm(r && r.v), r && r.v && r.v.at ? { by: r.v.by || null, at: r.v.at } : {});
  cache = { at: Date.now(), v }; return v;
}
const clear = () => { cache = null; };

const isStaff = (u) => !!(u && u.id && require('../auth').STAFF.includes(u.role) && u.status !== 'suspended' && u.status !== 'banned');
// would the mode alone give this user Trade 2 (no ?v and no cookie)
const byMode = (s, u) => s.mode === 'all' || (s.mode === 'staff' && !!u && (isStaff(u) || (u.id > 0 && s.beta.includes(Number(u.id)))));

// Would this page load open an engine account for this user? Never throws (a failed read: false, and the current page's own
// switch, web/trade/trade.js, still sends an engine account to Trade 2).
async function engineAcct(req, db) {
  const u = req.user; if (!u || !u.id || u.status !== 'active') return false;
  try {
    const D = db || require('../db'); const raw = req.query && req.query.acct; const id = require('./api').parseAcct(Array.isArray(raw) ? false : raw);
    if (id === false) return false;
    const r = id ? await D.one('SELECT engine FROM trade_accounts WHERE id=$1 AND user_id=$2', [id, u.id])
      : await D.one("SELECT engine FROM trade_accounts WHERE user_id=$1 AND kind IN ('eval','funded') AND status='active' ORDER BY created_at DESC, id DESC LIMIT 1", [u.id]);
    return !!(r && r.engine === 'pte');
  } catch (e) { console.error('[trade] version engine read', e.message); return false; }
}

// { v2, cookie: 'set' | 'clear' | null, engine? } for this request. Never throws: a failed read serves the current page.
async function decide(req, db) {
  const q = String((req.query && req.query.v) || ''); const u = req.user || null;
  const had = require('../auth').parseCookies(req.headers.cookie)[COOKIE] === '1';
  if (await engineAcct(req, db)) return { v2: true, cookie: q === '1' ? 'set' : q === '2' && had ? 'clear' : null, engine: true };
  if (q === '1') return { v2: false, cookie: 'set' };
  if (q === '2') { const cookie = had ? 'clear' : null; if (isStaff(u)) return { v2: true, cookie }; let s; try { s = await read(db); } catch (e) { console.error('[trade] version read', e.message); return { v2: false, cookie }; } return { v2: byMode(s, u), cookie }; }
  if (had) return { v2: false, cookie: null };
  let s; try { s = await read(db); } catch (e) { console.error('[trade] version read', e.message); return { v2: false, cookie: null }; }
  return { v2: byMode(s, u), cookie: null };
}

// the fs_tv cookie. hosts.shareCookies adds Domain=.<base> to it like every cookie; only this route reads it, so that is harmless.
function cookieHeader(what) {
  const secure = require('../auth').BASE().startsWith('https') ? '; Secure' : '';
  return what === 'set' ? `${COOKIE}=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}` : `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

module.exports = { KEY, MODES, COOKIE, MAX_BETA, norm, read, clear, isStaff, byMode, engineAcct, decide, cookieHeader };

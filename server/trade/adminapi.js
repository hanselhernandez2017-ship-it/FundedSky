// SkyX: back-office control routes for the Trading Platforms board (web/admin/pages/platforms.js).
// Mounted by server/index.js, just before the /api/admin router:   require('./trade/adminapi').mount(app, { h });
// Every route is under /api/admin/trade, so admin.<base> only (hosts.adminApiOnly), the CSRF origin check and the admin write
// limit apply as for the rest of the back office; this file adds its own staff gate (auth.needStaff) and role checks.
//
// Who: reads need the Trading Platforms board (server/boroles.js: admin, risk, finance). Changes need admin or risk.
// Every change asks for a reason and confirm: true (the board confirms in a drawer first), runs in one transaction that locks the
// kv row it changes, and writes its audit row in that same transaction. A change that changes nothing writes nothing.
//
// Settings the engine, the trade API and the bridge read (this file only writes them):
//   kv trade.markets  { "<MARKET-ID>": { oiPct?: 0.01, oiUsd?: 10000, status?: 'close_only' | 'halted', reason?, by?, at? } }  (by/at: the last change)
//                     oiUsd: a fixed position cap in dollars for an engine pair with no open-interest figure (policy.fixedOiUsd)
//                     oiPct is a FRACTION of the market's Hyperliquid open interest (0.01 = 1%); no oiPct = the plan's own oiPct
//                     (a percent, converted by policy.js). No status (or 'open') = open. An entry left with neither is removed.
//   kv trade.halt     { all: true, reason, by, at }  while Halt All is on;  { all: false, by, at, reason, haltedAt } after Resume.
//   Effective status of a market: statusOf(controls, id) = 'halted' while trade.halt.all, else trade.markets[id].status or 'open'.
//   open:       normal trading.
//   close_only: no order that adds exposure (only close, reduce-only, TP/SL and cancel); checks and the day roll go on.
//   halted:     no orders and no fills (cancel only); rule checks, breaches and the day roll on accounts holding it WAIT, and
//               nothing is closed at a stale price (the owner's default: "halted market: checks wait").
// In this process, events.emit('change', controls) fires after each committed change so the engine can drop its cache at once.
//
// Account tools: look up a trade account by FundedSky account id, trade id (T123) or email. Pause, Unpause and Close go through
// server/perpsw.js (the engine in its own transaction, the bridge mirror, the outbox) exactly as Users › account does (admin.js
// perpsAct): Close needs the same second person (Team › Approval Rules, kind 'close' on the FundedSky account, so either board can
// complete it); the trader is told a neutral reason, and the staff reason stays in the audit log. Until the engine runs here
// (feed off) the board shows them as Coming Soon.
// Audit actions: trade.market.status, trade.market.oi, trade.market.oi_usd, trade.halt.all, trade.halt.resume, trade.staff.pause|unpause|close,
// trade.v2.mode (the Trade 2 switch, kv trade.v2, admins only; read by server/trade/version.js), trade.fees (below),
// trade.copy.mode (the Copy Trading launch switch, kv trade.copy, admins only; read by server/trade/copyswitch.js),
// trade.personal.release (a trader's personal lock ended for a platform error; written by server/trade/personal.js).
//
// Trading fees (GET/POST /fees): two pairs in kv trade.cfg, the only trade.cfg keys this file writes (the rest is kept as it is):
//   crypto                              takerBps / makerBps
//   stocks, indices and commodities     tradfiTakerBps / tradfiMakerBps   (engine.feesFor: any market whose category is not crypto)
// Read by the Trading Platforms board's readers; changed by admins only, with a reason and confirm. Range 0 to FEE_MAX_BPS basis
// points per side, at most 2 decimals, maker never above taker in a pair. Not set = engine.js DEF (crypto 4.5 / 1.5, stocks, indices and commodities 2 / 0.5).
// Each fill stores the fee it paid (trade_fills.fee), so a change never touches existing fills; events.emit('cfg') after the commit
// makes the engine in this process drop its 30-second trade.cfg cache, so the next fill uses the new rates.
// The external engine (server/pte/provision.js cfgOpts, config.js) is told both pairs when it provisions a NEW engine account: its
// EVALUATION_V1 profile charges 0.045% / 0.015% on crypto and 0.020% / 0.005% on other markets, and feePolicy.markets overrides a
// class whose pair here differs. AccountConfig is immutable, so existing engine accounts keep the rates they were created with.
'use strict';

const express = require('express');
const EventEmitter = require('events');
const INS = require('./instruments');
const { bad, clean } = require('../util');

const KEY_MARKETS = 'trade.markets';
const KEY_HALT = 'trade.halt';
const STATUSES = ['open', 'close_only', 'halted'];
const STATUS_NAME = { open: 'Open', close_only: 'Close Only', halted: 'Halted' };
const BOARD = 'platforms';
const WRITERS = ['risk'];
const STAFF_ACTS = ['pause', 'unpause', 'close'];
const KEY_CFG = 'trade.cfg';
const FEE_MAX_BPS = 10;
const events = new EventEmitter(); events.setMaxListeners(0);

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const r8 = (x) => Math.round(x * 1e8) / 1e8;
// percent typed by staff (1 = 1%) -> stored fraction (0.01); '' or null clears the override. Anything else is refused.
function pctToFrac(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? parseFloat(v) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > 100) bad('Enter the open-interest cap as a percent above 0 and at most 100, or leave it empty for the plan default.');
  if (n < 0.001) bad('The smallest open-interest cap is 0.001%.');
  return r8(n / 100);
}
// the effective status of one market from the two kv values
function statusOf(ctrl, id) {
  const c = obj(ctrl); if (obj(c.halt).all === true) return 'halted';
  const s = obj(obj(c.markets)[id]).status; return STATUSES.includes(s) ? s : 'open';
}
// both settings in one read (engine, trade API and bridge may use this; cache it for a second or two at most)
async function readControls(db) {
  const rows = await db.all('SELECT k, v FROM kv WHERE k = ANY($1)', [[KEY_MARKETS, KEY_HALT]]);
  const by = Object.fromEntries(rows.map((r) => [r.k, r.v]));
  return { markets: obj(by[KEY_MARKETS]), halt: obj(by[KEY_HALT]) };
}
// inside a transaction: the kv row locked (made first if missing), its value as an object
async function lockKv(t, k) {
  await t.q("INSERT INTO kv(k, v) VALUES($1, '{}'::jsonb) ON CONFLICT (k) DO NOTHING", [k]);
  const r = await t.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [k]); return Object.assign({}, obj(r && r.v));
}
const saveKv = (t, k, v) => t.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [k, JSON.stringify(v)]);
const auditIn = (t, actor, action, target, meta) => t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, action, target || '', JSON.stringify(meta || {})]);

// Markets the board knows about when the feed is not running (production with TRADE_ON unset): the category lists and the named
// crypto markets from instruments.js. With the feed running, its own list (Hyperliquid's markets) is used.
function staticMarkets() {
  const out = []; const xyz = new Set(); for (const [cat, L] of Object.entries(INS.XYZ)) for (const s of L) { xyz.add(s); out.push({ id: INS.idOf('xyz', 'xyz:' + s), sym: s, label: s + '-USD', name: INS.NAMES[s] || s, cat, dex: 'xyz' }); }
  for (const s of Object.keys(INS.NAMES)) if (!xyz.has(s)) out.push({ id: INS.idOf('', s), sym: s, label: s + '-USD', name: INS.NAMES[s], cat: 'crypto', dex: '' });
  return out;
}
// A fee typed by staff in basis points (4.5 = 0.045% of the position value per side). Anything but a number from 0 to FEE_MAX_BPS
// with at most 2 decimals is refused.
function feeBps(v, name) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? parseFloat(v) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > FEE_MAX_BPS) bad(`Enter the ${name} fee in basis points, from 0 to ${FEE_MAX_BPS}.`);
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-9) bad(`Use at most 2 decimals for the ${name} fee (for example 4.5 or 1.25).`);
  return Math.round(n * 100) / 100;
}
// The fees in force from a trade.cfg value, read the way engine.js config() reads it (a missing or unreadable value is the default)
const FEE_KEYS = ['takerBps', 'makerBps', 'tradfiTakerBps', 'tradfiMakerBps'];
function feesOf(v) {
  const D = require('./engine').DEF; const c = obj(v); const pick = (k) => (c[k] != null && c[k] !== '' && Number.isFinite(+c[k]) && +c[k] >= 0 ? +c[k] : D[k]);
  const out = Object.fromEntries(FEE_KEYS.map((k) => [k, pick(k)]));
  return out;
}
const reasonOf = (b) => { const r = clean(b && b.reason, 300); if (r.length < 3) bad('Add a reason (at least 3 characters). It is saved in the audit log with your name.'); return r; };
const confirmed = (b) => { if (!b || b.confirm !== true) bad('Confirm the change first.'); };
const likeP = (q) => String(q || '').trim().slice(0, 80).replace(/[\\%_]/g, (c) => '\\' + c) + '%';

function mount(app, deps = {}) {
  const h = deps.h; if (typeof h !== 'function') throw new Error('trade/adminapi mount needs { h }');
  const db = () => deps.db || require('../db');
  const feedMod = () => require('./feed');
  // the feed and engine only while SkyX is on (feed.enabled); never started from here
  const FEED = () => (deps.feed !== undefined ? (typeof deps.feed === 'function' ? deps.feed() : deps.feed) : feedMod().enabled() ? feedMod().get() : null);
  const ENG = () => (deps.engine !== undefined ? (typeof deps.engine === 'function' ? deps.engine() : deps.engine) : feedMod().enabled() ? require('./engine').get() : null);
  const BR = deps.boroles || require('../boroles');
  const can = (u, ...roles) => !!u && (u.role === 'admin' || roles.includes(u.role));
  const needRead = (u) => { if (!u || !BR.rolesFor(BOARD).concat('admin').includes(u.role)) bad('This is not available for your role.', 403); };
  const needWrite = (u) => { if (!can(u, ...WRITERS)) bad('Only admins and the risk team can change SkyX controls.', 403); };
  const staffGate = deps.gate || ((req, res, next) => { if (req.user && req.user.id === 0) return res.status(403).json({ error: 'API keys cannot use this.' }); return require('../auth').needStaff(req, res, next); });
  const R = express.Router();
  R.use(staffGate);
  R.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  const engineActs = () => { const E = ENG(); return Object.fromEntries(STAFF_ACTS.map((a) => [a, !!E && typeof E[a] === 'function'])); };
  const notify = async () => { try { events.emit('change', await readControls(db())); } catch (e) { console.error('[trade] controls event', e.message); } };

  // ---------- reads ----------
  // Everything the board's Overview, Markets and Feed Health show, in one call
  R.get('/control', h(async (req) => {
    needRead(req.user);
    const ctrl = await readControls(db()); const F = FEED(); const now = Date.now(); const RU = require('../rules');
    const live = F ? F.list() : []; const list = live.length ? live.slice() : staticMarkets(); const known = new Set(list.map((i) => i.id));
    // the markets SkyX offers (the trading engine's list, server/trade/offered.js): each row says whether it is offered; the engine's
    // pairs our feed does not price are added (engineOnly: engine accounts trade them, with a fixed USD open-interest cap)
    const OFF = require('./offered'); await OFF.ensure().catch(() => {});
    for (const id of OFF.ids()) if (!known.has(id) && INS.ID_RE.test(id)) { const p = id.split('-'); const sym = p.length > 2 ? p[1] : p[0]; const dex = p.length > 2 ? p[0].toLowerCase() : ''; list.push({ id, sym, dex, label: sym + '-USD', name: require('../pte/classes').nameOf(id) || sym, cat: INS.catOf(dex, sym) || 'crypto', engineOnly: true }); known.add(id); }
    // a market with a saved setting that is no longer listed (delisted, or off a category list) stays visible so it can be cleared
    for (const id of Object.keys(ctrl.markets)) if (!known.has(id) && INS.ID_RE.test(id)) { const p = id.split('-'); list.push({ id, sym: p.length > 2 ? p[1] : p[0], label: (p.length > 2 ? p[1] : p[0]) + '-USD', name: '', cat: '', gone: true }); }
    const staleMs = F && F.guard ? F.guard.staleMs : null;
    const markets = list.map((ins) => {
      const m = obj(ctrl.markets[ins.id]); const q = F && !ins.gone && !ins.engineOnly ? F.quote(ins.id) : null; const lc = RU.levClass(ins);
      const midAt = q && q.midAt ? q.midAt : null;
      return { id: ins.id, label: ins.label, name: ins.name, cat: ins.cat, gone: !!ins.gone, levClass: lc, levCap: RU.levCap(null, ins),
        status: STATUSES.includes(m.status) ? m.status : 'open', effective: statusOf(ctrl, ins.id), reason: m.reason || '', by: m.by || null, at: m.at || null,
        oiPct: Number.isFinite(+m.oiPct) && +m.oiPct > 0 ? +m.oiPct : null, offered: OFF.exact(ins.id), engineOnly: !!ins.engineOnly,
        oiUsd: Number.isFinite(+m.oiUsd) && +m.oiUsd > 0 ? +m.oiUsd : null, oiUsdDefault: require('./policy').FIXED_OI_USD,
        mark: q ? q.mark : null, oi: q ? q.oi : null, midAt, ageMs: midAt ? now - midAt : null,
        stale: !!F && !ins.gone && !ins.engineOnly && (!q || q.halted || (staleMs != null && midAt != null && now - midAt > staleMs)), feedHalt: q && q.halted ? q.haltWhy || 'halted' : '' };
    });
    // ctxAgeMs: how old the market list and its funding, oracle and open interest are; ctxAlertMs: when that raises a risk alert;
    // limited: Hyperliquid request types we are backing off from after an HTTP 429 (hl.js Backoff)
    const ctxAge = F && typeof F.ctxAge === 'function' ? F.ctxAge(now) : null; const lim = F && F.t && typeof F.t.limits === 'function' ? F.t.limits() : [];
    const feed = F ? { on: true, name: F.name || '', marketsAt: F.marketsAt || null, lastMsg: F.lastMsg || null, socket: !!(F.sock && F.sock.open), staleMs, stats: Object.assign({}, F.stats || {}), markets: live.length,
      ctxAgeMs: ctxAge, ctxAlertMs: F.ctxAlertMs || null, ctxStale: ctxAge != null && !!F.ctxAlertMs && ctxAge > F.ctxAlertMs, books: typeof F.bookStats === 'function' ? F.bookStats(now) : null, limited: lim.filter((x) => x.until && x.until > Date.now()).map((x) => ({ type: x.type, since: x.since, until: x.until, refused: x.refused, skipped: x.skipped })) }
      : { on: false, name: '', staleMs: null, markets: 0 };
    const names = new Map(); const ids = [...new Set([ctrl.halt.by, ...markets.map((x) => x.by)].filter((x) => Number.isInteger(x)))];
    if (ids.length) for (const u of await db().all('SELECT id, first, last FROM users WHERE id = ANY($1::int[])', [ids])) names.set(u.id, `${u.first || ''} ${u.last || ''}`.trim());
    for (const x of markets) x.byName = x.by ? names.get(x.by) || '' : '';
    const recent = await db().all(`SELECT a.id, a.action, a.target, a.meta, a.created_at, u.first, u.last FROM audit a LEFT JOIN users u ON u.id=a.actor_id
      WHERE a.action LIKE 'trade.market.%' OR a.action LIKE 'trade.halt.%' OR a.action LIKE 'trade.staff.%' ORDER BY a.id DESC LIMIT 30`);
    return { halt: Object.assign({}, ctrl.halt, { byName: ctrl.halt.by ? names.get(ctrl.halt.by) || '' : '' }), markets, feed, offered: OFF.status(), recent: recent.map((r) => ({ id: r.id, action: r.action, target: r.target, meta: r.meta, at: r.created_at, by: `${r.first || ''} ${r.last || ''}`.trim() })),
      can: { write: can(req.user, ...WRITERS) }, engine: engineActs(), now };
  }));

  // Find trade accounts: T123 or 123 (trade id), a FundedSky account id, or an email (start of it)
  R.get('/accounts', h(async (req) => {
    needRead(req.user);
    const q = clean(req.query.q, 80); if (q.length < 2) return { rows: [] };
    const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(q); const v = [likeP(q)]; let w = 'ta.fs_account ILIKE $1 OR u.email ILIKE $1';
    if (m) { v.push(m[1]); w += ' OR ta.id = $2::bigint'; }
    const rows = await db().all(`SELECT ta.id, ta.kind, ta.status, ta.fs_account, ta.balance, ta.start_balance, ta.user_id, u.email, u.first, u.last, u.tid
      FROM trade_accounts ta JOIN users u ON u.id=ta.user_id WHERE ${w} ORDER BY (ta.kind='practice'), ta.id DESC LIMIT 25`, v);
    return { rows: rows.map((r) => ({ id: +r.id, kind: r.kind, status: r.status, payLock: r.pay_lock || null, fs: r.fs_account, balance: +r.balance, start: +r.start_balance, user: r.user_id, email: r.email, name: `${r.first || ''} ${r.last || ''}`.trim(), tid: r.tid })) };
  }));

  const loadAcct = async (raw) => {
    const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(String(raw || '')); if (!m) bad('That trading account was not found.', 404);
    const a = await db().one('SELECT ta.*, u.email, u.first, u.last, u.tid FROM trade_accounts ta JOIN users u ON u.id=ta.user_id WHERE ta.id=$1', [m[1]]); if (!a) bad('That trading account was not found.', 404); return a;
  };
  // One account: status, equity (live prices when the feed is on), day start equity, positions, open orders and recent events
  R.get('/accounts/:id', h(async (req) => {
    needRead(req.user);
    const a = await loadAcct(req.params.id); const F = FEED(); const ctrl = await readControls(db());
    const [P, O, EV] = await Promise.all([
      db().all('SELECT * FROM trade_positions WHERE acct_id=$1 ORDER BY market', [a.id]),
      db().all("SELECT * FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') ORDER BY id DESC LIMIT 50", [a.id]),
      db().all('SELECT id, kind, key, data, created_at, done_at FROM trade_events WHERE acct_id=$1 ORDER BY id DESC LIMIT 15', [a.id]).catch(() => [])]);
    let sum = null; let priced = false;
    if (F) { try { sum = require('./engine').summary(a, P, O, (id) => F.quote(id), (id) => F.instrument(id)); priced = P.every((p) => { const q = F.quote(p.market); return !!q && !q.halted; }); } catch (e) { sum = null; } }
    const pos = P.map((p) => { const q = F ? F.quote(p.market) : null; const mark = q ? q.mark : null; const sz = +p.sz; const entry = +p.entry_px;
      return { market: p.market, sz, entry, lev: p.lev, mark, upl: mark != null ? Math.round(sz * (mark - entry) * 100) / 100 : null, funding: +p.funding || 0, status: statusOf(ctrl, p.market), opened: p.opened_at }; });
    const acts = engineActs(); const prop = a.kind !== 'practice';
    const allow = { pause: prop && a.status === 'active', unpause: prop && a.status === 'paused', close: prop && ['active', 'paused'].includes(a.status) };
    return { acct: { id: +a.id, kind: a.kind, status: a.status, payLock: a.pay_lock || null, fs: a.fs_account, user: a.user_id, email: a.email, name: `${a.first || ''} ${a.last || ''}`.trim(), tid: a.tid,
      start: +a.start_balance, balance: +a.balance, equity: sum ? sum.equity : null, priced, dayStartEquity: a.day_start_equity != null ? +a.day_start_equity : null, dayStartAt: a.day_start_at || null,
      highWater: a.high_water != null ? +a.high_water : null, reason: a.closed_reason || '', pausedAt: a.paused_at || null, breachedAt: a.breached_at || null, passedAt: a.passed_at || null, closedAt: a.closed_at || null, created: a.created_at },
    positions: pos, orders: O.map((o) => ({ id: +o.id, market: o.market, side: o.side, type: o.type, px: o.px, trig: o.trigger_px, sz: o.sz, filled: +o.filled_sz, reduceOnly: o.reduce_only, status: o.status, at: o.created_at })),
    events: EV.map((e) => ({ id: +e.id, kind: e.kind, at: e.created_at, done: e.done_at })),
    actions: Object.fromEntries(STAFF_ACTS.map((k) => [k, { built: acts[k], allowed: allow[k] }])), can: { write: can(req.user, ...WRITERS) } };
  }));

  // ---------- changes (admin, risk; reason + confirm; audited in the same transaction) ----------
  const knownMarket = async (id) => {
    if (!INS.ID_RE.test(id)) bad('That market was not found.', 404);
    const F = FEED(); const live = F ? F.list() : []; if ((live.length ? live : staticMarkets()).some((i) => i.id === id)) return;
    // an engine pair our feed does not price (server/trade/offered.js) can be set too
    const OFF = require('./offered'); await OFF.ensure().catch(() => {}); if (OFF.ids().has(id)) return;
    const ctrl = await readControls(db()); if (!ctrl.markets[id]) bad('That market was not found.', 404);
  };
  const tidy = (M, id) => { const e = obj(M[id]); if ((!e.status || e.status === 'open') && !(e.oiPct > 0) && !(e.oiUsd > 0)) delete M[id]; };

  // Open / Close Only / Halted for one market
  R.post('/markets/:id/status', h(async (req) => {
    needWrite(req.user); const b = obj(req.body); confirmed(b); const id = clean(req.params.id, 50).toUpperCase(); await knownMarket(id);
    const to = clean(b.status, 20); if (!STATUSES.includes(to)) bad('Choose Open, Close Only or Halted.'); const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const M = await lockKv(t, KEY_MARKETS); const e = Object.assign({}, obj(M[id])); const from = STATUSES.includes(e.status) ? e.status : 'open';
      if (from === to) return { changed: false, status: to };
      if (to === 'open') { delete e.status; delete e.reason; } else { e.status = to; e.reason = reason; }
      e.by = req.user.id; e.at = new Date().toISOString(); M[id] = e; tidy(M, id); await saveKv(t, KEY_MARKETS, M);
      await auditIn(t, req.user.id, 'trade.market.status', id, { market: id, from, to, reason });
      return { changed: true, status: to, from };
    });
    if (out.changed) await notify();
    return Object.assign({ ok: true, market: id }, out);
  }));

  // Open-interest cap override for one market: pct is a PERCENT from the board (1 = 1%), stored as a fraction (0.01)
  R.post('/markets/:id/oi', h(async (req) => {
    needWrite(req.user); const b = obj(req.body); confirmed(b); const id = clean(req.params.id, 50).toUpperCase(); await knownMarket(id);
    const frac = pctToFrac(b.pct); const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const M = await lockKv(t, KEY_MARKETS); const e = Object.assign({}, obj(M[id])); const from = +e.oiPct > 0 ? +e.oiPct : null;
      if (from === frac) return { changed: false, oiPct: frac };
      if (frac == null) delete e.oiPct; else e.oiPct = frac;
      e.by = req.user.id; e.at = new Date().toISOString(); M[id] = e; tidy(M, id); await saveKv(t, KEY_MARKETS, M);
      await auditIn(t, req.user.id, 'trade.market.oi', id, { market: id, from, to: frac, reason });
      return { changed: true, oiPct: frac, from };
    });
    if (out.changed) await notify();
    return Object.assign({ ok: true, market: id }, out);
  }));

  // Fixed open-interest cap in USD for one market (oiUsd, whole dollars): used by the trading engine proxy only when neither our feed
  // nor the engine has an open-interest figure for it (server/pte/tradeapi.js oiOf); empty = the default (policy.FIXED_OI_USD)
  R.post('/markets/:id/oi-usd', h(async (req) => {
    needWrite(req.user); const b = obj(req.body); confirmed(b); const id = clean(req.params.id, 50).toUpperCase(); await knownMarket(id);
    const raw = b.usd; const usd = raw === '' || raw == null ? null : typeof raw === 'number' || (typeof raw === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(raw)) ? Math.round(+raw) : NaN;
    if (usd !== null && !(usd >= 100 && usd <= 10000000)) bad('Enter a cap from $100 to $10,000,000, or leave it empty for the default.');
    const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const M = await lockKv(t, KEY_MARKETS); const e = Object.assign({}, obj(M[id])); const from = +e.oiUsd > 0 ? +e.oiUsd : null;
      if (from === usd) return { changed: false, oiUsd: usd };
      if (usd == null) delete e.oiUsd; else e.oiUsd = usd;
      e.by = req.user.id; e.at = new Date().toISOString(); M[id] = e; tidy(M, id); await saveKv(t, KEY_MARKETS, M);
      await auditIn(t, req.user.id, 'trade.market.oi_usd', id, { market: id, from, to: usd, reason });
      return { changed: true, oiUsd: usd, from };
    });
    if (out.changed) await notify();
    return Object.assign({ ok: true, market: id }, out);
  }));

  // Halt All (kill switch) and Resume. Per-market settings are kept and apply again after Resume.
  R.post('/halt-all', h(async (req) => {
    needWrite(req.user); const b = obj(req.body); confirmed(b); const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const H = await lockKv(t, KEY_HALT); if (H.all === true) return { changed: false };
      const v = { all: true, reason, by: req.user.id, at: new Date().toISOString() }; await saveKv(t, KEY_HALT, v);
      await auditIn(t, req.user.id, 'trade.halt.all', 'all', { reason }); return { changed: true };
    });
    if (out.changed) await notify();
    return Object.assign({ ok: true, all: true }, out);
  }));
  R.post('/resume-all', h(async (req) => {
    needWrite(req.user); const b = obj(req.body); confirmed(b); const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const H = await lockKv(t, KEY_HALT); if (H.all !== true) return { changed: false };
      const v = { all: false, reason, by: req.user.id, at: new Date().toISOString(), haltedAt: H.at || null }; await saveKv(t, KEY_HALT, v);
      const ms = H.at ? Date.now() - Date.parse(H.at) : null;
      await auditIn(t, req.user.id, 'trade.halt.resume', 'all', { reason, haltedAt: H.at || null, haltedBy: H.by || null, haltedMs: Number.isFinite(ms) ? ms : null }); return { changed: true };
    });
    if (out.changed) await notify();
    return Object.assign({ ok: true, all: false }, out);
  }));

  // Pause / Unpause / Close one prop account, through server/perpsw.js (deps.perpsw in tests): the engine re-checks the status under
  // the account's row lock and writes its own trade.<event> audit row and outbox event; the bridge mirrors accounts in the same
  // transaction. The trader-facing reason is neutral (TRADER_REASON); the staff reason is only in this route's trade.staff.<act> audit
  // row, which also records who asked, a refusal, and a close waiting for its second person.
  const PWm = () => deps.perpsw || require('../perpsw');
  const approvals = () => deps.approvals || require('../admin');
  const TRADER_REASON = { pause: 'Paused by FundedSky', unpause: 'Resumed by FundedSky', close: 'Closed by FundedSky after a risk review' };
  R.post('/accounts/:id/act', h(async (req) => {
    needWrite(req.user); const b = obj(req.body); confirmed(b); const act = clean(b.act, 20); if (!STAFF_ACTS.includes(act)) bad('Choose Pause, Unpause or Close.');
    const reason = reasonOf(b); const a = await loadAcct(req.params.id);
    if (a.kind === 'practice') bad('Practice accounts have no staff actions.');
    const E = ENG(); if (!E || typeof E[act] !== 'function') bad('This action is coming soon.', 501);
    if (!a.fs_account) bad('This trading account has no FundedSky account, so staff actions cannot run on it.', 409);
    const ok = { pause: a.status === 'active', unpause: a.status === 'paused', close: ['active', 'paused'].includes(a.status) }[act];
    if (!ok) { if (act === 'close') await approvals().dropStale(req, 'close:' + a.fs_account, 'The account was already closed.').catch(() => {}); bad(`This account is ${a.status}, so it cannot be ${act === 'close' ? 'closed' : act + 'd'}.`, 409); }
    const meta = { acct: +a.id, fs: a.fs_account, from: a.status, reason, told: TRADER_REASON[act] };
    const log = (m) => db().q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [req.user.id, 'trade.staff.' + act, 'T' + a.id, JSON.stringify(Object.assign(meta, m))]);
    // Close: the same second person as Users › account › Close (admin.js secondPerson, kind 'close', target the FundedSky account)
    if (act === 'close') {
      const w = await approvals().secondPerson(req, 'close', a.fs_account, { reason }, `Close ${a.fs_account}`);
      if (w) { await log({ ok: true, waiting: 'second person' }); return Object.assign({ ok: true, act, waiting: true }, w); }
      if (req.approvedFrom) meta.approved = { first: req.approvedFrom.byName, firstId: req.approvedFrom.by, firstReason: (req.approvedFrom.payload || {}).reason || null };
    }
    const W = PWm(); let r;
    try {
      r = act === 'close' ? await W.close(a.fs_account, { reason: TRADER_REASON.close, actor: req.user.id })
        : act === 'pause' ? await W.pause(a.fs_account, { reason: TRADER_REASON.pause, actor: req.user.id })
          : await W.unpause(a.fs_account, { reason: TRADER_REASON.unpause, actor: req.user.id });
    } catch (e) { await log({ ok: false, error: clean(e && e.message, 300) }).catch(() => {}); throw e; }
    if (r && r.skipped) { await log({ ok: false, error: 'skipped: ' + r.skipped }).catch(() => {}); bad(`This account is ${r.status || r.skipped}, so it cannot be ${act === 'close' ? 'closed' : act + 'd'}.`, 409); }
    // the same marks Users › account leaves on accounts.sim (admin.js perpsAct), so both boards read a staff pause the same way
    if (act === 'pause') await db().q("UPDATE accounts SET sim = COALESCE(sim, '{}'::jsonb) || '{\"paused\":true}' WHERE id=$1", [a.fs_account]);
    if (act === 'unpause') await db().q("UPDATE accounts SET sim = COALESCE(sim, '{}'::jsonb) - 'paused' - 'riskPause' WHERE id=$1", [a.fs_account]);
    await log({ ok: true });
    return { ok: true, act, result: r && typeof r === 'object' ? r : null };
  }));

  // ---------- trading fees (kv trade.cfg takerBps / makerBps) ----------
  // Reads: the board's readers (admin, risk, finance). Changes: admins only, reason + confirm, audit trade.fees in the same transaction.
  const needFeeWrite = (u) => { if (!u || u.role !== 'admin') bad('Only admins can change trading fees.', 403); };
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  const feesOut = async (u) => {
    const row = await db().one('SELECT v FROM kv WHERE k=$1', [KEY_CFG]); const cur = feesOf(row && row.v); const D = require('./engine').DEF;
    const hist = await db().all(`SELECT a.id, a.meta, a.created_at, a.actor_id, u.first, u.last FROM audit a LEFT JOIN users u ON u.id=a.actor_id
      WHERE a.action='trade.fees' ORDER BY a.id DESC LIMIT 10`);
    // The external engine, read only: what a NEW engine account is sent (provision.js cfgOpts over config.js DEF, as configFor does),
    // the rollout mode, and the rates existing engine accounts were created with (AccountConfig cannot change after creation)
    const PC = require('../pte/config'); let next = null; let mode = 'off';
    try { const o = Object.assign({}, PC.DEF, await require('../pte/provision').cfgOpts(db())); next = {}; for (const k of FEE_KEYS) { next[k] = o[k]; next[k.replace('Bps', 'FeeRate')] = PC.fromBps(o[k]); } } catch (e) { next = null; }
    try { mode = (await require('../pte/adminapi').readMode(db())).mode; } catch (e) { mode = 'off'; }
    const held = await db().all(`SELECT ext_cfg->>'takerFeeRate' AS t, ext_cfg->>'makerFeeRate' AS m, ext_cfg->'tradingProfile'->>'version' AS p,
      ext_cfg->'feePolicy' AS f, count(*)::int AS n FROM trade_accounts WHERE engine='pte' AND status NOT IN ('closed','breached') GROUP BY 1, 2, 3, 4`).catch(() => []);
    const bps = (v) => (v != null && v !== '' ? r4(+v * 1e4) : null); const byPair = new Map();
    for (const x of held) {
      const c = PC.feesByClass({ takerFeeRate: x.t, makerFeeRate: x.m, tradingProfile: x.p ? { version: x.p } : null, feePolicy: x.f });
      const row = { takerBps: bps(c.CRYPTO.taker), makerBps: bps(c.CRYPTO.maker), tradfiTakerBps: bps(c.NON_CRYPTO.taker), tradfiMakerBps: bps(c.NON_CRYPTO.maker) };
      const key = JSON.stringify(row); byPair.set(key, Object.assign(row, { n: x.n + (byPair.has(key) ? byPair.get(key).n : 0) }));
    }
    const accts = [...byPair.values()].sort((a, b) => b.n - a.n).slice(0, 10);
    return Object.assign({}, cur, { defaults: Object.fromEntries(FEE_KEYS.map((k) => [k, D[k]])), maxBps: FEE_MAX_BPS,
      history: hist.map((r) => ({ id: r.id, at: r.created_at, by: `${r.first || ''} ${r.last || ''}`.trim(), byId: r.actor_id, from: obj(r.meta).from || null, to: obj(r.meta).to || null, reason: obj(r.meta).reason || '' })),
      engine: { mode, next, accounts: accts },
      can: { write: !!u && u.role === 'admin' } });
  };
  R.get('/fees', h(async (req) => { needRead(req.user); return feesOut(req.user); }));
  // POST { takerBps, makerBps, tradfiTakerBps, tradfiMakerBps, reason, confirm: true }. All four are sent; the rest of trade.cfg is kept.
  R.post('/fees', h(async (req) => {
    needFeeWrite(req.user); const b = obj(req.body); confirmed(b);
    const to = { takerBps: feeBps(b.takerBps, 'crypto taker'), makerBps: feeBps(b.makerBps, 'crypto maker'), tradfiTakerBps: feeBps(b.tradfiTakerBps, 'stocks, indices and commodities taker'), tradfiMakerBps: feeBps(b.tradfiMakerBps, 'stocks, indices and commodities maker') };
    if (to.makerBps > to.takerBps) bad('The crypto maker fee cannot be higher than the crypto taker fee.');
    if (to.tradfiMakerBps > to.tradfiTakerBps) bad('The stocks, indices and commodities maker fee cannot be higher than its taker fee.');
    const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const v = await lockKv(t, KEY_CFG); const from = feesOf(v);
      if (FEE_KEYS.every((k) => from[k] === to[k])) return { changed: false };
      Object.assign(v, to); await saveKv(t, KEY_CFG, v);
      await auditIn(t, req.user.id, 'trade.fees', KEY_CFG, { from, to, reason, applies: 'new fills on SkyX; new external-engine accounts get both pairs; existing fills and engine accounts unchanged' });
      return { changed: true, from };
    });
    if (out.changed) events.emit('cfg');
    return Object.assign({ ok: true, changed: out.changed, from: out.from || null }, await feesOut(req.user));
  }));

  // Trade 2 switch (server/trade/version.js): which page trade.<base> serves. Admins only, read and change.
  // POST { mode: 'off'|'staff'|'all', beta?: [users.id] (left out = kept), reason, confirm: true }. Audit trade.v2.mode.
  const VER = () => require('./version');
  const needAdminRole = (u) => { if (!u || u.role !== 'admin') bad('Only admins can switch the trading platform version.', 403); };
  const v2Out = async (s) => { const ids = s.beta || []; const us = ids.length ? await db().all('SELECT id, tid, email, first, last, role FROM users WHERE id = ANY($1)', [ids]) : []; return { mode: s.mode, beta: ids, users: us, by: s.by || null, at: s.at || null, modes: VER().MODES }; };
  R.get('/v2', h(async (req) => { needAdminRole(req.user); VER().clear(); return v2Out(await VER().read(db())); }));
  R.post('/v2', h(async (req) => {
    needAdminRole(req.user); const b = obj(req.body); confirmed(b); const V = VER();
    if (!V.MODES.includes(b.mode)) bad('Choose Off, Staff or Everyone.');
    let beta;
    if (b.beta !== undefined) {
      if (!Array.isArray(b.beta) || b.beta.length > V.MAX_BETA) bad(`List at most ${V.MAX_BETA} user IDs for the beta.`);
      beta = [...new Set(b.beta.map(Number))]; if (beta.some((n) => !Number.isSafeInteger(n) || n <= 0)) bad('Beta users are listed by their user ID (a whole number).');
      const found = beta.length ? (await db().all('SELECT id FROM users WHERE id = ANY($1)', [beta])).map((r) => r.id) : [];
      const miss = beta.filter((n) => !found.includes(n)); if (miss.length) bad('No user with ID ' + miss.slice(0, 5).join(', ') + '.');
    }
    const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const cur = await lockKv(t, V.KEY); const was = V.norm(cur); const to = { mode: b.mode, beta: beta === undefined ? was.beta : beta };
      const same = was.mode === to.mode && was.beta.length === to.beta.length && was.beta.every((x, i) => x === to.beta[i]);
      if (same) return { changed: false, v: Object.assign({}, cur, was) };
      const v = Object.assign({}, to, { by: req.user.id, at: new Date().toISOString() }); await saveKv(t, V.KEY, v);
      await auditIn(t, req.user.id, 'trade.v2.mode', 'trade.v2', { from: was.mode, to: to.mode, betaFrom: was.beta, betaTo: to.beta, reason });
      return { changed: true, v };
    });
    V.clear();
    return Object.assign({ ok: true, changed: out.changed }, await v2Out(Object.assign(V.norm(out.v), { by: out.v.by || null, at: out.v.at || null })));
  }));

  // Personal risk controls (server/trade/personal.js): end a trader's own lock ONLY for a proven platform error. Admin or risk,
  // a reason and confirm: true. :id is the trade account (T123 or 123) or its FundedSky account id. Audited as
  // trade.personal.release on T<id>; the released controls stay off until 00:00 UTC. Users › account shows the card and history.
  R.post('/personal/:id/release', h(async (req) => {
    needWrite(req.user); const b = req.body || {}; confirmed(b); const E = ENG(); if (!E || !E.personal) bad('SkyX is not running here.', 503);
    const raw = clean(req.params.id, 64); const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(raw);
    const ta = m ? await db().one('SELECT id, engine FROM trade_accounts WHERE id=$1', [m[1]]) : await db().one('SELECT id, engine FROM trade_accounts WHERE fs_account=$1', [raw]);
    if (!ta) bad('That trading account was not found.', 404);
    if (ta.engine && ta.engine !== 'fs') bad('Risk Settings are not available on accounts on the Trading Engine.', 409);
    return E.personal.release(ta.id, { reason: b.reason, actor: req.user.id });
  }));

  // Copy Trading launch switch (server/trade/copyswitch.js, kv trade.copy): who may use Copy Trading. Readers of the board see the mode in
  // GET /copy (copyadmin.js); admins change it. POST { mode: 'off'|'staff'|'all', reason, confirm: true }. Audit trade.copy.mode on
  // trade.copy, in the same transaction; the same mode again writes nothing. The groups that exist keep their state (copyfan.js).
  const SWM = () => require('./copyswitch');
  const switchOut = async (s) => { const live = await db().one("SELECT count(*) FILTER (WHERE status <> 'ended')::int AS live, count(*) FILTER (WHERE status = 'active')::int AS active FROM copy_groups");
    return { mode: s.mode, by: s.by || null, at: s.at || null, modes: SWM().MODES, live: live.live, active: live.active }; };
  R.get('/copy-switch', h(async (req) => { needRead(req.user); SWM().clear(); return switchOut(await SWM().read(db())); }));
  R.post('/copy-switch', h(async (req) => {
    if (!req.user || req.user.role !== 'admin') bad('Only admins can switch Copy Trading on or off.', 403);
    const b = obj(req.body); confirmed(b); const S = SWM();
    if (!S.MODES.includes(b.mode)) bad('Choose Off, Staff Only or Everyone.');
    const reason = reasonOf(b);
    const out = await db().tx(async (t) => {
      const cur = await lockKv(t, S.KEY); const was = S.norm(cur).mode;
      if (was === b.mode) return { changed: false, v: Object.assign({}, cur, { mode: was }) };
      const n = await t.one("SELECT count(*)::int AS n FROM copy_groups WHERE status <> 'ended'");
      const v = { mode: b.mode, by: req.user.id, at: new Date().toISOString() }; await saveKv(t, S.KEY, v);
      await auditIn(t, req.user.id, 'trade.copy.mode', S.KEY, { from: was, to: b.mode, reason, liveGroups: n.n });
      return { changed: true, v };
    });
    S.clear();
    return Object.assign({ ok: true, changed: out.changed }, await switchOut(Object.assign(S.norm(out.v), { by: out.v.by || null, at: out.v.at || null })));
  }));

  require('./copyadmin').routes(R, { h, db });

  app.use('/api/admin/trade', R);
  return R;
}

module.exports = { mount, statusOf, readControls, pctToFrac, feeBps, feesOf, FEE_KEYS, staticMarkets, events, KEY_MARKETS, KEY_HALT, KEY_CFG, FEE_MAX_BPS, STATUSES, STATUS_NAME, WRITERS };

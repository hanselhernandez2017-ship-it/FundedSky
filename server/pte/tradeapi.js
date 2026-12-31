'use strict';
// Paper Trading Engine (PTE) proxy for SkyX: every /api/trade/* account route for a trade account that lives on the
// engine (trade_accounts.engine = 'pte'). server/trade/api.js checks the session and the account's owner exactly as for our own
// engine (another trader's id is the same 404), then hands the account row here. The browser never talks to the engine and no
// engine credential leaves the server: each call uses a per-trader engine token (subject u<users.id>, server/pte/client.js), so the
// engine's own ownership check backs up ours.
//
// Shapes: the same as server/trade/engine.js gives today (state {acct, sum, orders, ...}, order rows {id, cid, market, side, type,
// px, trig, sz, filled, ...}, history rows, equity points), so Trade 2 (web/trade2/src/engine/live/*) works unchanged. Extras:
//   Market rows (markets, ticker) carry this account's leverage and fees (levRow): the engine's per-market terms for the account
//   (GET /v1/accounts/{id}/trading-terms, cached) with min(maxLev, class cap, our thin-market ceiling). Without terms (the read
//   failed, or a market they omit) the row keeps the engine instrument's maximum, the class cap and the one account fee pair.
//   acct.caps / list row caps = CAPS (what this account can do; Trade 2 lane 16 reads state.acct.caps first). Old-engine accounts
//   send no caps. Order rows carry tif. Order ids are the engine clientOrderId (Trade 2 treats ids as opaque strings).
//   Position TP/SL is an engine OCO whose clientOrderId starts with POS ('fspos-...'): its legs are rows with sz null, which
//   Trade 2 shows as the position's own TP/SL. A bracket (TP/SL sent with an entry) is the engine bracket; until the entry fills
//   its legs are shown as 'waiting' rows on the entry (parent = the entry's id), like our engine. Once the entry is no longer open
//   its legs are the position's TP/SL too (sz null), and the TP/SL dialog moves or replaces them instead of adding a second pair.
//
// Our gates, checked before anything is sent (the engine's own refusals are mapped to the same sentences):
//   account   pay lock (trade_accounts.pay_lock or engine PAYOUT_REVIEW), risk pause (our row 'paused' or engine CLOSE_ONLY /
//             FLATTEN / HALT), breached / passed / closed (our row or the engine) -> api.js gate() and reasonOf()
//   market    the control board (engine.statusNow: close_only / halted), the engine's own restriction on that market or on all
//             (server/pte/restrict.js; refused per market: "ETH-USD is close-only right now") and the engine's price (market.js quote)
//   orders    at most trade.cfg maxOpenOrders (50) open orders; at least trade.cfg minNotional ($10) of value (not reduce-only)
//   size      worst case: every opening order already waiting in this market on the order's side is taken as filled first (the
//             engine fills them without asking us), so opposite limits stacked against a position cannot flip it past the caps.
//             prop class cap as notional: |position after, with this market's waiting orders on the same side| x price <= equity x
//             leverage cap for that market's class (rules.levCap: stocks and indices equity, commodities metals_energy, never
//             above the engine instrument's maxLeverage, the account's trading terms or our thin-market ceiling); open-interest
//             cap (policy.preOrder, oiOf): our Hyperliquid feed's open interest, else the engine's while its status is LIVE, else a
//             fixed USD cap (kv trade.markets oiUsd, default $10,000). A market our feed does not price is thin when the engine says
//             so or its 24h volume there is under trade.cfg thinVolume ($10M): 3x, 0.25% of its open interest
// Orders that only make a position smaller pass the size gates (a rule change must never trap a trader in a position).
//
// Order types an account has beyond market, limit and stop market (capsFrom: only accounts created with advancedTrading): stop limit,
// chase, trailing stop (on an open position only, no activation price: the engine protects nothing before it), up to 3 take profit
// levels with a new order (they share one stop loss, which the engine cannot move), leverage changes and a market order's own max
// slippage (accounts with orderPolicy.marketSlippageRate).
//
// Uncertain answers (timeout, dropped connection, 5xx on a POST): the order is looked up by its clientOrderId and never sent
// again; when it cannot be found the trader is told to check before trying again and the audit log gets 'trade.pte.uncertain'.

const ids = require('./ids');
const PI = require('./instruments');
const POL = require('../trade/policy');
const R = require('../rules');
const LV = () => require('./live');
const { bad, clean, HttpError } = require('../util');

// what an engine account can do (Trade 2 capabilities for the selected account)
const CAPS = Object.freeze({ orderTypes: ['market', 'limit', 'stop-market'], tif: ['gtc', 'ioc', 'post-only'], marginModes: ['cross'], leverageChange: false });
// clientOrderId prefix of the OCO that holds a position's own TP / SL
const POS = 'fspos-';
// what an account created with advancedTrading can do on top of CAPS, as far as its orderPolicy allows. The no* / levelsNeedSl /
// chaseHolds flags say where the engine differs from our own, so SkyX shows those controls as not available
function capsFrom(acc) {
  const e = (acc && acc.effectiveConfig) || null; if (!e || e.advancedTrading !== true) {
    const p = (e && e.orderPolicy) || null; return p && p.allowLeverageChange === true ? Object.assign({}, CAPS, { leverageChange: true }) : CAPS;
  }
  const p = e.orderPolicy || {}; const list = Array.isArray(p.allowedOrderTypes) ? p.allowedOrderTypes : null; const ok = (t) => !list || list.includes(t);
  const orderTypes = [['market', 'MARKET'], ['limit', 'LIMIT'], ['stop-market', 'STOP_MARKET'], ['stop-limit', 'STOP_LIMIT']].filter((x) => ok(x[1])).map((x) => x[0]);
  return Object.assign({}, CAPS, { orderTypes, leverageChange: p.allowLeverageChange !== false, trailingStop: ok('TRAILING_STOP'), tpLevels: p.allowBrackets !== false && ok('STOP_MARKET') && ok('LIMIT'),
    chase: ok('CHASE'), noEntryTrail: true, noTrailActivation: true, noAfterTp1: true, levelsNeedSl: true, noChaseTpSl: true, chaseHolds: true });
}
// a protective order as { base, leg: 'entry' | 'sl' | 'tp' }: the engine's order group first (its take profit levels have their own
// ids), else the ':sl' / ':tp' id
function legOf(x) {
  const cid = String(x.clientOrderId || ''); const g = x.ocoGroup ? String(x.ocoGroup) : '';
  if (x.reduceOnly && g && g !== cid) return { base: g, leg: x.type === 'STOP_MARKET' || x.type === 'TRAILING_STOP' ? 'sl' : 'tp' };
  return ids.orderLeg(cid) || { base: cid, leg: 'entry' };
}
const isTrailRow = (x) => !!x && x.type === 'TRAILING_STOP';
const CHASE = Object.freeze({ maxLo: 0.1, maxHi: 10, ttlLo: 10, ttlHi: 3600, max: 1, ttl: 300, intervalMs: 500, stepTicks: 10000 });
const NO_TRAIL = 'Trailing stops are not available on this account.';
const ENTRY_TRAIL = 'A trailing stop cannot be sent with a new order on this account. Set it on the position after it opens.';
const NO_LEVELS = 'Take profit levels are not available on this account.';
const NO_CHASE = 'Chase orders are not available on this account.';
const NO_SLIP = 'Max slippage is not available on this account.';
const NO_STOPLIMIT = 'Stop limit orders are not available on this account.';
const CHASE_FIXED = 'A chase order moves its own price. Cancel it and place a new one to change it.';
const TRAIL_FIXED = 'A trailing stop moves by itself and cannot be dragged or edited. Set a new stop loss or trailing stop instead.';
const BOTH_SL = 'Choose a stop loss price or a trailing stop, not both.';
const LEVELS_FIXED = 'Take profit levels and their shared stop loss cannot be moved on this account. Cancel them and set new ones.';
const LEVELS_SHARED = 'Your take profit levels share this stop loss, and it cannot be changed on its own. Save a new take profit with it, or use Remove Both first.';
const NOT_FOUND = 'That trading account was not found.';
const ORDER_NF = 'That order was not found.';
const UNCERTAIN = 'We could not confirm this with the trading engine. Check Open Orders and Positions before trying again.';
const DOWN = 'Trading on this account is not available right now. Try again in a moment.';
// engine error codes refusal() answers with DOWN (503)
const M2DOWN = new Set(['NOT_CONFIGURED', 'TIMEOUT', 'NETWORK', 'BAD_RESPONSE', 'AUTH_FAILED', 'UNAUTHORIZED', 'INTERNAL']);
const SETUP = 'This account is still being set up. Try again in a minute.';
// the account takes no orders but cancels: an account HALT, or a full pause (server/pte/live.js STOP_TEXT, effective halt / pause)
const STOP = () => require('./live').STOP_TEXT;
const stopText = (eff) => (eff.pause ? STOP().pause : STOP().halt);
// [nothing filled, part filled] for an IOC / post-only limit the engine cancelled straight away
const NOT_FILLED = {
  ioc: ['Not filled. Your IOC order found no matching price and was cancelled.', 'Partly filled. The rest of your IOC order found no matching price and was cancelled.'],
  'post-only': ['Not placed. Your Post Only order would have filled at once, so it was cancelled.', 'Partly filled. The rest of your Post Only order was cancelled.']
};

const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const r2 = (x) => Math.round(x * 100) / 100;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const r10 = (x) => Math.round(x * 1e10) / 1e10;
const iso = (us) => (num(us) ? new Date(Math.floor(+us / 1000)).toISOString() : null);
const usd = (v) => '$' + Math.round(+v).toLocaleString('en-US');
// a trigger price as money: cents, and more decimals for low-priced markets
const usdPx = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const ORDER_TYPE = { MARKET: 'market', LIMIT: 'limit', STOP_MARKET: 'stop-market', TAKE_PROFIT_MARKET: 'take-profit-market', STOP_LIMIT: 'stop-limit', CHASE: 'limit' };
const TIF_OUT = { GTC: 'gtc', IOC: 'ioc', FOK: 'fok', POST_ONLY: 'post-only' };
const TIF_IN = { gtc: 'GTC', ioc: 'IOC', 'post-only': 'POST_ONLY' };
const STATUS_OUT = { OPEN: 'open', FILLED: 'filled', CANCELED: 'cancelled', CANCELLED: 'cancelled', REJECTED: 'rejected', EXPIRED: 'cancelled' };
// engine cancel codes (free text, "additional reasons may appear") in our engine's words; an unknown code is shown as plain words
const REASON_OUT = { user_requested: 'Cancelled by you', oco_filled: 'The other leg filled', position_closed: 'The position closed', reduce_only: 'No position to reduce',
  insufficient_depth: 'Not enough depth in the book to fill', depth_exceeded: 'Not enough liquidity within the max slippage', post_only_would_cross: 'A Post Only order would have filled at once', ioc_not_filled: 'No matching price for the IOC order',
  fok_not_filled: 'The order could not fill in full at once', account_locked: 'Account locked', account_closed: 'Account closed', daily_pause: 'Daily loss pause' };
function reasonOut(v) {
  const s = clean(v, 120); if (!s) return null;
  const k = s.toLowerCase(); if (REASON_OUT[k]) return REASON_OUT[k];
  if (!/^[a-z0-9_]+$/i.test(s)) return s;
  const w = k.replace(/_+/g, ' ').trim(); return w ? w[0].toUpperCase() + w.slice(1) : null;
}
// average fill price per engine orderId from fill rows (qty-weighted)
function avgByOrder(F) {
  const t = new Map();
  for (const f of Array.isArray(F) ? F : []) { const q = num(f.qty); const p = num(f.avgPrice); if (!(q > 0) || p == null) continue; const c = t.get(f.orderId) || [0, 0]; c[0] += q; c[1] += q * p; t.set(f.orderId, c); }
  return new Map([...t].map(([k, [q, v]]) => [k, r10(v / q)]));
}
const decs = (step) => { const s = String(step); const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };
// a number on an instrument's grid, as the decimal string the engine wants ('down' for sizes, nearest for prices)
function onGrid(v, step, mode) {
  const st = num(step); if (!(st > 0)) return String(v);
  const k = mode === 'down' ? Math.floor(v / st + 1e-9) : Math.round(v / st);
  return (k * st).toFixed(Math.min(12, decs(st)));
}

function defaults() {
  return {
    client: () => require('./client'),
    market: () => require('./market'),
    feed: () => require('../trade/feed').get(),
    eng: () => require('../trade/engine').get(),
    db: () => require('../db'),
    api: () => require('../trade/api'),
    // the engine's own per-market restrictions (close-only / halt on one market or on all; server/pte/restrict.js)
    restrict: () => require('./restrict'),
    // Risk Settings on the engine (server/pte/personal.js)
    personal: () => require('./personal'),
    audit: (actor, action, target, meta) => require('../core').audit(actor, action, target, meta).catch((e) => console.error('[pte] audit', e.message)),
    notify: (userId, title, body) => require('../core').notify(null, userId, title, body, 'accounts').catch((e) => console.error('[pte] notify', e.message)),
    syncWaitMs: 1500, cancelTtlMs: 15000, warnEveryMs: 600000, log: (m) => console.error(m),
    termsTtlMs: 60000, termsRetryMs: 30000, termsWaitMs: 1500,
    settleMs: 800, pollMs: 120, sleep: (ms) => new Promise((r) => setTimeout(r, ms))
  };
}

// 'touch' (trade_accounts.id): an order, a cancel, a TP / SL change or a fill on that account; its open streams read it again at
// once and switch to the fast rate (stream() below)
const bus = new (require('events'))(); bus.setMaxListeners(0);
// Copy Trading (server/trade/copyfan.js): the fan-out runs follower orders inside asCopy(fn), so every engine call they make, reads
// included, goes out at the client's 'trade' priority in the trader's own bucket (PTE_RPS shared with the leader's own calls)
const PRIO = new (require('async_hooks').AsyncLocalStorage)();
const prioOpt = () => (PRIO.getStore() ? { prio: PRIO.getStore() } : {});
const asCopy = (fn) => PRIO.run('trade', fn);

function create(deps) {
  const o = Object.assign(defaults(), deps || {});
  const touch = (id) => { try { bus.emit('touch', id); } catch (e) { /* a listener failed */ } };
  // a route that can change orders or positions: its streams are told afterwards, also when it was refused or uncertain
  const touching = (fn) => async (a, ...rest) => { try { return await fn(a, ...rest); } finally { if (a && a.id) touch(a.id); } };
  const C = () => o.client(); const M = () => o.market(); const E = () => o.eng(); const DB = () => o.db(); const A = () => o.api(); const RS = () => o.restrict();

  const handles = (a) => !!a && a.engine === 'pte';
  const asOf = (a) => ({ role: 'trader', subject: ids.trader(a.user_id) });
  const pathOf = (a, s) => { if (!a.ext_id || !ids.valid(a.ext_id)) bad(SETUP, 409); return '/v1/accounts/' + encodeURIComponent(a.ext_id) + (s || ''); };
  const get = async (a, s, query) => (await C().call('GET', pathOf(a, s), Object.assign({ as: asOf(a), query }, prioOpt()))).data;
  // An account still being opened (trade_accounts 'provisioning') is not on the engine yet: an order, close, cancel or change on it is
  // refused with the dashboard's words (Opening or Setup Problem, live.openingOf) before anything is sent, not with "not found"
  async function notOpenYet(a) {
    if (!a || a.status !== 'provisioning') return;
    const o = (((await LV().openingOf([Object.assign({}, a, { engine: 'pte' })]).catch(() => ({}))) || {})[a.id] || {}).opening === 'setup' ? 'setup' : 'opening';
    bad(LV().OPENING_TEXT[o].reason, 409);
  }
  const send = async (a, method, s, body) => { await notOpenYet(a); return C().call(method, pathOf(a, s), Object.assign({ as: asOf(a), body, read: false }, prioOpt())); };

  // The engine error behind a DOWN answer (code, status, method and path; the engine's text, never a token), one line a minute
  // per kind, so "not available right now" in the logs says what the engine actually did
  const downSaid = new Map();
  function logDown(e, where) {
    const masked = String(e.path || '').split('?')[0].replace(/\/accounts\/[^/]+/, '/accounts/:id'); const k = (where || '') + ' ' + e.code + ' ' + (e.method || '') + ' ' + masked; const t = Date.now(); const w = downSaid.get(k);
    if (w && t - w.at < 60000) { w.n++; return; }
    if (downSaid.size > 200) downSaid.clear(); downSaid.set(k, { at: t, n: 0 });
    o.log('[pte] engine unavailable' + (where ? ' (' + where + ')' : '') + ': ' + e.code + (e.status ? ' HTTP ' + e.status : '') + ' on ' + ((e.method || '?') + ' ' + (masked || '?')) + (e.detail ? ': ' + String(e.detail).slice(0, 160) : '') + (w && w.n ? ' (and ' + w.n + ' more like it in the last minute)' : ''));
  }
  // An engine error as one of our refusals (a sentence api.js codeOf turns into a code). Anything else is rethrown.
  function refusal(e, ctx) {
    if (!e || e instanceof HttpError || !(e instanceof C().HttpError)) throw e;
    const c = ctx || {}; const label = c.label || 'this market';
    if (e.uncertain) bad(UNCERTAIN, 409);
    const M2 = {
      NOT_CONFIGURED: [DOWN, 503], TIMEOUT: [DOWN, 503], NETWORK: [DOWN, 503], BAD_RESPONSE: [DOWN, 503], AUTH_FAILED: [DOWN, 503], UNAUTHORIZED: [DOWN, 503], INTERNAL: [DOWN, 503],
      RATE_LIMITED: ['Too many requests. Wait a moment and try again.', 429],
      NOT_FOUND: [c.order ? ORDER_NF : NOT_FOUND, 404], UNKNOWN_ACCOUNT: [NOT_FOUND, 404], FORBIDDEN: [NOT_FOUND, 404], UNKNOWN_ORDER: [ORDER_NF, 404],
      INSUFFICIENT_MARGIN: ['Not enough margin for this order.', 409],
      MAX_OPEN_ORDERS: ['You can have at most 50 open orders, counting the take profit and stop loss places held for waiting orders.', 409],
      DUPLICATE_LEVERAGE_REQUEST: ['That leverage change was already made.', 409],
      MAX_POSITION: ['A position can be at most the size this account allows.', 409],
      MAX_LEVERAGE: ['A position can be at most the size this account allows at its leverage.', 409],
      FEED_NOT_LIVE: [`Trading in ${label} is paused because its price feed is not live. Try again in a moment.`, 409],
      VENUE_DIVERGENCE: [`Trading in ${label} is paused because its price feed is not live (prices are unsettled). Try again in a moment.`, 409],
      INSTRUMENT_NOT_TRADABLE: [`${label} is not available right now.`, 409],
      MARKET_CLOSED: [`${label} is not available right now.`, 409],
      TRADING_HALTED: [POL.MSG.halted, 409],
      PERSONAL_PAUSED: ['New trades are locked by your risk settings. You can still close positions, set take profit and stop loss, and cancel orders.', 409],
      PERSONAL_TRADE_LIMIT: ['New trades are locked by your Max Trades Per Day until 00:00 UTC. You can still close positions, set take profit and stop loss, and cancel orders.', 409],
      CLOSE_ONLY_MODE: ['This account is paused (close-only mode). You can close positions and cancel orders, but not open new ones.', 409],
      // a staff full pause (PAUSE_TRADING, closes refused too) or the engine's daily pause: no promise about closing either way
      TRADING_PAUSED: ['Trading on this account is paused right now, so this order cannot be placed. You can cancel waiting orders.', 409],
      ACCOUNT_LOCKED: ['This account cannot trade right now.', 409],
      ACCOUNT_CLOSED: ['This account is closed.', 409],
      REDUCE_ONLY_REJECTED: ['A reduce-only order can only make an open position smaller.', 409],
      WOULD_IMMEDIATELY_TRIGGER: ['That trigger price would fire straight away. Move it further from the current price.', 400],
      DEPTH_EXCEEDED: [c.slip ? `Not enough liquidity for ${label} within your max slippage right now.` : `Not enough liquidity for ${label} right now.`, 409],
      CANCEL_PENDING: ['A cancel is already in progress for this order.', 409]
    };
    // a restriction the engine has on this market (or on every market), not on the account: said per market
    if ((e.code === 'CLOSE_ONLY_MODE' || e.code === 'TRADING_HALTED') && c.pteId) { const m = engineMsg(c.pteId, label); if (m && (e.code === 'TRADING_HALTED') === m.halted) bad(m.text, 409); }
    const hit = M2[e.code];
    if (hit && hit[0] === DOWN) logDown(e, c.where);
    if (hit) bad(hit[0], hit[1]);
    // the client's own plain sentence for the rest (invalid tick or size, invalid order...), never the engine's text
    bad(e.message || 'The trading engine refused the request.', e.status === 400 || e.status === 422 ? 400 : 409);
  }
  const guard = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { return refusal(e); } };
  // The engine's own restriction on a market as our refusal: { halted, text } or null (none, or the market is open)
  function engineMsg(pteId, label) {
    let x = null; try { x = RS().info(pteId); } catch (e) { x = null; }
    const st = x ? RS().statusOfMode(x.mode) : 'open'; if (st === 'open') return null;
    const all = x.scope === 'all'; const who = all ? 'Every market' : label;
    if (st === 'halted') return { halted: true, text: `${who} is halted right now. You can cancel orders, but no orders can be placed, closed or filled until ${all ? 'trading' : 'it'} reopens.` };
    return { halted: false, text: `${who} is close-only right now. You can close or reduce ${all ? 'positions' : 'your position'} and cancel orders, but not open or add to ${all ? 'them' : 'one'}.` };
  }
  // the order gate for a market: our control board (POL.marketGate), then the engine's own restriction on it; ctx { posSz, sz, dirn }
  function mkGate(ins, status, ctx) {
    POL.marketGate(status, ctx);
    const m = engineMsg(ins.pteId, ins.label); if (!m) return;
    const c = ctx || {};
    if (m.halted || !c.dirn || POL.grows(c.posSz, c.dirn, c.sz)) bad(m.text, 409);
  }
  // a market's status for the screen: the stricter of our board and the engine's restriction ('open' | 'close_only' | 'halted')
  function mstatus(id) {
    const b = E().statusNow(id); let ins = null; try { ins = M().instrument(id); } catch (e) { ins = null; }
    let x = 'open'; try { x = ins ? RS().statusOf(ins.pteId) : 'open'; } catch (e) { x = 'open'; }
    const R0 = { open: 0, close_only: 1, halted: 2 }; return (R0[x] || 0) > (R0[b] || 0) ? x : b;
  }

  // ---------- markets ----------
  // raw: an engine failure is thrown as it is (the chart maps it itself), else it is a refusal
  async function insOf(id, raw) {
    const m = M(); try { await m.ready(); } catch (e) { if (raw) throw e; refusal(e); }
    const ins = typeof id === 'string' && m.has(id) ? m.instrument(id) : null; if (!ins) bad('That market is not available.', 404); return ins;
  }
  // our id for an engine instrument id: the loaded instrument list first (market.js ourId), else the id rules (instruments.fromPte),
  // else the engine's own id as it is. Stocks, indices and commodities are XYZ-<SYM>-PERP (owner, Dec 28 2026).
  const oursOf = (pteId) => { let m = null; try { m = M().ourId ? M().ourId(pteId) : null; } catch (e) { m = null; } return m || PI.fromPte(pteId) || String(pteId || ''); };
  // our Hyperliquid instrument for a market (class, thin ceiling, open interest), or null
  const feedIns = (id) => { try { return o.feed().instrument(id) || null; } catch (e) { return null; } };
  // ---------- trading terms ----------
  // The engine's per-market terms for one account (fees, final maxLeverage, thinMarket), by engine instrument id. Kept termsTtlMs;
  // an older copy is used while a new one is read, and kept when the read fails (retried after termsRetryMs). Never throws.
  const TERMS = new Map(); // ext_id -> { map, next, p }
  const rate = (v) => (num(v) != null && num(v) >= 0 && num(v) < 1 ? num(v) : null);
  function loadTerms(a) {
    if (!a || a.status === 'provisioning' || !a.ext_id || !ids.valid(a.ext_id)) return Promise.resolve();
    let e = TERMS.get(a.ext_id);
    if (!e) { if (TERMS.size > 6000) TERMS.clear(); TERMS.set(a.ext_id, e = { map: null, next: 0, p: null }); }
    if (!e.p && Date.now() >= e.next) {
      e.p = get(a, '/trading-terms').then((r) => {
        if (!r || !Array.isArray(r.terms)) { e.next = Date.now() + o.termsRetryMs; return; }
        e.map = new Map(r.terms.filter((x) => x && x.instrumentId).map((x) => [String(x.instrumentId), { maxLev: Math.floor(num(x.maxLeverage) || 0), taker: rate(x.takerFeeRate), maker: rate(x.makerFeeRate), thin: x.thinMarket === true }]));
        e.next = Date.now() + o.termsTtlMs;
      }, (err) => { e.next = Date.now() + o.termsRetryMs; o.log('[pte] trading terms: ' + (err && (err.code || err.message))); }).finally(() => { e.p = null; });
    }
    if (e.map || !e.p) return Promise.resolve();
    // the first read: wait a short while, then answer without them
    return new Promise((res) => { const t = setTimeout(res, o.termsWaitMs); if (t.unref) t.unref(); e.p.then(() => { clearTimeout(t); res(); }); });
  }
  const termOf = (a, ins) => { const e = a && ins ? TERMS.get(a.ext_id) : null; return (e && e.map && e.map.get(ins.pteId)) || null; };
  // trade.cfg as last read (capOf is not async)
  let lastCfg = null;
  // A market our feed does not price (no thinOf for it): thin when the engine's terms say so or its 24h volume there is under ours
  function engineThin(a, ins, q0) {
    const t = termOf(a, ins); if (t && t.thin) return true;
    let q = q0; if (!q) { try { q = M().quote(ins.id); } catch (e) { q = null; } }
    const min = lastCfg && lastCfg.thinVolume != null ? +lastCfg.thinVolume : 10e6;
    return !!q && q.dayUsd != null && q.dayUsd < min;
  }
  const thinLev = () => Math.max(1, Math.floor(lastCfg && lastCfg.thinMaxLev != null ? lastCfg.thinMaxLev : 3) || 1);
  // the leverage this account may use on a market: rules class cap, the engine instrument's maximum, the account's trading terms,
  // our thin-market ceiling
  function capOf(a, ins) {
    const S = a.rules && typeof a.rules === 'object' ? a.rules : null; if (!S || S.mode !== 'perps') return 0;
    const fi = feedIns(ins.id); let cap;
    // without our feed's instrument: the class from the engine instrument's own category (ins.cat: stocks -> equity, crypto ->
    // btc_eth / top10 / crypto), never above its maxLeverage
    if (fi) { cap = R.levCap(S, fi); try { cap = Math.min(cap, E().marketMaxLev(fi)); } catch (e) { /* engine not started */ } } else cap = R.levCap(S, { sym: ins.sym, cat: ins.cat, dex: ins.dex, maxLev: ins.maxLev });
    if (!fi && engineThin(a, ins)) cap = Math.min(cap, thinLev());
    const t = termOf(a, ins); if (t && t.maxLev > 0) cap = Math.min(cap, t.maxLev);
    return Math.max(0, Math.min(cap, ins.maxLev || cap));
  }
  async function cfg() { const e = E(); await e.controls(); return (lastCfg = await e.config()); }
  // Where a market's open-interest cap comes from (Dec 28 2026), in this order:
  //   feed    our Hyperliquid feed prices the same market and has its open interest: the plan's share of it (policy.oiFrac)
  //   engine  the engine's ticker carries open interest (market.js quote.oi; the spec has none today): the same share of that
  //   fixed   neither: a fixed cap in USD, kv trade.markets["<MARKET-ID>"].oiUsd or policy.FIXED_OI_USD ($10,000)
  // -> { src, quote (for policy.preOrder), capUsd (fixed only) }. eq: the engine quote already read (else read here).
  function oiOf(ins, fi, eq, markets) {
    let fq = null; try { fq = fi ? o.feed().quote(ins.id) : null; } catch (err) { fq = null; }
    let q = eq; if (!q && !(fq && +fq.oi > 0)) { try { q = M().quote(ins.id); } catch (err) { q = null; } }
    return POL.oiSource(ins.id, fq, q, markets);
  }
  function thinOi(a, ins, fi, q, c) {
    let thin = false; try { thin = fi ? !!E().thinOf(fi) || !!(termOf(a, ins) || {}).thin : engineThin(a, ins, q); } catch (e) { thin = false; }
    return thin && c.thinOiPct > 0 ? Math.min(1, c.thinOiPct / 100) : null;
  }

  // ---------- account ----------
  async function live(a) {
    await notOpenYet(a);
    const [acc, open] = await Promise.all([get(a, ''), get(a, '/orders', { status: 'OPEN', limit: 200 }), loadTerms(a)]);
    keepMeta(a, acc);
    return { acc: acc || {}, open: (Array.isArray(open) ? open : []).filter((x) => x && x.status === 'OPEN') };
  }
  // per account, from its last read: capabilities, the market slippage bound and the leverage chosen per engine instrument
  const META = new Map(); const NOMETA = Object.freeze({ caps: CAPS, slip: null, working: {} });
  function keepMeta(a, acc) {
    if (!acc) return; if (META.size > 6000) META.clear();
    const p = (acc.effectiveConfig || {}).orderPolicy || {};
    META.set(a.ext_id, { caps: capsFrom(acc), slip: num(p.marketSlippageRate), working: Object.assign({}, acc.workingLeverage) });
  }
  const metaOf = (a) => (a && META.get(a.ext_id)) || NOMETA;
  // the leverage in use on a market: the chosen one, never above what the account allows there
  function levNow(a, ins) { const cap = capOf(a, ins); const w = num(metaOf(a).working[ins.pteId]); return w > 0 ? Math.min(cap, w) : cap; }
  // take profit levels of an entry order (by account and order group): the engine keeps them on the entry only, so they are read once
  const LEVELS = new Map();
  async function loadLevels(a, open) {
    const want = new Set();
    for (const x of open) {
      if (Array.isArray(x.bracketTakeProfits)) { LEVELS.set(a.ext_id + '|' + x.clientOrderId, x.bracketTakeProfits); continue; }
      const l = legOf(x); if (l.leg === 'tp' && !l.base.startsWith(POS) && !LEVELS.has(a.ext_id + '|' + l.base)) want.add(l.base);
    }
    if (!want.size) return;
    const rows = await get(a, '/orders', { limit: 1000 }).catch(() => null); if (!Array.isArray(rows)) return;
    if (LEVELS.size > 6000) LEVELS.clear();
    for (const base of want) { const e = rows.find((r) => r && r.clientOrderId === base); LEVELS.set(a.ext_id + '|' + base, e && Array.isArray(e.bracketTakeProfits) ? e.bracketTakeProfits : null); }
  }
  // { no, pct } when this open order is one of an entry's take profit levels, else null
  function levelOf(a, x) {
    const l = legOf(x); if (l.leg !== 'tp') return null;
    const T = LEVELS.get(a.ext_id + '|' + l.base); if (!Array.isArray(T)) return null;
    const i = T.findIndex((t) => num(t.price) === num(x.limitPrice)); if (i < 0) return null;
    const total = T.reduce((s, t) => s + (num(t.qty) || 0), 0);
    return { no: i + 1, pct: total > 0 ? r2((num(T[i].qty) || 0) / total * 100) : null };
  }
  // Our row as the gates see it, by the one rule the dashboard uses too (server/pte/live.js effective): our own state wins when it is
  // not active (risk pause, a mirrored breach, closed); otherwise the engine's (a breach or pass the mirror has not applied yet, a
  // payout under review, a close-only mode; a payout of ours keeps the payout message unless the engine halts).
  // halt: the engine refuses every order on the account (closes too; cancels still work), so it gets its own sentence (stopText: halt or full pause),
  // also when our row is already 'paused' by the mirror of that halt. acc: the engine's account object (null: not read, ours stands).
  function effective(row, acc) {
    const x = Object.assign({}, row);
    if (!acc) return x;
    const e = LV().effective(Object.assign({}, row, { engine: 'pte' }), { status: acc.status, reason: acc.statusReason, mode: acc.tradingMode || {}, paused: acc.platformPaused === true ? 'platform' : acc.operatorPaused === true ? 'operator' : null });
    Object.assign(x, { status: e.status, closed_reason: e.closed_reason });
    if (e.halt) { x.halt = true; x.pause = !!e.pause; }
    return x;
  }
  function posOut(a, p, ctrlStatus) {
    const market = oursOf(p.instrumentId); const ins = M().instrument(market); const q = M().quote(market) || {};
    const sz = num(p.qty) || 0; const entry = num(p.entryPrice) || 0; const mark = num(p.markPrice) || num(q.mark) || entry;
    const lev = (ins && levNow(a, ins)) || 1; const n = Math.abs(sz) * mark; const u = num(p.unrealizedPnl) != null ? num(p.unrealizedPnl) : sz * (mark - entry);
    const mmr = ins && ins.mmr != null ? ins.mmr : 0.005;
    return { market, sz, entry, mark, lev, upnl: r6(u), margin: r6(n / lev), notional: r6(n), realized: 0, funding: 0, openedAt: null, halted: !!q.halted, roe: n ? r6(u / (n / lev)) : 0, mmr: r10(mmr), maint: r6(n * mmr), status: ctrlStatus(market) };
  }
  // A TP / SL leg that is the position's own: a position OCO leg (POS), or a bracket leg (<entry cid>:tp / :sl) whose entry is no
  // longer open (it filled, or the rest of it was cancelled), so the engine's legs now guard the position. openIds: the clientOrderIds
  // of the open orders; without it (history rows) only POS legs count.
  function isPosLeg(x, openIds) {
    const l = legOf(x);
    return l.leg !== 'entry' && !!x.reduceOnly && (l.base.startsWith(POS) || (!!openIds && !openIds.has(l.base)));
  }
  const openIdsOf = (open) => new Set(open.map((x) => String(x.clientOrderId)));
  // one engine order -> our order row (engine.js orderOut); lev: the market's leverage for this account
  function orderOut(a, x, openIds) {
    const cid = String(x.clientOrderId || ''); const leg = legOf(x);
    const market = oursOf(x.instrumentId); const ins = M().instrument(market);
    const tpsl = leg.leg !== 'entry' && !!x.reduceOnly;
    const type = tpsl ? leg.leg : ORDER_TYPE[x.type] || String(x.type || '').toLowerCase();
    const trig = tpsl ? (num(x.stopPrice) != null ? num(x.stopPrice) : num(x.limitPrice)) : num(x.stopPrice);
    // a TP / SL leg's size: open, the position's own legs have none (they close the whole position); in history (no openIds) a leg
    // shows the size it covered, and none when it never had one (a bracket leg cancelled with its unfilled entry)
    const level = tpsl ? levelOf(a, x) : null;
    const q0 = num(x.qty); const sz = !tpsl ? q0 : level ? q0 : openIds ? (isPosLeg(x, openIds) ? null : q0) : q0 > 0 ? q0 : null;
    const more = {};
    if (level) more.leg = level;
    if (x.type === 'STOP_LIMIT') more.triggered = !!x.triggered;
    if (isTrailRow(x)) more.trail = trailOut(x);
    if (x.type === 'CHASE' && x.chase) more.chase = { maxPct: null, ttlSec: num(x.chase.durationMs) / 1000, from: null, until: num(x.createdTsUs) ? Math.floor(+x.createdTsUs / 1000) + num(x.chase.durationMs) : null, limit: num(x.chase.priceLimit), moves: null };
    return Object.assign({ id: cid, cid, market, side: String(x.side).toUpperCase() === 'BUY' ? 'buy' : 'sell', type, px: tpsl ? null : num(x.limitPrice), trig: isTrailRow(x) && trig == null ? trailStart(x, market) : trig, sz,
      filled: num(x.filledQty) || 0, avg: num(x.avgPrice), reduceOnly: !!x.reduceOnly, parent: null, status: STATUS_OUT[x.status] || String(x.status || '').toLowerCase(), reason: reasonOut(x.reason),
      lev: ins ? levNow(a, ins) || null : null, tif: TIF_OUT[x.tif] || 'gtc', at: iso(x.createdTsUs), upd: iso(x.updatedTsUs) }, more);
  }
  // a trailing stop in our shape (engine.js trailOut); it trails from the first mark after it was placed
  function trailOut(x) {
    const t = x.trailing || {}; const by = num(t.distance) != null ? 'px' : 'pct';
    return { by, value: by === 'px' ? num(t.distance) : r6((num(t.rate) || 0) * 100), activation: num(t.activationPrice), from: null, best: num(t.extreme), active: num(t.extreme) != null || num(t.activationPrice) == null };
  }
  // where a trailing stop the engine has not priced yet will start: the distance from the current mark
  function trailStart(x, market) {
    const q = M().quote(market) || {}; const mk = num(q.mark); const t = trailOut(x); if (!(mk > 0) || !(t.value > 0)) return null;
    return r10(mk + (String(x.side).toUpperCase() === 'SELL' ? -1 : 1) * (t.by === 'px' ? t.value : mk * t.value / 100));
  }
  // open rows, newest first, plus the waiting TP / SL of an entry whose bracket legs do not exist yet
  function ordersOut(a, open) {
    const have = openIdsOf(open);
    const out = [];
    // an add can leave a market with more than one trailing stop (syncTpSl): the screen shows the first, which trails closest
    const trail = new Map();
    for (const x of open) { if (!isTrailRow(x)) continue; const t = trail.get(x.instrumentId); if (!t || (num(x.createdTsUs) || 0) < (num(t.createdTsUs) || 0)) trail.set(x.instrumentId, x); }
    for (const x of open) {
      if (isTrailRow(x) && trail.get(x.instrumentId) !== x) continue;
      // a TP / SL leg we asked the engine to cancel (replaced by a new OCO) is gone in a moment: not shown as a second pair
      if (isCancelling(String(x.clientOrderId || ''))) continue;
      const r = orderOut(a, x, have); out.push(r);
      if (r.type === 'tp' || r.type === 'sl' || r.reduceOnly) continue;
      const T = Array.isArray(x.bracketTakeProfits) ? x.bracketTakeProfits : []; const total = T.reduce((t, y) => t + (num(y.qty) || 0), 0);
      T.forEach((y, i) => {
        const id = r.cid + ':tp' + (i + 1);
        if (open.some((z) => z.ocoGroup === r.cid && num(z.limitPrice) === num(y.price) && legOf(z).leg === 'tp')) return;
        out.push({ id, cid: id, market: r.market, side: r.side === 'buy' ? 'sell' : 'buy', type: 'tp', px: null, trig: num(y.price), sz: null, filled: 0, avg: null, reduceOnly: true, parent: r.cid, status: 'waiting', reason: null, lev: r.lev, tif: 'gtc', at: r.at, upd: r.upd, leg: { no: i + 1, pct: total > 0 ? r2((num(y.qty) || 0) / total * 100) : null } });
      });
      for (const [k, f] of [['tp', 'bracketTakeProfit'], ['sl', 'bracketStopLoss']]) {
        const v = num(x[f]); if (v == null || have.has(r.cid + ':' + k)) continue;
        out.push({ id: r.cid + ':' + k, cid: r.cid + ':' + k, market: r.market, side: r.side === 'buy' ? 'sell' : 'buy', type: k, px: null, trig: v, sz: null, filled: 0, avg: null, reduceOnly: true, parent: r.cid, status: 'waiting', reason: null, lev: r.lev, tif: 'gtc', at: r.at, upd: r.upd });
      }
    }
    return out;
  }
  function sumOut(a, acc, open, ctrlStatus) {
    const pos = (Array.isArray(acc.positions) ? acc.positions : []).filter((p) => num(p.qty)).map((p) => posOut(a, p, ctrlStatus));
    const balance = num(acc.balance) || 0; const upnl = num(acc.unrealizedPnl) != null ? num(acc.unrealizedPnl) : pos.reduce((s, p) => s + p.upnl, 0);
    const equity = num(acc.equity) != null ? num(acc.equity) : balance + upnl;
    let reserved = 0;
    for (const x of open) {
      if ((x.type !== 'LIMIT' && x.type !== 'CHASE') || x.reduceOnly) continue;
      const ins = M().instrument(oursOf(x.instrumentId)); const lev = (ins && levNow(a, ins)) || 1;
      reserved += Math.max(0, (num(x.qty) || 0) - (num(x.filledQty) || 0)) * (num(x.limitPrice) || 0) / lev;
    }
    return totals(balance, equity, upnl, pos, reserved);
  }
  // the account figures from positions (each with mark, margin, maint, notional): used, free, health, liquidation prices
  function totals(balance, equity, upnl, pos, reserved) {
    let used = 0, maint = 0, ntl = 0;
    for (const p of pos) { used += p.margin; maint += p.maint; ntl += p.notional; }
    for (const p of pos) {
      const others = equity - maint; let liq = null;
      if (p.sz > 0) liq = p.mark - others / (p.sz * (1 - p.mmr)); else if (p.sz < 0) liq = p.mark + others / (-p.sz * (1 + p.mmr));
      p.liqPx = liq != null && liq > 0 && Number.isFinite(liq) ? liq : null;
    }
    const health = equity > 0 ? Math.max(0, Math.min(1, 1 - maint / equity)) : 0;
    return { balance: r6(balance), upnl: r6(upnl), equity: r6(equity), used: r6(used), reserved: r6(reserved), maint: r6(maint), free: r6(equity - used - reserved), notional: r6(ntl), lev: equity > 0 ? r6(ntl / equity) : 0, health: r6(health), positions: pos };
  }
  // Trade 2's rules shape (engine.js rulesView) from the snapshot, by the dashboard's rules (server/trader.js perpsLive), so SkyX and the
  // dashboard show the same figures:
  //   max loss line  the engine's own (risk.maxLossLevel, v1) when its snapshot has one, else ours from its config (live.withEngineMax)
  //   daily line     the engine's risk.dailyLossLevel when sent, else day base - daily limit
  //   daily base     the engine's risk.dailyLossBase, else our mirrored day start (ingest DAY_ROLLED). Not from today's UTC day (stale,
  //                  live.dayBase): Daily Loss Left, its level and loss used are null and dailyLoss.stale is true, so SkyX shows
  //                  Updating and the Breach Price uses the max loss line only, never yesterday's base
  //   profit target  on the closed balance, the basis the engine passes on (target reached and no open position): left and progress
  //                  from the balance (left.target too); equityLeft is what is left at today's prices, shown as secondary
  // v: { sod, floor, daily, risk } from the engine's account (live.parse), or null. -> { view, k, dse, stale, dseSrc, floorSrc }
  function rulesOut(a, s, v) {
    const S0 = a.rules && typeof a.rules === 'object' ? a.rules : null; if (!S0 || S0.mode !== 'perps') return { view: null, k: { lines: {}, left: {} }, dse: null, stale: false, dseSrc: null, floorSrc: null };
    const em = LV().withEngineMax(S0, v); const S = em.S;
    const day = LV().dayBase(Object.assign({}, a, { engine: 'pte' }), v, s.equity); const stale = day.stale; const dse = stale ? null : num(day.dse);
    const k = R.perpsCheck(S, { equity: s.equity, dayStartEquity: dse, open: s.positions.length > 0, status: 'active' });
    const tl = k.lines.target; const eqLeft = tl != null && num(s.equity) != null ? r2(Math.max(0, tl - s.equity)) : null;
    if (tl != null && num(s.balance) != null) k.left = Object.assign({}, k.left, { target: r2(Math.max(0, tl - s.balance)) });
    const used = (lim, left) => (lim != null && left != null ? r2(Math.max(0, lim - left)) : null);
    const dll = num(S.dll) > 0 ? num(S.dll) : null; const ml = num(S.maxLoss) > 0 ? num(S.maxLoss) : null; const tg = num(S.target) > 0 ? num(S.target) : null; const trail = R.isTrail(S);
    const view = {
      start: num(S.start), ddType: S.ddType || 'static',
      dailyLoss: dll ? { limit: dll, floor: k.lines.daily, left: k.left.daily, used: used(dll, k.left.daily), base: dse, resetsAt: R.utcMidnight(new Date(), 1).getTime(), action: 'breach', stale } : null,
      maxLoss: ml || k.lines.max != null ? { limit: ml, floor: k.lines.max, left: k.left.max, used: used(ml, k.left.max), type: trail ? 'trailing' : 'static', high: trail ? num((S.trail || {}).high) : null, locked: trail ? !!(S.trail || {}).locked : null, src: em.src } : null,
      profitTarget: tl != null ? { target: tg, line: tl, left: k.left.target, progress: tg != null && k.left.target != null ? r2(Math.max(0, Math.min(tg, tg - k.left.target))) : null, basis: 'closed', equityLeft: eqLeft } : null
    };
    return { view, k, dse, stale, dseSrc: day.src, floorSrc: em.src };
  }
  // the engine's own lines a state() was built with (acct.dayStartSrc / floorSrc), so remark() moves the figures on the same lines
  const engLinesOf = (A) => ({ sod: A && A.dayStartSrc === 'engine' ? num(A.dayStartEquity) : null, floor: A && A.floorSrc === 'engine' && A.lines ? num(A.lines.max) : null, daily: A && A.dayStartSrc === 'engine' && A.lines ? num(A.lines.daily) : null });

  // The last state() with each position's mark, P&L and the account and rule figures moved to the current engine mark (the stream
  // sends it every second between full reads, so Daily Loss Left / Max Loss Left follow the price). null when no mark moved.
  // Equity keeps the engine's own difference from balance + P&L (funding, fees) and changes only by the P&L move.
  function remark(row, st) {
    const ps = st && st.sum && Array.isArray(st.sum.positions) ? st.sum.positions : []; if (!ps.length) return null;
    let moved = false;
    const pos = ps.map((p) => {
      const q = M().quote(p.market) || {}; const mk = num(q.mark);
      if (!(mk > 0) || q.halted || Math.abs(mk - p.mark) < 1e-12) return Object.assign({}, p);
      moved = true; const n = Math.abs(p.sz) * mk; const u = p.sz * (mk - p.entry);
      return Object.assign({}, p, { mark: mk, upnl: r6(u), notional: r6(n), margin: r6(n / p.lev), roe: n ? r6(u / (n / p.lev)) : 0, maint: r6(n * p.mmr) });
    });
    if (!moved) return null;
    const s0 = st.sum; const upnl = pos.reduce((t, p) => t + p.upnl, 0);
    const s = totals(s0.balance, s0.equity - s0.upnl + upnl, upnl, pos, s0.reserved); const R2 = rulesOut(row, s, engLinesOf(st.acct));
    return Object.assign({}, st, { sum: s, acct: Object.assign({}, st.acct, { lines: R2.k.lines, left: R2.k.left, rules: R2.view, dayStartEquity: R2.dse, dayStale: R2.stale }) });
  }

  // GET /api/trade/account (and boot, the stream's acct event): engine.js state() shape
  async function state(row) {
    const e = E(); await e.controls(); const c = await e.config(); const st = (id) => mstatus(id);
    try { await M().ready(); } catch (err) { /* positions keep the engine's ids until the instrument list loads */ }
    if (row.status === 'provisioning') return openingState(row, c, e);
    let L = null; let down = null;
    if (row.ext_id) { try { L = await live(row); } catch (err) { if (err instanceof C().HttpError && (err.status === 404 || err.code === 'NOT_FOUND')) down = SETUP; else if (err instanceof C().HttpError) down = DOWN; else throw err; } } else down = SETUP;
    const acc = L ? L.acc : { balance: row.balance, equity: row.balance, unrealizedPnl: 0, positions: [] };
    const open = L ? L.open : [];
    if (L) await loadLevels(row, open);
    const caps = L ? metaOf(row).caps : CAPS;
    const eff = effective(row, L ? acc : null);
    const s = sumOut(row, acc, open, st); const R2 = rulesOut(row, s, L ? LV().parse(acc, Date.now()) : null);
    const hm = (s.positions.find((p) => p.status === 'halted') || {}).market || null;
    const lev = {}; for (const p of s.positions) lev[p.market] = p.lev; for (const x of open) { const m = oursOf(x.instrumentId); const ins = M().instrument(m); if (ins && lev[m] == null) lev[m] = levNow(row, ins) || 1; }
    for (const id of Object.keys(metaOf(row).working)) { const m = oursOf(id); const ins = M().has(m) ? M().instrument(m) : null; if (ins && lev[m] == null) lev[m] = levNow(row, ins) || 1; }
    const d = await DB().one('SELECT count(*)::int AS n FROM trade_days WHERE acct_id=$1 AND trades > 0', [row.id]).catch(() => null);
    const canTrade = !down && eff.status === 'active' && !eff.pay_lock;
    const acct = { id: row.id, kind: row.kind, status: eff.status, start: +row.start_balance, epoch: row.epoch || 1, resets: 0, liquidatedAt: null, lev, checksWait: !!hm, haltedMarket: hm, payLock: eff.pay_lock || null,
      fsAccount: row.fs_account, dayStartEquity: R2.dse, dayStartAt: R2.dseSrc === 'engine' ? R.utcMidnight(new Date()).toISOString() : row.day_start_at || null, dayStale: R2.stale, dayStartSrc: R2.dseSrc, floorSrc: R2.floorSrc, highWater: row.high_water != null ? +row.high_water : null, closedReason: eff.closed_reason || null, stale: false,
      lines: R2.k.lines, left: R2.k.left, rules: R2.view, tradingDays: d ? d.n : 0, minDays: R2.view && +(row.rules || {}).minDays > 0 ? +row.rules.minDays : null,
      engine: 'pte', caps, canTrade, reason: canTrade ? null : down || reasonOf(eff),
      // stop: no orders but cancels ('halt' or 'pause'), so SkyX shows Trading Halted / Paused with closing off, not Close Only
      stop: !down && eff.halt ? (eff.pause ? 'pause' : 'halt') : null };
    // Risk Settings as the engine confirms them; today's figures only from the engine's own day start equity
    const sod = L && acc.risk && typeof acc.risk === 'object' ? num(acc.risk.startOfDayEquity) : null;
    acct.personal = await o.personal().view(row, { kind: row.kind, sod, equity: s.equity, balance: s.balance, positions: s.positions.length, dll: (row.rules || {}).dll, maxLine: R2.k.lines.max, dayStartEquity: R2.dse })
      .catch((err) => { console.error('[pte] personal view T' + row.id, err.message); return { available: false }; });
    const fee = (v, d0) => (num(v) != null ? r6(num(v) * 1e4) : d0);
    return { acct, sum: s, orders: ordersOut(row, open), fees: { taker: fee((acc.config || {}).takerFeeRate, c.takerBps), maker: fee((acc.config || {}).makerFeeRate, c.makerBps) },
      defaultLev: 100, minNotional: c.minNotional, markets: e.marketStatus() };
  }
  // An engine account still being opened (trade_accounts 'provisioning', server/pte/provision.js): the dashboard's state (live.openingOf:
  // 'opening', or 'setup' when opening failed or is stuck) with its words, no engine call, no trading, and no rule room or target
  // progress (nothing is open on the engine yet). acct.opening carries the state for Trade 2.
  async function openingState(row, c, e) {
    const o = (((await LV().openingOf([Object.assign({}, row, { engine: 'pte' })]).catch(() => ({}))) || {})[row.id] || {}).opening === 'setup' ? 'setup' : 'opening';
    const bal = num(row.balance) != null ? num(row.balance) : num(row.start_balance) || 0;
    const acct = { id: row.id, kind: row.kind, status: 'provisioning', opening: o, start: +row.start_balance, epoch: row.epoch || 1, resets: 0, liquidatedAt: null, lev: {}, checksWait: false, haltedMarket: null, payLock: null,
      fsAccount: row.fs_account, dayStartEquity: null, dayStartAt: null, dayStale: false, highWater: null, closedReason: null, stale: false, lines: {}, left: {}, rules: null, tradingDays: 0, minDays: null,
      engine: 'pte', caps: CAPS, canTrade: false, reason: LV().OPENING_TEXT[o].reason };
    return { acct, sum: totals(bal, bal, 0, [], 0), orders: [], fees: { taker: c.takerBps, maker: c.makerBps }, defaultLev: 100, minNotional: c.minNotional, markets: e.marketStatus() };
  }
  // GET /api/trade/accounts: the engine's numbers on the row api.js built from our tables (base); the row is kept when the engine
  // does not answer, with canTrade false and the reason
  async function listRow(row, base) {
    const out = Object.assign({}, base, { caps: CAPS, engine: 'pte' });
    try {
      const st = await state(row); const A0 = st.acct; const s = st.sum; out.caps = A0.caps;
      const rules = A0.rules ? { lines: A0.lines, left: A0.left, target: num((row.rules || {}).target), dll: num((row.rules || {}).dll), maxLoss: num((row.rules || {}).maxLoss) } : A0.opening ? null : base.rules;
      return Object.assign(out, { status: A0.status, opening: A0.opening || null, canTrade: A0.canTrade, reason: A0.reason, payLock: A0.payLock, balance: s.balance, equity: s.equity, upnl: s.upnl, positions: s.positions.length,
        orders: st.orders.filter((x) => x.status === 'open').length, rules, markets: s.positions.filter((p) => p.status !== 'open').map((p) => ({ id: p.market, status: p.status })), checksWait: A0.checksWait, stop: A0.stop || null });
    } catch (e) {
      if (e instanceof HttpError) return Object.assign(out, { canTrade: false, reason: e.message });
      throw e;
    }
  }

  // ---------- order checks ----------
  // the gates for an order or a change that can add exposure (see the header). ctx: { a, acc, open, ins, side, sz, px, reduceOnly,
  // countNew } -> the size actually used (a reduce-only order is capped at the position)
  async function checks(ctx) {
    const { a, acc, ins } = ctx; const e = E(); const c = await cfg(); const label = ins.label;
    // an engine restriction we hold for this market may already be lifted: read the engine again first when our copy is over 2 s old
    if (engineMsg(ins.pteId, label)) await RS().refresh(2000).catch(() => {});
    const status = e.statusNow(ins.id); let q = M().quote(ins.id);
    // a quote nobody is watching may be old: read the engine's ticker once before judging the price
    if (!q || q.halted || !(Date.now() - (q.midAt || 0) < 2000)) { await M().ticker(ins.id, 'account').catch(() => null); q = M().quote(ins.id); }
    if (status === 'halted') POL.marketGate('halted');
    // the engine halted this market (its quote reads halted too): said as such, not as a price feed problem
    { const m = engineMsg(ins.pteId, label); if (m && m.halted) bad(m.text, 409); }
    if (!q || q.halted || !(num(q.mark) > 0 || num(q.mid) > 0)) bad(`Trading in ${label} is paused because its price feed is not live${q && q.haltWhy ? ' (' + clean(q.haltWhy, 60) + ')' : ''}. Try again in a moment.`, 409);
    const held = (Array.isArray(acc.positions) ? acc.positions : []).find((p) => p.instrumentId === ins.pteId);
    const psz = held ? num(held.qty) || 0 : 0; const dirn = ctx.side === 'buy' ? 1 : -1; let sz = ctx.sz;
    if (ctx.countNew && ctx.open.length >= c.maxOpenOrders) bad(`You can have at most ${c.maxOpenOrders} open orders.`);
    if (ctx.reduceOnly) { if (!psz || sgn(psz) === dirn) bad('A reduce-only order can only make an open position smaller.'); sz = Math.min(sz, Math.abs(psz)); }
    // Worst case: the engine fills resting orders without asking us, so every opening order already waiting in this market on this
    // order's side is taken as filled first (p0), and this order is judged from there. Without it, sell limits that each were no
    // bigger than a long position skipped every size gate and, filled together, flipped it to a short many times the cap
    // (QA Dec 28). Reduce-only orders never count and are never refused here. ctx.exclude: the order being modified.
    const waiting = ctx.reduceOnly ? 0 : (ctx.open || []).filter((x) => x && x.instrumentId === ins.pteId && !x.reduceOnly && String(x.clientOrderId) !== String(ctx.exclude || '') && (String(x.side).toUpperCase() === 'BUY' ? 1 : -1) === dirn)
      .reduce((t, x) => t + Math.max(0, (num(x.qty) || 0) - (num(x.filledQty) || 0)), 0);
    const p0 = ctx.reduceOnly ? psz : psz + dirn * waiting;
    // only because of the waiting orders (alone this order would just reduce the position): the refusal says what to do
    const byWaiting = !ctx.reduceOnly && waiting > 0 && !POL.grows(psz, dirn, sz);
    const hint = async (fn) => { try { return await fn(); } catch (err) { if (byWaiting && err instanceof HttpError) err.message += ` Your waiting ${dirn > 0 ? 'buy' : 'sell'} orders in ${label} count as filled: cancel some of them, or send this order as Reduce Only.`; throw err; } };
    await hint(() => mkGate(ins, status, { posSz: p0, sz, dirn }));
    const refPx = ctx.px || num(q.mark) || num(q.mid);
    if (!ctx.reduceOnly && sz * refPx < c.minNotional) bad(`The smallest order is $${c.minNotional} of value.`);
    if (!ctx.reduceOnly && POL.grows(p0, dirn, sz)) {
      if (!a.rules || a.rules.mode !== 'perps') bad('This account has no trading rules yet. Contact support.', 403);
      if (!(capOf(a, ins) > 0)) bad(`${label} cannot be traded on this account.`, 403);
      await hint(() => capGate(a, acc, ins, q, p0, dirn, sz, refPx, c));
    }
    return { sz, psz, dirn, refPx, q };
  }
  // The size caps on the position p0 (signed) after sz more in direction dirn, valued at refPx; throws the refusal. The class leverage
  // cap (equity x capOf; the engine's own check is one account-wide maxLeverage, the highest class's), then the open-interest cap
  // (oiOf: our Hyperliquid feed's figure, else the engine's own, else a fixed USD cap; never none).
  async function capGate(a, acc, ins, q, p0, dirn, sz, refPx, c) {
    const cap = capOf(a, ins); const label = ins.label;
    const equity = num(acc.equity) || 0; const maxNtl = Math.max(0, equity * cap); const after = Math.abs(p0 + dirn * sz);
    if (after * refPx > maxNtl + 1e-6) bad(`A position in ${label} can be at most ${usd(maxNtl)} of value on this account (${cap}x its equity).`);
    const fi = feedIns(ins.id); const markets = (await E().controls()).markets; const src = oiOf(ins, fi, q, markets);
    POL.forAccount(a).preOrder(a, { market: ins.id, ins: fi || ins }, { ins: fi || ins, quote: src.quote, capUsd: src.capUsd, posSz: p0, sz, dirn, reduceOnly: false, markets, thinOi: thinOi(a, ins, fi, q, c) });
  }
  const priceIn = (v, name) => { if (v == null || v === '') return null; const n = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? +v : NaN; if (!(n > 0) || !Number.isFinite(n)) bad(`Enter a valid ${name}.`); return n; };
  function tpslSides(isLong, ref, tp, sl) {
    if (tp != null && (isLong ? tp <= ref : tp >= ref)) bad(`The take profit must be ${isLong ? 'above' : 'below'} the price for a ${isLong ? 'long' : 'short'} position.`);
    if (sl != null && (isLong ? sl >= ref : sl <= ref)) bad(`The stop loss must be ${isLong ? 'below' : 'above'} the price for a ${isLong ? 'long' : 'short'} position.`);
  }
  async function findOrder(a, cid) {
    const rows = await get(a, '/orders', { limit: 200 }); const x = (Array.isArray(rows) ? rows : []).find((r) => r && r.clientOrderId === cid); return x || null;
  }
  // api.js gate() / reasonOf(), with the engine halt's own sentence (closes are refused too, cancels are not)
  const reasonOf = (eff) => (eff.halt ? stopText(eff) : A().reasonOf(eff));
  function gate(eff, op) { if (eff.halt && op !== 'cancel') bad(stopText(eff), 409); A().gate(eff, op); }
  // after a market, IOC or post-only order: its final state and fills, waiting at most settleMs (the engine fills or cancels it
  // after a short delay); other orders are read once
  async function settle(a, cid, market) {
    let x = null; const t0 = Date.now();
    for (;;) {
      x = await findOrder(a, cid).catch(() => x);
      if (!market || (x && x.status !== 'OPEN') || Date.now() - t0 >= o.settleMs) break;
      await o.sleep(o.pollMs);
    }
    let fills = [];
    if (x && num(x.filledQty) > 0) {
      const F = await get(a, '/fills', { limit: 20 }).catch(() => []);
      const mine = (Array.isArray(F) ? F : []).filter((f) => f.orderId === x.orderId);
      fills = mine.map((f) => ({ px: num(f.avgPrice), sz: num(f.qty), fee: num(f.fee), slipBps: null }));
      const avg = avgByOrder(mine).get(x.orderId); if (avg != null && num(x.avgPrice) == null) x = Object.assign({}, x, { avgPrice: avg });
    }
    return { x, fills };
  }
  async function uncertain(a, what, cid) {
    await o.audit(a.user_id, 'trade.pte.uncertain', 'T' + a.id, { what, cid, ext: a.ext_id });
    bad(UNCERTAIN, 409);
  }

  // ---------- routes ----------
  // chase limits from a request (engine.js chaseIn): max distance percent 0.1 to 10 (default 1), whole seconds 10 to 3600 (default 300)
  function chaseIn(v) {
    const c = v && typeof v === 'object' ? v : {};
    const max = c.maxPct == null || c.maxPct === '' ? CHASE.max : +c.maxPct; const ttl = c.ttlSec == null || c.ttlSec === '' ? CHASE.ttl : +c.ttlSec;
    if (!(max >= CHASE.maxLo && max <= CHASE.maxHi)) bad(`The max chase distance must be between ${CHASE.maxLo}% and ${CHASE.maxHi}%.`);
    if (!(Number.isInteger(ttl) && ttl >= CHASE.ttlLo && ttl <= CHASE.ttlHi)) bad(`The chase time limit must be a whole number of seconds from ${CHASE.ttlLo} to ${CHASE.ttlHi} (60 minutes).`);
    return { max, ttl };
  }
  // take profit levels with a new order: 1 to 3 { px, pct }, shares adding up to 100, nearest first
  function levelsIn(v, isLong) {
    if (!Array.isArray(v) || v.length > 3) bad('Use up to 3 take profit levels.');
    const L = v.map((x) => ({ px: priceIn(x && x.px, 'take profit price') || bad('Enter a take profit price for each level.'), pct: +(x && x.pct) }));
    if (L.some((x) => !(x.pct > 0)) || Math.abs(L.reduce((t, x) => t + x.pct, 0) - 100) > 1e-6) bad('The take profit levels must add up to 100% of the order.');
    if (L.some((x, i) => i && (isLong ? x.px <= L[i - 1].px : x.px >= L[i - 1].px))) bad('Take profit levels must go from the nearest to the farthest (TP1 nearest).');
    return L;
  }
  // POST /api/trade/order { cid, market, side, type: market|limit|stop-market|stop-limit|chase, sz, px?, trigger?, tif?, reduceOnly?,
  // tp?, sl?, tps?, chase?, slip? }
  // info (Copy Trading capture, server/trade/copyfan.js; optional): gets psz, the position before this order (signed), once checked
  async function placeOrder(a, b0, info) {
    const b = b0 && typeof b0 === 'object' ? b0 : {};
    const ins = await insOf(typeof b.market === 'string' ? b.market.trim() : '');
    const cid = String(b.cid || '');
    if (!ids.isOrder(cid) || cid.startsWith(POS)) bad('The order is missing its id. Refresh the page and try again.');
    const side = b.side === 'buy' || b.side === 'sell' ? b.side : bad('Choose Buy / Long or Sell / Short.');
    const type = ['market', 'limit', 'stop-market', 'stop-limit', 'chase'].includes(b.type) ? b.type : bad('Choose Market, Limit or Stop Market.');
    const tif = b.tif == null || b.tif === '' ? 'gtc' : TIF_IN[b.tif] ? b.tif : bad('Choose a valid time in force.');
    if (type === 'stop-limit' ? tif === 'post-only' : type !== 'limit' && tif !== 'gtc') bad('IOC and Post Only work with limit orders only.');
    const reduceOnly = b.reduceOnly === true;
    const sz0 = typeof b.sz === 'number' || (typeof b.sz === 'string' && b.sz.trim() !== '') ? +b.sz : NaN; if (!(sz0 > 0) || !Number.isFinite(sz0)) bad('Enter a size above zero.');
    let px = type === 'limit' || type === 'stop-limit' ? priceIn(b.px, 'limit price') || bad('Enter a limit price.') : null;
    const trig = type === 'stop-market' || type === 'stop-limit' ? priceIn(b.trigger, 'trigger price') || bad('Enter a trigger price.') : null;
    const tp = priceIn(b.tp, 'take profit price'); const sl = priceIn(b.sl, 'stop loss price');
    const tps = Array.isArray(b.tps) && b.tps.length ? levelsIn(b.tps, side === 'buy') : null;
    const chase = type === 'chase' ? chaseIn(b.chase) : null;
    const slip = b.slip == null || b.slip === '' ? null : +b.slip;
    if (slip != null && !(slip >= 0.1 && slip <= 10)) bad('Max slippage must be between 0.1% and 10%.');
    if ((tp != null || sl != null || tps) && reduceOnly) bad('A reduce-only order cannot carry a take profit or stop loss.');
    if (tp != null && tps) bad('Choose one take profit or take profit levels, not both.');
    const L = await live(a);
    // an order already made with this cid is returned as it is (a repeated click or a retry), before any checks; one that is no
    // longer open comes back from the engine as DUPLICATE_CLIENT_ORDER_ID below and is read by its id
    const dup = L.open.find((x) => x.clientOrderId === cid);
    if (dup) return { order: orderOut(a, dup), fills: [], dup: true };
    const eff = effective(a, L.acc); gate(eff, reduceOnly ? 'reduce' : 'open');
    // what this account's engine terms allow
    const { caps, slip: slipBound } = metaOf(a);
    if (type === 'stop-limit' && !caps.orderTypes.includes(type)) bad(NO_STOPLIMIT, 409);
    if (b.trail != null && b.trail !== '' && b.trail !== false) bad(caps.trailingStop ? ENTRY_TRAIL : NO_TRAIL, 409);
    if (b.beAfterTp1 === true || (b.trailAfterTp1 != null && b.trailAfterTp1 !== false) || (tps && !caps.tpLevels)) bad(NO_LEVELS, 409);
    if (chase && !caps.chase) bad(NO_CHASE, 409);
    if (slip != null && (type !== 'market' || !(slipBound > 0))) bad(NO_SLIP, 409);
    if (chase && (tp != null || sl != null || tps)) bad('A chase order cannot carry a take profit or stop loss on this account. Set them on the position once it fills.', 409);
    if (tps && sl == null) bad('Add a stop loss price: the take profit levels share it on this account.');
    if (tps) { await loadLevels(a, L.open); if (L.open.some((x) => x.instrumentId === ins.pteId && (Array.isArray(x.bracketTakeProfits) || levelOf(a, x)))) bad(`${ins.label} already has take profit levels. Cancel them first, or use one take profit.`, 409); }
    // a chase order rests at the best bid (buy) / ask (sell) and may move by its max distance: that far price is what the engine is
    // given as its limit, and a buy is checked at it
    let chaseLimit = null;
    if (chase) {
      await M().ticker(ins.id, 'account').catch(() => null);
      const q = M().quote(ins.id) || {}; const best = num(side === 'buy' ? q.bid : q.ask) || num(q.mid);
      if (!(best > 0)) bad(`There is no live order book for ${ins.label} right now. Try again in a moment.`, 409);
      chaseLimit = +onGrid(best * (1 + (side === 'buy' ? 1 : -1) * chase.max / 100), ins.tick);
      px = side === 'buy' ? chaseLimit : best;
    }
    const k = await checks({ a, acc: L.acc, open: L.open, ins, side, sz: sz0, px: px || trig, reduceOnly, countNew: true });
    if (info && typeof info === 'object') info.psz = k.psz;
    const qty = onGrid(k.sz, ins.step, 'down');
    if (!(+qty > 0) || (ins.minQty && +qty < ins.minQty - 1e-12)) bad(`The smallest size for ${ins.label} is ${ins.minQty || ins.step}.`);
    if (tp != null || sl != null) tpslSides(side === 'buy', px || trig || k.refPx, tp, sl);
    if (tps) tpslSides(side === 'buy', px || trig || k.refPx, tps[0].px, null);
    if (trig != null) { const m = num(k.q.mark) || k.refPx; if (side === 'buy' ? trig <= m : trig >= m) bad(`A stop ${type === 'stop-limit' ? 'limit' : 'market'} ${side} triggers ${side === 'buy' ? 'above' : 'below'} the current price. Move the trigger price.`); }
    const body = { clientOrderId: cid, instrumentId: ins.pteId, side: side === 'buy' ? 'BUY' : 'SELL', type: type.toUpperCase().replace('-', '_'), qty };
    if (px != null && !chase) body.limitPrice = onGrid(px, ins.tick); if (trig != null) body.stopPrice = onGrid(trig, ins.tick);
    if ((type === 'limit' || type === 'stop-limit') && tif !== 'gtc') body.tif = TIF_IN[tif];
    if (chase) { body.tif = 'POST_ONLY'; body.chase = { bookSide: side === 'buy' ? 'BID' : 'ASK', priceLimit: onGrid(chaseLimit, ins.tick), stepTicks: CHASE.stepTicks, intervalMs: CHASE.intervalMs, durationMs: chase.ttl * 1000 }; }
    // the trader's own bound, never wider than the account's
    if (slip != null) body.slippageRate = String(r6(Math.min(slip / 100, slipBound)));
    if (reduceOnly) body.reduceOnly = true;
    if (tp != null || sl != null) { body.bracket = {}; if (tp != null) body.bracket.takeProfitPrice = onGrid(tp, ins.tick); if (sl != null) body.bracket.stopLossPrice = onGrid(sl, ins.tick); }
    if (tps) {
      // each level's size on the market's step; the last takes what is left, so they add up to the order
      let rest = +qty; const d = decs(ins.step);
      body.bracket.takeProfits = tps.map((x, i) => {
        const q = i === tps.length - 1 ? rest.toFixed(d) : onGrid(+qty * x.pct / 100, ins.step, 'down'); rest = r10(rest - +q);
        if (!(+q > 0) || (ins.minQty && +q < ins.minQty - 1e-12)) bad(`Take profit ${i + 1} is below the smallest size for ${ins.label}. Raise its share or the order size.`);
        return { price: onGrid(x.px, ins.tick), qty: q };
      });
    }
    let r;
    try { r = await send(a, 'POST', '/orders', body); } catch (e) {
      if (e instanceof C().HttpError && (e.code === 'DUPLICATE_CLIENT_ORDER_ID' || e.uncertain)) {
        const x = await findOrder(a, cid).catch(() => null);
        // found: read it to its final state like a normal answer (a market order recovered after a 500 or a drop has usually
        // filled by now; without settle() it was shown as a resting order)
        if (x) {
          const sx = await settle(a, cid, type === 'market' || tif !== 'gtc');
          const out = orderOut(a, sx.x || x);
          if (out.filled > 0) await syncTpSl(a, ins.pteId, 'order');
          return { order: out, fills: sx.fills, dup: e.code === 'DUPLICATE_CLIENT_ORDER_ID' };
        }
        if (e.uncertain) return uncertain(a, 'order', cid);
      }
      if (e instanceof C().HttpError && (e.code === 'CLOSE_ONLY_MODE' || e.code === 'TRADING_HALTED')) await RS().refresh(true).catch(() => {});
      return refusal(e, { label: ins.label, pteId: ins.pteId, slip: !!body.slippageRate });
    }
    if (tps) LEVELS.set(a.ext_id + '|' + cid, body.bracket.takeProfits);
    if (r && r.pending) {
      const x = { clientOrderId: cid, instrumentId: ins.pteId, side: body.side, type: body.type, qty, filledQty: '0', limitPrice: body.limitPrice, stopPrice: body.stopPrice, reduceOnly, status: 'OPEN', reason: 'Waiting for the trading engine', tif: body.tif || null };
      return { order: orderOut(a, x), fills: [], pending: true };
    }
    const sx = await settle(a, cid, type === 'market' || tif !== 'gtc');
    const x = sx.x || { clientOrderId: cid, instrumentId: ins.pteId, side: body.side, type: body.type, qty, filledQty: '0', limitPrice: body.limitPrice, stopPrice: body.stopPrice, reduceOnly, status: 'OPEN', tif: body.tif || null };
    const out = orderOut(a, x);
    // an IOC or post-only order the engine cancelled: say why in words (Trade 2 shows status 'cancelled' as Order Cancelled + reason)
    if (tif !== 'gtc' && out.status === 'cancelled') out.reason = NOT_FILLED[tif][out.filled > 0 ? 1 : 0];
    // a fill changed the position: its TP / SL is resized to the whole position (a resting order that fills later: ingest)
    if (out.filled > 0) await syncTpSl(a, ins.pteId, 'order');
    // a fill that made the position smaller (a close, a reduce-only order): waiting opening orders that no longer fit are cancelled
    // (not awaited: the answer does not wait for it; the per-market lock keeps it in order with the next change)
    if (out.filled > 0 && (reduceOnly || !POL.grows(k.psz, k.dirn, out.filled))) trimOpen(a, ins.pteId, 'order').then((t) => { if (t.cancelled.length) touch(a.id); });
    return { order: out, fills: sx.fills };
  }

  // POST /api/trade/close { market, cid }: the whole position at market (reduce-only)
  async function closePosition(a, b0, info) {
    const b = b0 && typeof b0 === 'object' ? b0 : {}; const ins = await insOf(typeof b.market === 'string' ? b.market : '');
    await notOpenYet(a);
    const acc = await get(a, '');
    const p = (Array.isArray(acc && acc.positions) ? acc.positions : []).find((x) => x.instrumentId === ins.pteId && num(x.qty));
    if (!p) bad('There is no open position in that market.', 404);
    return placeOrder(a, { cid: b.cid, market: ins.id, side: num(p.qty) > 0 ? 'sell' : 'buy', type: 'market', sz: Math.abs(num(p.qty)), reduceOnly: true }, info);
  }

  // a waiting TP / SL (an entry's bracket that has not filled) exists only on the entry
  const waitingLeg = (open, id) => {
    const n = /^(.+):tp[1-3]$/.exec(id); const l = n ? { base: n[1], leg: 'tp' } : ids.orderLeg(id);
    return !!l && l.leg !== 'entry' && !open.some((x) => x.clientOrderId === id) && open.some((x) => x.clientOrderId === l.base);
  };
  const WAITING_MSG = 'This take profit or stop loss waits for its entry order. Cancel the entry order, or set it again on the position once the entry fills.';

  // POST /api/trade/cancel { id }
  async function cancel(a, id0) {
    const id = typeof id0 === 'string' || typeof id0 === 'number' ? String(id0) : '';
    if (!ids.valid(id)) bad(ORDER_NF, 404);
    const L = await live(a);
    if (waitingLeg(L.open, id)) bad(WAITING_MSG, 409);
    const x = L.open.find((r) => r.clientOrderId === id); if (!x) bad(ORDER_NF, 404);
    try { await send(a, 'DELETE', '/orders/' + encodeURIComponent(id)); } catch (e) { return refusal(e, { order: true }); }
    return { order: Object.assign(orderOut(a, x, openIdsOf(L.open)), { status: 'cancelled', reason: 'Cancelled by you' }) };
  }
  // POST /api/trade/cancel-all { market? }: per market under the TP / SL lock (a resize running at the same time cannot put a fresh
  // OCO back after the list was read); each market's open orders are read inside its lock. A failure stops at once when nothing was
  // cancelled yet (the refusal), else the count so far is the answer.
  async function cancelAll(a, market) {
    const ins = market ? await insOf(String(market)) : null; const L0 = await live(a);
    const markets = [...new Set(L0.open.map((x) => String(x.instrumentId)))].filter((m) => !ins || m === ins.pteId);
    let n = 0; let stop = null;
    for (const m of markets) {
      if (stop) break;
      await serial(a.id + ':' + m, async () => {
        const L = await live(a);
        for (const x of L.open) {
          if (String(x.instrumentId) !== m) continue;
          const id = String(x.clientOrderId);
          // a TP / SL leg is remembered as cancelling (a resize right after must not count it); other orders show until they go
          try { await send(a, 'DELETE', '/orders/' + encodeURIComponent(id)); n++; if (legOf(x).leg !== 'entry') markCancelling(id); } catch (e) {
            if (e instanceof C().HttpError && ['UNKNOWN_ORDER', 'CANCEL_PENDING'].includes(e.code)) continue;
            stop = e; return;
          }
        }
      });
    }
    if (stop && !n) return refusal(stop, { order: true });
    return { cancelled: n };
  }

  // POST /api/trade/leverage { market, lev } -> { market, lev }. An account whose engine terms do not allow a change answers
  // { fixed: true } with the leverage that applies, so a client that still sends it is never stuck.
  async function setLeverage(a, b0) {
    const b = b0 && typeof b0 === 'object' ? b0 : {}; const ins = await insOf(typeof b.market === 'string' ? b.market : '');
    await cfg(); await loadTerms(a);
    const cap = capOf(a, ins); if (!(cap > 0)) bad(`${ins.label} cannot be traded on this account.`, 403);
    const L = await live(a);
    if (!metaOf(a).caps.leverageChange) return { market: ins.id, lev: cap, fixed: true };
    const lev = +b.lev; if (!(Number.isInteger(lev) && lev >= 1 && lev <= cap)) bad(`Choose a whole leverage from 1 to ${cap} for ${ins.label}.`);
    gate(effective(a, L.acc), 'open');
    if (E().statusNow(ins.id) === 'halted') POL.marketGate('halted');
    if (lev === levNow(a, ins)) return { market: ins.id, lev };
    const body = { requestId: 'fslev-' + require('crypto').randomBytes(9).toString('hex'), instrumentId: ins.pteId, leverage: lev };
    let pending = false;
    try { const r = await send(a, 'POST', '/leverage', body); pending = !!(r && r.pending); } catch (e) {
      if (e instanceof C().HttpError && e.uncertain) pending = true;
      else if (e instanceof C().HttpError && e.code === 'INSUFFICIENT_MARGIN') bad(`Not enough free margin to use ${lev}x on ${ins.label} with your open positions and orders.`, 409);
      else return refusal(e, { label: ins.label, pteId: ins.pteId });
    }
    // not confirmed yet: the account shows it once it is applied
    for (const t0 = Date.now(); pending;) {
      const acc = await get(a, '').catch(() => null); if (acc && num((acc.workingLeverage || {})[ins.pteId]) === lev) break;
      if (Date.now() - t0 >= o.syncWaitMs) return uncertain(a, 'leverage', ins.id);
      await o.sleep(o.pollMs);
    }
    metaOf(a).working[ins.pteId] = lev;
    return { market: ins.id, lev };
  }

  // GET /api/trade/limits for this account (engine.limits shape)
  async function limits(a, market) {
    const ins = await insOf(String(market || '')); const c = await cfg(); const fi = feedIns(ins.id); await loadTerms(a);
    if (a.status !== 'provisioning' && a.ext_id && !META.has(a.ext_id)) await live(a).catch(() => {});
    // a market we do not price: its volume and open interest come from the engine's ticker, read now if ours is old
    if (!fi) await M().ticker(ins.id, 'account').catch(() => null);
    const th = fi ? E().thinOf(fi) || ((termOf(a, ins) || {}).thin ? 'volume' : null) : engineThin(a, ins) ? 'volume' : null;
    const out = { market: ins.id, maxLev: capOf(a, ins), marketMaxLev: ins.maxLev, thin: th || null, thinMaxLev: th ? Math.max(1, Math.floor(c.thinMaxLev) || 1) : null, thinOiPct: th ? c.thinOiPct : null,
      execDelayMs: null, depthWindowMs: null, oiPct: null, oiCap: null, oiCapUsd: null, engine: 'pte' };
    // the account's market order slippage bound: the ticket offers a tighter one of the trader's own
    if (metaOf(a).slip > 0) out.maxSlipPct = metaOf(a).slip;
    const markets = (await E().controls()).markets; const src = oiOf(ins, fi, null, markets); out.oiSource = src.src;
    if (src.src === 'fixed') { out.oiCapUsd = Math.round(src.capUsd); return out; }
    const frac = POL.oiFrac(a.rules, ins.id, markets, thinOi(a, ins, fi, null, c));
    if (frac) {
      out.oiPct = r6(frac * 100); const q = src.quote;
      out.oiCap = r6(frac * +q.oi); const px = +q.mark || +q.mid; if (px > 0) out.oiCapUsd = Math.round(out.oiCap * px);
    }
    return out;
  }

  // POST /api/trade/modify { orderId, price?, size?, trigger? } -> PATCH (the engine keeps the order's id)
  async function modifyOrder(a, b0) {
    const b = b0 && typeof b0 === 'object' ? b0 : {}; const id = b.orderId != null ? String(b.orderId) : b.id != null ? String(b.id) : '';
    if (!ids.valid(id)) bad(ORDER_NF, 404);
    const px = b.price === undefined ? undefined : priceIn(b.price, 'price'); const trig = b.trigger === undefined ? undefined : priceIn(b.trigger, 'trigger price'); const sz = b.size === undefined ? undefined : priceIn(b.size, 'size');
    if (px === null || trig === null || sz === null) bad('Enter a new price or size above zero.'); if (px === undefined && trig === undefined && sz === undefined) bad('Enter a new price or size.');
    const L = await live(a);
    if (waitingLeg(L.open, id)) bad(WAITING_MSG, 409);
    const x = L.open.find((r) => r.clientOrderId === id); if (!x) bad(ORDER_NF, 404);
    await loadLevels(a, L.open);
    if (isTrailRow(x)) bad(TRAIL_FIXED, 409);
    if (x.type === 'CHASE') bad(CHASE_FIXED, 409);
    if (x.type === 'STOP_LIMIT' && x.triggered) bad('This stop limit order has triggered and cannot be changed. Cancel it and place a new one.', 409);
    if (levelOf(a, x) || (legOf(x).leg === 'sl' && L.open.some((y) => legOf(y).base === legOf(x).base && levelOf(a, y)))) bad(LEVELS_FIXED, 409);
    const r0 = orderOut(a, x, openIdsOf(L.open)); const leg = r0.type === 'tp' || r0.type === 'sl'; const reduce = leg || r0.reduceOnly;
    gate(effective(a, L.acc), reduce ? 'reduce' : 'open');
    const ins = await insOf(r0.market);
    if (E().statusNow(ins.id) === 'halted') POL.marketGate('halted');
    const body = {};
    if (leg) {
      if (sz !== undefined || px !== undefined) bad(`Only the trigger price of a ${r0.type === 'tp' ? 'take profit' : 'stop loss'} can be changed.`);
      body[num(x.stopPrice) != null ? 'stopPrice' : 'limitPrice'] = onGrid(trig, ins.tick);
    } else {
      if (px !== undefined) { if (x.type !== 'LIMIT' && x.type !== 'STOP_LIMIT') bad('This order has no limit price to move.'); body.limitPrice = onGrid(px, ins.tick); }
      if (trig !== undefined) { if (num(x.stopPrice) == null) bad('This order has no trigger price to move.'); body.stopPrice = onGrid(trig, ins.tick); }
      if (sz !== undefined) { body.qty = onGrid(sz, ins.step, 'down'); if (!(+body.qty > 0)) bad(`The smallest size for ${ins.label} is ${ins.minQty || ins.step}.`); }
      // a bigger or moved order that can add exposure passes the same gates as a new one (its own size counted once)
      if (!reduce) {
        const filled = num(x.filledQty) || 0; const rest = +(body.qty || x.qty) - filled; const mpx = num(body.limitPrice) || num(body.stopPrice) || num(x.limitPrice) || num(x.stopPrice);
        // a change that raises neither what is left to fill nor its value (size x price) adds no exposure, so it skips the size and cap
        // gates (an account already over a cap can still shrink its order); it still meets the market's close-only rule on the position
        // as it is, as on our engine, and the smallest order size. A smaller order moved to a price that makes it worth more (a sell
        // limit moved up, a buy stop moved up) can fill past a cap, so it gets the full checks
        if (!(rest > 1e-12)) bad(`The size must be more than the ${filled} already filled.`);
        const opx = num(x.limitPrice) || num(x.stopPrice); const oldRest = (num(x.qty) || 0) - filled;
        if (rest <= oldRest + 1e-12 && opx > 0 && mpx > 0 && rest * mpx <= oldRest * opx + 1e-6) {
          const held = (Array.isArray(L.acc.positions) ? L.acc.positions : []).find((p) => p.instrumentId === ins.pteId);
          mkGate(ins, E().statusNow(ins.id), { posSz: held ? num(held.qty) || 0 : 0, sz: rest, dirn: r0.side === 'buy' ? 1 : -1 });
          const c = await cfg(); if (rest * mpx < c.minNotional) bad(`The smallest order is $${c.minNotional} of value.`);
        } else await checks({ a, acc: Object.assign({}, L.acc), open: L.open, ins, side: r0.side, sz: rest, px: mpx, reduceOnly: false, countNew: false, exclude: id });
      }
    }
    try { await send(a, 'PATCH', '/orders/' + encodeURIComponent(id), body); } catch (e) {
      if (e instanceof C().HttpError && e.uncertain) return uncertain(a, 'modify', id);
      if (e instanceof C().HttpError && (e.code === 'CLOSE_ONLY_MODE' || e.code === 'TRADING_HALTED')) await RS().refresh(true).catch(() => {});
      return refusal(e, { label: ins.label, pteId: ins.pteId, order: true });
    }
    const y = await findOrder(a, id).catch(() => null);
    return { order: orderOut(a, y || Object.assign({}, x, body), openIdsOf(L.open)) };
  }

  // ---------- position TP / SL ----------
  // One TP / SL change at a time per account and market (a save, a resize after a fill, the ingester's resize), in this process.
  const locks = new Map();
  function serial(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    locks.set(key, tail);
    tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
    return run;
  }
  // legs we asked the engine to cancel (clientOrderId -> ms): the engine cancels after a short delay, so a look in between must not
  // count them (it would see the old and the new pair and replace again)
  const cancelling = new Map();
  const isCancelling = (cid) => { const t = cancelling.get(cid); if (t && Date.now() - t < o.cancelTtlMs) return true; if (t) cancelling.delete(cid); return false; };
  // remember a cancel for cancelTtlMs; the entry removes itself (legs nobody looks up again must not pile up)
  function markCancelling(cid) {
    const at = Date.now(); cancelling.set(cid, at);
    const t = setTimeout(() => { if (cancelling.get(cid) === at) cancelling.delete(cid); }, o.cancelTtlMs); if (t.unref) t.unref();
  }
  // the position's own legs in one market (position OCO legs and filled brackets' legs, on the closing side), newest first
  function posLegs(open, pteId, posQty) {
    const openIds = openIdsOf(open); const side = posQty > 0 ? 'SELL' : 'BUY'; const all = { tp: [], sl: [] };
    for (const x of open) { if (x.instrumentId === pteId && !isCancelling(String(x.clientOrderId)) && isPosLeg(x, openIds) && String(x.side).toUpperCase() === side) all[legOf(x).leg].push(x); }
    return all;
  }
  const trigOf = (x) => (x ? (num(x.stopPrice) != null ? num(x.stopPrice) : num(x.limitPrice)) : null);
  const remOf = (x) => Math.max(0, (num(x.qty) || 0) - (num(x.filledQty) || 0));
  // cancel every old leg (all of them are tried; one failure does not stop the rest) -> the clientOrderIds still open
  async function cancelLegs(a, legs) {
    const left = [];
    for (const x of legs) {
      const id = String(x.clientOrderId);
      try { await send(a, 'DELETE', '/orders/' + encodeURIComponent(id)); markCancelling(id); } catch (e) {
        if (e instanceof C().HttpError && e.code === 'UNKNOWN_ORDER') continue;
        if (e instanceof C().HttpError && e.code === 'CANCEL_PENDING') { markCancelling(id); continue; }
        left.push({ id, leg: legOf(x).leg, trig: trigOf(x), code: (e && e.code) || 'ERROR' });
      }
    }
    return left;
  }
  // Tell the trader (bell) and the audit log. One bell per account, market and problem every warnEveryMs.
  const warned = new Map();
  async function warn(a, kind, ins, meta, title, body) {
    await o.audit(null, 'trade.pte.tpsl_' + kind, 'T' + a.id, Object.assign({ market: ins.id, ext: a.ext_id }, meta));
    const key = a.id + ':' + ins.id + ':' + kind; const t = warned.get(key);
    if (t && Date.now() - t < o.warnEveryMs) return;
    warned.set(key, Date.now());
    await o.notify(a.user_id, title, body);
  }
  const LEFT_TITLE = 'Old Take Profit / Stop Loss Still Open';
  const leftBody = (ins, left) => `We could not cancel ${left.length === 1 ? 'an old order' : left.length + ' old orders'} on your ${ins.label} position (${left.map((l) => (l.leg === 'tp' ? 'take profit' : 'stop loss') + (l.trig != null ? ' at ' + usdPx(l.trig) : '')).join(', ')}). ${left.length === 1 ? 'It' : 'They'} can still fill. Open SkyX and set the position's take profit and stop loss again, or close the position.`;
  // wait up to syncWaitMs for an OCO's legs to show as open (after an uncertain or 202 answer)
  async function ocoSeen(a, cid) {
    const t0 = Date.now();
    for (;;) {
      const L = await live(a).catch(() => null);
      if (L && L.open.some((x) => x.clientOrderId === cid + ':sl' || x.clientOrderId === cid + ':tp')) return true;
      if (Date.now() - t0 >= o.syncWaitMs) return false;
      await o.sleep(o.pollMs);
    }
  }
  // place one OCO for qty at the given prices; true when it is on the engine, false when that cannot be confirmed; throws a refusal
  async function placeOco(a, ins, qty, slPx, tpPx) {
    const cid = POS + require('crypto').randomBytes(9).toString('hex');
    const body = { clientOrderId: cid, instrumentId: ins.pteId, qty };
    if (slPx != null) body.stopLossPrice = slPx;
    if (tpPx != null) body.takeProfitPrice = tpPx;
    let r;
    try { r = await send(a, 'POST', '/orders/oco', body); } catch (e) { if (e instanceof C().HttpError && e.uncertain) return ocoSeen(a, cid); throw e; }
    if (r && r.pending) return ocoSeen(a, cid);
    return true;
  }

  // ---------- trailing stops ----------
  // the engine's trailing stop for a position: reduce-only, its own order; its id ends ':sl' so it reads as the position's stop loss
  async function placeTrail(a, ins, side, qty, trailing) {
    const cid = POS + 'tr' + require('crypto').randomBytes(8).toString('hex') + ':sl';
    const body = { clientOrderId: cid, instrumentId: ins.pteId, side, type: 'TRAILING_STOP', qty, reduceOnly: true, trailing };
    const seen = async () => { for (const t0 = Date.now(); ;) { const L = await live(a).catch(() => null); if (L && L.open.some((x) => x.clientOrderId === cid)) return true; if (Date.now() - t0 >= o.syncWaitMs) return false; await o.sleep(o.pollMs); } };
    let r;
    try { r = await send(a, 'POST', '/orders', body); } catch (e) { if (e instanceof C().HttpError && e.uncertain) return seen(); throw e; }
    return r && r.pending ? seen() : true;
  }
  // { by: 'px' | 'pct', value } from a request -> the engine's trailing object, checked as our engine checks it
  function trailIn(v, ins, mark) {
    if (typeof v !== 'object' || Array.isArray(v)) bad('Enter a trailing distance.');
    const by = v.by === 'px' ? 'px' : v.by === 'pct' ? 'pct' : bad('Choose a trailing distance in percent or USD.');
    const val = priceIn(v.value, 'trailing distance') || bad('Enter a trailing distance above zero.');
    if (v.activation != null && v.activation !== '') bad('An activation price is not available on this account.', 409);
    const pct = by === 'pct' ? val : mark > 0 ? val / mark * 100 : null;
    if (pct == null || pct < 0.1 - 1e-9 || pct > 50 + 1e-9) bad('The trailing distance must be between 0.1% and 50%.');
    return by === 'pct' ? { rate: String(r6(val / 100)) } : { distance: onGrid(val, ins.tick) };
  }
  const trailingOf = (x) => { const t = x.trailing || {}; return t.distance != null ? { distance: String(t.distance) } : { rate: String(t.rate) }; };

  // Position TP / SL follows the position's size. The engine sizes a position OCO when it is placed and a bracket's legs by the
  // entry's own fills; an add (a market order, a resting limit filling later) left them at the old size while the screen showed them
  // for the whole position. After every fill that changes a position (placeOrder, and the ingester for fills that come later) the
  // legs are checked: when a kind covers less than the position, or one pair covers more, one OCO for the whole position is placed at
  // the prices the screen shows (the newest leg of each kind), then every old leg is cancelled (new first: never a moment without
  // the stop). Idempotent: legs that already match change nothing. Several legs that together cover more (two brackets at different
  // prices, then a partial close) are left as they are: the engine fills a reduce-only leg at most the position.
  // A failure is never silent: bell + audit 'trade.pte.tpsl_resize_failed' (or 'trade.pte.tpsl_left' for an old leg still open).
  // Never throws. -> { changed, skip?, failed?, left? }
  function syncTpSl(a, pteId, why) {
    return serial(a.id + ':' + pteId, async () => {
      let ins = null;
      try {
        if (!handles(a) || !a.ext_id || !ids.valid(a.ext_id)) return { changed: false, skip: 'setup' };
        try { await M().ready(); } catch (e) { /* the instrument may still be known */ }
        const market = oursOf(pteId); ins = M().has(market) ? M().instrument(market) : null;
        if (!ins) return { changed: false, skip: 'market' };
        const L = await live(a);
        const eff = effective(a, L.acc);
        if (eff.halt || ['breached', 'passed', 'closed'].includes(eff.status)) return { changed: false, skip: 'account' };
        const p = (Array.isArray(L.acc.positions) ? L.acc.positions : []).find((x) => x.instrumentId === pteId && num(x.qty));
        if (!p) return { changed: false, skip: 'flat' };
        const pq = num(p.qty); const qty = onGrid(Math.abs(pq), ins.step, 'down'); const tol = (num(ins.step) || 1e-9) / 2;
        const all = posLegs(L.open, pteId, pq);
        if (!all.tp.length && !all.sl.length) return { changed: false, skip: 'none' };
        // take profit levels do not grow, and the engine keeps their shared stop on the whole position
        await loadLevels(a, L.open);
        if (all.tp.some((x) => levelOf(a, x))) return { changed: false, skip: 'levels' };
        const cov = (k) => all[k].reduce((s0, x) => s0 + remOf(x), 0);
        // A trailing stop keeps its place: replacing it would start it again from today's mark, further away. An add gets a second
        // trailing stop of the same distance for the added size (a new one trails no closer than the first).
        let added = false;
        const trails = all.sl.filter(isTrailRow);
        if (trails.length) {
          const more = +onGrid(Math.max(0, +qty - cov('sl')), ins.step, 'down');
          if (more > tol) {
            const t = trails.slice().sort((x, y) => (num(x.createdTsUs) || 0) - (num(y.createdTsUs) || 0))[0];
            let ok = false; let code = 'UNCONFIRMED';
            try { ok = await placeTrail(a, ins, String(t.side).toUpperCase(), onGrid(more, ins.step, 'down'), trailingOf(t)); } catch (e) { if (!(e instanceof C().HttpError)) throw e; code = e.code || 'ERROR'; }
            if (!ok) await warn(a, 'resize_failed', ins, { why, code, before: { qty: Math.abs(pq), sl: all.sl.map(remOf) } }, 'Trailing Stop Covers Part Of Your Position', `Your ${ins.label} position grew, but we could not add a trailing stop for the added size. Open SkyX and set the trailing stop again.`);
            else added = true;
          }
          all.sl = all.sl.filter((x) => !isTrailRow(x));
        }
        const short = ['tp', 'sl'].filter((k) => all[k].length && cov(k) < +qty - tol);
        const over = ['tp', 'sl'].filter((k) => all[k].length === 1 && cov(k) > +qty + tol);
        if (!short.length && !over.length) return { changed: added };
        if (!(+qty > 0)) return { changed: false, skip: 'size' };
        const raw = (x) => (x ? (num(x.stopPrice) != null ? String(x.stopPrice) : String(x.limitPrice)) : null);
        const slPx = raw(all.sl[0]); const tpPx = raw(all.tp[0]);
        const before = { qty: Math.abs(pq), tp: all.tp.map(remOf), sl: all.sl.map(remOf) };
        const unconfirmed = `Your ${ins.label} position changed size, but the trading engine did not confirm the resized take profit and stop loss. Open SkyX, check Open Orders and set them again on the position if needed.`;
        let placed;
        try { placed = await placeOco(a, ins, qty, slPx, tpPx); } catch (e) {
          if (!(e instanceof C().HttpError)) throw e;
          await warn(a, 'resize_failed', ins, { why, code: e.code || null, before }, 'Take Profit / Stop Loss Not Resized',
            e.uncertain ? unconfirmed : `Your ${ins.label} position changed size, but we could not resize its take profit and stop loss to cover all of it. ${e.message} They still cover only part of the position. Open SkyX and set them again on the position.`);
          return { changed: false, failed: e.code || 'ERROR' };
        }
        if (!placed) {
          await warn(a, 'resize_failed', ins, { why, code: 'UNCONFIRMED', before }, 'Take Profit / Stop Loss Not Resized', unconfirmed);
          return { changed: false, failed: 'UNCONFIRMED' };
        }
        const left = await cancelLegs(a, all.tp.concat(all.sl));
        await o.audit(null, 'trade.pte.tpsl_resize', 'T' + a.id, { market: ins.id, ext: a.ext_id, why, before, qty: +qty, left: left.length ? left : undefined });
        if (left.length) await warn(a, 'left', ins, { why, left }, LEFT_TITLE, leftBody(ins, left));
        return { changed: true, left };
      } catch (e) {
        console.error('[pte] tpsl resize', a && a.id, pteId, e && e.message);
        if (ins) await warn(a, 'resize_failed', ins, { why, code: (e && e.code) || 'ERROR' }, 'Take Profit / Stop Loss Not Resized',
          `Your ${ins.label} position changed size, but we could not check that its take profit and stop loss still cover all of it. Open SkyX and check them on the position.`).catch(() => {});
        return { changed: false, failed: (e && e.code) || 'ERROR' };
      }
    });
  }
  // after the ingester applied fills (a resting order that filled later, a liquidation's fills...): one check per market touched
  async function afterFills(row, pteIds) {
    if (!handles(row)) return [];
    const out = [];
    for (const id of new Set(pteIds || [])) {
      const r = await syncTpSl(row, String(id), 'fill');
      const t = await trimOpen(row, String(id), 'fill');
      out.push(Object.assign({}, r, t.cancelled && t.cancelled.length ? { trimmed: t.cancelled.length } : {}));
    }
    if (out.some((r) => r && (r.changed || r.trimmed))) touch(row.id);
    return out;
  }

  // Waiting opening orders that no longer fit once the position got smaller. Each was accepted with the position as it was (an
  // opposite limit that only closed the position counted as no exposure), so after a close, a reduce-only fill or a TP / SL the
  // same orders, all filled, could take the position past the caps (the engine fills them without asking us). Per side: while all
  // of that side's opening orders together would pass a cap (capGate, valued at their own prices), the newest is cancelled.
  // Bell + audit 'trade.pte.trim'. Never throws. -> { cancelled: [clientOrderId], failed? }
  function trimOpen(a, pteId, why) {
    return serial(a.id + ':' + pteId, async () => {
      const cancelled = [];
      try {
        if (!handles(a) || !a.ext_id || !ids.valid(a.ext_id) || !a.rules || a.rules.mode !== 'perps') return { cancelled };
        try { await M().ready(); } catch (e) { /* the instrument may still be known */ }
        const market = oursOf(pteId); const ins = M().has(market) ? M().instrument(market) : null; if (!ins) return { cancelled };
        const L = await live(a); const eff = effective(a, L.acc);
        if (eff.halt || ['breached', 'passed', 'closed'].includes(eff.status)) return { cancelled };
        const held = (Array.isArray(L.acc.positions) ? L.acc.positions : []).find((p) => p.instrumentId === pteId);
        const psz = held ? num(held.qty) || 0 : 0; const c = await cfg(); const q = M().quote(ins.id) || {}; const mk = num(q.mark) || num(q.mid);
        const left = []; const rem = (x) => Math.max(0, (num(x.qty) || 0) - (num(x.filledQty) || 0));
        for (const dirn of [1, -1]) {
          const keep = L.open.filter((x) => x && x.instrumentId === pteId && !x.reduceOnly && (String(x.side).toUpperCase() === 'BUY' ? 1 : -1) === dirn && rem(x) > 0)
            .sort((x, y) => (num(x.createdTsUs) || 0) - (num(y.createdTsUs) || 0));
          while (keep.length) {
            const w = keep.reduce((t, x) => t + rem(x), 0); if (!POL.grows(psz, dirn, w)) break;
            const px = keep.reduce((t, x) => t + rem(x) * (num(x.limitPrice) || num(x.stopPrice) || mk || 0), 0) / w;
            let over = null;
            // only a cap that is passed (400) cancels anything; a figure missing for a moment (open interest, 409) changes nothing
            try { await capGate(a, L.acc, ins, q, psz, dirn, w, px, c); } catch (e) { if (!(e instanceof HttpError)) throw e; if (e.status === 400) over = e.message; }
            if (!over) break;
            const x = keep.pop(); const id = String(x.clientOrderId);
            try { await send(a, 'DELETE', '/orders/' + encodeURIComponent(id)); cancelled.push({ id, side: dirn > 0 ? 'buy' : 'sell', qty: rem(x), px: num(x.limitPrice) || num(x.stopPrice), over }); } catch (e) {
              if (e instanceof C().HttpError && ['UNKNOWN_ORDER', 'CANCEL_PENDING'].includes(e.code)) continue;
              left.push({ id, code: (e && e.code) || 'ERROR' });
            }
          }
        }
        if (cancelled.length || left.length) {
          await o.audit(null, 'trade.pte.trim', 'T' + a.id, { market: ins.id, ext: a.ext_id, why, pos: psz, cancelled, left: left.length ? left : undefined });
          if (cancelled.length) {
            const sides = [...new Set(cancelled.map((x) => x.side))].join(' and ');
            await o.notify(a.user_id, 'Waiting Orders Cancelled', `We cancelled ${cancelled.length === 1 ? 'a waiting ' + sides + ' order' : cancelled.length + ' waiting ' + sides + ' orders'} in ${ins.label}. Your position there changed, and filling all of your waiting orders would have taken it past the size this account allows in that market.`);
          }
        }
        return Object.assign({ cancelled: cancelled.map((x) => x.id) }, left.length ? { failed: 'CANCEL' } : {});
      } catch (e) {
        console.error('[pte] trim', a && a.id, pteId, e && e.message);
        return { cancelled: cancelled.map((x) => x.id), failed: (e && e.code) || 'ERROR' };
      }
    });
  }

  // POST /api/trade/tpsl { market, tp?, sl? }: the position's own TP / SL (missing keeps, null removes). One engine OCO covers the
  // whole position: prices change in place (PATCH); a new leg, a removed leg or a different position size places a new OCO first
  // and then cancels the old legs, so the position is never left without the stop it had. Every old leg is tried; any that stays
  // open is reported (answer `left`, bell, audit 'trade.pte.tpsl_left').
  async function setPositionTpSl(a, b0) {
    const b = b0 && typeof b0 === 'object' ? b0 : {}; const ins = await insOf(typeof b.market === 'string' ? b.market : '');
    return serial(a.id + ':' + ins.pteId, () => setTpSlNow(a, b, ins));
  }
  async function setTpSlNow(a, b, ins) {
    const has = (k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
    const tp = has('tp') ? priceIn(b.tp, 'take profit price') : undefined; const sl = has('sl') ? priceIn(b.sl, 'stop loss price') : undefined;
    const wantTrail = b.trail != null && b.trail !== '' && b.trail !== false;
    if (tp === undefined && sl === undefined && !wantTrail) bad('Enter a take profit or a stop loss price.');
    if (wantTrail && sl != null) bad(BOTH_SL);
    const L = await live(a);
    gate(effective(a, L.acc), 'reduce');
    if (wantTrail && !metaOf(a).caps.trailingStop) bad(NO_TRAIL, 409);
    const p = (Array.isArray(L.acc.positions) ? L.acc.positions : []).find((x) => x.instrumentId === ins.pteId && num(x.qty));
    if (!p) bad('There is no open position in that market.', 404);
    if ((tp != null || sl != null || wantTrail) && E().statusNow(ins.id) === 'halted') POL.marketGate('halted');
    const q = M().quote(ins.id) || {}; const ref = num(q.mark) || num(p.markPrice);
    const trailing = wantTrail ? trailIn(b.trail, ins, ref) : null;
    // the position's legs: position OCO legs and the legs of filled brackets (isPosLeg); more than one of a kind (a bracket and an
    // OCO, or two brackets) are replaced below by one OCO for the whole position, so a save never leaves a second pair behind
    const all = posLegs(L.open, ins.pteId, num(p.qty));
    await loadLevels(a, L.open);
    const trails = all.sl.filter(isTrailRow); const fixed = all.sl.filter((x) => !isTrailRow(x));
    // a trailing stop stays as it is unless the stop loss is being changed
    const keepTrail = trails.length > 0 && sl === undefined && !trailing;
    const cur = { tp: all.tp[0] || null, sl: fixed[0] || null };
    const want = { tp: tp !== undefined ? tp : trigOf(cur.tp), sl: trailing || keepTrail ? null : sl !== undefined ? sl : trigOf(cur.sl) };
    const qty = onGrid(Math.abs(num(p.qty)), ins.step, 'down'); const isLong = num(p.qty) > 0;
    if (ref) tpslSides(isLong, ref, tp != null ? tp : null, sl != null ? sl : null);
    const levels = all.tp.some((x) => levelOf(a, x));
    if (levels && tp === undefined) {
      if (trailing || (sl !== undefined && sl !== trigOf(cur.sl))) bad(LEVELS_SHARED, 409);
      return { ok: true, market: ins.id, tp: null, sl: trigOf(cur.sl) };
    }
    const sameLegs = !levels && !trailing && (keepTrail ? !fixed.length : !trails.length) && all.tp.length <= 1 && fixed.length <= 1 && ['tp', 'sl'].every((k) => !!cur[k] === (want[k] != null)) && ['tp', 'sl'].every((k) => !cur[k] || Math.abs(remOf(cur[k]) - +qty) < 1e-12);
    const legsOld = all.tp.concat(keepTrail ? fixed : all.sl);
    let left = [];
    try {
      if (sameLegs) {
        for (const k of ['tp', 'sl']) {
          const x = cur[k]; if (!x || trigOf(x) === want[k]) continue;
          await send(a, 'PATCH', '/orders/' + encodeURIComponent(x.clientOrderId), { [num(x.stopPrice) != null ? 'stopPrice' : 'limitPrice']: onGrid(want[k], ins.tick) });
        }
      } else {
        // not confirmed: the old legs stay (never cancel the stop the position has before the new one is known to exist)
        if (trailing && !(await placeTrail(a, ins, isLong ? 'SELL' : 'BUY', qty, trailing))) return uncertain(a, 'tpsl', ins.id);
        if (want.tp != null || want.sl != null) {
          const ok = await placeOco(a, ins, qty, want.sl != null ? onGrid(want.sl, ins.tick) : null, want.tp != null ? onGrid(want.tp, ins.tick) : null);
          if (!ok) return uncertain(a, 'tpsl', ins.id);
        }
        left = await cancelLegs(a, legsOld);
      }
    } catch (e) { if (e instanceof C().HttpError && e.uncertain) return uncertain(a, 'tpsl', ins.id); return refusal(e, { label: ins.label }); }
    if (left.length) await warn(a, 'left', ins, { why: 'save', left }, LEFT_TITLE, leftBody(ins, left));
    return Object.assign({ ok: true, market: ins.id, tp: want.tp, sl: want.sl }, left.length ? { left: left.map((l) => l.id), warning: leftBody(ins, left) } : {});
  }

  // ---------- Copy Trading reads (server/trade/copyfan.js) ----------
  // the account's positions in our ids: [{ market, sz (signed) }]
  async function copyPositions(a) {
    const acc = await get(a, '');
    return (Array.isArray(acc && acc.positions) ? acc.positions : []).filter((p) => num(p.qty)).map((p) => ({ market: oursOf(p.instrumentId), sz: num(p.qty) }));
  }
  // one market for the fan-out: the position (signed), its fills newest first with the clientOrderId behind each ({ s: signed size,
  // cid }), and the open orders in that market ({ id: clientOrderId, reduceOnly, leg 'entry' | 'tp' | 'sl' }). The engine's fills
  // carry the order id only, so the orders list names them.
  async function copyBook(a, market) {
    const ins = await insOf(String(market || ''));
    const [acc, F, O] = await Promise.all([get(a, ''), get(a, '/fills', { limit: 500 }), get(a, '/orders', { limit: 500 })]);
    const p = (Array.isArray(acc && acc.positions) ? acc.positions : []).find((x) => x.instrumentId === ins.pteId && num(x.qty));
    const byId = new Map((Array.isArray(O) ? O : []).map((x) => [x.orderId, x]));
    const fills = (Array.isArray(F) ? F : []).filter((f) => f && f.instrumentId === ins.pteId).sort((x, y) => (num(y.sequence) || 0) - (num(x.sequence) || 0))
      .map((f) => { const x = byId.get(f.orderId); return { s: (String(f.side).toUpperCase() === 'BUY' ? 1 : -1) * (num(f.qty) || 0), cid: x ? String(x.clientOrderId || '') : '' }; });
    const open = (Array.isArray(O) ? O : []).filter((x) => x && x.status === 'OPEN' && x.instrumentId === ins.pteId)
      .map((x) => ({ id: String(x.clientOrderId || ''), reduceOnly: !!x.reduceOnly, leg: legOf(x).leg }));
    return { market: ins.id, pos: p ? num(p.qty) : 0, fills, open, step: ins.step, minQty: ins.minQty || null };
  }

  // markets (our ids) where the account has open orders
  async function copyOpenMarkets(a) {
    const O = await get(a, '/orders', { status: 'OPEN', limit: 200 });
    return [...new Set((Array.isArray(O) ? O : []).filter((x) => x && x.status === 'OPEN').map((x) => oursOf(x.instrumentId)))];
  }

  // ---------- history ----------
  const cursor = (v) => (typeof v === 'string' && v !== '' ? v : undefined);
  const seqIn = (v) => (v !== undefined && /^\d{1,15}$/.test(v) ? +v : v === undefined ? undefined : bad('That page cursor is not valid.'));
  // events of one type, newest first, below `before` (sequence), at most n, scanning back at most 5 pages of 1000
  async function eventsBack(a, type, before, n) {
    const acc = await get(a, ''); let end = Math.min(before || Infinity, (num(acc.lastSequence) || 0) + 1); const out = [];
    for (let i = 0; i < 5 && end > 1 && out.length < n; i++) {
      const start = Math.max(0, end - 1001);
      const E1 = await get(a, '/events', { afterSeq: start, limit: 1000 });
      const rows = (Array.isArray(E1) ? E1 : []).filter((e) => e.type === type && e.sequence < end).reverse();
      out.push(...rows); end = start + 1;
    }
    return out.slice(0, n);
  }
  // events of one type after `after` (sequence), oldest first, at most n
  async function eventsAfter(a, type, after, n) {
    let cur = after; const out = [];
    for (let i = 0; i < 5 && out.length < n; i++) {
      const E1 = await get(a, '/events', { afterSeq: cur, limit: 1000 }); const rows = Array.isArray(E1) ? E1 : [];
      out.push(...rows.filter((e) => e.type === type)); if (rows.length < 1000) break; cur = rows[rows.length - 1].sequence;
    }
    return out.slice(0, n);
  }
  function fillOut(f, byOrder) {
    const x = byOrder.get(f.orderId); const l = x ? legOf(x) : null; const realized = num(f.realizedPnl) || 0; const buy = String(f.side).toUpperCase() === 'BUY';
    const kind = l && l.leg !== 'entry' ? l.leg : x && x.reduceOnly ? 'close' : 'trade';
    return { id: f.sequence, order: x ? x.clientOrderId : f.orderId, market: oursOf(f.instrumentId), side: buy ? 'buy' : 'sell', px: num(f.avgPrice), sz: num(f.qty), fee: num(f.fee) || 0, liquidity: String(f.liquidity || '').toLowerCase() === 'maker' ? 'maker' : 'taker',
      kind, realized, slipBps: null, at: iso(f.tsUs), direction: realized ? (buy ? 'Close Short' : 'Close Long') : (buy ? 'Open Long' : 'Open Short'), posBefore: null, flipped: false, entryPrice: null, closedSize: null, leverage: null };
  }
  // GET /api/trade/history?kind=orders|fills|funding&limit&before&after (newest first; after: the next rows, oldest first)
  async function history(a, kind, q0) {
    // an account still being opened has no history on the engine yet (it would answer 404)
    if (a && a.status === 'provisioning') return [];
    const q = q0 || {}; const n = Math.max(1, Math.min(500, parseInt(q.limit, 10) || 200)); const before = cursor(q.before); const after = before ? undefined : cursor(q.after);
    if (kind === 'fills' || kind === 'funding') {
      const bs = seqIn(before); const as = seqIn(after);
      if (kind === 'funding') {
        const ev = as !== undefined ? await eventsAfter(a, 'FUNDING_APPLIED', as, n) : await eventsBack(a, 'FUNDING_APPLIED', bs, n);
        return ev.map((e) => ({ id: e.sequence, market: oursOf(e.data && e.data.instrumentId), hour: iso(e.tsUs), rate: num(e.data && e.data.rate) || 0, oracle: num(e.data && e.data.markPrice), sz: num(e.data && e.data.positionQty) || 0, amount: num(e.data && e.data.amount) || 0 }));
      }
      const OR = await get(a, '/orders', { limit: 1000 }); const byOrder = new Map((Array.isArray(OR) ? OR : []).map((x) => [x.orderId, x]));
      if (as !== undefined) {
        const ev = await eventsAfter(a, 'FILLED', as, n);
        return ev.map((e) => fillOut(Object.assign({ sequence: e.sequence, tsUs: e.tsUs }, e.data || {}), byOrder));
      }
      const F = await get(a, '/fills', Object.assign({ limit: n }, bs !== undefined ? { beforeSeq: bs } : {}));
      return (Array.isArray(F) ? F : []).map((f) => fillOut(f, byOrder));
    }
    // orders: the engine lists the newest 1000; paging by order id within them
    const OR = await get(a, '/orders', { limit: 1000 });
    const done = (Array.isArray(OR) ? OR : []).filter((x) => x && x.status !== 'OPEN').sort((x, y) => (num(y.updatedTsUs) || 0) - (num(x.updatedTsUs) || 0));
    let rows = done;
    if (before !== undefined) { const i = done.findIndex((x) => x.clientOrderId === before); rows = i < 0 ? [] : done.slice(i + 1, i + 1 + n); } else if (after !== undefined) { const i = done.findIndex((x) => x.clientOrderId === after); rows = (i < 0 ? [] : done.slice(Math.max(0, i - n), i)).reverse(); } else rows = done.slice(0, n);
    // the engine's order rows carry no average price: it comes from the newest 1000 fills (older orders keep none)
    const F = rows.some((x) => num(x.filledQty) > 0) ? await get(a, '/fills', { limit: 1000 }).catch(() => []) : [];
    const avg = avgByOrder(F);
    return rows.map((x) => orderOut(a, avg.has(x.orderId) && num(x.avgPrice) == null ? Object.assign({}, x, { avgPrice: avg.get(x.orderId) }) : x));
  }

  // GET /api/trade/equity?from&to: [[ms, equity, balance]] oldest first
  async function equity(a, q0) {
    if (a && a.status === 'provisioning') return { acct: a.id, points: [], engine: 'pte' };
    const q = q0 || {}; const P = await get(a, '/equity', { limit: 5000 });
    const pts = (Array.isArray(P) ? P : []).map((p) => [num(p.ts) || (num(p.tsUs) ? Math.floor(+p.tsUs / 1000) : null), num(p.equity), num(p.balance)]).filter((p) => p[0] != null && (q.from == null || p[0] >= q.from) && (q.to == null || p[0] <= q.to)).sort((x, y) => x[0] - y[0]);
    return { acct: a.id, points: pts, engine: 'pte' };
  }

  // ---------- market data for a PTE account (server/pte/market.js) ----------
  // What an engine account gets on each market (QA Dec 28 2026): the market row's maxLev (the engine instrument's maximum, our
  // thin-market ceiling) capped at this account's maximum (capOf: class cap and trading terms), so the picker, the header's "Up To"
  // and the ticket show it, and the account's own fees for that market. A market the account cannot trade (cap 0) keeps the row's
  // leverage (orders say why).
  function levRow(a, row) {
    if (!a || !row) return row; let ins = null; try { ins = M().instrument(row.id); } catch (e) { ins = null; }
    if (!ins) return row;
    const cap = capOf(a, ins); const t = termOf(a, ins); const out = {};
    if (cap > 0 && cap < row.maxLev) out.maxLev = cap;
    if (t && t.taker != null) out.takerFee = t.taker;
    if (t && t.maker != null) out.makerFee = t.maker;
    if (!row.thin && !feedIns(ins.id) && engineThin(a, ins)) out.thin = true;
    return Object.keys(out).length ? Object.assign({}, row, out) : row;
  }
  const markets = guard(async (a) => { const [L] = await Promise.all([M().markets(), a ? loadTerms(a) : null, a ? cfg() : null]); return a ? Object.assign({}, L, { markets: L.markets.map((r) => levRow(a, r)) }) : L; });
  const ticker = guard(async (id, a) => { await insOf(id); const [T] = await Promise.all([M().ticker(id), a ? loadTerms(a) : null, a ? cfg() : null]); return a ? Object.assign({}, T, { market: levRow(a, T.market) }) : T; });
  const book = guard(async (id) => { await insOf(id); return M().book(id); });
  const trades = guard(async (id) => { await insOf(id); return M().trades(id); });
  // a chart read never answers "trading on this account is not available": an engine failure (also the instrument list, in
  // insOf) is the chart's own 502 candles_unavailable, as market.js candleFail answers for the candle read itself
  const candles = async (id, iv, n, before) => { try { await insOf(id, true); return await M().candles(id, iv, n, before); } catch (e) {
    if (!e || e instanceof HttpError || !(e instanceof C().HttpError)) throw e;
    if (M2DOWN.has(e.code)) logDown(e, 'chart'); const out = new HttpError(502, 'The chart for this market is not available from the trading engine right now.'); out.apiCode = 'candles_unavailable'; throw out; } };
  // hourly bars for one market's sparkline (/api/trade/sparks), read at the engine client's lowest priority
  const sparkBars = guard(async (id) => { await insOf(id); return (await M().candles(id, '1h', 25, undefined, 'bulk')).candles; });

  // ---------- the stream ----------
  // One SSE stream for a PTE account (api.js counts it against its per-IP and total limits and closes it). Events as api.js:
  // hello, mids, q, book, trades, candle, status (engine prices, our board), acct (state()) on open, every 3 s while it has
  // positions or orders, every 15 s otherwise, and after a board change. Returns cleanup().
  // mids: the whole list on open, then every 250 ms the markets whose mid moved (the whole list again after a second with none).
  // marks {id: mark}: the marks remark() would use for the markets held, sent at most 10 times a second when one moves, so Trade 2
  // moves P&L, equity, margin and rule figures between acct events (web/trade2/src/engine/live/marks.js, the same formulas).
  function stream(req, res, row, S) {
    const send = (ev, d) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`); } catch (e) { /* closed */ } };
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    const iv = typeof req.query.iv === 'string' && /^(1m|3m|5m|15m|30m|1h|2h|4h|8h|12h|1d|3d|1w|1M)$/.test(req.query.iv) ? req.query.iv : '15m';
    const D = { q: null, book: null, trades: [], candle: null }; let off = null; let gone = false; let acctBusy = false; let again = false; let hasLive = false; let lastAcct = 0;
    // last full state and row (for remark between reads); markets held but not on screen are watched too, so their mark is live
    let last = null; let lastRow = null; const posWatch = new Map();
    // the mids and marks this stream last sent (both are sent only when they move)
    let midsSent = {}; let midsAt = 0; let held = new Map();
    const sendAcct = (st) => { held = new Map(st.sum.positions.map((p) => [p.market, p.mark])); send('acct', st); };
    const sendMids = (all) => {
      const o = M().mids(); const d = {}; let n = 0; for (const k of Object.keys(o)) if (midsSent[k] !== o[k]) { d[k] = o[k]; n++; }
      const now = Date.now(); if (!all && !n && now - midsAt < 1000) return; midsSent = o; midsAt = now; send('mids', all || !n ? o : d);
    };
    // remark()'s rule: a mark above zero on a market that is not halted
    const sendMarks = () => {
      if (!held.size) return; let d = null;
      for (const [id, was] of held) { const q = M().quote(id) || {}; const mk = num(q.mark); if (mk > 0 && !q.halted && mk !== was) { (d = d || {})[id] = mk; held.set(id, mk); } }
      if (d) send('marks', d);
    };
    const every = (ms, fn) => { const t = setInterval(fn, ms); if (t.unref) t.unref(); S.timers.push(t); };
    const watchHeld = (markets) => {
      const want = new Set(markets.filter((m) => m && m !== S.m && M().has(m)));
      for (const [m, f] of posWatch) if (!want.has(m)) { f(); posWatch.delete(m); }
      for (const m of want) if (!posWatch.has(m)) posWatch.set(m, M().watch(m, {}));
    };
    const pushAcct = async () => {
      if (gone) return; if (acctBusy) { again = true; return; } acctBusy = true;
      try {
        const r = await DB().one('SELECT * FROM trade_accounts WHERE id=$1', [row.id]);
        if (r && handles(r)) { const st = await state(r); hasLive = !!(st.sum.positions.length || st.orders.length); lastAcct = Date.now(); last = st; lastRow = r; if (!gone) { watchHeld(st.sum.positions.map((p) => p.market)); sendAcct(st); } }
      } catch (e) { /* next time */ } finally { acctBusy = false; }
      if (again && !gone) { again = false; pushAcct(); }
    };
    // an order, a cancel, a TP / SL change or a fill on this account (HTTP route or the ingester): read it now, then every 3 s
    const onTouch = (id) => { if (id !== row.id || gone) return; hasLive = true; pushAcct(); };
    bus.on('touch', onTouch);
    let ing = null; const onApplied = (x) => { if (x && x.acctId === row.id) onTouch(row.id); };
    try { ing = require('./ingest').events; if (ing) ing.on('applied', onApplied); } catch (e) { ing = null; }
    const onControls = () => { if (off && S.m) M().check(S.m); pushAcct(); };
    let eng = null; try { eng = E(); eng.on('controls', onControls); } catch (e) { eng = null; }
    M().ready().catch(() => {}).then(() => {
      if (gone) return;
      const want = typeof req.query.m === 'string' ? req.query.m.trim().slice(0, 60) : '';
      // never another market's data under the one asked for: a market the engine does not list gets hello { market: null,
      // unavailable } and no quote, book, trades or candles (mids and the account still flow). BTC-PERP only when none was asked.
      // an old id of a market (AAPL-PERP) opens it under its current id (XYZ-AAPL-PERP)
      const m = want ? (M().has(want) ? M().instrument(want).id : null) : M().has('BTC-PERP') ? 'BTC-PERP' : null; S.m = m;
      let st = 'open'; try { st = m ? E().statusNow(m) : 'open'; } catch (e) { /* engine not started */ }
      send('hello', Object.assign({ feed: 'pte', market: m, iv, signedIn: true, status: st }, want && !m ? { unavailable: want } : {}));
      if (m) off = M().watch(m, { iv, onQuote: (q) => { D.q = q; soon(); }, onBook: (b) => { D.book = b; soon(); }, onTrades: (L) => { D.trades.push(...L); if (D.trades.length > 50) D.trades.splice(0, D.trades.length - 50); soon(); }, onCandle: (b) => { D.candle = b; }, onStatus: (s) => send('status', s) });
      sendMids(true);
      pushAcct();
    });
    // quote, book and prints go out as soon as they arrive, at most every 100 ms (coalesced); the 100 ms tick sends marks and candles
    let flushT = null; let flushAt = 0;
    function flush() {
      flushT = null; flushAt = Date.now(); if (gone) return;
      if (D.q) { send('q', D.q); D.q = null; }
      if (D.book) { send('book', { m: S.m, bids: D.book.bids.slice(0, 20), asks: D.book.asks.slice(0, 20), t: D.book.t, src: D.book.src || null }); D.book = null; }
      if (D.trades.length) send('trades', D.trades.splice(0));
      if (D.candle) { send('candle', D.candle); D.candle = null; }
    }
    function soon() { if (flushT || gone) return; flushT = setTimeout(flush, Math.max(0, 100 - (Date.now() - flushAt))); if (flushT.unref) flushT.unref(); }
    every(100, () => { sendMarks(); if (D.q || D.book || D.trades.length || D.candle) soon(); });
    every(250, () => sendMids(false));
    every(1000, () => {
      // between full reads: positions, P&L and the rule figures at the current mark (an older Trade 2 has no marks event)
      if (last && lastRow && !acctBusy) { try { const st = remark(lastRow, last); if (st) { last = st; sendAcct(st); } } catch (e) { /* next read */ } }
    });
    every(3000, () => { if (hasLive || Date.now() - lastAcct > 15000) pushAcct(); });
    every(15000, () => { try { res.write(': ping\n\n'); } catch (e) { /* closed */ } });
    every(60000, async () => { if (!S.sess) return; try { const ok = await DB().one('SELECT 1 FROM sessions WHERE token=$1 AND expires_at > now()', [S.sess]); if (!ok) { send('signedout', {}); res.end(); } } catch (e) { /* keep going */ } });
    return () => { gone = true; if (flushT) clearTimeout(flushT); if (off) off(); off = null; if (eng) eng.removeListener('controls', onControls); bus.removeListener('touch', onTouch); if (ing) ing.removeListener('applied', onApplied); for (const f of posWatch.values()) f(); posWatch.clear(); };
  }

  return {
    CAPS, POS, handles, touch: (id) => touch(id), state: guard(state), listRow, placeOrder: touching(guard(placeOrder)), closePosition: touching(guard(closePosition)), cancel: touching(guard(cancel)), cancelAll: touching(guard(cancelAll)), setLeverage: touching(guard(setLeverage)),
    limits: guard(limits), modifyOrder: touching(guard(modifyOrder)), setPositionTpSl: touching(guard(setPositionTpSl)), history: guard(history), equity: guard(equity), syncTpSl, afterFills, trimOpen, remark, events: bus, _cancellingSize: () => cancelling.size,
    markets, ticker, book, trades, candles, sparkBars, stream, effective, copyPositions: guard(copyPositions), copyBook: guard(copyBook), copyOpenMarkets: guard(copyOpenMarkets), asCopy
  };
}

module.exports = Object.assign(create(), { create });

/* The account half of the live adapter: the accounts / account / events channels, the account getters and every trading action,
   on server/trade/api.js. Shapes come from accounts.js.

   Freshness:
     - the stream (THE one EventSource, stream.js) follows the newest `account` subscription and carries its whole state on
       every change (and every 3 s while it has positions or orders);
     - between those states, the stream's `marks` event (the marks of the markets that account holds, at most 10 a second) moves
       its positions, P&L, equity, margin and rule figures to the new marks with the server's own formulas (marks.js), drawn at
       most once per animation frame; the next server state replaces them;
     - another subscribed account is polled every 3 s, the account list every 5 s while `accounts` is subscribed;
     - every action reads the account again when it answers, so the tables never wait for the stream.
   Events: the server sends no fill or order events, so they are derived from each new state of a subscribed account: new or
   gone orders (their final status from /history), new fills and funding (/history?after=<last id>), and status changes.
   Every money, rule and permission check is the server's; a refusal comes back as { ok:false, code, message } (http.js). */
import { api, get, query } from './http.js';
import { notify } from '../../core/notify.js';
import { ERR, refuse } from '../adapter.js';
import { toId, serverId, ms, toCaps, toAccount, toBook, toOrder, toFill, toFunding } from './accounts.js';
import { remark } from './marks.js';

const LIST_MS = 5000;
const POLL_MS = 3000;
/* a cached state younger than this answers a getter without a request */
const FRESH_MS = 1500;
const PAGE = 500;
const CID = /^[A-Za-z0-9_-]{8,64}$/;
const TPSL_ID = /^(tp|sl):(.+)$/;
/* the server's sentences (server/trade/engine.js TRAIL_FIXED, api.js noTrail) */
const TRAIL_FIXED = 'A trailing stop moves by itself and cannot be dragged or edited. Set a new stop loss or trailing stop instead.';
const TRAIL_NO = 'Trailing stops are not available on this account.';
const LEVELS_NO = 'Take profit levels are not available on this account.';
const RANGE_MS = { '1D': 86400e3, '1W': 7 * 86400e3, '1M': 30 * 86400e3, '3M': 91 * 86400e3, '1Y': 365 * 86400e3 };
const HIST_PATH = { orders: 'orders', fills: 'fills', funding: 'funding' };

const newCid = (src) => src + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
const cidOf = (req, src) => (req && CID.test(String(req.clientId || '')) ? String(req.clientId) : newCid(src));
const quiet = (e) => console.warn('[live]', e && e.message);
const unsupported = (what) => refuse(ERR.NOT_SUPPORTED, what + ' is not available on SkyX yet.');
/* a 501 from a route whose engine part is missing: a refusal, not a broken connection */
async function call(path, body) {
  try {
    return await api(path, body === undefined ? {} : { method: 'POST', body });
  } catch (e) {
    if (e && e.status === 501) return refuse(ERR.NOT_SUPPORTED, e.message || 'This is not available yet.');
    throw e;
  }
}

export function createAccountData(stream, { signedIn, capabilities = {} }) {
  const subs = { accounts: new Set(), account: new Set(), events: new Set() };
  /* server id -> list row; server id -> { st, at } (full state); server id -> event cursors */
  const rows = new Map();
  let order = [];
  let listAt = 0;
  let listing = null;
  const full = new Map();
  const cursors = new Map();
  const loading = new Map();
  let listTimer = null;
  let pollTimer = null;
  let seq = 0;
  /* server id of the account the ticket is on: capabilities follow its caps */
  let selected = null;
  /* the streamed account's marks since its last server state (marks.js), and that state moved to them (made once per change) */
  let marks = {};
  let marksSid = null;
  let moved = null;
  let frame = 0;

  function safe(cb, v) {
    try { cb(v); } catch (e) { console.error(e); }
  }

  /* ---------- capabilities ---------- */
  const capsOf = (sid) => {
    const c = full.get(sid);
    const row = rows.get(sid);
    return toCaps((c && c.st.acct.caps) || (row && row.caps));
  };
  /* changed in place: the UI holds on to the engine's capabilities object */
  /* an account on the Paper Trading Engine has its own markets: its server id, else null */
  const engineSid = (sid) => {
    const c = full.get(sid);
    const row = rows.get(sid);
    return (row && row.engine === 'pte') || (c && c.st.acct.engine === 'pte') ? sid : null;
  };
  const applyCaps = () => { Object.assign(capabilities, capsOf(selected)); };
  const select = (sid) => {
    /* coming back to an account: what filled while another was on screen is history, not a new fill to announce */
    if (sid && sid !== selected) skipFills(sid);
    selected = sid;
    applyCaps();
  };

  /* ---------- reads ---------- */
  function takeList(r) {
    rows.clear();
    for (const a of r.accounts || []) rows.set(String(a.id), a);
    order = (r.accounts || []).map((a) => String(a.id));
    listAt = Date.now();
    applyCaps();
  }
  function loadList(force) {
    if (listing) return listing;
    if (!force && Date.now() - listAt < LIST_MS - 500) return Promise.resolve();
    listing = (async () => {
      if (!(await signedIn())) {
        takeList({ accounts: [] });
        return;
      }
      try {
        takeList(await get('/api/trade/accounts'));
      } catch (e) {
        if (e.code === ERR.NOT_SIGNED_IN) takeList({ accounts: [] });
        else throw e;
      }
    })().finally(() => { listing = null; });
    return listing;
  }
  /* the state the screen shows: the server's, moved to the newer marks for the streamed account */
  function liveOf(sid, st) {
    if (!st || sid !== marksSid || sid !== stream.account()) return st;
    if (!moved || moved.base !== st) moved = { base: st, st: remark(st, marks) };
    return moved.st;
  }
  const shownState = (sid) => liveOf(sid, (full.get(sid) || {}).st);
  const accountsNow = () => order.map((sid) => toAccount(rows.get(sid), shownState(sid)));

  function takeState(st, fromStream) {
    if (!st || !st.acct) return;
    const sid = String(st.acct.id);
    const prev = (full.get(sid) || {}).st;
    full.set(sid, { st, at: Date.now() });
    /* a server state is the truth: marks received before it are dropped (the server sends the ones that moved since) */
    if (sid === marksSid) { marks = {}; moved = null; }
    if (sid === selected) applyCaps();
    /* an account the list does not have yet (made since the list was read) */
    if (!rows.has(sid)) loadList(true).then(pushAccounts, quiet);
    if (subs.events.size) diff(sid, prev, st);
    pushAccount(sid);
    if (fromStream || prev) pushAccounts();
  }
  function loadState(sid) {
    if (loading.has(sid)) return loading.get(sid);
    const p = get('/api/trade/account' + query({ acct: sid })).then((st) => {
      takeState(st);
      return st;
    }).finally(() => loading.delete(sid));
    loading.set(sid, p);
    return p;
  }
  async function stateOf(sid, maxAge = FRESH_MS) {
    const c = full.get(sid);
    if (c && Date.now() - c.at < maxAge) return c.st;
    return loadState(sid);
  }
  /* asked for from now on: a request already on its way may be older, so it is waited for and the state read again */
  async function freshState(sid) {
    if (loading.has(sid)) await loading.get(sid).catch(quiet);
    return loadState(sid);
  }
  const payloadOf = (sid) => {
    const st = shownState(sid);
    if (!st) return null;
    const id = toId(sid);
    const b = toBook(st, id);
    return { account: toAccount(rows.get(sid), st), positions: b.positions, orders: b.orders };
  };

  /* ---------- channels ---------- */
  function pushAccount(sid) {
    for (const s of subs.account) if (serverId(s.params.accountId) === sid) {
      const p = payloadOf(sid);
      if (p) safe(s.cb, p);
    }
  }
  function pushAccounts() {
    if (!subs.accounts.size) return;
    const all = accountsNow();
    for (const s of subs.accounts) safe(s.cb, all);
  }
  /* the stream follows the newest account subscription; the others are polled. Its market events come from that account's
     engine, so an engine account on screen keeps the stream, and an engine account that is not on screen never gets it. */
  function follow() {
    const newest = [...subs.account].sort((a, b) => b.n - a.n).map((s) => serverId(s.params.accountId));
    stream.setAccount(engineSid(selected) || newest.find((sid) => !engineSid(sid)) || null);
  }
  function timers() {
    const want = subs.accounts.size || subs.account.size;
    if (want && !listTimer) listTimer = setInterval(() => loadList().then(pushAccounts, quiet), LIST_MS);
    if (!want && listTimer) { clearInterval(listTimer); listTimer = null; }
    if (subs.account.size && !pollTimer) {
      pollTimer = setInterval(() => {
        const f = stream.account();
        const ids = new Set([...subs.account].map((s) => serverId(s.params.accountId)));
        for (const sid of ids) if (sid !== f && sid) stateOf(sid, POLL_MS - 200).catch(quiet);
      }, POLL_MS);
    }
    if (!subs.account.size && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  /* states of accounts nobody watches are dropped, so a stale one never outranks the list's numbers */
  function prune() {
    const watched = new Set([...subs.account].map((s) => serverId(s.params.accountId)));
    for (const sid of [...full.keys()]) if (!watched.has(sid)) full.delete(sid);
  }

  stream.on('acct', (st) => takeState(st, true));
  /* newer marks for the streamed account: the account and the list are drawn again on the next animation frame (a hidden tab,
     where frames do not run, every half second) */
  stream.on('marks', (d) => {
    const sid = stream.account();
    if (!sid || !d || typeof d !== 'object') return;
    if (sid !== marksSid) { marksSid = sid; marks = {}; }
    let any = false;
    for (const [id, v] of Object.entries(d)) if (+v > 0 && marks[id] !== +v) { marks[id] = +v; any = true; }
    if (!any || !full.has(sid)) return;
    moved = null;
    if (frame) return;
    const draw = () => {
      frame = 0;
      pushAccount(sid);
      pushAccounts();
    };
    frame = typeof requestAnimationFrame === 'function' && !(typeof document !== 'undefined' && document.hidden) ? requestAnimationFrame(draw) : setTimeout(draw, 500);
  });
  stream.on('signedout', () => clear());

  function clear() {
    rows.clear();
    order = [];
    full.clear();
    cursors.clear();
    marks = {};
    marksSid = null;
    moved = null;
    select(null);
    listAt = Date.now();
    pushAccounts();
    for (const s of subs.account) safe(s.cb, { account: null, positions: [], orders: [] });
  }

  function subscribe(channel, params, cb) {
    const set = subs[channel];
    const s = { params: params || {}, cb, n: ++seq };
    set.add(s);
    if (channel === 'account') follow();
    timers();
    const alive = () => set.has(s);
    Promise.resolve().then(async () => {
      if (!alive()) return;
      if (channel === 'accounts') {
        await loadList(!listAt);
        if (alive()) safe(cb, accountsNow());
      }
      if (channel === 'account') {
        const sid = serverId(s.params.accountId);
        if (!sid || !(await signedIn())) return safe(cb, { account: null, positions: [], orders: [] });
        await stateOf(sid);
        const p = payloadOf(sid);
        if (alive() && p) safe(cb, p);
      }
      if (channel === 'events') {
        /* start the cursors of watched accounts now, so the first fill after subscribing is not missed */
        for (const x of subs.account) primeCursor(serverId(x.params.accountId)).catch(quiet);
      }
    }).catch((e) => console.warn('[live]', channel, e.message));
    return () => {
      set.delete(s);
      if (channel === 'account') {
        follow();
        prune();
      }
      timers();
    };
  }

  /* ---------- events ---------- */
  function emit(ev) {
    for (const s of subs.events) if (!s.params.accountId || serverId(s.params.accountId) === serverId(ev.accountId)) safe(s.cb, ev);
  }
  async function newest(sid, kind) {
    const r = await get('/api/trade/history' + query({ acct: sid, kind, limit: 1 }));
    return r.rows.length ? String(r.rows[0].id) : '0';
  }
  async function primeCursor(sid) {
    if (!sid || cursors.has(sid)) return cursors.get(sid);
    const c = { fill: null, fund: null, chain: Promise.resolve() };
    cursors.set(sid, c);
    [c.fill, c.fund] = await Promise.all([newest(sid, 'fills'), newest(sid, 'funding')]);
    return c;
  }
  function skipFills(sid) {
    const c = cursors.get(sid);
    if (c) c.chain = c.chain.then(async () => { c.fill = await newest(sid, 'fills'); }).catch(quiet);
  }
  async function after(sid, kind, cur) {
    const r = await get('/api/trade/history' + query({ acct: sid, kind, after: cur, limit: 100 }));
    return r.rows;
  }
  /* serialised per account, so two states arriving together never report the same fill twice */
  function diff(sid, prev, st) {
    const c0 = cursors.get(sid);
    if (!c0) {
      primeCursor(sid).catch(quiet);
      return;
    }
    c0.chain = c0.chain.then(() => diffNow(sid, c0, prev, st)).catch(quiet);
  }
  async function diffNow(sid, c, prev, st) {
    const id = toId(sid);
    const time = Date.now();
    if (c.fill == null) return;
    const A = st.acct;
    if (prev && prev.acct.status !== A.status) {
      const reason = A.reason || '';
      emit({ type: 'status', accountId: id, message: reason || 'Account status: ' + A.status, data: { from: prev.acct.status, to: A.status }, time });
      if (A.status === 'breached') emit({ type: 'rule', level: 'breach', accountId: id, message: reason || 'This account broke a rule. It can no longer trade.', data: { rule: /daily/i.test(reason) ? 'Daily Loss' : 'Max Loss' }, time });
      if (A.status === 'passed') emit({ type: 'rule', level: 'pass', accountId: id, message: 'Profit Target reached. This phase is passed.', time });
      if (A.status === 'liquidated') emit({ type: 'liquidation', accountId: id, message: 'Positions liquidated: equity fell below maintenance margin.', time });
    }
    const was = new Map((prev ? prev.orders : []).map((o) => [String(o.id), o]));
    const now = new Map(st.orders.map((o) => [String(o.id), o]));
    for (const [oid, o] of now) if (prev && !was.has(oid)) emit({ type: 'order', accountId: id, market: o.market, data: toOrder(o, id), time });
    const gone = [...was.keys()].filter((oid) => !now.has(oid));
    const moved = !prev || +prev.sum.balance !== +st.sum.balance || JSON.stringify(prev.sum.positions.map((p) => [p.market, p.sz])) !== JSON.stringify(st.sum.positions.map((p) => [p.market, p.sz]))
      || st.orders.some((o) => was.has(String(o.id)) && +was.get(String(o.id)).filled !== +o.filled);
    if (moved) {
      const F = await after(sid, 'fills', c.fill);
      for (const f of F) emit({ type: 'fill', accountId: id, market: f.market, data: toFill(f, id), time: Date.parse(f.at) || time });
      if (F.length) c.fill = String(F[F.length - 1].id);
      if (!F.length && prev && +prev.sum.balance !== +st.sum.balance) {
        const U = await after(sid, 'funding', c.fund);
        for (const u of U) emit({ type: 'funding', accountId: id, market: u.market, data: toFunding(u, id), time });
        if (U.length) c.fund = String(U[U.length - 1].id);
      }
    }
    if (gone.length) {
      const H = await get('/api/trade/history' + query({ acct: sid, kind: 'orders', limit: Math.min(PAGE, gone.length + 20) }));
      for (const o of H.rows) if (gone.includes(String(o.id))) emit({ type: 'order', accountId: id, market: o.market, data: toOrder(o, id), time });
    }
  }

  /* ---------- history ---------- */
  /* up to `limit` rows, newest first, in pages of 500 (the server's most). since (ms): stop once a page reaches back past it */
  async function history(id, kind, limit = 200, since = null) {
    const sid = serverId(id);
    if (!sid || !(await signedIn())) return [];
    const out = [];
    let before = null;
    while (out.length < limit) {
      const want = Math.min(PAGE, limit - out.length);
      const r = await get('/api/trade/history' + query({ acct: sid, kind: HIST_PATH[kind], limit: want, before }));
      out.push(...r.rows);
      if (r.rows.length < want) break;
      const last = r.rows[r.rows.length - 1];
      if (since != null && ms(kind === 'funding' ? last.hour : kind === 'fills' ? last.at : last.upd || last.at) < since) break;
      before = String(last.id);
    }
    const aid = toId(sid);
    if (kind === 'fills') return out.map((f) => toFill(f, aid));
    if (kind === 'funding') return out.map((f) => toFunding(f, aid));
    return out.map((o) => toOrder(o, aid));
  }

  /* ---------- actions ---------- */
  /* after an answer: the account read again (tables, margin) and the list (balances) */
  function after_(sid) {
    /* the cached state is out of date from now on: the next getter waits for the new one */
    const c = full.get(sid);
    if (c) c.at = 0;
    loadState(sid).catch(quiet);
    loadList(true).then(pushAccounts, quiet);
  }
  /* told of every action the server took from this tab (Copy Trading looks up what the followers did with it) */
  const sent = new Set();
  async function act(sid, path, body) {
    if (!sid) return refuse(ERR.UNKNOWN_ACCOUNT, 'That trading account was not found.');
    const r = await call(path, { acct: sid, ...body });
    if (r && r.ok === false) return r;
    after_(sid);
    for (const cb of sent) safe(cb, { accountId: toId(sid), path, at: Date.now() });
    return r;
  }
  /* an order that filled only in part: one 'partial' event, which the shell shows as one Partly Filled message instead of Order
     Filled (shell/notify-ui.js). Either it will fill no more (a market order or close whose rest was cancelled: not enough
     liquidity near the price; status cancelled), or it is a limit that filled part at once and waits for the rest
     (status partially-filled). A repeated answer (dup) was already told. */
  function partly(o, dup) {
    if (!dup && o && o.filled > 0 && (o.status === 'cancelled' || o.status === 'partially-filled')) emit({ type: 'partial', accountId: o.accountId, market: o.market, data: o, time: Date.now() });
  }
  const outFills = (r) => (r.fills || []).map((f) => ({ price: f.px, size: f.sz, fee: f.fee, slipBps: f.slipBps }));
  const levOf = (st, market) => (st && st.acct.lev && st.acct.lev[market]) || null;

  async function placeOrder(req = {}) {
    const sid = serverId(req.accountId);
    const caps = capsOf(sid);
    if (req.type === 'chase' ? !caps.chase : req.type && !caps.orderTypes.includes(req.type)) return req.type === 'chase' ? refuse(ERR.NOT_SUPPORTED, 'Chase orders are not available on this account.') : unsupported('Stop orders');
    if (req.tif && !caps.tif.includes(req.tif)) return unsupported(req.tif === 'ioc' ? 'IOC' : 'Post Only');
    if (req.marginMode && !caps.marginModes.includes(req.marginMode)) return unsupported('Isolated margin');
    /* a leverage sent with an opening order and different from the account's: set first (the server refuses it if not allowed).
       Never for a reduce-only order: a paused or payout-locked account may close but not change leverage. */
    if (req.leverage && sid && req.reduceOnly !== true && caps.leverageChange) {
      const c = full.get(sid);
      if (c && levOf(c.st, req.market) !== +req.leverage) {
        const lv = await setLeverage({ accountId: req.accountId, market: req.market, leverage: req.leverage });
        if (lv.ok === false) return lv;
      }
    }
    const body = { cid: cidOf(req, 'order'), market: req.market, side: req.side, type: req.type || 'market', sz: req.size, reduceOnly: req.reduceOnly === true };
    if (body.type === 'limit' || body.type === 'stop-limit') body.px = req.price;
    if (body.type === 'stop-market' || body.type === 'stop-limit') body.trigger = req.triggerPrice;
    /* chase: its max distance (%) and time limit (s); the engine picks the price. A market order's own max slippage (%, our engine) */
    if (body.type === 'chase' && req.chase) body.chase = { maxPct: req.chase.maxPct, ttlSec: req.chase.ttlSec };
    if (body.type === 'market' && req.slip != null) body.slip = req.slip;
    if (req.tif && req.tif !== 'gtc') body.tif = req.tif;
    /* take profit levels instead of one take profit (our engine only), with TP1's break-even / trailing options */
    if (req.tps && req.tps.length) {
      if (!caps.tpLevels) return refuse(ERR.NOT_SUPPORTED, LEVELS_NO);
      body.tps = req.tps.map((x) => ({ px: x.price != null ? x.price : x.px, pct: x.pct }));
      if (req.beAfterTp1) body.beAfterTp1 = true;
      if (req.trailAfterTp1) body.trailAfterTp1 = req.trailAfterTp1;
    } else if (req.tp != null) body.tp = req.tp;
    /* a trailing stop instead of a stop loss price (our engine only; engine accounts do not offer it) */
    if (req.trail) {
      if (!caps.trailingStop) return refuse(ERR.NOT_SUPPORTED, TRAIL_NO);
      body.trail = req.trail;
    } else if (req.sl != null) body.sl = req.sl;
    const r = await act(sid, '/api/trade/order', body);
    if (r.ok === false) return r;
    /* pending: the engine has not confirmed it (it may still run, or never): read the account again as the answer may come in */
    if (r.pending) for (const ms of [1500, 4000, 10000]) setTimeout(() => after_(sid), ms);
    const order = toOrder(r.order, toId(sid));
    partly(order, r.dup);
    return { ok: true, order, fills: outFills(r), duplicate: !!r.dup, pending: !!r.pending };
  }

  async function setPositionTpSl({ accountId, market, tp, sl, trail } = {}) {
    const body = { market };
    if (tp !== undefined) body.tp = tp;
    if (trail) {
      if (!capsOf(serverId(accountId)).trailingStop) return refuse(ERR.NOT_SUPPORTED, TRAIL_NO);
      body.trail = trail;
    } else if (sl !== undefined) body.sl = sl;
    const r = await act(serverId(accountId), '/api/trade/tpsl', body);
    if (r.ok === false) return r;
    /* saved, but an old take profit / stop loss order could not be cancelled and can still fill (the server also rings the bell) */
    if (r.warning) notify('info', { title: 'Old Take Profit / Stop Loss Still Open', body: r.warning, tone: 'wa', market, sound: 'warning', key: 'tpsl-left:' + market });
    return { ok: true, warning: r.warning || null, left: Array.isArray(r.left) ? r.left : [] };
  }

  async function cancelOrder({ accountId, orderId } = {}) {
    const m = TPSL_ID.exec(String(orderId || ''));
    if (m) return setPositionTpSl({ accountId, market: m[2], [m[1]]: null });
    const r = await act(serverId(accountId), '/api/trade/cancel', { id: String(orderId || '') });
    return r.ok === false ? r : { ok: true, order: toOrder(r.order, toId(serverId(accountId))) };
  }

  async function cancelAll({ accountId, market } = {}) {
    const r = await act(serverId(accountId), '/api/trade/cancel-all', market ? { market } : {});
    return r.ok === false ? r : { ok: true, cancelled: r.cancelled || 0 };
  }

  async function modifyOrder({ accountId, orderId, size, price, triggerPrice } = {}) {
    const m = TPSL_ID.exec(String(orderId || ''));
    if (m) {
      if (size != null || price != null) return refuse(ERR.BAD_TPSL, 'Only the trigger price of a ' + (m[1] === 'tp' ? 'take profit' : 'stop loss') + ' can be changed.');
      if (triggerPrice == null) return refuse(ERR.BAD_TRIGGER, 'Enter a new trigger price.');
      /* a trailing stop is never turned into a fixed one by a drag (the server refuses moving it by its own id) */
      const c = full.get(serverId(accountId));
      if (m[1] === 'sl' && c && toBook(c.st, null).positions.some((p) => p.market === m[2] && p.slTrail)) return refuse(ERR.BAD_TPSL, TRAIL_FIXED);
      const r = await setPositionTpSl({ accountId, market: m[2], [m[1]]: triggerPrice });
      return r.ok === false ? r : { ok: true, order: null, fills: [] };
    }
    const body = { orderId: String(orderId || '') };
    if (price != null) body.price = price;
    if (size != null) body.size = size;
    if (triggerPrice != null) body.trigger = triggerPrice;
    const sid = serverId(accountId);
    const r = await act(sid, '/api/trade/modify', body);
    return r.ok === false ? r : { ok: true, order: toOrder(r.order, toId(sid)), fills: [] };
  }

  /* loadState throws on a refusal (with its code) and on a lost connection (no code): both come back as a refusal */
  const lostState = (e) => (e && e.code ? refuse(e.code, e.message) : refuse(ERR.NOT_SUPPORTED, 'No connection. Check your positions before trying again.'));
  async function closePosition({ accountId, market, size, type = 'market', price } = {}) {
    const sid = serverId(accountId);
    if (!sid) return refuse(ERR.UNKNOWN_ACCOUNT, 'That trading account was not found.');
    if (type !== 'market' && type !== 'limit') return unsupported('Stop orders');
    let st;
    try { st = await loadState(sid); } catch (e) { return lostState(e); }
    const p = st.sum.positions.find((x) => x.market === market);
    if (!p) return refuse(ERR.REDUCE_ONLY, 'There is no open position in that market.');
    const whole = size == null || +size >= Math.abs(+p.sz) - 1e-12;
    if (whole && type === 'market') {
      const r = await act(sid, '/api/trade/close', { market, cid: newCid('close') });
      if (r.ok !== false && r.pending) for (const ms of [1500, 4000, 10000]) setTimeout(() => after_(sid), ms);
      if (r.ok === false) return r;
      /* a dust position (a size under half a step) is cleared by the server with no order: { order: null, cleared } */
      const order = r.order ? toOrder(r.order, toId(sid)) : null;
      partly(order, r.dup);
      return { ok: true, order, fills: outFills(r), pending: !!r.pending, cleared: r.cleared || null };
    }
    /* a partial close or a limit close: a reduce-only order (the server caps it at the position) */
    return placeOrder({ accountId, market, side: +p.sz > 0 ? 'sell' : 'buy', type, size: whole ? Math.abs(+p.sz) : +size, price, reduceOnly: true, clientId: newCid('close') });
  }

  async function closeAll({ accountId } = {}) {
    const sid = serverId(accountId);
    if (!sid) return refuse(ERR.UNKNOWN_ACCOUNT, 'That trading account was not found.');
    let st;
    try { st = await loadState(sid); } catch (e) { return lostState(e); }
    const results = [];
    /* a lost connection on one market is reported for that market; the others are still tried */
    for (const p of st.sum.positions) {
      let r;
      try { r = await closePosition({ accountId, market: p.market }); } catch (e) { r = refuse((e && e.code) || ERR.NOT_SUPPORTED, 'No connection while closing ' + p.market + '. Check your positions before trying again.'); }
      results.push({ market: p.market, ...r });
    }
    return { ok: results.every((r) => r.ok !== false), results };
  }

  const limitsCache = new Map();
  async function limitsOf(sid, market) {
    const k = sid + '|' + market;
    const c = limitsCache.get(k);
    if (c && Date.now() - c.at < 30000) return c.v;
    const v = await get('/api/trade/limits' + query({ m: market, acct: sid }));
    limitsCache.set(k, { v, at: Date.now() });
    return v;
  }
  async function getLeverage({ accountId, market } = {}) {
    const sid = serverId(accountId);
    if (!sid || !(await signedIn())) return null;
    /* only the ticket asks, for the selected account, and it waits for the answer before it draws its order types */
    select(sid);
    const [st, lim] = await Promise.all([stateOf(sid), limitsOf(sid, market)]);
    const max = lim.maxLev;
    const lev = levOf(st, market) || Math.min(st.defaultLev || 10, max);
    /* maxSlip, depthMs: the engine's market-order bound and depth window, for the ticket's Max At Market (our engine only; an
       engine (PTE) account's limits leave them out, so the ticket shows no such line) */
    const maxSlip = +lim.maxSlipPct > 0 ? +lim.maxSlipPct : null;
    return { leverage: lev, marginMode: 'cross', max, maxSlip, depthMs: maxSlip && +lim.depthWindowMs >= 0 ? +lim.depthWindowMs : null,
      oiCap: +lim.oiCap > 0 ? +lim.oiCap : null, oiCapUsd: +lim.oiCapUsd > 0 ? +lim.oiCapUsd : null, maxNotional: +lim.maxNotional > 0 ? +lim.maxNotional : null };
  }
  async function setLeverage({ accountId, market, leverage, marginMode } = {}) {
    const sid = serverId(accountId);
    const caps = capsOf(sid);
    if (marginMode && !caps.marginModes.includes(marginMode)) return unsupported('Isolated margin');
    if (!caps.leverageChange) return refuse(ERR.NOT_SUPPORTED, 'Leverage cannot be changed on this account.');
    const r = await act(sid, '/api/trade/leverage', { market, lev: leverage, ...(marginMode && marginMode !== 'cross' ? { marginMode } : {}) });
    if (r.ok === false) return r;
    limitsCache.delete(sid + '|' + market);
    return { ok: true, leverage: r.lev };
  }
  async function resetPractice({ accountId } = {}) {
    const sid = serverId(accountId);
    const r = await act(sid, '/api/trade/reset', { confirm: 'RESET' });
    if (r.ok === false) return r;
    cursors.delete(sid);
    takeState(r);
    emit({ type: 'notice', accountId: toId(sid), message: 'Practice account reset.', time: Date.now() });
    return { ok: true };
  }

  /* [[ms, equity, balance], …] oldest first, this account's current epoch (engine.equityHistory) */
  async function getEquityHistory({ accountId, range = 'All', from, to } = {}) {
    const sid = serverId(accountId);
    if (!sid || !(await signedIn())) return [];
    const f = from != null ? from : RANGE_MS[range] ? Date.now() - RANGE_MS[range] : null;
    const r = await get('/api/trade/equity' + query({ acct: sid, from: f != null ? Math.floor(f) : null, to: to != null ? Math.floor(to) : null }));
    return (r.points || []).map((p) => [+p[0], p[1] == null ? null : +p[1], p[2] == null ? null : +p[2]]);
  }
  /* whether the server has the equity route (an older one answers 501); signed out it cannot tell, so it says yes */
  async function hasEquityRoute() {
    if (!(await signedIn())) return true;
    try {
      await api('/api/trade/equity' + query({ from: Date.now(), to: Date.now() }));
      return true;
    } catch (e) {
      return !(e && e.status === 501);
    }
  }

  return {
    subscribe,
    onSent: (cb) => { sent.add(cb); return () => sent.delete(cb); },
    /* the account list read again now (a change to a Copy Trading group moves its accounts' `copy` field) */
    refresh: () => loadList(true).then(pushAccounts, quiet),
    useAccount(sid) {
      select(sid || null);
      follow();
      return engineSid(selected);
    },
    seed(boot) {
      if (boot && boot.accounts) takeList({ accounts: boot.accounts });
      if (boot && boot.account) {
        full.set(String(boot.account.acct.id), { st: boot.account, at: Date.now() });
        select(String(boot.account.acct.id));
      }
    },
    clear,
    hasEquityRoute,
    getEquityHistory,
    async getAccounts() {
      await loadList(!listAt);
      return accountsNow();
    },
    async getAccount(id) {
      const sid = serverId(id);
      if (!sid || !(await signedIn())) return null;
      try {
        await stateOf(sid);
      } catch (e) {
        if (e.code === ERR.UNKNOWN_ACCOUNT || e.code === ERR.NOT_SIGNED_IN) return null;
        throw e;
      }
      return toAccount(rows.get(sid), shownState(sid));
    },
    async getPositions(id, { fresh = false } = {}) {
      const sid = serverId(id);
      if (!sid || !(await signedIn())) return [];
      return toBook(liveOf(sid, await (fresh ? freshState(sid) : stateOf(sid))), toId(sid)).positions;
    },
    async getOpenOrders(id, { fresh = false } = {}) {
      const sid = serverId(id);
      if (!sid || !(await signedIn())) return [];
      return toBook(liveOf(sid, await (fresh ? freshState(sid) : stateOf(sid))), toId(sid)).orders;
    },
    getOrderHistory: (id, { limit = 200, since = null } = {}) => history(id, 'orders', limit, since),
    getFills: (id, { limit = 200, since = null } = {}) => history(id, 'fills', limit, since),
    getFundingHistory: (id, { limit = 200, since = null } = {}) => history(id, 'funding', limit, since),
    placeOrder, cancelOrder, cancelAll, modifyOrder, closePosition, closeAll, getLeverage, setLeverage, setPositionTpSl, resetPractice
  };
}

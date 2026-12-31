// SkyX Copy Trading: the fan-out (task 2; owner decisions Dec 29 2026, plan /tmp/team/copytrade/plan.md, tables in copy.sql).
// A trader's leading account places, changes, cancels or closes an order (or sets TP/SL, Cancel All, leverage); each switched-on follower
// of its group gets the same action as a normal order on its own account, sized by the scale fixed when it joined.
//
// Capture (server/trade/api.js wraps each write route with wrap(kind, acct, body, call)):
//   - only for an account that leads an active group on the same engine (an in-memory set of leaders, then one indexed read);
//   - an 'intent' row in copy_actions is written before the leader's call (with the leader's position before it on our engine), so
//     the outbox order is the order the requests came in; the leader's answer turns it 'ready' AFTER the answer is sent (setImmediate):
//     the leader is never blocked or slowed by its followers. A refused leader call deletes its intent (nothing to copy). The unique
//     index (leader_acct, kind, leader_cid) makes a retried request (same cid) the same action: it is never copied twice.
//   - engine-made closes (TP/SL, trailing, liquidation, breach, personal flatten) never pass through the routes, so they are never copied.
// Worker: one chain per group in this process (actions in outbox order, never reordered; an 'intent' still waiting for its leader
//   blocks the ones after it until it is ready, or for at most intentMs). Each action: followers that were switched on and had joined
//   before it, in parallel; per follower one result row (copy_results UNIQUE(action, follower)), so a retry or a second instance
//   never acts twice: the follower order's cid is fixed (cidFor), and both engines answer a repeated cid with the first order.
//   Runs on the job pool (db.job), so a busy fan-out never takes the connections requests need.
// Copy ids (Risk reads them; view copy_fills in copy.sql): every order the fan-out places has cid 'cp_' + 30 hex (sha256 of leader
//   account, action, follower, follower epoch), stored in copy_results.follower_cid (the base). Every order of that result starts with it:
//   the order itself (the base), a flip whose new side was refused retried as its closing part (base + '-c': the same order type and
//   price, reduce-only, no TP / SL), the closes made when copying stops (base + '-' + 10 hex of the market, one per market, so a rerun
//   after a crash never reads another market's close as its own; closes already made are kept in the action's payload.closed); TP / SL legs placed with a copied entry add '~sl' / '~tp' / '~tp<n>' (our
//   engine) or ':sl' / ':tp' (the external engine). The base is the cid up to the first '-', '~' or ':' (the hex never has one). Our engine's fills reach the cid through order_id;
//   the external engine's fills carry it in trade_fills.cid (server/pte/ingest.js). A resting copied limit that fills later is the
//   same order, so its fills are tagged the same way. Not tagged: a TP / SL copied onto a whole position (setPositionTpSl makes its own
//   ids on both engines), and fills the engine makes itself (liquidation, breach, personal flatten).
// Sizing (sizeFor): market orders copy what filled on the leader, limit and stop orders the whole order (limits copy the price, stops
//   the trigger, brackets their TP/SL prices). The leader's order is split into the part that closes its position before the order
//   and the part that opens; the follower closes the same fraction of the position it holds from copying (copiedOf: its own fills of
//   orders THIS group copied since the position last opened, capped at the position, same direction; manual size, and size kept from
//   an earlier group, is never closed), and opens
//   leader opening x scale, rounded down to the market's size step. Too small -> skipped (Too Small). A flip the follower cannot open
//   is retried as its closing part only (Close Only Copied): a follower never ends up opposite its leader because of a skip.
// Gates: each copy is a normal order on the follower: its rules, margin, caps, market status and engine gates all apply, and a refusal
//   is a skipped result in the trader's words (reasonOf, wording.md section 8: a stable code plus a sentence; never the engine's own
//   text or the provider's name, which go to the audit row only). The open-interest cap is also checked across the whole group
//   (group.accts, Legal/Risk): a follower whose copy would take the group's combined position over its own cap is skipped (Open
//   Interest Limit). Closes go through on paused and payout-locked followers; a breached, passed, closed or liquidated follower is
//   switched off (memberOff). Skip + notify: one bell per action with a skip or failure, then at most one per group per bellMs (merged).
//   The leader's stream gets one 'copy' event per action ("Copied 3 · Skipped 1").
// Down: the leader breached, passed, closed, paused (staff), liquidated, flattened by its own Risk Settings, or has a payout request
//   (pay_lock, until the payout is sent, denied or cancelled; then copying resumes by itself) -> leaderDown (the group pauses; followers
//   keep positions and their own TP/SL; bell). Whenever the system cancels the leader's own orders (all of these, and a Max Trades or
//   Lock Me Out lock, which pause nothing because the leader's closes must still be copied), the followers' copied pending entries of
//   the group are cancelled too (owner, Dec 29 2026; also when the group was already paused). A follower breached / passed / closed /
//   liquidated -> memberOff (bell, worded per status).
// Stop (copygroups onStop, pendingCloses): removing a follower or stopping the group cancels each follower's copied resting orders
//   (entries; TP/SL that protect a position stay) whatever the positions choice, and with 'close' closes the net copied size of each
//   position at market (capped at the position, same direction; manual size stays), then closeDone. One action row per member
//   (leader_cid 'stop-<member>'), so a restart finishes it (the sweeper re-queues pendingCloses and, for 'keep', pendingCancels;
//   cancelDone / closeDone mark it). Its result row always carries the base cid with 'close' (a close that filled only in part
//   too), so every stop-close fill is a copied fill. Each group is drained by one instance at a time (drainLocked, an advisory lock).
//   Switching a follower off (the trader or staff; owner, Dec 29 2026) runs the same job with stop.off: its copied pending entries of
//   this stay are cancelled, positions and TP / SL stay, nothing is closed and the member row is not marked (its leaving runs its own
//   stop). The job is queued in the switch-off's own transaction (copygroups.js setOn), so the sweeper's orphan pass finishes it after
//   a crash. Copied TP / SL (tpsl, and moving or removing a whole-position TP / SL) reaches only a position holding size this group
//   copied during the follower's current stay (copiedHere), as closes count it.
// Launch switch (copyswitch.js, kv trade.copy; owner, Dec 29 2026): a group whose owner the switch doesn't allow (off, or staff only and
//   the owner isn't staff) keeps its state and keeps copying what reduces or protects: closes, reduce-only orders, the closing part of a
//   flip, cancels, Cancel All, TP / SL set, moved or removed, price and trigger moves of copied orders, leverage, stops. What would add
//   exposure is skipped with code copy_off ("Copying Unavailable"): a new opening order, the opening part of a flip, and a size increase
//   on a copied pending order. The trader can still pause, switch off, remove and stop (copyapi.js).
// External engine (PTE): the same, through server/pte/tradeapi.js inside asCopy (every call at the client's 'trade' priority in the
//   trader's own bucket, PTE_RPS shared with the leader). Leverage is fixed there, so it is never copied.
'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const INS = require('./instruments');
const { HttpError, clean } = require('../util');

const CID_RE = /^[A-Za-z0-9_-]{8,61}$/;
const isCopied = (cid) => typeof cid === 'string' && cid.startsWith('cp_');
// a copy id's base (copy_results.follower_cid): up to the first '-', '~' or ':'
const baseOf = (cid) => String(cid || '').replace(/[~:-].*$/, '');
const sgn = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const r9 = (x) => Math.round(x * 1e9) / 1e9;
const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);
const decOf = (step) => { const s = String(step); if (/e-/i.test(s)) return +s.split(/e-/i)[1]; const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };
// x rounded down to a multiple of step (0 when below one step)
function floorStep(x, step) {
  const st = +step; if (!(x > 0) || !(st > 0)) return 0;
  const n = Math.floor(x / st + 1e-9); return +(n * st).toFixed(Math.min(12, decOf(st)));
}
// statuses that never trade again (the follower is switched off)
const GONE = { breached: 'breached', passed: 'passed', closed: 'closed', liquidated: 'liquidated' };

// ---------- pure helpers (unit-tested) ----------
// The signed size of a position that came from copying: walk its fills newest first (fills: [{ s: signed size, copied }]) back to the
// fill that opened it (from flat, or a flip), adding the copied ones (the opening fill adds what it left open). Capped at the position
// and in its direction, so a manual close shrinks it and a manual add never counts. 0 when flat or when nothing was copied.
function copiedOf(pos, fills) {
  const P = +pos || 0; if (Math.abs(P) < 1e-12) return 0;
  let cur = P; let c = 0;
  for (const f of fills || []) {
    const s = +f.s || 0; if (!s) continue;
    const before = r9(cur - s);
    if (!before || sgn(before) !== sgn(cur)) { if (f.copied) c += cur; break; }
    if (f.copied) c += s; cur = before;
  }
  c = r9(c); if (sgn(c) !== sgn(P)) return 0;
  return Math.abs(c) > Math.abs(P) ? P : c;
}
// One follower's size for one leader order. o: { L0 leader position before (signed), dirn (+1 buy / -1 sell), qty (what is copied:
// filled for market, the order size for limit / stop), reduceOnly, cp (follower's copied position, signed), scale, step, min }
// -> { lc, lo, fc, fo, size, ro, small }: leader closing / opening part, follower closing / opening part, the order size, reduce-only
// (nothing opens), small (the opening part rounded to nothing)
function sizeFor(o) {
  const L0 = +o.L0 || 0; const qty = +o.qty || 0; const dirn = o.dirn > 0 ? 1 : -1;
  const lc = L0 && sgn(L0) !== dirn ? Math.min(qty, Math.abs(L0)) : 0;
  const lo = o.reduceOnly ? 0 : r9(Math.max(0, qty - lc));
  const cp = +o.cp || 0; let fc = 0;
  if (lc > 0 && cp && sgn(cp) === sgn(L0)) fc = lc >= Math.abs(L0) - 1e-12 ? Math.abs(cp) : floorStep(Math.abs(cp) * lc / Math.abs(L0), o.step);
  let fo = lo > 0 ? floorStep(lo * (+o.scale || 0), o.step) : 0; let small = lo > 0 && !(fo > 0);
  if (fo > 0 && o.min > 0 && fo < o.min - 1e-12) { fo = 0; small = true; }
  const d = Math.min(12, decOf(o.step || 1e-8));
  return { lc, lo, fc, fo, size: +(fc + fo).toFixed(d), ro: !(fo > 0), small };
}
// the follower order's cid: fixed per (leader account, action, follower, follower epoch, part), so a retry is the same order
const cidFor = (leaderAcct, actionId, followerAcct, epoch, part) => 'cp_' + crypto.createHash('sha256').update([leaderAcct, actionId, followerAcct, epoch || 1, part || ''].join('|')).digest('hex').slice(0, 30);

// names for the trader's sentences: 'BTC' from 'BTC-PERP' / 'XYZ-AAPL-PERP' -> 'AAPL'
const symOf = (m) => { const p = String(m || '').replace(/-PERP$/, '').split('-'); return p[p.length - 1] || String(m || ''); };
const fmtSz = (v, step) => (+v).toLocaleString('en-US', { minimumFractionDigits: Math.min(2, decOf(step || 0.01)), maximumFractionDigits: Math.max(2, Math.min(10, decOf(step || 0.01))) });
// an amount as it is, up to 10 decimals (0.00006, never rounded up to the step)
const fmtAmt = (v) => (+v).toLocaleString('en-US', { maximumFractionDigits: 10 });
const fmtPx = (v) => '$' + (+v).toLocaleString('en-US', { maximumFractionDigits: 8 });
const LATER = " It won't be placed later.";
const plain = (s) => String(s || '').replace(LATER, '').trim();
const FAILED = "Couldn't place the copy on this account. It won't be retried. Check this account.";
const CLOSE_ONLY = "Only the closing part was copied, so this account didn't open the new side.";
// the parts of an order that open or protect a new position (never sent with a reduce-only order)
const LEGS = ['tp', 'sl', 'tps', 'beAfterTp1', 'trailAfterTp1', 'trail'];
// A refusal (or error) on a follower as a result in the trader's words (wording.md section 8). ctx: { label, sym, sz, step }.
// -> { status: 'skipped' | 'noop' | 'failed', code, reason (sentence), detail (the engine's own sentence, for the audit row only) }
function reasonOf(e, ctx) {
  const c = ctx || {}; const label = c.label || 'this market'; const sz = c.sz > 0 ? (fmtSz(c.sz, c.step) + ' ' + (c.sym || '')).trim() : 'this order';
  const http = e instanceof HttpError || (!!e && Number.isInteger(e.status) && e.status >= 400);
  const m = String((e && e.message) || ''); const st = http ? e.status : 500;
  const out = (status, code, reason) => ({ status, code, reason: status === 'skipped' ? reason + LATER : reason, detail: clean(m, 300) || null });
  if (!http || st === 429 || st >= 500) return out('failed', 'failed', FAILED);
  if (/^Not enough margin/i.test(m)) return out('skipped', 'margin', `Not enough margin for ${sz}.`);
  if (/smallest order|smallest size/i.test(m)) return out('skipped', 'too_small', `${sz} is below ${label}'s minimum size.`);
  if (/open interest/i.test(m)) return out('skipped', 'open_interest', `Over this account's open interest limit for ${label}.`);
  if (/^A position (in .+ )?can be at most|at most the size this account allows/i.test(m)) return out('skipped', 'position_limit', `Over this account's maximum position in ${label}.`);
  if (/^New trades are locked by/i.test(m)) {
    const what = /Loss Limit/i.test(m) ? 'daily loss limit reached' : /Profit Lock/i.test(m) ? 'daily profit lock reached' : /Max Trades/i.test(m) ? 'max trades per day reached' : /Lock Me Out/i.test(m) ? 'Lock Me Out is on' : 'a limit you set';
    return out('skipped', 'risk_settings', `Blocked by your risk settings on this account (${what}).`);
  }
  if (/payout/i.test(m)) return out('skipped', 'payout', "This account has a payout request, so it can't open new positions. Closes still go through.");
  if (/no longer offered|^That market is not available|isn't offered/i.test(m)) return out('skipped', 'market_not_offered', `${label} isn't offered on this account.`);
  if (/close-only/i.test(m) && !/^This account/i.test(m)) return out('skipped', 'close_only', `${label} is close-only. New positions can't be opened.`);
  if (/halted|price feed is not live|no live price|no live order book|is not available right now|isn't trading/i.test(m) && !/^This account|Trading on this account/i.test(m)) return out('skipped', 'market_paused', `${label} isn't trading right now.`);
  if (/^This account is paused|close-only mode/i.test(m)) return out('skipped', 'inactive', "This account can't trade (paused).");
  if (/^This account broke a rule/i.test(m)) return out('skipped', 'inactive', "This account can't trade (breached).");
  if (/^This evaluation has passed/i.test(m)) return out('skipped', 'inactive', "This account can't trade (passed).");
  if (/^This account is closed/i.test(m)) return out('skipped', 'inactive', "This account can't trade (closed).");
  if (/liquidated|^This account cannot trade|cannot trade right now|Trading on this account is (halted|not available)/i.test(m)) return out('skipped', 'inactive', "This account can't trade (paused).");
  if (/cannot be traded on this account/i.test(m)) return out('skipped', 'rule', `This order would break a rule on this account (${label} isn't allowed on this plan).`);
  if (/^Leverage for/i.test(m)) return out('skipped', 'rule', 'This order would break a rule on this account (leverage).');
  if (/open orders/i.test(m)) return out('skipped', 'rule', 'This order would break a rule on this account (too many open orders).');
  if (/^Rule checks on this account are waiting/i.test(m)) return out('skipped', 'rule', 'This order would break a rule on this account (rule checks are waiting for a price).');
  if (/no trading rules|open-interest limit set/i.test(m)) return out('skipped', 'rule', 'This order would break a rule on this account (its rules are not set up).');
  if (/liquidity|Max size at market|no matching price/i.test(m)) return out('skipped', 'liquidity', `Not enough liquidity in ${label} to fill this copy.`);
  if (/reduce-only order can only make|no open position/i.test(m)) return out('noop', 'noop', 'No position to close on this account.');
  if (st === 404 || /already (cancelled|filled)|is already/i.test(m)) return out('noop', 'noop', 'No copied order to change on this account.');
  return out('skipped', 'skipped', "This account couldn't take this order.");
}

function defaults() {
  return {
    db: () => require('../db'),
    eng: () => require('./engine').get(),
    feed: () => require('./feed').get(),
    pte: () => require('../pte/tradeapi'),
    pteMarket: () => require('../pte/market'),
    groups: () => require('./copygroups'),
    ingest: () => require('../pte/ingest'),
    bridge: () => require('./bridge'),
    notify: (userId, title, body) => require('../core').notify(null, userId, title, body, 'accounts'),
    audit: (actor, action, target, meta) => require('../core').audit(actor, action, target, meta),
    // staleMs: an opening copy is not placed this long after the leader's answer (a restart, a stuck queue); closes and cancels always are
    staleMs: 15000, intentMs: 20000, sweepMs: 5000, bellMs: 60000, orphanMs: 10000,
    log: (m) => console.error(m)
  };
}

function create(deps) {
  const o = Object.assign(defaults(), deps || {});
  const D = () => o.db(); const CG = () => o.groups(); const E = () => o.eng(); const PT = () => o.pte();
  // may this group's owner copy new opening orders (the launch switch, copyswitch.js; deps.copyOn replaces it)
  const copyOn = o.copyOn || ((userId) => require('./copyswitch').allowedFor(userId, D()));
  const bus = new EventEmitter(); bus.setMaxListeners(0);
  const warn = (what, e) => o.log(`[copy] ${what}: ${(e && e.message) || e}`);
  const audit = (action, target, meta) => Promise.resolve().then(() => o.audit(null, action, target, meta)).catch((e) => warn('audit', e));
  let started = false; let stopped = false; let timer = null;

  // ---------- engines ----------
  // our engine ('fs') and the external engine ('pte') behind one interface; f: the follower's trade_accounts row
  const FS = {
    async book(f, market) {
      const ins = o.feed().instrument(market); if (!ins) throw new HttpError(404, 'That market is not available.');
      const [p, F] = await Promise.all([D().one('SELECT sz FROM trade_positions WHERE acct_id=$1 AND market=$2', [f.id, market]),
        D().all('SELECT f.side, f.sz, o.cid FROM trade_fills f LEFT JOIN trade_orders o ON o.id = f.order_id WHERE f.acct_id=$1 AND f.market=$2 AND f.epoch=$3 ORDER BY f.id DESC LIMIT 500', [f.id, market, f.epoch || 1])]);
      return { pos: p ? +p.sz : 0, fills: F.map((x) => ({ s: (x.side === 'buy' ? 1 : -1) * +x.sz, copied: isCopied(x.cid), cid: x.cid || null })), step: INS.sizeStepOf(ins.szDec), min: null, label: ins.label || null };
    },
    positions: async (f) => (await D().all('SELECT market, sz FROM trade_positions WHERE acct_id=$1', [f.id])).map((x) => ({ market: x.market, sz: +x.sz })),
    place: (f, b) => E().placeOrder(f.id, b),
    cancel: (f, id) => E().cancel(f.id, id),
    modify: (f, id, m) => E().modifyOrder(f.id, String(id), Object.assign({}, m.price != null ? { px: m.price } : {}, m.size != null ? { sz: m.size } : {}, m.trigger != null ? { trigger: m.trigger } : {})),
    tpsl: (f, market, x) => E().setPositionTpSl(f.id, market, x),
    leverage: (f, market, lev) => E().setLeverage(f.id, market, lev),
    async maxLev(f, market) { await E().controls(); return (await E().limits(f.id, market)).maxLev; },
    async limits(f, market) { await E().controls(); const l = await E().limits(f.id, market); const q = o.feed().quote(market) || {}; return { cap: num(l.oiCap), capUsd: num(l.oiCapUsd), px: num(q.mark) || num(q.mid) }; },
    // copied open orders ({ id, leg 'entry' | 'tp' | 'sl', market }), entries first
    copiedOpen: async (f, market) => (await D().all("SELECT id, type, market, cid FROM trade_orders WHERE acct_id=$1 AND status IN ('open','waiting') AND cid LIKE 'cp\\_%' AND ($2::text IS NULL OR market=$2) ORDER BY parent_id NULLS FIRST, id", [f.id, market || null]))
      .map((x) => ({ id: String(x.id), cid: x.cid, leg: x.type === 'tp' || x.type === 'sl' ? x.type : 'entry', market: x.market })),
    // the whole-position TP / SL legs open on the follower in this market (Set or Moved in a copied TP / SL's result)
    posLegs: async (f, market) => new Set((await D().all("SELECT type FROM trade_orders WHERE acct_id=$1 AND market=$2 AND type IN ('tp','sl') AND parent_id IS NULL AND status='open'", [f.id, market])).map((x) => x.type)),
    // the follower's own leg of a copied entry (its TP or SL), still open or waiting
    async legOf(f, entryId, leg) { const r = await D().one("SELECT id FROM trade_orders WHERE acct_id=$1 AND parent_id=$2 AND type=$3 AND status IN ('open','waiting') ORDER BY id LIMIT 1", [f.id, String(entryId), leg]); return r ? String(r.id) : null; },
    run: (fn) => fn()
  };
  const PX = {
    async book(f, market) {
      const b = await PT().copyBook(f, market);
      return { pos: +b.pos || 0, fills: b.fills.map((x) => ({ s: x.s, copied: isCopied(x.cid), cid: x.cid || null })), step: +b.step, min: num(b.minQty), label: labelOf(b.market) };
    },
    // the market's size step and minimum without any engine call (an order that only opens); pos null: not read
    async meta(market) {
      const m = o.pteMarket(); await m.ready(); const ins = typeof market === 'string' && m.has(market) ? m.instrument(market) : null;
      if (!ins) throw new HttpError(404, 'That market is not available.');
      return { pos: null, fills: [], step: +ins.step, min: num(ins.minQty), label: ins.label || labelOf(ins.id || market) };
    },
    positions: (f) => PT().copyPositions(f),
    place: (f, b) => PT().placeOrder(f, b),
    cancel: (f, id) => PT().cancel(f, id),
    modify: (f, id, m) => PT().modifyOrder(f, Object.assign({ orderId: String(id) }, m.price != null ? { price: m.price } : {}, m.size != null ? { size: m.size } : {}, m.trigger != null ? { trigger: m.trigger } : {})),
    tpsl: (f, market, x) => PT().setPositionTpSl(f, Object.assign({ market }, x)),
    leverage: async () => ({ fixed: true }),
    maxLev: async () => null,
    async limits(f, market) { const l = await PT().limits(f, market); let px = null; try { const q = o.pteMarket().quote(market) || {}; px = num(q.mark) || num(q.mid); } catch (e) { px = null; } return { cap: num(l.oiCap), capUsd: num(l.oiCapUsd), px }; },
    async copiedOpen(f, market) {
      const L = market ? [market] : await PT().copyOpenMarkets(f);
      const out = []; for (const m of L) { const b = await PT().copyBook(f, m); for (const x of b.open) if (isCopied(x.id)) out.push({ id: x.id, cid: x.id, leg: x.leg, market: b.market }); }
      return out.sort((x, y) => (x.leg === 'entry' ? 0 : 1) - (y.leg === 'entry' ? 0 : 1));
    },
    legOf: async (f, entryId, leg) => String(entryId) + ':' + leg,
    posLegs: async (f, market) => new Set((await PT().copyBook(f, market)).open.filter((x) => x.leg === 'tp' || x.leg === 'sl').map((x) => x.leg)),
    run: (fn) => PT().asCopy(fn)
  };
  const adapter = (row) => ((row && row.engine) === 'pte' ? PX : FS);
  function labelOf(m) {
    try { const i = o.feed().instrument(m); if (i && i.label) return i.label; } catch (e) { /* not priced here */ }
    try { const i = o.pteMarket().instrument(m); if (i && i.label) return i.label; } catch (e) { /* no engine list */ }
    return symOf(m) + '-USD';
  }

  // ---------- who leads ----------
  // leader account ids of the groups that are not ended (reloaded every sweep and after every group change); null until loaded
  let leaders = null;
  async function loadLeaders() { const R = await D().all("SELECT leader_acct FROM copy_groups WHERE status <> 'ended'"); leaders = new Set(R.map((r) => +r.leader_acct)); return leaders; }
  const leadsNow = (acctId) => D().one("SELECT id, engine, status, user_id, leader_acct FROM copy_groups WHERE leader_acct=$1 AND status <> 'ended'", [acctId]);

  // ---------- capture (api.js) ----------
  const strIn = (v, n) => (typeof v === 'string' ? clean(v, n || 60) : typeof v === 'number' && Number.isFinite(v) ? v : v === null ? null : undefined);
  const pick = (b, keys) => { const x = {}; for (const k of keys) { if (!Object.prototype.hasOwnProperty.call(b, k)) continue; const v = b[k]; x[k] = typeof v === 'boolean' ? v : v && typeof v === 'object' ? JSON.parse(JSON.stringify(v).slice(0, 2000) || 'null') : strIn(v); } return x; };
  // what is kept of the leader's request (the leader's own call checks it before anything is copied)
  function reqOf(kind, b) {
    if (kind === 'order') return pick(b, ['market', 'side', 'type', 'sz', 'px', 'trigger', 'tif', 'reduceOnly', 'tp', 'sl', 'tps', 'beAfterTp1', 'trailAfterTp1', 'trail', 'chase', 'slip']);
    if (kind === 'modify') return Object.assign(pick(b, ['price', 'size', 'trigger']), { id: strIn(b.orderId != null ? String(b.orderId) : b.id != null ? String(b.id) : null, 80) });
    if (kind === 'cancel') return { id: strIn(b.id != null ? String(b.id) : null, 80) };
    if (kind === 'tpsl') return pick(b, ['market', 'tp', 'sl', 'trail']);
    if (kind === 'leverage') return pick(b, ['market', 'lev']);
    return pick(b, ['market']);
  }
  const orderInfo = (acctId, id) => D().one('SELECT id, cid, market, type, side, parent_id, reduce_only, sz FROM trade_orders WHERE id=$1 AND acct_id=$2', [String(id), acctId]);
  // what the worker needs from before the leader's call: its position (our engine; the external engine's comes back in info.psz) or the order
  async function preOf(kind, a, req) {
    if ((a.engine || 'fs') !== 'fs') return {};
    if ((kind === 'order' || kind === 'close') && typeof req.market === 'string') { const p = await D().one('SELECT sz FROM trade_positions WHERE acct_id=$1 AND market=$2', [a.id, req.market]); return { psz: p ? +p.sz : 0 }; }
    if ((kind === 'modify' || kind === 'cancel') && /^\d{1,18}$/.test(String(req.id || ''))) return { order: await orderInfo(a.id, req.id) };
    return {};
  }
  async function intent(g, a, kind, market, cid, req) {
    const row = await D().one(`INSERT INTO copy_actions(group_id,leader_acct,kind,market,leader_cid,payload,state) VALUES($1,$2,$3,$4,$5,$6,'intent')
      ON CONFLICT (leader_acct, kind, leader_cid) WHERE leader_cid IS NOT NULL DO NOTHING RETURNING id, group_id, state`, [g.id, a.id, kind, market, cid, JSON.stringify(req)]);
    if (row) return Object.assign(row, { fresh: true });
    const old = await D().one('SELECT id, group_id, state FROM copy_actions WHERE leader_acct=$1 AND kind=$2 AND leader_cid=$3', [a.id, kind, cid]);
    return old && old.state === 'intent' ? Object.assign(old, { fresh: false }) : null;
  }
  // wrap(kind, leaderRow, body, call): runs call(info) (the leader's own engine call) and, when the account leads an active group,
  // records and copies it after the answer. Never changes the leader's answer or its errors.
  async function wrap(kind, a, body, call) {
    let g = null;
    try { if (a && a.id && (!leaders || leaders.has(+a.id))) g = await leadsNow(a.id); } catch (e) { warn('lookup', e); }
    if (!g || g.status !== 'active' || g.engine !== (a.engine || 'fs') || (kind === 'leverage' && g.engine === 'pte')) return call({});
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const cid = typeof b.cid === 'string' && CID_RE.test(b.cid) ? b.cid : null; const req = reqOf(kind, b);
    const market = typeof req.market === 'string' ? req.market : null;
    let act = null; let pre = {};
    try { [act, pre] = await Promise.all([intent(g, a, kind, market, cid, req), preOf(kind, a, req)]); } catch (e) { warn('capture T' + a.id, e); act = null; }
    const info = {}; let r;
    try { r = await call(info); } catch (e) {
      // refused: nothing to copy. An answer the external engine could not confirm stays for the sweeper (resolveIntent)
      if (act && act.fresh && !/could not confirm/i.test(String(e && e.message))) D().q("DELETE FROM copy_actions WHERE id=$1 AND state='intent'", [act.id]).catch((x) => warn('drop intent', x));
      throw e;
    }
    if (act) { const at = Date.now(); setImmediate(() => { ready(act, kind, r, pre || {}, info, at).catch((e) => warn('ready ' + act.id, e)); }); }
    return r;
  }
  const answeredAt = new Map();
  async function ready(act, kind, r, pre, info, at) {
    const res = {}; const top = {}; let oid = null; let market = null;
    const ord = r && r.order;
    if (ord && typeof ord === 'object') {
      oid = ord.id != null ? String(ord.id) : null; market = ord.market || null;
      Object.assign(res, { orderId: oid, status: ord.status || null, side: ord.side || null, type: ord.type || null, osz: num(ord.sz), px: num(ord.px), trig: num(ord.trig), filled: num(ord.filled) || 0, avg: num(ord.avg), reduceOnly: !!ord.reduceOnly, market });
      if (kind === 'order' || kind === 'close') { top.filled = res.filled; res.psz = pre.psz != null ? pre.psz : info.psz != null ? info.psz : null; }
    }
    if (kind === 'modify' || kind === 'cancel') { res.leader = pre.order || null; if (!market && pre.order) market = pre.order.market; }
    if (kind === 'leverage' && r && r.lev != null) top.lev = num(r.lev);
    if (kind === 'close' && !ord) res.none = true;
    answeredAt.set(+act.id, at || Date.now());
    const lid = kind === 'order' || kind === 'close' ? oid : null;
    await D().q("UPDATE copy_actions SET state='ready', ready_at=now(), leader_order_id=COALESCE($2, leader_order_id), market=COALESCE(market, $3), payload = payload || $4::jsonb WHERE id=$1 AND state='intent'",
      [act.id, lid, market, JSON.stringify(Object.assign(top, { res }))]);
    kick(act.group_id);
  }

  // ---------- worker ----------
  const runs = new Map();
  function kick(gid) {
    const id = +gid; if (!id || stopped) return Promise.resolve();
    const cur = runs.get(id); if (cur) { cur.again = true; return cur.p; }
    const r = { again: true, p: null }; runs.set(id, r);
    const go = async () => { try { while (r.again && !stopped) { r.again = false; await drainLocked(id); } } catch (e) { warn('group CG' + id, e); } finally { runs.delete(id); } };
    const D0 = D(); r.p = typeof D0.job === 'function' ? D0.job(go) : go();
    return r.p;
  }
  const later = (gid, ms) => { const t = setTimeout(() => kick(gid), Math.max(50, ms)); if (t.unref) t.unref(); };
  // One drainer per group across instances (two run side by side during a deploy): a session advisory lock per group, held on one
  // connection of this fan-out's own (db.session, outside both pools, so holding locks never takes a connection a drain needs).
  // Another instance holding it: this one tries again shortly (the other keeps draining until the queue is empty). The connection
  // lost: its locks are gone, so every drain here stops after the action in hand and takes the lock again. No session() (a test
  // double): no lock.
  let lockConn = null; const held = new Set();
  function lockClient() {
    if (lockConn) return lockConn;
    const d = D(); if (typeof d.session !== 'function') return null;
    const p = d.session('fundedsky-copy-lock').then((c) => {
      const gone = (e) => { if (lockConn === p) { lockConn = null; held.clear(); warn('lock connection', e || 'closed'); } };
      c.on('error', gone); c.on('end', () => gone(null)); if (typeof c.unref === 'function') c.unref(); return c;
    });
    lockConn = p; p.catch(() => { if (lockConn === p) lockConn = null; }); return p;
  }
  const LOCK = "SELECT pg_try_advisory_lock(hashtext('copy.drain'), ($1::bigint % 2147483647)::int) AS ok";
  const UNLOCK = "SELECT pg_advisory_unlock(hashtext('copy.drain'), ($1::bigint % 2147483647)::int)";
  async function drainLocked(gid) {
    const cp = lockClient();
    if (!cp) return drainGroup(gid);
    let c; try { c = await cp; } catch (e) { warn('lock connection', e); later(gid, 2000); return; }
    let ok = false; try { ok = !!(await c.query(LOCK, [gid])).rows[0].ok; } catch (e) { warn('lock CG' + gid, e); }
    if (!ok) { later(gid, 1000); return; }
    held.add(gid);
    try { await drainGroup(gid); } finally {
      const still = held.delete(gid);
      if (still) await c.query(UNLOCK, [gid]).catch((e) => warn('unlock CG' + gid, e));
    }
  }
  async function drainGroup(gid) {
    const locked = held.has(gid);
    for (let n = 0; n < 500 && !stopped; n++) {
      // the lock connection dropped: another instance may hold the group now
      if (locked && !held.has(gid)) { later(gid, 1000); return; }
      const act = await D().one("SELECT * FROM copy_actions WHERE group_id=$1 AND state <> 'done' ORDER BY id LIMIT 1", [gid]); if (!act) return;
      if (act.state === 'intent') {
        const age = Date.now() - new Date(act.created_at).getTime();
        if (age < o.intentMs) { later(gid, o.intentMs - age + 50); return; }
        await resolveIntent(act); continue;
      }
      try { await processAction(act); } catch (e) {
        warn('action ' + act.id, e);
        await D().q('UPDATE copy_actions SET tries=tries+1, last_error=$2 WHERE id=$1', [act.id, clean(String((e && e.message) || e), 300)]);
        // three tries, then the followers without a result get Failed (never stuck behind one action)
        if (act.tries + 1 >= 3) await failRest(act); else { later(gid, 2000); return; }
      }
    }
  }
  // an intent whose leader answer was never saved (a restart between the call and ready, or an answer the engine could not confirm)
  async function resolveIntent(act) {
    const p = act.payload || {};
    const L = await D().one('SELECT engine FROM trade_accounts WHERE id=$1', [act.leader_acct]); const ours = !!L && (L.engine || 'fs') === 'fs';
    const set = (extra) => D().q("UPDATE copy_actions SET state='ready', ready_at=now(), leader_order_id=COALESCE($2, leader_order_id), payload = payload || $3::jsonb WHERE id=$1 AND state='intent'", [act.id, extra.lid || null, JSON.stringify(extra.payload)]);
    answeredAt.set(+act.id, new Date(act.created_at).getTime());
    if ((act.kind === 'order' || act.kind === 'close') && act.leader_cid && ours) {
      // pb: the leader's position when the order was placed, so a resting order that reduces (nothing filled yet) is still sized as a
      // close: the position before the first fill in that market since the order was made (its own or another order's), else the
      // position now (nothing has filled there since)
      const r = await D().one(`SELECT o.*, COALESCE((SELECT f.pos_before FROM trade_fills f WHERE f.acct_id = o.acct_id AND f.market = o.market AND f.epoch = o.epoch AND f.created_at >= o.created_at AND f.pos_before IS NOT NULL ORDER BY f.created_at, f.id LIMIT 1),
        (SELECT p.sz FROM trade_positions p WHERE p.acct_id = o.acct_id AND p.market = o.market), 0) AS pb FROM trade_orders o WHERE o.acct_id=$1 AND o.cid=$2`, [act.leader_acct, act.leader_cid]);
      if (!r) { await D().q("DELETE FROM copy_actions WHERE id=$1 AND state='intent'", [act.id]); return; }
      const res = { orderId: String(r.id), status: r.status, side: r.side, type: r.type, osz: +r.sz, px: num(r.px), filled: +r.filled_sz || 0, avg: num(r.avg_px), reduceOnly: !!r.reduce_only, psz: num(r.pb) != null ? num(r.pb) : 0, market: r.market, recovered: true };
      return set({ lid: String(r.id), payload: { filled: res.filled, res } });
    }
    if (act.kind === 'cancel_all' || (act.kind === 'cancel' && p.id)) {
      const pre = ours && act.kind === 'cancel' && /^\d+$/.test(String(p.id)) ? await orderInfo(act.leader_acct, p.id) : null;
      return set({ payload: { res: { leader: pre, recovered: true } } });
    }
    // not known whether the leader did it: nothing is placed, every follower is told
    return set({ payload: { res: { unknown: true } } });
  }

  // -> (cid) => true when the cid is an order this group copied onto this follower during its CURRENT stay (copy_results.follower_cid
  // is the base): results made since that membership row joined. memberId: that row (a stop); else the follower's live row in the
  // group (else its latest one). A follower removed with 'keep' and added back owns what the earlier stay copied.
  async function groupCopies(groupId, followerAcct, memberId) {
    const mine = new Set((await D().all(`SELECT DISTINCT r.follower_cid FROM copy_results r WHERE r.group_id=$1 AND r.follower_acct=$2 AND r.follower_cid IS NOT NULL
      AND r.created_at >= (SELECT m.joined_at FROM copy_members m WHERE m.group_id=$1 AND m.acct_id=$2 AND ($3::bigint IS NULL OR m.id=$3) ORDER BY (m.left_at IS NULL) DESC, m.id DESC LIMIT 1)`, [groupId, followerAcct, memberId || null])).map((r) => r.follower_cid));
    return (cid) => isCopied(cid) && mine.has(baseOf(cid));
  }

  // ---------- one action ----------
  const late = () => ({ status: 'skipped', code: 'late', reason: "This couldn't be copied in time, so it wasn't placed." + LATER });
  const pausedRes = () => ({ status: 'skipped', code: 'paused', reason: "Copying was paused, so this wasn't copied." + LATER });
  const offRes = () => ({ status: 'skipped', code: 'copy_off', reason: "Copy Trading isn't available right now, so new positions aren't copied. Closes, cancels and TP / SL changes still are." + LATER });
  async function processAction(act) {
    const p = act.payload || {}; const res = p.res || {};
    if (p.stop) return stopAction(act);
    const G = await CG().followersFor(act.leader_acct);
    const live = G && +G.group.id === +act.group_id ? G : null;
    const joinedBy = (f) => !f.joinedAt || new Date(f.joinedAt).getTime() <= new Date(act.created_at).getTime() + 1;
    const followers = live ? live.followers.filter(joinedBy) : [];
    if (!followers.length) return finish(act, [], live);
    const rows = new Map((await D().all('SELECT * FROM trade_accounts WHERE id = ANY($1::bigint[])', [followers.map((f) => f.acct)])).map((r) => [+r.id, r]));
    const have = new Set((await D().all('SELECT follower_acct FROM copy_results WHERE action_id=$1', [act.id])).map((r) => +r.follower_acct));
    const todo = followers.filter((f) => rows.has(f.acct) && !have.has(f.acct)).map((f) => Object.assign({}, f, { row: rows.get(f.acct), name: CG().nameOf(rows.get(f.acct)) }));
    const t0 = answeredAt.get(+act.id) || new Date(act.ready_at || act.created_at).getTime();
    const ctx = { act, p, res, live, t0, market: act.market || res.market || p.market || null };
    const reducing = isReducing(act);
    const out = [];
    const put = async (f, r) => { const x = Object.assign({ acct: f.acct, name: f.name }, r); x.latencyMs = Math.max(0, Date.now() - t0); out.push(x); await record(act, f, x); return x; };
    // a follower that can never trade again leaves copying (switched off, one bell); nothing is placed on it
    for (const f of todo.filter((x) => GONE[x.row.status])) { await put(f, { status: 'skipped', code: 'inactive', reason: `This account can't trade (${GONE[f.row.status]}).` + LATER }); await followerDown(f.row, f.row.status); }
    const left = todo.filter((f) => !GONE[f.row.status]);
    if (res.unknown) { for (const f of left) await put(f, late()); return finish(act, out, live); }
    if (live.group.status !== 'active' && !reducing) { for (const f of left) await put(f, pausedRes()); return finish(act, out, live); }
    if (!reducing && Date.now() - t0 > o.staleMs) { for (const f of left) await put(f, late()); return finish(act, out, live); }
    // the launch switch: nothing that adds exposure is copied for an owner it doesn't allow (orders, modifies)
    if (!reducing && (act.kind === 'order' || act.kind === 'modify')) { try { ctx.copyOff = !(await copyOn(live.group.userId)); } catch (e) { warn('copy switch', e); ctx.copyOff = true; } }
    const H = { order: orders, close: orders, modify: modifies, cancel: cancels, cancel_all: cancelAlls, tpsl: tpsls, leverage: leverages }[act.kind];
    if (H && left.length) await H(ctx, left, put);
    return finish(act, out, live);
  }
  // the follower results of an action that keeps failing on our side
  async function failRest(act) {
    const have = new Set((await D().all('SELECT follower_acct FROM copy_results WHERE action_id=$1', [act.id])).map((r) => +r.follower_acct));
    const G = await CG().followersFor(act.leader_acct).catch(() => null); const F = G && +G.group.id === +act.group_id ? G.followers : [];
    for (const f of F) if (!have.has(f.acct)) await record(act, f, { status: 'failed', code: 'failed', reason: FAILED });
    await D().q("UPDATE copy_actions SET state='done', done_at=now() WHERE id=$1 AND state <> 'done'", [act.id]);
  }
  // closes and cancels (and TP/SL, which only protect) go through on a paused group and a paused or payout-locked follower
  function isReducing(act) {
    const k = act.kind; const p = act.payload || {}; const res = p.res || {};
    if (k === 'cancel' || k === 'cancel_all' || k === 'close' || k === 'tpsl') return true;
    if (k === 'order') { const L0 = +res.psz || 0; const dirn = res.side === 'buy' ? 1 : -1; const q = res.type === 'market' ? +res.filled || 0 : +res.osz || 0; return !!res.reduceOnly || (L0 !== 0 && sgn(L0) !== dirn && q <= Math.abs(L0) + 1e-12); }
    if (k === 'modify') { const L = res.leader || {}; return L.type === 'tp' || L.type === 'sl' || !!L.reduce_only; }
    return false;
  }
  async function record(act, f, x) {
    await D().q(`INSERT INTO copy_results(action_id,group_id,follower_acct,status,code,reason,follower_cid,follower_order_id,size,filled,avg_px,latency_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (action_id, follower_acct) DO NOTHING`, [act.id, act.group_id, f.acct, x.status, x.code || null, x.reason ? clean(x.reason, 300) : null, x.cid || null, x.orderId != null ? String(x.orderId) : null,
      x.size != null ? x.size : null, x.filled != null ? x.filled : null, x.avg != null ? x.avg : null, x.latencyMs != null ? Math.min(2147483647, Math.round(x.latencyMs)) : null]);
    if ((x.status === 'skipped' || x.status === 'failed') && x.code !== 'paused' && x.code !== 'copy_off') audit('trade.copy.skipped', 'T' + f.acct, { group: +act.group_id, action: +act.id, kind: act.kind, market: act.market, leader: +act.leader_acct, status: x.status, code: x.code, reason: x.reason, detail: x.detail || null });
  }
  // a follower order's answer as a result (both engines answer { order: { id, status, filled, avg } }); s: { label, sym, step, px }
  function resultOf(r, want, cid, s) {
    const ord = (r && r.order) || {}; const filled = num(ord.filled) || 0; const avg = num(ord.avg); const { label, sym, step } = s;
    const base = { cid, orderId: ord.id != null ? String(ord.id) : null, size: want, filled, avg };
    if (ord.status === 'filled' || (filled > 0 && filled >= want - 1e-12)) return Object.assign(base, { status: 'done', code: 'filled', reason: `Filled ${fmtSz(filled, step)} ${sym}` + (avg ? ` at ${fmtPx(avg)}.` : '.') });
    if (ord.status === 'open' || ord.status === 'waiting' || (r && r.pending)) {
      if (filled > 0) return Object.assign(base, { status: 'partial', code: 'partial', reason: `Filled ${fmtSz(filled, step)} of ${fmtSz(want, step)} ${sym}. The rest is waiting${s.px ? ' at ' + fmtPx(s.px) : ''}.` });
      return Object.assign(base, { status: 'resting', code: 'resting', reason: `Placed ${fmtSz(want, step)} ${sym}${s.px ? ' at ' + fmtPx(s.px) : ''}, waiting to fill.` });
    }
    if (filled > 0) return Object.assign(base, { status: 'partial', code: 'partial', reason: `Filled ${fmtSz(filled, step)} of ${fmtSz(want, step)} ${sym}. The rest wasn't placed.` + LATER });
    return Object.assign(base, { status: 'skipped', code: 'liquidity', reason: `Not enough liquidity in ${label} to fill this copy.` + LATER, detail: clean(ord.reason, 300) || null });
  }

  // order / close: sized per follower (sizeFor), the group's open-interest cap, then placed in parallel
  async function orders(ctx, F, put) {
    const { act, p, res } = ctx; const market = ctx.market;
    if (res.none || !market) return;
    const type = act.kind === 'close' ? 'market' : res.type || p.type; const dirn = (res.side || p.side) === 'buy' ? 1 : -1; const side = dirn > 0 ? 'buy' : 'sell';
    const qty = type === 'market' ? +res.filled || 0 : +res.osz || +p.sz || 0;
    if (!(qty > 0)) return;
    const reduceOnly = act.kind === 'close' || !!res.reduceOnly;
    const L0 = +res.psz || 0; const sym = symOf(market);
    // nothing of the leader's position closes: the follower's copied position is not needed (on the external engine its book costs
    // three engine reads per follower, so only the market's size step is read, from the instrument list)
    const opensOnly = !(L0 && sgn(L0) !== dirn);
    const plans = await Promise.all(F.map(async (f) => {
      try {
        const A = adapter(f.row); const bk = opensOnly && A.meta ? await A.meta(market) : await A.run(() => A.book(f.row, market));
        // the closing part counts only what THIS group copied (owner, Dec 29 2026): a position kept from an earlier group is the follower's own
        const ours = opensOnly ? null : await groupCopies(act.group_id, f.acct);
        const cp = ours ? copiedOf(bk.pos, bk.fills.map((x) => ({ s: x.s, copied: ours(x.cid) }))) : 0;
        return { f, A, bk, cp, sz: sizeFor({ L0, dirn, qty, reduceOnly, cp, scale: f.scale, step: bk.step, min: bk.min }), why: null };
      } catch (e) { return { f, err: e }; }
    }));
    // a follower that cannot open now still closes its copied part (Copy Trading switched off for the owner first); then the
    // open-interest cap across the whole group
    for (const x of plans) { if (x.err || !(x.sz.fo > 0)) continue; const w = ctx.copyOff ? offRes() : openBlock(x.f.row); if (w) { x.why = w; x.sz = closeOnly(x.sz); } }
    await groupCap(ctx, market, plans.filter((x) => !x.err && x.sz.fo > 0 && !x.why));
    await Promise.all(plans.map(async (x) => {
      const f = x.f; const label = (x.bk && x.bk.label) || labelOf(market);
      if (x.err) return put(f, reasonOf(x.err, { label, sym }));
      const { sz } = x; const step = x.bk.step;
      if (!(sz.size > 0)) {
        if (x.why) return put(f, x.why);
        // the size it would have been (leader opening x scale, not rounded to the step), in the sentence and in size, so the bell,
        // the toast and Order History say the same amount
        if (sz.small) { const want = r9(sz.lo * f.scale); return put(f, { status: 'skipped', code: 'too_small', reason: `${fmtAmt(want)} ${sym} is below ${label}'s minimum size.` + LATER, size: want }); }
        return put(f, { status: 'noop', code: 'noop', reason: 'No position to close on this account.' });
      }
      const cid = cidFor(act.leader_acct, act.id, f.acct, f.row.epoch, '');
      const body = { cid, market, side, type, sz: sz.size, reduceOnly: sz.ro };
      const px = num(res.px) != null ? num(res.px) : num(p.px);
      if (type === 'limit') body.px = px;
      if (type === 'stop-market') body.trigger = num(res.trig) != null ? num(res.trig) : num(p.trigger);
      if (type === 'stop-limit') { body.px = px; body.trigger = num(res.trig) != null ? num(res.trig) : num(p.trigger); }
      if (p.tif && type === 'limit') body.tif = p.tif;
      // a leader's chase order (our engine: a limit with a chase column, so res.type is 'limit') is copied as a chase with the same
      // limits: each follower's own order rests at the best price of the same book and follows it; the leader's moves are made by
      // the engine, not routes, so they are never copied one by one. A follower on another engine gets a plain limit at the
      // leader's price. A market order's own max slippage goes with it (our engine only).
      const fsF = (f.row.engine || 'fs') === 'fs';
      if (act.kind !== 'close' && p.type === 'chase' && fsF) { body.type = 'chase'; delete body.px; delete body.tif; if (p.chase && typeof p.chase === 'object') body.chase = p.chase; }
      if (type === 'market' && act.kind !== 'close' && fsF && p.slip != null && p.slip !== '') body.slip = p.slip;
      if (!sz.ro) {
        // TP / SL legs ride only on an order that opens (LEGS: dropped again when a flip is retried as its closing part)
        for (const k of ['tp', 'sl']) if (p[k] != null && p[k] !== '') body[k] = p[k];
        if ((f.row.engine || 'fs') === 'fs') { for (const k of ['tps', 'beAfterTp1', 'trailAfterTp1', 'trail']) if (p[k] != null && p[k] !== '' && p[k] !== false) body[k] = p[k]; }
        else if (Array.isArray(p.tps) && p.tps.length) body.tps = p.tps;
      }
      const s = { label, sym, step, px: type === 'limit' ? px : null };
      try {
        const r = await x.A.run(() => x.A.place(f.row, body)); const out = resultOf(r, sz.size, cid, s);
        // only the closing part could go (the follower cannot open now, or the group's cap): it says so
        if (x.why && ['done', 'partial', 'resting'].includes(out.status)) return put(f, Object.assign(out, { status: 'partial', code: 'close_part', reason: CLOSE_ONLY + ' ' + x.why.reason, detail: x.why.code }));
        return put(f, out);
      } catch (e) {
        const why = reasonOf(e, { label, sym, sz: sz.size, step });
        // a flip that cannot open: its closing part alone, so the follower never ends up opposite its leader. The same order type at the
        // same price or trigger (a resting limit stays a resting reduce-only limit, never a market close), without its TP / SL legs
        if (sz.fc > 0 && sz.fo > 0 && why.status === 'skipped') {
          const cid2 = cid + '-c';
          const b2 = Object.assign({}, body, { cid: cid2, sz: sz.fc, reduceOnly: true }); for (const k of LEGS) delete b2[k];
          try {
            const r2 = await x.A.run(() => x.A.place(f.row, b2)); const o2 = resultOf(r2, sz.fc, cid2, s);
            if (o2.status === 'skipped') return put(f, o2);
            return put(f, Object.assign(o2, { cid, status: 'partial', code: 'close_part', reason: CLOSE_ONLY + ' ' + why.reason, detail: why.detail }));
          } catch (e2) { return put(f, Object.assign(reasonOf(e2, { label, sym, sz: sz.fc, step }), { cid })); }
        }
        return put(f, Object.assign(why, { cid }));
      }
    }));
  }
  const closeOnly = (sz) => Object.assign({}, sz, { fo: 0, size: sz.fc, ro: true });
  // why a follower cannot open new exposure now (it can still close): paused, payout requested; null when it can
  function openBlock(row) {
    if (row.status === 'active' && row.pay_lock) return { status: 'skipped', code: 'payout', reason: "This account has a payout request, so it can't open new positions. Closes still go through." + LATER };
    if (row.status !== 'active') return { status: 'skipped', code: 'inactive', reason: `This account can't trade (${row.status === 'paused' ? 'paused' : row.status}).` + LATER };
    return null;
  }
  // The open-interest cap across the group (Legal/Risk, legal-risk.md 1.3): the combined position of every prop account in the group
  // (leader and followers, on or off; Practice has no cap) after this follower's copy must stay within this follower's own cap (its
  // open-interest share in coins, or the fixed USD cap of an engine pair with no open interest). Followers in join order.
  async function groupCap(ctx, market, opening) {
    if (!opening.length) return;
    const R = await D().all("SELECT * FROM trade_accounts WHERE id = ANY($1::bigint[]) AND kind <> 'practice'", [ctx.live.group.accts]);
    if (!R.length) return;
    // positions already read with the follower's book (not when only the instrument was read, bk.pos null)
    const known = new Map(opening.filter((x) => x.bk.pos != null).map((x) => [+x.f.acct, x.bk.pos]));
    let total = 0;
    for (const a of R) {
      if (known.has(+a.id)) { total += Math.abs(known.get(+a.id)); continue; }
      try { const A = adapter(a); const P = await A.run(() => A.positions(a)); const x = P.find((q) => q.market === market); total += x ? Math.abs(+x.sz) : 0; } catch (e) { warn('group positions T' + a.id, e); }
    }
    for (const x of opening) {
      if (x.f.row.kind === 'practice') continue;
      let lim = null; try { lim = await x.A.run(() => x.A.limits(x.f.row, market)); } catch (e) { lim = null; }
      if (!lim) continue;
      const after = r9(total - x.sz.fc + x.sz.fo);
      const over = lim.cap > 0 ? after > lim.cap + 1e-12 : lim.capUsd > 0 && lim.px > 0 ? after * lim.px > lim.capUsd + 1e-6 : false;
      if (over) { x.why = { status: 'skipped', code: 'open_interest', reason: `Over the open interest limit for ${x.bk.label || labelOf(market)} across this Copy Trading group.` + LATER }; x.sz = closeOnly(x.sz); } else total = after;
    }
  }

  // the follower orders copied from one leader order: Map(follower acct -> { orderId, cid, size, leaderSz })
  async function copiesOf(leaderAcct, leaderOrderId) {
    if (leaderOrderId == null) return new Map();
    const R = await D().all(`SELECT r.follower_acct, r.follower_order_id, r.follower_cid, r.size, a.payload FROM copy_results r JOIN copy_actions a ON a.id = r.action_id
      WHERE a.leader_acct=$1 AND a.leader_order_id=$2 AND a.kind IN ('order','close') AND r.follower_order_id IS NOT NULL ORDER BY r.id`, [leaderAcct, String(leaderOrderId)]);
    return new Map(R.map((r) => [+r.follower_acct, { orderId: r.follower_order_id, cid: r.follower_cid, size: num(r.size), leaderSz: num(((r.payload || {}).res || {}).osz) }]));
  }
  // the leader order behind a modify or cancel: { leg 'entry' | 'tp' | 'sl', entry (the leader's entry order id), market, position
  // (a TP/SL of the whole position, not of an entry), sz }
  function leaderOrderOf(ctx) {
    const L = ctx.res.leader; const id = String(ctx.p.id || '');
    if (L) { const leg = L.type === 'tp' || L.type === 'sl' ? L.type : 'entry'; return { leg, entry: leg === 'entry' ? String(L.id) : L.parent_id != null ? String(L.parent_id) : null, market: L.market, position: leg !== 'entry' && L.parent_id == null, sz: num(L.sz) }; }
    const m = /^(.+):(sl|tp)$/.exec(id);
    if (m) return { leg: m[2], entry: m[1].startsWith('fspos-') ? null : m[1], market: ctx.market, position: true };
    return { leg: 'entry', entry: id, market: ctx.market, position: false };
  }
  // the follower's position in this market holds size this group copied during the follower's current stay (groupCopies, as the
  // close path counts it): a position made only of size kept from an earlier group or stay is the trader's own, so a copied TP / SL
  // (set, moved or removed on the whole position) never reaches it
  async function copiedHere(ctx, f, A, market) {
    const bk = await A.run(() => A.book(f.row, market)); const ours = await groupCopies(ctx.act.group_id, f.acct);
    return !!copiedOf(bk.pos, bk.fills.map((x) => ({ s: x.s, copied: ours(x.cid) })));
  }
  async function legCopies(ctx, F, put, fn, nothing) {
    const lo = leaderOrderOf(ctx); const market = lo.market || ctx.market; const label = market ? labelOf(market) : 'this market'; const sym = symOf(market);
    const C = await copiesOf(ctx.act.leader_acct, lo.entry);
    await Promise.all(F.map(async (f) => {
      const A = adapter(f.row); const c = C.get(f.acct);
      try {
        if (lo.leg !== 'entry' && !c) {
          if (!lo.position || !market) return put(f, { status: 'noop', code: 'noop', reason: nothing });
          if (!(await copiedHere(ctx, f, A, market))) return put(f, { status: 'noop', code: 'noop', reason: 'No copied position on this account.' });
          return put(f, await fn(f, A, { tpsl: true, leg: lo.leg, market }));
        }
        if (!c) return put(f, { status: 'noop', code: 'noop', reason: nothing });
        const id = lo.leg === 'entry' ? c.orderId : await A.legOf(f.row, c.orderId, lo.leg);
        if (!id) return put(f, { status: 'noop', code: 'noop', reason: nothing });
        return put(f, await fn(f, A, { id, copy: c, leg: lo.leg, market, sz: lo.sz }));
      } catch (e) { return put(f, reasonOf(e, { label, sym })); }
    }));
  }
  async function modifies(ctx, F, put) {
    const { p } = ctx;
    await legCopies(ctx, F, put, async (f, A, x) => {
      const label = x.market ? labelOf(x.market) : 'this market';
      if (x.tpsl) { await A.run(() => A.tpsl(f.row, x.market, { [x.leg]: p.trigger })); return { status: 'done', code: 'done', reason: `Moved the ${x.leg === 'tp' ? 'take profit' : 'stop loss'} to ${fmtPx(p.trigger)}.` }; }
      const m = {};
      if (x.leg !== 'entry') m.trigger = p.trigger; else { if (p.price != null) m.price = p.price; if (p.trigger != null) m.trigger = p.trigger; }
      if (x.leg === 'entry' && p.size != null) {
        // switched off: a bigger copied pending order would add exposure (x.sz: the leader's order size before the change)
        if (ctx.copyOff && !(+p.size <= +x.sz)) return offRes();
        const base = x.copy.leaderSz || x.sz; let step = 1e-8; let mn = null;
        try { const bk = await A.run(() => A.book(f.row, x.market)); step = bk.step; mn = bk.min; } catch (e) { /* the engine checks it again */ }
        const want = base > 0 && x.copy.size > 0 ? floorStep(x.copy.size * +p.size / base, step) : 0;
        if (!(want > 0) || (mn && want < mn)) return { status: 'skipped', code: 'too_small', reason: `The new size is below ${label}'s minimum size on this account.` + LATER };
        m.size = want;
      }
      if (!Object.keys(m).length) return { status: 'noop', code: 'noop', reason: 'Nothing to change on this account.' };
      const r = await A.run(() => A.modify(f.row, x.id, m));
      return { status: 'done', code: 'done', reason: 'Changed the copied order.', orderId: x.id, size: m.size != null ? m.size : null, filled: r && r.order ? num(r.order.filled) : null };
    }, 'No copied order to change on this account.');
  }
  async function cancels(ctx, F, put) {
    const sys = !!ctx.p.sys; let n = 0;
    await legCopies(ctx, F, put, async (f, A, x) => {
      if (x.tpsl) { await A.run(() => A.tpsl(f.row, x.market, { [x.leg]: null })); return { status: 'done', code: 'done', reason: `Removed the ${x.leg === 'tp' ? 'take profit' : 'stop loss'}.` }; }
      if (sys && !(await groupCopies(ctx.act.group_id, f.acct))(x.copy && x.copy.cid)) return { status: 'noop', code: 'noop', reason: 'No copied order to cancel on this account.' };
      await A.run(() => A.cancel(f.row, x.id)); n++;
      return { status: 'done', code: 'done', reason: sys ? "The leader's order was cancelled, so its copy was cancelled too." : 'Cancelled the copied order.', orderId: x.id };
    }, 'No copied order to cancel on this account.');
    if (sys && n && ctx.live) {
      const L = await D().one('SELECT id, kind, fs_account FROM trade_accounts WHERE id=$1', [ctx.act.leader_acct]);
      sendBell(ctx.live.group.userId, 'Copy Trading: Copies Cancelled', `The leader's ${ctx.market ? labelOf(ctx.market) + ' ' : ''}order on ${L ? CG().nameOf(L) : 'the leader'} was cancelled, so its copies were cancelled too.`);
    }
  }
  // The engine cancelled one of a leader's resting orders by itself (at fill time: margin, a position or open-interest cap, the leader's
  // own rules or risk settings, a close-only or delisted market; or a reset, a closed position): the copies on the followers would fill
  // without it. Found from the followers' side: a copied order still open (this group, the follower's current stay) whose leader order
  // is cancelled. Not by the trader: their cancel is copied as it happens, so it is picked up only as a retry, once the group's queue is
  // empty and the leader order was cancelled more than 10 s ago (the copied cancel failed or missed it). One 'cancel' action per leader
  // order and cause (leader_cid 'sys-<order id>' / 'retry-<order id>', so once each and restart-safe: the sweeper looks every few
  // seconds, an 'acct' event of the leader at once). Our engine only.
  // Bounded: it starts from the followers' open copied orders (a MATERIALIZED CTE over the open-orders partial index trade_orders_open),
  // never from every order on an account or every action of a group.
  // Asked for one leader ($1, the leader's 'acct' event), the CTE takes only that leader's live followers' open copied orders.
  const SYS_SCAN = `WITH fo AS MATERIALIZED (SELECT id, acct_id FROM trade_orders WHERE status IN ('open','waiting') AND cid LIKE 'cp\\_%'
      AND ($1::bigint IS NULL OR acct_id IN (SELECT m.acct_id FROM copy_members m JOIN copy_groups g ON g.id = m.group_id
        WHERE g.leader_acct = $1 AND g.status <> 'ended' AND m.role = 'follower' AND m.left_at IS NULL)))
    SELECT DISTINCT x.group_id, x.leader_acct, x.leader_order_id, x.market, o.reason, CASE WHEN o.reason = 'Cancelled by you' THEN 'retry-' ELSE 'sys-' END AS pre
    FROM fo
    JOIN copy_results r ON r.follower_acct = fo.acct_id AND r.follower_order_id = fo.id::text
    JOIN copy_actions x ON x.id = r.action_id AND x.kind = 'order'
    JOIN copy_groups g ON g.id = x.group_id AND g.status <> 'ended' AND g.engine = 'fs' AND g.leader_acct = x.leader_acct
    JOIN copy_members m ON m.group_id = g.id AND m.acct_id = fo.acct_id AND m.left_at IS NULL AND r.created_at >= m.joined_at
    JOIN trade_orders o ON o.acct_id = x.leader_acct AND o.id = CASE WHEN x.leader_order_id ~ '^[0-9]{1,18}$' THEN x.leader_order_id::bigint END
    WHERE o.status = 'cancelled' AND ($1::bigint IS NULL OR x.leader_acct = $1)
      AND (o.reason <> 'Cancelled by you' OR (o.updated_at < now() - interval '10 seconds' AND NOT EXISTS (SELECT 1 FROM copy_actions q WHERE q.group_id = g.id AND q.state <> 'done')))
      AND NOT EXISTS (SELECT 1 FROM copy_actions c WHERE c.leader_acct = x.leader_acct AND c.kind = 'cancel'
        AND c.leader_cid = (CASE WHEN o.reason = 'Cancelled by you' THEN 'retry-' ELSE 'sys-' END) || x.leader_order_id)
    LIMIT 200`;
  async function sysCancels(leaderAcct) {
    const R = await D().all(SYS_SCAN, [leaderAcct || null]);
    for (const x of R) {
      const retry = x.pre === 'retry-';
      const r = await D().q(`INSERT INTO copy_actions(group_id,leader_acct,kind,market,leader_cid,leader_order_id,payload,state,ready_at) VALUES($1,$2,'cancel',$3,$4,$5,$6,'ready',now())
        ON CONFLICT (leader_acct, kind, leader_cid) WHERE leader_cid IS NOT NULL DO NOTHING`, [x.group_id, x.leader_acct, x.market, x.pre + x.leader_order_id, x.leader_order_id,
        JSON.stringify(Object.assign({ id: String(x.leader_order_id), sys: true, why: clean(x.reason, 200) || null, res: {} }, retry ? { retry: true } : {}))]);
      if (r.rowCount) kick(x.group_id);
    }
    return R.length;
  }
  const sysTimers = new Map();
  const onLeaderAcct = (k) => { if (sysTimers.has(k)) return; const t = setTimeout(() => { sysTimers.delete(k); sysCancels(k).catch((e) => warn('system cancel', e)); }, 150); if (t.unref) t.unref(); sysTimers.set(k, t); };
  // Cancel All on the leader cancels the follower's copied orders only (its own orders stay); a TP / SL the copy set on a whole
  // position is not one of them, so a position keeps its stop
  // entriesOnly (the leader stopped trading, accountDown): the copied pending entries go, the TP / SL protecting positions stay
  const DOWN_WHY = { payout: ' because of the leader\'s payout request', personal_lock: ' because the leader\'s risk settings cancelled its orders' };
  async function cancelAlls(ctx, F, put) {
    const market = ctx.market; const only = !!ctx.p.entriesOnly; const why = only ? (DOWN_WHY[ctx.p.down] || ' because the leader stopped trading') : '';
    await Promise.all(F.map(async (f) => {
      const A = adapter(f.row);
      // only what this group copied during the follower's current stay (groupCopies): copies kept from an earlier stay or group are the trader's own
      try { const ours = await groupCopies(ctx.act.group_id, f.acct); const n = await cancelCopied(f.row, A, market, only, ours); return put(f, n ? { status: 'done', code: 'done', reason: `Cancelled ${n} copied pending order${n === 1 ? '' : 's'}${why}.`, size: n } : { status: 'noop', code: 'noop', reason: 'No copied orders to cancel on this account.' }); }
      catch (e) { return put(f, reasonOf(e, { label: market ? labelOf(market) : 'this market' })); }
    }));
  }
  // cancel a follower's copied open orders (entriesOnly: not the TP / SL legs; only(cid): just those) -> how many were cancelled
  async function cancelCopied(row, A, market, entriesOnly, only) {
    const L = await A.run(() => A.copiedOpen(row, market)); let n = 0;
    for (const x of L) {
      if (entriesOnly && x.leg !== 'entry') continue;
      if (only && !only(x.cid)) continue;
      try { await A.run(() => A.cancel(row, x.id)); n++; } catch (e) { if (reasonOf(e, {}).status !== 'noop' && !/waits for its entry/i.test(String(e && e.message))) throw e; }
    }
    return n;
  }
  async function tpsls(ctx, F, put) {
    const { p } = ctx; const market = ctx.market; const label = labelOf(market); const sym = symOf(market);
    await Promise.all(F.map(async (f) => {
      const A = adapter(f.row);
      try {
        if (!(await copiedHere(ctx, f, A, market))) return put(f, { status: 'noop', code: 'noop', reason: 'No copied position on this account.' });
        const x = {}; for (const k of ['tp', 'sl']) if (Object.prototype.hasOwnProperty.call(p, k)) x[k] = p[k] === '' ? null : p[k];
        const trail = p.trail != null && p.trail !== '' && p.trail !== false;
        if (trail && (f.row.engine || 'fs') === 'fs') x.trail = p.trail;
        if (!Object.keys(x).length) return put(f, trail ? { status: 'skipped', code: 'rule', reason: "This order would break a rule on this account (trailing stops aren't available)." + LATER } : { status: 'noop', code: 'noop', reason: 'Nothing to change on this account.' });
        // the result says what happened: Removed (every value cleared), Moved (each value set was already there), else Set
        const want = ['tp', 'sl'].filter((k) => Object.prototype.hasOwnProperty.call(x, k)); const setKeys = want.filter((k) => x[k] != null);
        let had = null; if (setKeys.length) { try { had = await A.run(() => A.posLegs(f.row, market)); } catch (e) { had = null; } }
        await A.run(() => A.tpsl(f.row, market, x));
        const verb = !setKeys.length && want.length ? 'Removed' : had && setKeys.length && setKeys.every((k) => had.has(k)) ? 'Moved' : 'Set';
        return put(f, { status: 'done', code: 'done', reason: `${verb} the TP / SL on the copied position.` });
      } catch (e) { return put(f, reasonOf(e, { label, sym })); }
    }));
  }
  async function leverages(ctx, F, put) {
    const market = ctx.market; const want = num(ctx.p.lev); if (!market || !(want > 0)) return;
    await Promise.all(F.map(async (f) => {
      const A = adapter(f.row);
      try {
        const cap = await A.maxLev(f.row, market); const lev = cap > 0 ? Math.min(want, cap) : want; await A.run(() => A.leverage(f.row, market, lev));
        return put(f, { status: 'done', code: 'done', reason: `Leverage set to ${lev}x${lev < want ? " (this account's maximum)" : ''}.` });
      } catch (e) { return put(f, reasonOf(e, { label: labelOf(market) })); }
    }));
  }

  // ---------- after an action: done, toast, bell ----------
  async function finish(act, out, live) {
    const r = await D().one("UPDATE copy_actions SET state='done', done_at=now() WHERE id=$1 AND state <> 'done' RETURNING id", [act.id]);
    answeredAt.delete(+act.id);
    if (!r || !out.length) return;
    const shown = out.filter((x) => x.status !== 'noop'); if (!shown.length) return;
    const copied = shown.filter((x) => ['done', 'partial', 'resting'].includes(x.status)).length; const skipped = shown.filter((x) => x.status === 'skipped').length; const failed = shown.filter((x) => x.status === 'failed').length;
    const text = `Copied ${copied}` + (skipped ? ` · Skipped ${skipped}` : '') + (failed ? ` · Failed ${failed}` : '');
    const ev = { acct: +act.leader_acct, group: +act.group_id, action: +act.id, kind: act.kind, market: act.market || null, copied, skipped, failed, total: shown.length, text,
      results: shown.map((x) => ({ acct: x.acct, name: x.name, status: x.status, code: x.code || null, reason: x.reason || null })) };
    try { bus.emit('copy', ev); } catch (e) { warn('toast', e); }
    const bad = shown.filter((x) => x.status === 'skipped' || x.status === 'failed' || x.code === 'close_part');
    if (bad.length && live) bell(live.group, ev, bad);
  }
  // one bell per action with a skip or failure, then at most one per group per bellMs: the rest are merged into one
  const bells = new Map();
  function bell(g, ev, bad) {
    const gid = +g.id; const now = Date.now(); const b = bells.get(gid);
    if (!b || now - b.at >= o.bellMs) {
      if (b && b.timer) clearTimeout(b.timer);
      bells.set(gid, { at: now, uid: g.userId, items: [], timer: null });
      const who = bad.map((x) => `${x.name}: ${plain(x.reason)}`).join(' ');
      sendBell(g.userId, bad.length === 1 ? 'Copy Trading: Copy Skipped' : 'Copy Trading: Copies Skipped', `Copied to ${ev.copied} of ${ev.total} account${ev.total === 1 ? '' : 's'}${ev.market ? ' (' + labelOf(ev.market) + ')' : ''}. ${who}${LATER}`);
      return;
    }
    b.items.push(...bad.map((x) => ({ name: x.name, code: x.code })));
    if (!b.timer) { b.timer = setTimeout(() => flushBell(gid), Math.max(50, o.bellMs - (now - b.at))); if (b.timer.unref) b.timer.unref(); }
  }
  function flushBell(gid) {
    const b = bells.get(gid); if (!b) return; b.timer = null; if (!b.items.length) return;
    const by = new Map(); for (const x of b.items) by.set(x.name, (by.get(x.name) || 0) + 1);
    const n = b.items.length; b.items = []; b.at = Date.now();
    sendBell(b.uid, 'Copy Trading: Copies Skipped', `${n} more cop${n === 1 ? 'y was' : 'ies were'} skipped in the last minute: ${[...by].map(([k, v]) => `${k} (${v})`).join(', ')}. Open Copy Trading activity to see why.${LATER}`);
  }
  const sendBell = (uid, title, body) => { if (!uid) return; Promise.resolve().then(() => o.notify(uid, title, clean(body, 900))).catch((e) => warn('bell', e)); };

  // ---------- stop: remove / end (copygroups onStop, pendingCloses) ----------
  const MEMBERS = "SELECT m.id, m.acct_id, m.group_id, m.close_copied, g.leader_acct FROM copy_members m JOIN copy_groups g ON g.id = m.group_id WHERE m.id = ANY($1::bigint[]) AND m.role = 'follower'";
  const queueStop = (m) => D().q(`INSERT INTO copy_actions(group_id,leader_acct,kind,leader_cid,payload,state,ready_at) VALUES($1,$2,'stop',$3,$4,'ready',now())
    ON CONFLICT (leader_acct, kind, leader_cid) WHERE leader_cid IS NOT NULL DO NOTHING`, [m.group_id, m.leader_acct, 'stop-' + m.id, JSON.stringify({ stop: { member: +m.id, acct: +m.acct_id, close: !!m.close_copied } })]);
  async function stopQueue(ev) {
    const ids = ((ev && ev.members) || []).map(Number).filter((x) => x > 0); if (!ids.length) return;
    const M = await D().all(MEMBERS, [ids]);
    for (const m of M) await queueStop(m);
    for (const gid of new Set(M.map((m) => +m.group_id))) kick(gid);
  }
  // The stop job (kind 'stop'): cancel the follower's copied pending orders and, with 'close', close its copied positions at market.
  // Only what THIS group copied counts (owner, Dec 29 2026): positions or orders kept from an earlier group, or copied by a later one,
  // are the trader's own now. Its result says what happened (code stop_closed / stop_cancelled / stop_kept / stop_partial / noop /
  // failed; size: the copied size closed, summed over markets) and payload.result has it in full: { positions, cancelled, closed:
  // [{ market, sz, filled }], notClosed: [{ market, reason }] }.
  async function stopAction(act) {
    const s = act.payload.stop; const row = await D().one('SELECT * FROM trade_accounts WHERE id=$1', [s.acct]);
    const f = { acct: +s.acct, row, name: row ? CG().nameOf(row) : 'T' + s.acct };
    const had = await D().one('SELECT 1 FROM copy_results WHERE action_id=$1 AND follower_acct=$2', [act.id, s.acct]);
    if (row && !had) {
      const A = adapter(row); let cancelled = 0; const closed = []; const notClosed = [];
      const ours = await groupCopies(act.group_id, row.id, s.member);
      try { cancelled = await cancelCopied(row, A, null, true, ours); } catch (e) { warn('stop cancel T' + row.id, e); notClosed.push({ market: null, what: 'cancel', reason: FAILED }); }
      if (s.close) {
        // closes made by an earlier run of this action that stopped before its result was saved (a crash): kept on the action row
        for (const c of Array.isArray(act.payload.closed) ? act.payload.closed : []) if (c && c.market) closed.push(c);
        let P = []; try { P = await A.run(() => A.positions(row)); } catch (e) { notClosed.push({ market: null, what: 'read', reason: FAILED }); }
        P.sort((x, y) => (x.market < y.market ? -1 : x.market > y.market ? 1 : 0));
        const base = cidFor(act.leader_acct, act.id, row.id, row.epoch, '');
        for (const p of P) {
          const label = labelOf(p.market); const sym = symOf(p.market);
          try {
            const bk = await A.run(() => A.book(row, p.market)); const cp = copiedOf(bk.pos, bk.fills.map((x) => ({ s: x.s, copied: ours(x.cid) }))); if (!cp) continue;
            // one close id per market (base '-' hash of the market): a rerun after a crash never gets another market's close back as
            // its answer; the base before the '-' is the result's follower_cid, so copy_fills and the risk scan still match it
            const cid = base + '-' + crypto.createHash('sha256').update(String(p.market)).digest('hex').slice(0, 10);
            const r = await A.run(() => A.place(row, { cid, market: p.market, side: cp > 0 ? 'sell' : 'buy', type: 'market', sz: Math.abs(cp), reduceOnly: true }));
            const x = resultOf(r, Math.abs(cp), cid, { label, sym, step: bk.step });
            const c = { market: p.market, sz: Math.abs(cp), filled: x.filled, cid, reason: x.status === 'done' ? null : plain(x.reason) };
            if (x.status !== 'done') { notClosed.push(c); continue; }
            const i = closed.findIndex((y) => y.market === p.market); if (i >= 0) closed.splice(i, 1, c); else closed.push(c);
            await D().q("UPDATE copy_actions SET payload = jsonb_set(payload, '{closed}', $2::jsonb) WHERE id=$1", [act.id, JSON.stringify(closed)]);
          } catch (e) { notClosed.push({ market: p.market, reason: plain(reasonOf(e, { label, sym }).reason) }); }
        }
      }
      const st = notClosed.length ? (closed.length || cancelled ? 'partial' : 'failed') : cancelled || closed.length ? 'done' : 'noop';
      const code = st === 'failed' ? 'failed' : st === 'partial' ? 'stop_partial' : closed.length ? 'stop_closed' : s.off ? (cancelled ? 'stop_cancelled' : 'noop') : !s.close ? 'stop_kept' : cancelled ? 'stop_cancelled' : 'noop';
      const nPos = (n) => `${n} copied position${n === 1 ? '' : 's'}`;
      const reason = [s.close ? (closed.length ? `Closed ${nPos(closed.length)} at market.` : '') : 'Copied positions kept open.',
        cancelled ? `Cancelled ${cancelled} copied pending order${cancelled === 1 ? '' : 's'}.` : '', notClosed.map((x) => (x.market ? labelOf(x.market) + ': ' : '') + x.reason).join(' ')].filter(Boolean).join(' ') || (s.close ? 'No copied positions or pending orders on this account.' : 'Copied positions kept open. No copied pending orders to cancel.');
      const closedSz = closed.reduce((t, x) => t + (+x.filled || +x.sz || 0), 0);
      const result = { positions: s.close ? 'close' : 'keep', cancelled, closed: closed.map((x) => ({ market: x.market, sz: x.sz, filled: x.filled })), notClosed: notClosed.map((x) => ({ market: x.market, reason: x.reason })) };
      await D().q("UPDATE copy_actions SET payload = jsonb_set(payload, '{result}', $2::jsonb) WHERE id=$1", [act.id, JSON.stringify(result)]);
      // the base cid on every stop result with 'close' (a close that filled only in part too): its fills are copied fills for Risk
      await record(act, f, { status: st, code, reason, size: closed.length ? r9(closedSz) : null, filled: closed.length ? r9(closedSz) : null, cid: s.close ? cidFor(act.leader_acct, act.id, row.id, row.epoch, '') : null });
      audit('trade.copy.stop', 'T' + row.id, { group: +act.group_id, member: +s.member, ...(s.off ? { off: true } : {}), positions: result.positions, cancelled, closed, notClosed });
      // no bell for a system switch-off (the follower can't trade any more, and its bell just said so); the result row keeps it
      if (notClosed.length && !s.system) { const g = await D().one('SELECT user_id FROM copy_groups WHERE id=$1', [act.group_id]); if (g) { const b = stopFailBell(f.name, notClosed); sendBell(g.user_id, b.title, b.body); } }
      const text = [s.close ? (closed.length ? `Closed ${nPos(closed.length)}` : 'Nothing to close') : 'Positions kept open', cancelled ? `Cancelled ${cancelled} pending order${cancelled === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
      try { bus.emit('copy', { acct: +act.leader_acct, group: +act.group_id, action: +act.id, kind: 'stop', market: null, stop: result, copied: 0, skipped: 0, failed: st === 'failed' ? 1 : 0, total: 1, text, results: [{ acct: f.acct, name: f.name, status: st, code, reason }] }); } catch (e) { warn('toast', e); }
    }
    // a switch-off's stop (stop.off) is not the member leaving: its own stop, when it leaves, is still to run
    if (s.close && !s.off) await CG().closeDone(s.member).catch((e) => warn('closeDone ' + s.member, e));
    if (!s.off) await CG().cancelDone(s.member).catch((e) => warn('cancelDone ' + s.member, e));
    await D().q("UPDATE copy_actions SET state='done', done_at=now() WHERE id=$1 AND state <> 'done'", [act.id]);
  }

  // the bell when a stop did not finish (wording.md section 13): a cancel that failed is not a position left open, and the trader is
  // told which thing to check. L: notClosed ({ market } a position not closed; { what: 'read' } positions not read; { what: 'cancel' })
  function stopFailBell(name, L) {
    const cancelOnly = L.every((x) => x.what === 'cancel'); const anyCancel = L.some((x) => x.what === 'cancel');
    const part = (x) => (x.market ? `the copied ${labelOf(x.market)} position wasn't closed` + (x.reason && x.reason !== FAILED ? ` (${x.reason.replace(/[.\s]+$/, '')})` : '')
      : x.what === 'read' ? "its copied positions couldn't be checked, so they weren't closed" : 'its copied pending orders may not all have been cancelled');
    const end = cancelOnly ? "Check it in SkyX and cancel any copied pending order you don't want."
      : anyCancel ? "Check it in SkyX: close any copied position you don't want to keep and cancel any copied pending order you don't want."
        : "Check it in SkyX and close any copied position you don't want to keep.";
    return { title: cancelOnly ? 'Copy Trading: Copied Orders Not Cancelled' : 'Copy Trading: Copied Position Not Closed', body: `${name}: ${L.map(part).join('; ')}. ${end}` };
  }

  // ---------- accounts that stop trading ----------
  const LEAD_WHY = { breached: ['Paused: the leader breached a rule.', 'breached a rule'], passed: ['Paused: the leader passed its evaluation.', 'passed its evaluation'], closed: ['Paused: the leader account closed.', 'was closed'],
    paused: ['Paused: the leader account is paused.', 'was paused'], liquidated: ['Paused: the leader was liquidated.', 'was liquidated'], personal: ['Paused: the leader hit its own risk settings and its positions were closed.', 'hit its own risk settings and its positions were closed'] };
  // a follower that can't trade any more: why it is off, and the bell (its positions: on our engine closed by the account's rules on a
  // breach or a liquidation and with the account on a close, engine.js; a pass needs the account flat, so there is nothing to say). On the
  // external engine ('pte', ext) our code mirrors what the engine reports and nothing makes it flatten, so the bell says nothing about them.
  const OFF_WHY = { breached: ['Switched off: this account breached a rule.', (n, ext) => `${n} breached a rule, so it no longer copies trades.` + (ext ? '' : " Its open positions were closed by the account's rules.")],
    passed: ['Switched off: this evaluation passed.', (n) => `${n} passed its evaluation, so it no longer copies trades.`],
    closed: ['Switched off: this account closed.', (n, ext) => `${n} was closed, so it no longer copies trades.` + (ext ? '' : ' Any open positions were closed with the account.')],
    liquidated: ['Switched off: this account was liquidated.', (n, ext) => `${n} was liquidated, so it no longer copies trades.` + (ext ? '' : " Its open positions were closed by the account's rules.")] };
  const KEPT = 'Your follower accounts keep their positions and every TP / SL on them; their copied pending orders are cancelled.';
  // the followers' copied pending entries of this group, cancelled because the system cancelled the leader's own orders (positions and
  // TP / SL stay). key: once per cause (leader_cid; a payout code, a personal lock); without one, at most once per 30 s per cause
  async function cancelFollowers(gid, leaderAcct, down, key) {
    const payload = JSON.stringify({ entriesOnly: true, down, res: {} });
    if (key) {
      const r = await D().q(`INSERT INTO copy_actions(group_id,leader_acct,kind,leader_cid,payload,state,ready_at) VALUES($1,$2,'cancel_all',$3,$4,'ready',now())
        ON CONFLICT (leader_acct, kind, leader_cid) WHERE leader_cid IS NOT NULL DO NOTHING`, [gid, leaderAcct, 'down-' + key, payload]);
      if (!r.rowCount) return false;
    } else {
      if (await D().one("SELECT 1 FROM copy_actions WHERE group_id=$1 AND kind='cancel_all' AND payload->>'down' = $2 AND created_at > now() - interval '30 seconds'", [gid, down])) return false;
      await D().q("INSERT INTO copy_actions(group_id,leader_acct,kind,payload,state,ready_at) VALUES($1,$2,'cancel_all',$3,'ready',now())", [gid, leaderAcct, payload]);
    }
    kick(gid); return true;
  }
  async function accountDown(acctId, kind, key) {
    const role = await CG().roleOf(acctId); if (!role) return;
    const row = await D().one('SELECT * FROM trade_accounts WHERE id=$1', [acctId]); if (!row) return;
    if (role.role === 'leader' && LEAD_WHY[kind]) {
      const r = await CG().leaderDown(acctId, LEAD_WHY[kind][0]);
      // the leader's own orders are gone (a breach, pass, close, staff pause, liquidation or its own flatten cancels them): the
      // followers' copied pending orders go too, in the group's order, even when the group was already paused; positions and TP / SL stay
      if (r && r.group) await cancelFollowers(r.group, acctId, kind, key || null);
      if (r && r.changed) sendBell(row.user_id, 'Copy Trading Paused', `${CG().nameOf(row)} ${LEAD_WHY[kind][1]}, so copying from it is paused. ${KEPT}`);
    } else if (role.role === 'follower') await followerDown(row, kind);
  }
  async function followerDown(row, kind) {
    const w = OFF_WHY[kind]; if (!w) return;
    const r = await CG().memberOff(row.id, w[0]);
    if (r && r.changed) sendBell(row.user_id, 'Account Stopped Copying', w[1](CG().nameOf(row), row.engine === 'pte'));
  }
  // A payout request on a leader (trade_accounts.pay_lock; its own orders were cancelled, bridge.payLockSync / the engine's worker):
  // the group pauses and the followers' copied pending entries are cancelled, once per payout. When the payout is sent, denied or
  // cancelled, a group paused for it (by the system, with this reason) resumes by itself. Run by the sweeper and on bridge's nudge.
  async function payLocks() {
    const L = await D().all("SELECT g.id, g.leader_acct, t.pay_lock, t.user_id, t.kind, t.fs_account FROM copy_groups g JOIN trade_accounts t ON t.id = g.leader_acct WHERE g.status <> 'ended' AND t.pay_lock IS NOT NULL");
    for (const x of L) {
      const r = await CG().leaderDown(+x.leader_acct, CG().PAY_PAUSE);
      await cancelFollowers(+x.id, +x.leader_acct, 'payout', 'payout-' + x.pay_lock);
      const nm = CG().nameOf({ id: x.leader_acct, kind: x.kind, fs_account: x.fs_account });
      if (r && r.changed) sendBell(x.user_id, 'Copy Trading Paused', `${nm} has a payout request, so copying from it is paused. Copying resumes by itself when the payout is paid, denied or cancelled, as long as ${nm} can still trade. ${KEPT}`);
    }
    const R = await D().all("SELECT g.id, g.user_id, t.id AS acct, t.kind, t.fs_account FROM copy_groups g JOIN trade_accounts t ON t.id = g.leader_acct WHERE g.status = 'paused' AND g.paused_by = 'system' AND g.paused_reason = $1 AND t.pay_lock IS NULL", [CG().PAY_PAUSE]);
    for (const x of R) {
      // a leader that can't lead now (breached, paused...) stays paused; the trader resumes it later
      try { await CG().resume(null, x.id, { by: 'system' }); } catch (e) { if (e && (e.status === 409 || e.status === 404)) continue; throw e; }
      sendBell(x.user_id, 'Copying Resumed', `The payout request on ${CG().nameOf({ id: x.acct, kind: x.kind, fs_account: x.fs_account })} is closed, so copying from it is on again from the next order. Pending orders cancelled for the payout aren't placed again.`);
    }
  }
  const onPayLock = () => { for (const ms of [300, 1500]) { const t = setTimeout(() => payLocks().catch((e) => warn('payout lock', e)), ms); if (t.unref) t.unref(); } };
  const DOWN = ['breached', 'passed', 'closed', 'paused'];
  const onEvent = (e) => { if (e && DOWN.includes(e.kind)) accountDown(+e.acctId, e.kind, e.id ? 'ev-' + e.id : null).catch((x) => warn('down', x)); };
  const onLiq = (id) => { accountDown(+id, 'liquidated').catch((x) => warn('down', x)); };
  const onApplied = (x) => { for (const k of new Set((x && x.kinds) || [])) if (DOWN.includes(k)) accountDown(+x.acctId, k).catch((e) => warn('down', e)); };
  // the leader's own risk settings: the loss limit or profit lock closed its positions (the group pauses, once per hit); Max Trades Per
  // Day or Lock Me Out cancelled its opening orders (nothing pauses: its closes are still copied). Either way the followers' copied
  // pending entries are cancelled, once per lock (keyed by when it fired, so a restart never repeats one)
  const seenHit = new Map(); const lastLook = new Map();
  const onAcct = (id) => {
    const k = +id; if (!leaders || !leaders.has(k)) return; onLeaderAcct(k); const now = Date.now(); if (now - (lastLook.get(k) || 0) < 1000) return; lastLook.set(k, now);
    D().one('SELECT hit, lock_until, out_until FROM trade_personal WHERE acct_id=$1 AND (lock_until > now() OR out_until > now())', [k]).then(async (r) => {
      if (!r) return;
      const h = (r.lock_until && new Date(r.lock_until).getTime() > now && r.hit) || {};
      const fresh = (x) => x && x.at && now - new Date(x.at).getTime() <= 300000;
      const flat = ['loss', 'profit'].map((x) => fresh(h[x]) && h[x].at).filter(Boolean).sort().pop();
      if (flat && seenHit.get(k) !== flat) { seenHit.set(k, flat); await accountDown(k, 'personal', 'plock-' + k + '-' + flat); }
      const locks = [fresh(h.trades) ? 'trades-' + h.trades.at : null, r.out_until && new Date(r.out_until).getTime() > now ? 'out-' + new Date(r.out_until).toISOString() : null].filter(Boolean);
      if (!locks.length) return;
      const role = await CG().roleOf(k); if (!role || role.role !== 'leader') return;
      for (const l of locks) if (seenHit.get(k + ':' + l) !== true) { seenHit.set(k + ':' + l, true); await cancelFollowers(role.group, k, 'personal_lock', 'plock-' + k + '-' + l); }
    }).catch((e) => warn('personal', e));
  };
  // a group change (copygroups 'change'): the leaders again, and one 'copy' stream event { kind: 'group', action, group, by } to every
  // account of the group (and the ones it touched), so an open SkyX reloads Copy Trading (staff stop, switch-off and switch-on too)
  const onChange = (ev) => {
    if (ev && ev.action === 'create' && Array.isArray(ev.accts) && ev.accts.length && leaders) leaders.add(+ev.accts[0]);
    loadLeaders().catch((e) => warn('leaders', e));
    if (!ev || !ev.group) return;
    // a follower switched off: its stop job (copygroups.js setOn) runs now; the sweeper picks it up after a crash
    if (ev.action === 'off') kick(ev.group);
    D().all('SELECT acct_id FROM copy_members WHERE group_id=$1 AND (left_at IS NULL OR left_at > now() - interval \'1 minute\')', [ev.group]).then((M) => {
      for (const a of new Set(M.map((m) => +m.acct_id).concat((ev.accts || []).map(Number)))) bus.emit('copy', { acct: a, kind: 'group', action: ev.action, group: +ev.group, by: ev.by || null });
    }).catch((e) => warn('group event', e));
  };

  // ---------- sweeper ----------
  // leaders again; actions left behind (a restart, another instance gone) after orphanMs; close requests not done (pendingCloses)
  async function sweep() {
    if (stopped) return;
    await loadLeaders();
    const G = await D().all("SELECT DISTINCT group_id FROM copy_actions WHERE state <> 'done' AND created_at < now() - make_interval(secs => $1)", [o.orphanMs / 1000]);
    for (const g of G) if (!runs.has(+g.group_id)) kick(g.group_id);
    // leaders with a payout request (and groups whose payout is over); leader orders the engine cancelled by itself
    await payLocks().catch((e) => warn('payout lock', e));
    await sysCancels(null).catch((e) => warn('system cancel', e));
    // stops not done: 'close' members (pendingCloses) and 'keep' members (pendingCancels: their copied pending orders)
    const P = (await CG().pendingCloses()).concat(await CG().pendingCancels());
    if (P.length) {
      const M = await D().all(MEMBERS, [[...new Set(P.map((x) => x.member))]]);
      for (const m of M) {
        // a stop action already done for this member (a row from before cancel_done_at was tracked): marked done, never queued again
        if (!(await queueStop(m)).rowCount && (await D().one("SELECT 1 FROM copy_actions WHERE leader_acct=$1 AND kind='stop' AND leader_cid=$2 AND state='done'", [m.leader_acct, 'stop-' + m.id]))) {
          if (m.close_copied) await CG().closeDone(m.id); await CG().cancelDone(m.id);
        }
      }
      for (const gid of new Set(M.map((m) => +m.group_id))) kick(gid);
    }
  }
  const onStop = (ev) => (started && !stopped ? stopQueue(ev) : null);
  function start() {
    if (started) return; started = true; stopped = false;
    const e = E(); e.on('event', onEvent); e.on('liquidated', onLiq); e.on('acct', onAcct);
    try { o.ingest().events.on('applied', onApplied); } catch (x) { /* no engine ingester here */ }
    try { o.bridge().events.on('pay_lock', onPayLock); } catch (x) { /* no payout lock events here */ }
    CG().bus.on('change', onChange); HOOKS.add(onStop); hookOnce(CG());
    const tick = () => sweep().catch((x) => warn('sweep', x));
    timer = setInterval(tick, o.sweepMs); if (timer.unref) timer.unref(); setImmediate(tick);
  }
  function stop() {
    stopped = true; started = false; if (timer) clearInterval(timer); timer = null; HOOKS.delete(onStop);
    try { const e = E(); e.removeListener('event', onEvent); e.removeListener('liquidated', onLiq); e.removeListener('acct', onAcct); } catch (x) { /* not started */ }
    try { o.ingest().events.removeListener('applied', onApplied); } catch (x) { /* none */ }
    try { o.bridge().events.removeListener('pay_lock', onPayLock); } catch (x) { /* none */ }
    try { CG().bus.removeListener('change', onChange); } catch (x) { /* none */ }
    for (const b of bells.values()) if (b.timer) clearTimeout(b.timer);
    for (const t of sysTimers.values()) clearTimeout(t); sysTimers.clear();
    const lc = lockConn; lockConn = null; held.clear(); if (lc) lc.then((c) => c.end()).catch(() => {});
  }
  // wait until a group's (or every group's) queue is empty (tests, a clean shutdown)
  async function drain(gid) { for (let i = 0; i < 200; i++) { const L = gid != null ? [runs.get(+gid)].filter(Boolean) : [...runs.values()]; if (!L.length) return; await Promise.all(L.map((r) => r.p)); } }

  return { wrap, kick, drain, sweep, start, stop, bus, loadLeaders, accountDown, payLocks, sysCancels, personalCheck: onAcct, stopQueue, groupChanged: onChange, started: () => started };
}

// copygroups.onStop keeps every hook it is given: one dispatcher, registered once, hands each stop to the running fan-outs
const HOOKS = new Set(); let hooked = false;
function hookOnce(G) { if (hooked) return; hooked = true; G.onStop((ev) => { for (const h of HOOKS) Promise.resolve().then(() => h(ev)).catch((e) => console.error('[copy] stop', e && e.message)); }); }

let FAN = null;
const get = () => FAN || (FAN = create());

module.exports = { create, get, copiedOf, sizeFor, floorStep, reasonOf, cidFor, symOf };

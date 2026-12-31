'use strict';
// Paper Trading Engine (PTE) ingester: applies each PTE account's event journal to our tables, in sequence, once.
// Plan /tmp/team/pte/plan.md sections 1.4 and 4 (lane 10). Money and account status: reviewer sign-off before deploy.
//
// Sources (all feed one per-account queue; the database cursor trade_accounts.ext_seq decides what is new):
//   - the platform WebSocket (server/pte/ws.js createStream): every PTE account that can still produce events is followed from its
//     cursor; on every reconnect ws.js asks getCursors (ext_seq) again, so a replay is ignored as duplicates.
//   - REST GET /v1/accounts/{id}/events?afterSeq=<cursor>: a jump in sequence (120 -> 123, after gapWaitMs), an account the stream
//     refused at subscribe (retried with backoff), and look-ahead / look-back reads before a batch (prep()).
//   - the webhook inbox (pte_inbox, written by server/pte/hook.js): kick() after each new row, and a sweep every few seconds of rows
//     with done_at IS NULL (a repeated delivery never kicks; a crash between save and kick leaves the row for the sweep).
// Applying: one transaction per batch (at most opts.batchMax events): the trade_accounts row is locked (FOR UPDATE, by ext_id and
//   engine 'pte'), events at or below ext_seq are dropped (duplicates), the rest are applied only while contiguous from ext_seq + 1,
//   and ext_seq is written in the same transaction as the rows they produced. A failed batch rolls back whole and is retried with
//   backoff (a 'risk' alert after failAlertTries; nothing is skipped). No network call inside a transaction.
// Mirror (engine 'pte' accounts only; our engine never touches them). Positions and open orders are not mirrored: they stay on the
//   engine (server/pte/tradeapi.js reads them); a trade_positions row would put the account in our engine's price loop.
//   ACCOUNT_CREATED   provisioning -> active, the first trade_days row (start = initialBalance), 'opened' outbox row (key
//                     opened:<fs_account>, shared with provisioning: written once), pte_provision queued/pending -> done.
//   FILLED            trade_fills row (ext_seq unique per account; kind tp / sl from the clientOrderId leg, 'liquidation' when the
//                     next event is LIQUIDATED for that market or the account is breached, 'close' after it closed), balance =
//                     balanceAfter, the day's realized / fees / trades / volume.
//                     After the commit, each market a batch's fills touched gets tradeapi.afterFills (position TP / SL resized to the
//                     whole position; a resting order that fills later never passes through placeOrder).
//   FUNDING_APPLIED   balance + amount, trade_days.funding.
//   DAY_ROLLED        current day closed (end_equity = startOfDayEquity; 'day_closed' outbox row, key as engine.js), next day opened
//                     with start_equity = max(startOfDayBalance, startOfDayEquity); trade_accounts.day_start_equity / day_start_at.
//   PHASE_PASSED      status 'passed' + 'passed' outbox row.
//   PHASE_FAILED      status 'breached' + 'breached' outbox row; rule and numbers from the last non-provisional RULE_BREACHED
//                     (RULE_BREACHED itself is never acted on).
//   ACCOUNT_LOCKED    a pass or breach only when no phase event already did (fail closed).
//   ACCOUNT_CLOSED    status 'closed', ext_status CLOSED + 'closed' outbox row.
//   TRADING_MODE_SET  account-wide CLOSE_ONLY / FLATTEN / HALT -> 'paused' (+ outbox), OPEN -> back to 'active' ('unpaused').
//                     A payout's own close-only (engine reason "Payout <code> ...", server/pte/payouts.js) is no pause: the
//                     account stays active with that reason in closed_reason (payouts.reopen checks it); OPEN clears it.
//                     Back Office reads the live mode from the engine; every mode change is audited (trade.pte_mode).
//   BALANCE_ADJUSTED  balance = balanceAfter, today's start shifted by the amount (never a daily gain/loss), 'adjusted' outbox row.
//   PAYOUT_*          ext_status; PAYOUT_APPROVED sets the balance and shifts today's start (a payout is never a daily loss);
//                     server/pte/payouts.js onEvent(t, ta, ev) (lane 13) runs inside the same transaction when it exists.
//   v1 types          RISK_UPDATED, RULES_*, PERSONAL_LIMITS_*, FUNDING_SKIPPED, PAYOUT_PAID / PAYOUT_CANCELED, DAY_ROLLED previousDay,
//                     a journal RISK_FLAG and unknown types: see "v1 event types" below (audited, handed to the owning lane's module).
//   Trader-facing reasons: the engine only knows "FundedSky staff action (staff:<id>)", so a pause or close takes the reason staff
//   typed from our own audit row (pte.account.trading / pte.account.close, server/pte/adminapi.js), else a plain default.
//   Outbox rows are the kinds bridge.handle already delivers, each with an audit row 'trade.<kind>' (as engine.js writes them); then
//   bridge.mirror(t, ta, { events }) copies balance, days and phase into accounts in the same transaction, and bridge.kick() after
//   the commit sends the same emails, bell, Discord, Phase 2 and agreement steps as for our engine's accounts.
// Sequence-0 items (outside any account journal; from the inbox or the stream): platform TRADING_MODE_SET (empty accountId) -> kv
//   pte.trading + audit + server/pte/restrict.js note() (the market's status for every engine account); one naming an account: not ours -> passed over (inbox error 'account is not ours'), ours -> audit only;
//   RISK_FLAG -> pte_flags (flag_id = String(engine flag id), as adminapi reviews it; alert only), DAILY_REPORT -> kv
//   pte.daily_report, PING -> kv pte.webhook.ping, RULES_* / PERSONAL_LIMITS_* naming one of our accounts -> audit once by event id,
//   the rest -> nothing (a new type is logged once).
// Single runner: server/lease.js key pte.ingest (Railway can run two instances during a deploy). Only the holder streams, sweeps
//   and applies; kick() on another instance does nothing (the holder's sweep picks the row up). Two holders for a moment still
//   cannot apply an event twice: the cursor is checked under the row lock.
// New accounts are followed as soon as provision.js says they are open (start() listens to its 'active'), not only every
//   followEveryMs; a subscribe refused with NOT_FOUND is retried after newRetryMs (1, 2, 5, 10 s).
// Off unless the 'pte' integration is configured (client.wsUrl() resolves); the stream connects only once a PTE account exists.
//
// Contracts:
//   start() / stop()                                   boot / shutdown (server/index.js wiring line: controller)
//   kick({ accountId, eventId, type, sequence })       server/pte/hook.js after a new inbox row
//   events.on('applied', fn({ acctId, extId, userId, cursor, kinds }))  after each committed batch (live UI refresh)
//   status()                                           Back Office health (leader, sockets, refused, failing, held)
//   apply(extId, events), catchUp(extId), sweepInbox(), handleZero(ev)   exported for tests and staff scripts
//   repair(extId)                                      server/pte/reconcile.js: catch up one lagging account under the lease

const EventEmitter = require('events');
const db = require('../db');
const ids = require('./ids');
const INS = require('./instruments');

const LEASE_KEY = 'pte.ingest';
const PLATFORM_AS = { role: 'platform', subject: ids.PLATFORM };
const opts = {
  batchMax: 200, pageLimit: 1000, pagesPerRun: 20, gapWaitMs: 300, peekLimit: 50,
  followEveryMs: 30000, sweepEveryMs: 5000, leaseEveryMs: 15000, leaseStaleSec: 60, refusedBaseMs: 30000, refusedMaxMs: 300000,
  closedGraceMs: 600000, newRetryMs: [1000, 2000, 5000, 10000], retryTickMs: 1000, inboxMaxTries: 20, failBaseMs: 1000, failMaxMs: 300000, failAlertTries: 5, orderCache: 2000, staffReasonSec: 900,
  log: (s) => console.log(s), warn: (s) => console.error(s)
};
// Replaceable in tests: the REST client, the stream factory, the lease, the bridge, alerts, the payouts module
const deps = {
  client: () => require('./client'),
  createStream: (o) => require('./ws').createStream(o),
  lease: () => require('../lease'),
  bridge: () => require('../trade/bridge'),
  alert: (text) => require('../integrations').alert('risk', text),
  provision: () => require('./provision'),
  payouts: () => { try { require.resolve('./payouts'); } catch (e) { return null; } return require('./payouts'); },
  // after a batch with fills: the position TP / SL follows the new size (server/pte/tradeapi.js syncTpSl); not awaited
  tpsl: (ta, instrumentIds) => require('./tradeapi').afterFills(ta, instrumentIds),
  // the engine's per-market restrictions (server/pte/restrict.js): a general TRADING_MODE_SET is noted there at once
  restrict: () => require('./restrict'),
  // our id for an engine instrument id, as Trade 2 shows it (server/pte/market.js ourId: the loaded list with its overrides first,
  // else instruments.fromPte); null when neither knows it
  ourId: (pid) => { try { return require('./market').ourId(pid); } catch (e) { return INS.fromPte(pid); } },
  // each well-formed stream event, before it is queued (server/pte/live.js onStream); never throws into the stream
  seen: (ev) => { try { require('./live').onStream(ev); } catch (e) { /* the live cache only */ } }
};
function configure(o) { for (const [k, v] of Object.entries(o || {})) { if (k in deps) deps[k] = v; else opts[k] = v; } }

const events = new EventEmitter();
events.setMaxListeners(50);

// ---------- small helpers ----------
const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const r8 = (x) => Math.round(x * 1e8) / 1e8;
const usd = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const utcDay = (d) => new Date(d).toISOString().slice(0, 10);
const nextDay = (day) => new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
const tsOf = (ev) => { const us = Number(ev && ev.tsUs); return Number.isSafeInteger(us) && us > 0 ? new Date(Math.floor(us / 1000)) : new Date(); };
const seqOf = (ev) => (ev && Number.isSafeInteger(ev.sequence) && ev.sequence >= 0 ? ev.sequence : null);
const dataOf = (ev) => (ev && ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data) ? ev.data : {});
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const errMsg = (e) => clip((e && ((e.code ? e.code + ': ' : '') + (e.message || e))) || 'error', 300);
const PATH = (extId, tail) => '/v1/accounts/' + extId + tail;
// A journal event we can use: an object with a type, a whole sequence and (in the journal) a valid account id
function wellFormed(ev) { return !!ev && typeof ev === 'object' && typeof ev.type === 'string' && seqOf(ev) !== null && (seqOf(ev) === 0 || ids.valid(ev.accountId)); }

// ---------- per-account queues ----------
const Q = new Map(); // extId -> { pending: Map(seq -> event), running, again, timer, gapSince, fails, lastError, alerted, orders, lastRule }
function qOf(extId) {
  let s = Q.get(extId);
  if (!s) { s = { pending: new Map(), running: null, again: false, timer: null, gapSince: 0, fails: 0, lastError: '', alerted: false, orders: new Map(), lastRule: null }; Q.set(extId, s); }
  return s;
}
let leader = false; // this instance holds the lease (tests: _lead)
let running = false;

function push(ev) {
  const s = qOf(ev.accountId);
  if (!s.pending.has(ev.sequence)) s.pending.set(ev.sequence, ev);
  schedule(ev.accountId, 0);
}
function schedule(extId, delay) {
  const s = qOf(extId);
  if (s.running) { s.again = true; return; }
  clearTimeout(s.timer);
  s.timer = setTimeout(() => { s.timer = null; db.job(() => run(extId)).catch(() => {}); }, Math.max(0, delay || 0));
  if (s.timer.unref) s.timer.unref();
}
// One worker per account at a time. force: fill a gap from REST at once (inbox sweep, tests).
function run(extId, force) {
  const s = qOf(extId);
  if (s.running) { s.again = true; return s.running; }
  s.running = (async () => {
    try {
      do { s.again = false; await step(extId, force); } while (s.again);
      if (s.fails) { s.fails = 0; s.lastError = ''; if (s.alerted) { s.alerted = false; opts.log('[pte ingest] ' + extId + ': applying again after failures'); } }
    } catch (e) {
      s.fails++; s.lastError = errMsg(e);
      const wait = Math.min(opts.failMaxMs, opts.failBaseMs * 2 ** Math.min(20, s.fails - 1));
      opts.warn('[pte ingest] ' + extId + ' failed (try ' + s.fails + ', again in ' + wait + ' ms): ' + s.lastError);
      if (s.fails >= opts.failAlertTries && !s.alerted) { s.alerted = true; Promise.resolve().then(() => deps.alert(':warning: PTE ingest is stuck on ' + extId + ' after ' + s.fails + ' tries: ' + s.lastError + '. Nothing was skipped; it keeps retrying.')).catch(() => {}); }
      const h = setTimeout(() => { if (leader) schedule(extId, 0); }, wait); if (h.unref) h.unref();
      throw e;
    } finally { s.running = null; }
  })();
  return s.running;
}
async function cursorOf(extId) {
  const r = await db.one("SELECT ext_seq FROM trade_accounts WHERE ext_id=$1 AND engine='pte'", [extId]);
  return r ? Number(r.ext_seq) || 0 : null;
}
async function step(extId, force) {
  const s = qOf(extId);
  if (!s.pending.size) return;
  const cur = await cursorOf(extId);
  if (cur === null) { s.pending.clear(); return; }
  for (const k of [...s.pending.keys()]) if (k <= cur) s.pending.delete(k);
  if (!s.pending.size) return;
  const batch = [];
  for (let n = cur + 1; s.pending.has(n); n++) batch.push(s.pending.get(n));
  if (!batch.length) {
    // a jump in sequence: frames on one socket arrive in order, but a replay after a reconnect may still be on its way
    if (!force) {
      if (!s.gapSince) s.gapSince = Date.now();
      const left = opts.gapWaitMs - (Date.now() - s.gapSince);
      if (left > 0) { const h = setTimeout(() => schedule(extId, 0), left); if (h.unref) h.unref(); return; }
    }
    s.gapSince = 0;
    opts.log('[pte ingest] ' + extId + ': gap after ' + cur + ' (next held ' + Math.min(...s.pending.keys()) + '); reading the journal');
    await catchUp(extId);
    const now = await cursorOf(extId);
    for (const k of [...s.pending.keys()]) if (k <= now) s.pending.delete(k);
    s.again = s.pending.size > 0 && s.pending.has(now + 1);
    return;
  }
  s.gapSince = 0;
  await apply(extId, batch);
  for (const ev of batch) s.pending.delete(ev.sequence);
  if (s.pending.size) s.again = true;
}

// REST pull from the committed cursor until the journal is read (pagesPerRun pages, then it schedules itself again).
// -> { applied, cursor }. Throws the client's HttpError (NOT_FOUND while the engine has not created the account yet).
async function catchUp(extId) {
  if (!ids.valid(extId)) throw new TypeError('PTE ingest: bad account id');
  let applied = 0; let cur = await cursorOf(extId);
  if (cur === null) return { applied, cursor: null };
  for (let p = 0; p < opts.pagesPerRun; p++) {
    const r = await deps.client().call('GET', PATH(extId, '/events'), { as: PLATFORM_AS, query: { afterSeq: cur, limit: opts.pageLimit } });
    const raw = Array.isArray(r.data) ? r.data : [];
    const list = raw.filter((e) => wellFormed(e) && e.accountId === extId && e.sequence > cur);
    if (!list.length) break;
    const out = await apply(extId, list);
    applied += out.applied;
    if (out.cursor === null || out.cursor <= cur) break;
    cur = out.cursor;
    if (raw.length < opts.pageLimit) break;
    if (p + 1 === opts.pagesPerRun) { const h = setTimeout(() => { if (leader) db.job(() => catchUp(extId)).catch((e) => opts.warn('[pte ingest] ' + extId + ' catch-up: ' + errMsg(e))); }, 0); if (h.unref) h.unref(); }
  }
  return { applied, cursor: cur };
}

// A catch-up asked for from outside the runner (server/pte/reconcile.js lagCheck: events the stream dropped on a quiet account).
// Only the lease holder applies: when this instance is not it, the lease is taken for the one read, and left alone when another
// instance holds it. The account's queue is marked busy meanwhile, so it is never worked twice at once.
// -> { applied, cursor } or { skipped: 'busy' | 'ingester elsewhere' }. Throws as catchUp does.
async function repair(extId) {
  if (!ids.valid(extId)) throw new TypeError('PTE ingest: bad account id');
  let own = null;
  if (!leader) {
    own = await deps.lease().acquire(LEASE_KEY, { staleSec: opts.leaseStaleSec, maxSec: 600 });
    if (!own) return { skipped: 'ingester elsewhere' };
  }
  try {
    const s = qOf(extId);
    if (s.running) return { skipped: 'busy' };
    s.running = catchUp(extId);
    try { return await s.running; } finally { s.running = null; s.again = false; if (s.pending.size && leader) schedule(extId, 0); }
  } finally { if (own) await own.release(); }
}

// ---------- prepare a batch (engine reads, before the transaction) ----------
const legOf = (cid) => { const l = typeof cid === 'string' && cid ? ids.orderLeg(cid) : null; return l ? l.leg : 'entry'; };
function rememberOrders(s, list) {
  for (const ev of list) {
    const d = dataOf(ev);
    if ((ev.type === 'ORDER_ACCEPTED' || ev.type === 'ORDER_REPLACED') && typeof d.orderId === 'string') {
      const o = d.order && typeof d.order === 'object' ? d.order : {};
      const prev = s.orders.get(d.orderId) || {};
      s.orders.set(d.orderId, { cid: typeof o.clientOrderId === 'string' ? o.clientOrderId : prev.cid || '', reduceOnly: o.reduceOnly != null ? !!o.reduceOnly : !!prev.reduceOnly });
    }
  }
  while (s.orders.size > opts.orderCache) s.orders.delete(s.orders.keys().next().value);
}
async function getEvents(extId, afterSeq, limit) {
  const r = await deps.client().call('GET', PATH(extId, '/events'), { as: PLATFORM_AS, query: { afterSeq: Math.max(0, afterSeq), limit } });
  return (Array.isArray(r.data) ? r.data : []).filter((e) => wellFormed(e) && e.accountId === extId);
}
// What a batch needs that is not in it: the order behind each fill (its clientOrderId leg), the events after a closing fill or a
// status change (a LIQUIDATED that names the fill, and the fills that flatten after a breach or a close, so the outbox row carries
// the final balance), and the RULE_BREACHED behind a PHASE_FAILED. Every read is best effort: a failure leaves the fallback (kind
// 'trade', a sentence without numbers), never a stuck account. Peeked events are journal events and are applied with the batch.
async function prep(extId, list) {
  const s = qOf(extId);
  rememberOrders(s, list);
  const last = list[list.length - 1];
  const statusChange = list.some((e) => ['PHASE_FAILED', 'PHASE_PASSED', 'ACCOUNT_CLOSED', 'ACCOUNT_LOCKED'].includes(e.type));
  const closingFill = last.type === 'FILLED' && num(dataOf(last).positionQtyAfter) === 0 && !['tp', 'sl'].includes(legOf((s.orders.get(dataOf(last).orderId) || {}).cid));
  if (statusChange || closingFill) {
    try {
      const more = (await getEvents(extId, last.sequence, opts.peekLimit)).sort((a, b) => a.sequence - b.sequence);
      let n = last.sequence;
      for (const e of more) { if (e.sequence !== n + 1) break; list.push(e); n = e.sequence; }
      rememberOrders(s, list);
    } catch (e) { opts.warn('[pte ingest] ' + extId + ' look-ahead: ' + errMsg(e)); }
  }
  if (list.some((e) => e.type === 'FILLED' && typeof dataOf(e).orderId === 'string' && !s.orders.has(dataOf(e).orderId))) {
    try {
      const r = await deps.client().call('GET', PATH(extId, '/orders'), { as: PLATFORM_AS, query: { limit: 1000 } });
      for (const o of Array.isArray(r.data) ? r.data : []) if (o && typeof o.orderId === 'string') s.orders.set(o.orderId, { cid: typeof o.clientOrderId === 'string' ? o.clientOrderId : '', reduceOnly: !!o.reduceOnly });
    } catch (e) { opts.warn('[pte ingest] ' + extId + ' orders: ' + errMsg(e)); }
  }
  const rules = {};
  for (const e of list) {
    if (e.type === 'RULE_BREACHED' && !dataOf(e).provisional) s.lastRule = { seq: e.sequence, data: dataOf(e) };
    if (e.type !== 'PHASE_FAILED' && e.type !== 'ACCOUNT_LOCKED') continue;
    if (s.lastRule && s.lastRule.seq < e.sequence && e.sequence - s.lastRule.seq <= 20) { rules[e.sequence] = s.lastRule.data; continue; }
    try {
      const back = await getEvents(extId, e.sequence - 21, 20);
      const rb = back.filter((x) => x.type === 'RULE_BREACHED' && x.sequence < e.sequence && !dataOf(x).provisional).pop();
      if (rb) rules[e.sequence] = dataOf(rb);
    } catch (err) { opts.warn('[pte ingest] ' + extId + ' rule look-back: ' + errMsg(err)); }
  }
  return { orders: s.orders, rules };
}

// ---------- apply (one transaction per chunk) ----------
// evs: any order; duplicates and already-applied ones are fine. -> { applied, cursor, kinds }
async function apply(extId, evs) {
  if (!ids.valid(extId)) throw new TypeError('PTE ingest: bad account id');
  const all = [...new Map((evs || []).filter((e) => wellFormed(e) && e.sequence > 0 && e.accountId === extId).map((e) => [e.sequence, e])).values()].sort((a, b) => a.sequence - b.sequence);
  let applied = 0; let cursor = await cursorOf(extId); const kinds = [];
  if (cursor === null) return { applied, cursor, kinds };
  let i = 0;
  while (i < all.length) {
    while (i < all.length && all[i].sequence <= cursor) i++;
    if (i >= all.length || all[i].sequence !== cursor + 1) break;
    const chunk = [];
    for (let n = cursor + 1; i < all.length && chunk.length < opts.batchMax && all[i].sequence === n; i++, n++) chunk.push(all[i]);
    const P = await prep(extId, chunk);
    const out = await applyTx(extId, chunk, P);
    if (!out) break;
    applied += out.applied; kinds.push(...out.kinds);
    if (out.cursor <= cursor) break;
    cursor = out.cursor;
  }
  return { applied, cursor, kinds };
}

const ROW_COLS = ['ext_seq', 'ext_status', 'balance', 'status', 'breached_at', 'passed_at', 'paused_at', 'closed_at', 'closed_reason', 'day_start_equity', 'day_start_at', 'rules', 'high_water'];
async function applyTx(extId, chunk, P) {
  const after = [];
  const res = await db.tx(async (t) => {
    const ta = await t.one("SELECT * FROM trade_accounts WHERE ext_id=$1 AND engine='pte' FOR UPDATE", [extId]);
    if (!ta) return null;
    const start = Number(ta.ext_seq) || 0;
    const list = [];
    for (const e of chunk) { if (e.sequence <= start + list.length) continue; if (e.sequence !== start + list.length + 1) break; list.push(e); }
    if (!list.length) return { applied: 0, cursor: start, kinds: [], ta };
    const st = { ta, set: {}, outs: [], audits: [], P, after, day: await t.one('SELECT * FROM trade_days WHERE acct_id=$1 ORDER BY day DESC LIMIT 1', [ta.id]) };
    for (let i = 0; i < list.length; i++) { await applyOne(t, st, list[i], list[i + 1]); trackLine(st, list[i], tsOf(list[i])); }
    st.set.ext_seq = list[list.length - 1].sequence;
    // markets whose position a fill in this batch changed: their TP / SL is checked after the commit (never inside the transaction)
    const filled = [...new Set(list.filter((e) => e.type === 'FILLED' && dataOf(e).instrumentId).map((e) => String(dataOf(e).instrumentId)))];
    if (filled.length) after.push(() => { Promise.resolve().then(() => deps.tpsl(Object.assign({}, ta), filled)).catch((e) => opts.warn('[pte ingest] tpsl: ' + errMsg(e))); });
    const ks = ROW_COLS.filter((k) => k in st.set);
    for (const k of ks) ta[k] = st.set[k];
    await t.q(`UPDATE trade_accounts SET ${ks.map((k, j) => `${k}=$${j + 2}`).join(', ')}, updated_at=now() WHERE id=$1`, [ta.id, ...ks.map((k) => (k === 'rules' ? JSON.stringify(st.set[k]) : st.set[k]))]);
    // outbox rows and their audit rows (as engine.js event() writes them), then the bridge's mirror into accounts / days
    const written = [];
    for (const o of st.outs) {
      const d = Object.assign({ fsAccount: ta.fs_account || null }, o.data, o.final ? { balance: r8(Number(ta.balance)) } : {}, { source: 'pte', seq: o.seq });
      const row = await t.one('INSERT INTO trade_events(acct_id,fs_account,kind,key,data,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (key) WHERE key IS NOT NULL DO NOTHING RETURNING id, key', [ta.id, ta.fs_account || null, o.kind, o.key, JSON.stringify(d), o.at]);
      if (!row) continue;
      await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['trade.' + o.kind, 'T' + ta.id, JSON.stringify(Object.assign({ key: row.key, event: row.id }, d))]);
      written.push({ id: row.id, acctId: ta.id, kind: o.kind, key: row.key });
    }
    for (const [action, meta] of st.audits) await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [action, 'T' + ta.id, JSON.stringify(Object.assign({ fsAccount: ta.fs_account || null, source: 'pte' }, meta))]);
    if (ta.fs_account) await deps.bridge().mirror(t, ta, { events: written });
    return { applied: list.length, cursor: st.set.ext_seq, kinds: written.map((w) => w.kind), ta };
  });
  if (!res) return null;
  if (res.applied) {
    if (res.kinds.length) { try { deps.bridge().kick(); } catch (e) { opts.warn('[pte ingest] outbox kick: ' + errMsg(e)); } }
    for (const f of after) { try { await f(); } catch (e) { opts.warn('[pte ingest] after commit: ' + errMsg(e)); } }
    try { events.emit('applied', { acctId: res.ta.id, extId, userId: res.ta.user_id, cursor: res.cursor, kinds: res.kinds }); } catch (e) { opts.warn('[pte ingest] applied listener: ' + errMsg(e)); }
  }
  return res;
}

// the account's current trade day row; created when there is none yet (start = the day base, else the balance before this event)
async function dayRow(t, st, at) {
  if (st.day) return st.day;
  const startEq = st.ta.day_start_equity != null ? Number(st.ta.day_start_equity) : Number(st.ta.balance);
  st.day = await t.one('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,$3) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=trade_days.start_equity RETURNING *', [st.ta.id, utcDay(at), r8(startEq)]);
  if (st.ta.day_start_equity == null) { st.set.day_start_equity = r8(startEq); st.set.day_start_at = at; st.ta.day_start_equity = st.set.day_start_equity; }
  return st.day;
}
async function dayAdd(t, st, at, d) {
  const row = await dayRow(t, st, at);
  st.day = await t.one('UPDATE trade_days SET realized=realized+$3, fees=fees+$4, funding=funding+$5, trades=trades+$6, volume=volume+$7 WHERE acct_id=$1 AND day=$2 RETURNING *',
    [st.ta.id, row.day, r8(d.realized || 0), r8(d.fees || 0), r8(d.funding || 0), d.trades || 0, r8(d.volume || 0)]);
}
// A payout or a balance adjustment is never a daily gain or loss: today's start moves with it (as bridge shiftDay does)
async function shiftDay(t, st, at, amount) {
  if (!amount) return;
  const row = await dayRow(t, st, at);
  st.day = await t.one('UPDATE trade_days SET start_equity=start_equity+$3 WHERE acct_id=$1 AND day=$2 RETURNING *', [st.ta.id, row.day, r8(amount)]);
  const dse = st.set.day_start_equity != null ? st.set.day_start_equity : st.ta.day_start_equity;
  if (dse != null) { st.set.day_start_equity = r8(Number(dse) + amount); st.ta.day_start_equity = st.set.day_start_equity; }
}
const setBal = (st, v) => { const n = num(v); if (n !== null) { st.set.balance = r8(n); st.ta.balance = st.set.balance; } };
const statusNow = (st) => st.set.status || st.ta.status;
const LIVE = ['active', 'paused', 'provisioning'];
const RULE = { DAILY_LOSS: 'dll', MAX_DRAWDOWN: 'maxLoss', TRAILING_DRAWDOWN: 'maxLoss', CLOSED_BALANCE_DRAWDOWN: 'maxLoss', MAINTENANCE_MARGIN: 'margin' };
// Our sentence for a breach (the engine sends numbers, not text), in the words rules.perpsCheck uses
function breachMsg(ruleName, rb) {
  const rule = RULE[ruleName] || 'other';
  const v = rb ? num(rb.value) : null; const l = rb ? num(rb.limit) : null; const both = v !== null && l !== null;
  // compared as shown (cents): 'below' only when the two printed amounts differ
  const how = both ? (v < l && usd(v) !== usd(l) ? 'below' : 'reaching') : '';
  if (rule === 'dll') return both ? `Daily loss limit: equity fell to ${usd(v)}, ${how} today's line of ${usd(l)}` : 'Daily loss limit reached';
  if (rule === 'maxLoss') return both ? `Max loss: equity fell to ${usd(v)}, ${how} the ${ruleName === 'TRAILING_DRAWDOWN' ? 'trailing ' : ''}max loss line of ${usd(l)}` : 'Max loss reached';
  if (rule === 'margin') return both ? `Margin: equity fell to ${usd(v)}, ${how} the maintenance margin of ${usd(l)}` : 'Maintenance margin reached';
  return 'Account rule broken' + (ruleName ? ' (' + clip(ruleName, 60) + ')' : '');
}
function breach(st, ev, ruleName, at) {
  const rb = st.P.rules[ev.sequence] || null; const msg = clip(breachMsg(ruleName, rb), 500); const was = statusNow(st);
  st.set.status = 'breached'; st.set.breached_at = at; st.set.closed_reason = msg; st.set.ext_status = 'FAILED';
  st.outs.push({ kind: 'breached', key: 'breached:pte:' + st.ta.id + ':' + ev.sequence, seq: ev.sequence, at, final: true,
    data: { rule: RULE[ruleName] || 'other', engineRule: clip(ruleName, 60) || null, line: rb ? num(rb.limit) : null, equity: rb ? num(rb.value) : null, msg, was, dayStartEquity: num(st.ta.day_start_equity) } });
}
function pass(st, ev, at) {
  const was = statusNow(st); const d = dataOf(ev); const L = st.ta.rules && st.ta.rules.lines;
  st.set.status = 'passed'; st.set.passed_at = at; st.set.ext_status = 'PASSED';
  st.outs.push({ kind: 'passed', key: 'passed:pte:' + st.ta.id + ':' + ev.sequence, seq: ev.sequence, at, final: true,
    data: { equity: num(d.balance) !== null ? num(d.balance) : num(st.ta.balance), target: L && L.target != null ? num(L.target) : null, tradingDays: num(d.tradingDays), was } });
}
// The trader-facing wording of the control we sent for this change (audit meta.public, written by server/pte/adminapi.js with the
// same neutral words our own engine's staff tools use, by server/pte/control.js with the caller's reason such as 'Order refunded',
// and by riskscan), recent and for this account; else null. Never meta.reason: that is what staff typed, kept in the audit log only.
// The engine's own reason names the staff id and is never shown to the trader either. A control.js send is also found by its
// pte_controls row, written before the send: the engine's event can be ingested before the audit row that follows the reply.
async function staffReason(t, st, action, mode) {
  if (!st.ta.fs_account) return null;
  const op = action === 'pte.account.close' ? 'close' : mode === 'OPEN' ? 'unpause' : mode ? 'pause' : null;
  const r = await t.one(`SELECT reason FROM (
      SELECT meta->>'public' AS reason, created_at AS at FROM audit WHERE action=$1 AND target=$2 AND meta ? 'public' AND ($3::text IS NULL OR meta->>'mode' = $3) AND created_at > now() - make_interval(secs => $4)
      UNION ALL
      SELECT reason, updated_at AS at FROM pte_controls WHERE acct_id=$5 AND op=$6 AND status IN ('queued', 'done') AND NOT (coalesce(last_error, '') LIKE 'Superseded%' AND sent_at IS NULL) AND updated_at > now() - make_interval(secs => $4)
    ) x ORDER BY at DESC LIMIT 1`,
    [action, st.ta.fs_account, mode || null, opts.staffReasonSec, st.ta.id, op]).catch(() => null);
  return r && r.reason ? clip(r.reason, 300) : null;
}

// ---------- the engine's max loss line (QA1 finding 1; v1 risk snapshot) ----------
// v1 (Roman's Platform API v1): every journal event carries the engine's risk snapshot at top level (server/pte/risk.js of). When its
// sequence is newer than the one kept, it replaces it whole (the guide's rule; an event without one keeps the previous) and its
// maxLossLevel is the line: rules.lines.max. The compact copy is kept in rules.risk (risk.stored), written only when one of its values
// changes. Once a snapshot with a line is kept, our own line below is not used again (a later event without a snapshot keeps it).
// Our own line (engineLine) is the fallback for an account whose engine sends no snapshot (risk null before activation, older events),
// worked out from the config the engine holds (ACCOUNT_CREATED data.config, else ext_cfg as sent), in the way tools/dev/pte-fake does.
// room = maxDrawdownAmount when set, else maxDrawdownRate x limitBase:
//   STATIC        initialBalance - room
//   EOD_TRAILING  peak - room, never above initialBalance + trailingLockProfit when that is set; peak = the highest startOfDayBalance
//                 at DAY_ROLLED; a balance adjustment moves it by its amount; a payout never moves it (KEEP_FLOOR)
//   CLOSED_BALANCE_TRAILING  min(initialBalance, max(previous floor, peak - room)); peak = the highest balance after a fill that
//                 reduced a position (the guide: sampled at every position reduction after fees); a payout never moves it
//   TRAILING      as EOD_TRAILING but the engine's peak follows equity intraday; we only see balances, so this line can lag
//                 (configFor never sends TRAILING)
// A non-provisional RULE_BREACHED / TRADING_PAUSED on MAX_DRAWDOWN / TRAILING_DRAWDOWN / CLOSED_BALANCE_DRAWDOWN carries the line the
// engine judged: it wins.
// Balance adjustments in the fallback: a capital change (KEEP_LIMITS, SCALE_LIMITS: the event's initialBalanceAfter differs from ours)
// moves initial, peak and the attained CLOSED_BALANCE_TRAILING floor by its amount (SCALE_LIMITS also the limit base, which can only
// raise that floor: floor = min(initial, max(previous floor, peak - room))); COUNT_AS_PROFIT (our payout debit and its reversal) moves
// none of them, so a payout never moves the line (owner Dec 29 2026). The engine's snapshot, when there is one, decides anyway.
// RULES_APPLIED (a live rule change, POST /rules): its data.config holds the new terms, so the fallback takes the new drawdown type,
//   rate / amount and lock from it (the peak and starting balance stay); its own snapshot, when it has one, still decides the line.
// RISK_UPDATED needs nothing of its own: its snapshot is applied here like every other event's, so the event switch's
//   onRiskUpdated hook can stay empty.
// Trailing: rules.trail high (CLOSED_BALANCE_TRAILING: the snapshot's peakClosedBalance; TRAILING: peakEquity; EOD_TRAILING and no
// snapshot: our peak; never below ours when the engine's history is partial, historyComplete false), lock (the level the line stops
// at) and locked (when, from risk.trailingLocked when the engine says, else when our line reached the lock).
// State: rules.pte = { initial, limitBase, peak, rate, amount, type, lockProfit, floor }. Output: rules.lines.max (+ rules.trail on a
// trailing line), rules.risk, and trade_accounts.high_water, which tradeapi.rulesOut, payquote and bridge.mirror (accounts.floor /
// peak_eod) read.
const ENGINE_DD = ['MAX_DRAWDOWN', 'TRAILING_DRAWDOWN', 'CLOSED_BALANCE_DRAWDOWN'];
const CBT = 'CLOSED_BALANCE_TRAILING';
const TRAILS = ['TRAILING', 'EOD_TRAILING', CBT];
const RISK = require('./risk');
function lineState(st) {
  const R0 = st.set.rules || st.ta.rules; const S = R0 && typeof R0 === 'object' ? R0 : null; if (!S || S.mode !== 'perps') return null;
  const c = st.ta.ext_cfg && typeof st.ta.ext_cfg === 'object' ? st.ta.ext_cfg : {}; const start = num(st.ta.start_balance);
  const P = Object.assign({ initial: start, limitBase: start, peak: start, rate: num(c.maxDrawdownRate), amount: num(c.maxDrawdownAmount), type: c.drawdownType || 'STATIC', lockProfit: num(c.trailingLockProfit), floor: null }, S.pte && typeof S.pte === 'object' ? S.pte : {});
  return { S, P };
}
// the max loss amount (null: no max loss rule)
function lossRoom(P) {
  if (P.amount != null && P.amount > 0) return P.amount;
  return P.rate > 0 && P.limitBase > 0 ? P.rate * P.limitBase : null;
}
// CLOSED_BALANCE_TRAILING: min(initial, max(previous floor, peak - limit)); the first floor is initial - limit
function cbtFloor(P) {
  const room = lossRoom(P); if (room === null || P.initial === null) return null;
  const prev = P.floor !== null && P.floor !== undefined ? P.floor : P.initial - room;
  return r8(Math.min(P.initial, Math.max(prev, P.peak - room)));
}
function engineLine(P) {
  const room = lossRoom(P);
  if (!(room > 0) || P.initial === null) return null;
  if (!TRAILS.includes(P.type)) return r8(P.initial - room);
  if (P.type === CBT) return P.floor !== null && P.floor !== undefined ? r8(P.floor) : cbtFloor(P);
  const f = P.peak - room; return r8(P.lockProfit !== null ? Math.min(f, P.initial + P.lockProfit) : f);
}
// JSON with sorted keys: jsonb hands objects back in its own key order, so a plain JSON.stringify would see a change every time
const canon = (x) => JSON.stringify(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((y) => [y, v[y]])) : v));
// the snapshot without its sequence: what decides whether rules.risk is rewritten
const riskBody = (x) => canon(Object.assign({}, x || {}, { seq: null }));
function trackLine(st, ev, at) {
  const ls = lineState(st); if (!ls) return; const { S } = ls; const P = Object.assign({}, ls.P); const d = dataOf(ev); let fixed = null;
  // ACCOUNT_CREATED starts this account's journal: a snapshot kept before it came with a copied rules snapshot (another account's)
  const born = ev.type === 'ACCOUNT_CREATED';
  const kept = !born && S.risk && typeof S.risk === 'object' ? S.risk : null;
  let terms = null;
  const snap = RISK.of(ev.risk); const fresh = snap && RISK.newer(Object.assign({}, snap, { seq: snap.seq !== null ? snap.seq : seqOf(ev) }), kept) ? snap : null;
  switch (ev.type) {
    case 'ACCOUNT_CREATED': {
      const c = d.config && typeof d.config === 'object' ? d.config : null; const ib = num(d.initialBalance);
      if (ib !== null) { P.initial = ib; P.limitBase = ib; P.peak = ib; }
      if (c) { P.rate = num(c.maxDrawdownRate); P.amount = num(c.maxDrawdownAmount); P.type = c.drawdownType || 'STATIC'; P.lockProfit = num(c.trailingLockProfit); }
      P.floor = null; if (P.type === CBT) P.floor = cbtFloor(P);
      break;
    }
    case 'DAY_ROLLED': { const b = num(d.startOfDayBalance); if (b !== null && (P.type === 'TRAILING' || P.type === 'EOD_TRAILING') && b > P.peak) P.peak = b; break; }
    case 'FILLED': {
      const b = num(d.balanceAfter); const q = num(d.qty); const after = num(d.positionQtyAfter);
      const before = q !== null && after !== null ? r8(after - (d.side === 'BUY' ? q : -q)) : null;
      const reduced = before !== null && before !== 0 && (Math.abs(after) < Math.abs(before) || Math.sign(after) !== Math.sign(before));
      if (b !== null && b > P.peak && (P.type === 'TRAILING' || (P.type === CBT && reduced))) P.peak = b;
      if (P.type === CBT && reduced) P.floor = cbtFloor(P);
      break;
    }
    case 'BALANCE_ADJUSTED': {
      const amt = num(d.amount); const ib = num(d.initialBalanceAfter);
      // a capital change moves the starting balance (KEEP_LIMITS, SCALE_LIMITS); COUNT_AS_PROFIT, and its reversal, does not
      // (a reversal without mode or initialBalanceAfter: a payout's own adjustments are COUNT_AS_PROFIT, anything else is assumed capital)
      const capital = amt !== null && (ib !== null ? Math.abs(ib - P.initial) > 1e-9 : d.mode ? d.mode !== 'COUNT_AS_PROFIT' : !payoutOfAdjustment(d.adjustmentId));
      if (capital) {
        P.peak = r8(P.peak + amt); P.initial = ib !== null ? ib : r8(P.initial + amt);
        if (P.type === CBT && P.floor !== null && P.floor !== undefined) P.floor = r8(P.floor + amt);
      }
      if (num(d.limitBaseAfter) !== null) P.limitBase = num(d.limitBaseAfter);
      if (capital && P.type === CBT) P.floor = cbtFloor(P);
      break;
    }
    case 'RULES_APPLIED': {
      const c = d.config && typeof d.config === 'object' && !Array.isArray(d.config) ? d.config : null; if (!c) { if (S.pte && !fresh) return; break; }
      P.rate = num(c.maxDrawdownRate); P.amount = num(c.maxDrawdownAmount); P.type = c.drawdownType || 'STATIC'; P.lockProfit = num(c.trailingLockProfit);
      // a closed-balance floor carries over (it only ratchets); any other line is worked out again from the new terms
      if (P.type !== CBT) P.floor = null;
      // the snapshot's own limits follow the new terms too (daily loss, max loss, target, minimum days: server/pte/rulesedit.js
      // termsFix), against the limit base and starting balance as they stand after any capital change
      terms = require('./rulesedit').termsFix(S, c, P.limitBase, P.initial);
      break;
    }
    case 'RULE_BREACHED': case 'TRADING_PAUSED': if (ENGINE_DD.includes(d.rule) && !d.provisional && num(d.limit) !== null) fixed = num(d.limit); break;
    default: if (S.pte && !fresh) return;
  }
  const rk = fresh || kept;
  const line = fixed !== null ? fixed : rk && rk.max !== null && rk.max !== undefined ? num(rk.max) : engineLine(P);
  const L = Object.assign({}, S.lines && typeof S.lines === 'object' ? S.lines : {}); if (line !== null) L.max = line;
  if (terms && terms.lineTarget !== undefined) L.target = terms.lineTarget;
  const out = Object.assign({}, S, terms ? terms.fields : {}, { pte: P, lines: L });
  if (born) delete out.risk;
  if (fresh) { const keep = RISK.stored(Object.assign({}, fresh, { seq: fresh.seq !== null ? fresh.seq : seqOf(ev) })); if (riskBody(keep) !== riskBody(kept)) out.risk = keep; }
  const trail = TRAILS.includes(P.type);
  if (trail) {
    const T = Object.assign({}, S.trail && typeof S.trail === 'object' ? S.trail : {});
    const cap = P.type === 'CLOSED_BALANCE_TRAILING' ? r8(P.initial) : P.lockProfit !== null ? r8(P.initial + P.lockProfit) : null;
    const eh = fresh ? (P.type === 'CLOSED_BALANCE_TRAILING' ? fresh.peakClosed : P.type === 'TRAILING' ? fresh.peakEq : null) : null;
    // the engine's peak when the snapshot has one for this type; after that, an event without a snapshot never lowers it to ours
    const engPeak = P.type === 'CLOSED_BALANCE_TRAILING' || P.type === 'TRAILING';
    T.high = eh !== null ? r8(fresh.historyComplete === false ? Math.max(eh, P.peak) : eh) : rk && engPeak && num(T.high) !== null ? r8(Math.max(num(T.high), P.peak)) : r8(P.peak);
    T.lock = cap;
    if (rk && rk.locked === true) T.locked = T.locked || at.toISOString();
    else if (rk && rk.locked === false) T.locked = null;
    else T.locked = T.locked || (cap !== null && line !== null && line >= cap - 1e-8 ? at.toISOString() : null);
    out.trail = T;
  }
  if (canon(out) === canon(S)) return;
  st.set.rules = out; st.ta.rules = out;
  const hw = num(st.set.high_water !== undefined ? st.set.high_water : st.ta.high_water);
  const hi = trail ? num(out.trail.high) : null;
  if (hi !== null && (hw === null || hi > hw)) { st.set.high_water = r8(hi); st.ta.high_water = st.set.high_water; }
}

async function applyOne(t, st, ev, next) {
  const d = dataOf(ev); const at = tsOf(ev); const ta = st.ta;
  switch (ev.type) {
    case 'ACCOUNT_CREATED': {
      if (statusNow(st) === 'provisioning') st.set.status = 'active';
      st.set.ext_status = 'ACTIVE';
      if (!st.day) {
        const startEq = num(d.initialBalance) !== null ? num(d.initialBalance) : Number(ta.start_balance);
        st.day = await t.one('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,$3) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=trade_days.start_equity RETURNING *', [ta.id, utcDay(at), r8(startEq)]);
        st.set.day_start_equity = r8(Number(st.day.start_equity)); st.set.day_start_at = at; ta.day_start_equity = st.set.day_start_equity;
      } else if (ta.day_start_equity == null && st.set.day_start_equity == null) {
        // a day row already exists (provision.js activation) but the account has no day base: today's start equity
        st.set.day_start_equity = r8(Number(st.day.start_equity)); st.set.day_start_at = ta.day_start_at || at; ta.day_start_equity = st.set.day_start_equity;
      }
      if (ta.fs_account) st.outs.push({ kind: 'opened', key: 'opened:' + ta.fs_account, seq: ev.sequence, at, data: { start: Number(ta.start_balance), kind: ta.kind, engine: 'pte', extId: ev.accountId } });
      await t.q("UPDATE pte_provision SET status='done', last_error=NULL, updated_at=now() WHERE acct_id=$1 AND status IN ('queued','pending')", [ta.id]);
      return;
    }
    case 'FILLED': {
      const qty = num(d.qty); const px = num(d.avgPrice);
      if (!(qty > 0) || !(px > 0) || (d.side !== 'BUY' && d.side !== 'SELL')) return badEvent(st, ev, 'fill without a size, price or side');
      const side = d.side === 'BUY' ? 'buy' : 'sell'; const signed = side === 'buy' ? qty : -qty;
      const fee = num(d.fee) || 0; const realized = num(d.realizedPnl) || 0;
      // our id as Trade 2 shows it (stocks, indices, commodities in the engine's USD form: XYZ-<SYM>-PERP; deps.ourId)
      const market = deps.ourId(d.instrumentId) || clip(d.instrumentId, 40) || 'UNKNOWN';
      const posAfter = num(d.positionQtyAfter); const posBefore = posAfter !== null ? r8(posAfter - signed) : null;
      const ord = (st.P.orders && st.P.orders.get(d.orderId)) || null; const leg = legOf(ord && ord.cid);
      const nd = next && next.type === 'LIQUIDATED' ? dataOf(next) : null;
      const kind = nd && nd.instrumentId === d.instrumentId ? 'liquidation' : leg === 'tp' || leg === 'sl' ? leg : statusNow(st) === 'closed' ? 'close' : statusNow(st) === 'breached' ? 'liquidation' : 'trade';
      const entryBefore = posBefore ? await entryOf(t, ta.id, market, posBefore) : null;
      // cid: the order's clientOrderId (Copy Trading tells copied fills by it, view copy_fills in server/trade/copy.sql); null when unknown
      const ocid = ord && typeof ord.cid === 'string' && ord.cid ? clip(ord.cid, 64) : null;
      await t.q(`INSERT INTO trade_fills(acct_id,epoch,market,side,px,sz,fee,liquidity,kind,realized,balance_after,pos_before,entry_before,ext_seq,created_at,cid)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (acct_id, ext_seq) WHERE ext_seq IS NOT NULL DO NOTHING`,
      [ta.id, ta.epoch || 1, market, side, px, qty, fee, d.liquidity === 'MAKER' ? 'maker' : 'taker', kind, realized, num(d.balanceAfter), posBefore, entryBefore, ev.sequence, at, ocid]);
      if (num(d.balanceAfter) !== null) setBal(st, d.balanceAfter); else setBal(st, Number(ta.balance) + realized - fee);
      await dayAdd(t, st, at, { realized, fees: fee, trades: 1, volume: qty * px });
      return;
    }
    case 'FUNDING_APPLIED': {
      const amt = num(d.amount); if (amt === null) return badEvent(st, ev, 'funding without an amount');
      setBal(st, Number(ta.balance) + amt);
      await dayAdd(t, st, at, { funding: amt });
      return;
    }
    case 'DAY_ROLLED': {
      const eq = num(d.startOfDayEquity); const bal = num(d.startOfDayBalance);
      if (eq === null && bal === null) return badEvent(st, ev, 'day roll without equity or balance');
      const startEq = Math.max(eq !== null ? eq : bal, bal !== null ? bal : eq);
      const old = st.day; let day = utcDay(at);
      // the engine rolls at 00:00 UTC; a second roll on one calendar day (a manual roll on the fake) still gets its own row
      if (old && day <= old.day) day = nextDay(old.day);
      if (old) {
        const E = dayTotals(d.previousDay);
        const c = await t.one('UPDATE trade_days SET end_equity=$3 WHERE acct_id=$1 AND day=$2 RETURNING *', [ta.id, old.day, r8(eq !== null ? eq : bal)]);
        st.outs.push({ kind: 'day_closed', key: 'day_closed:' + ta.id + ':' + old.day, seq: ev.sequence, at,
          data: { day: old.day, startEquity: Number(c.start_equity), endEquity: Number(c.end_equity), balance: bal !== null ? bal : Number(ta.balance), realized: Number(c.realized), fees: Number(c.fees), funding: Number(c.funding), trades: c.trades, volume: Number(c.volume), tradingDay: num(d.tradingDay), next: { day, startEquity: r8(startEq) }, engine: E } });
        checkDayTotals(st, ev, c, E);
      }
      st.day = await t.one('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,$3) ON CONFLICT (acct_id,day) DO UPDATE SET start_equity=EXCLUDED.start_equity RETURNING *', [ta.id, day, r8(startEq)]);
      st.set.day_start_equity = r8(startEq); ta.day_start_equity = st.set.day_start_equity;
      st.set.day_start_at = new Date(Math.max(at.getTime(), Date.parse(day + 'T00:00:00Z')));
      if (bal !== null) setBal(st, bal);
      return;
    }
    case 'PHASE_PASSED':
      if (num(d.balance) !== null) setBal(st, d.balance);
      if (LIVE.includes(statusNow(st))) pass(st, ev, at);
      return;
    case 'PHASE_FAILED':
      if (LIVE.includes(statusNow(st))) breach(st, ev, clip(d.reason, 60), at);
      return;
    case 'ACCOUNT_LOCKED':
      // normally right after PHASE_PASSED / PHASE_FAILED (nothing left to do); alone it still ends the account here (fail closed)
      if (LIVE.includes(statusNow(st))) { if (d.reason === 'PROFIT_TARGET') pass(st, ev, at); else breach(st, ev, clip(d.reason, 60), at); }
      return;
    case 'ACCOUNT_CLOSED': {
      const was = statusNow(st);
      st.set.ext_status = 'CLOSED';
      if (was === 'closed') return;
      const reason = (await staffReason(t, st, 'pte.account.close', null)) || 'Closed by FundedSky';
      st.set.status = 'closed'; st.set.closed_at = at; st.set.closed_reason = reason;
      st.outs.push({ kind: 'closed', key: 'closed:pte:' + ta.id + ':' + ev.sequence, seq: ev.sequence, at, final: true, data: { reason, was, operator: clip(d.operator, 60) || null } });
      return;
    }
    case 'TRADING_MODE_SET': {
      const mode = String(d.mode || '').replace(/^TRADING_/, ''); const engineReason = clip(d.reason, 300);
      st.audits.push(['trade.pte_mode', { mode, instrumentId: d.instrumentId || null, byOperator: !!d.byOperator, automatic: !!d.automatic, engineReason: engineReason || null, seq: ev.sequence }]);
      if (d.instrumentId) return;
      // server/pte/payouts.js sets CLOSE_ONLY "Payout <code> waiting to be paid" and reopens only while closed_reason names that
      // code (a staff pause is not its to lift). Its reason is kept in closed_reason as sent; the account stays 'active' (the pay
      // lock message covers it). A staff or operator pause keeps the reason staff typed (never the engine's text with a staff id,
      // which api.js would show the trader); the engine's reason is in the audit row and the outbox data.
      const payoutMode = /^payout\b/i.test(engineReason);
      const now = statusNow(st);
      if (['CLOSE_ONLY', 'FLATTEN', 'HALT'].includes(mode)) {
        if (payoutMode) { if (now === 'active') st.set.closed_reason = engineReason; return; }
        if (now !== 'active') return;
        const reason = (!d.byOperator && await staffReason(t, st, 'pte.account.trading', mode)) || (d.byOperator ? 'Trading is restricted by the trading engine' : 'Under review');
        st.set.status = 'paused'; st.set.paused_at = at; st.set.closed_reason = reason;
        st.outs.push({ kind: 'paused', key: 'paused:pte:' + ta.id + ':' + ev.sequence, seq: ev.sequence, at, data: { reason, mode, byOperator: !!d.byOperator, engineReason: engineReason || null } });
      } else if (mode === 'OPEN') {
        if (now === 'paused') {
          st.set.status = 'active'; st.set.closed_reason = null;
          st.outs.push({ kind: 'unpaused', key: 'unpaused:pte:' + ta.id + ':' + ev.sequence, seq: ev.sequence, at, data: { reason: (await staffReason(t, st, 'pte.account.trading', 'OPEN')) || null, engineReason: engineReason || null } });
        } else if (now === 'active' && /^payout\b/i.test(String((st.set.closed_reason !== undefined ? st.set.closed_reason : ta.closed_reason) || ''))) st.set.closed_reason = null;
      }
      return;
    }
    case 'TRADING_PAUSED':
      // a daily pause rule (dailyLossAction PAUSE_DAY); our configs use FAIL_ACCOUNT, so this is only recorded
      st.audits.push(['trade.pte_day_pause', { rule: clip(d.rule, 60), value: num(d.value), limit: num(d.limit), seq: ev.sequence }]);
      return;
    case 'BALANCE_ADJUSTED': {
      const amt = num(d.amount); if (amt === null) return badEvent(st, ev, 'adjustment without an amount');
      const before = Number(ta.balance);
      if (num(d.balanceAfter) !== null) setBal(st, d.balanceAfter); else setBal(st, before + amt);
      await shiftDay(t, st, at, amt);
      const key = ids.valid(d.adjustmentId) ? d.adjustmentId : 'seq' + ev.sequence;
      st.outs.push({ kind: 'adjusted', key: 'adjusted:pte:' + ta.id + ':' + key, seq: ev.sequence, at,
        data: Object.assign({ amount: amt, reason: clip(d.reason, 300) || 'Adjustment', key, mode: clip(d.mode, 40) || null, reverses: d.reverses || null, shiftDay: true, balanceBefore: r8(before), balanceAfter: Number(ta.balance) }, payoutOfAdjustment(d.adjustmentId) ? { payout: payoutOfAdjustment(d.adjustmentId) } : {}) });
      // payouts taken by balance adjustment (DECISIONS Dec 31): server/pte/payouts.js onEvent sees the engine's confirmation here
      return payoutHook(t, st, ev);
    }
    case 'PAYOUT_REQUESTED':
      st.set.ext_status = 'PAYOUT_REVIEW';
      return payoutHook(t, st, ev);
    case 'PAYOUT_APPROVED': {
      if ((st.set.ext_status || ta.ext_status) === 'PAYOUT_REVIEW') st.set.ext_status = 'ACTIVE';
      const before = Number(ta.balance);
      if (num(d.balanceAfter) !== null) { setBal(st, d.balanceAfter); await shiftDay(t, st, at, r8(Number(ta.balance) - before)); }
      const out = await payoutHook(t, st, ev);
      // the gross is now off our mirrored balance: bridge.preload adds a PTE payout back into the payout window's profit once this
      // cursor passes pte_payouts.ext_seq; a row the worker adopted from a GET (no sequence) gets it here
      if (typeof d.payoutId === 'string' && d.payoutId) await t.q("UPDATE pte_payouts SET ext_seq=COALESCE(ext_seq, $3) WHERE ext_payout_id=$1 AND acct_id=$2", [d.payoutId, ta.id, ev.sequence]);
      return out;
    }
    case 'PAYOUT_REJECTED':
      if ((st.set.ext_status || ta.ext_status) === 'PAYOUT_REVIEW') st.set.ext_status = 'ACTIVE';
      return payoutHook(t, st, ev);
    case 'RULE_BREACHED':
      if (!d.provisional) st.audits.push(['trade.pte_rule', { rule: clip(d.rule, 60), value: num(d.value), limit: num(d.limit), seq: ev.sequence }]);
      return;
    case 'DEFICIT_RECORDED':
      st.audits.push(['trade.pte_deficit', { deficit: num(d.deficit), seq: ev.sequence }]);
      st.after.push(() => deps.alert(`:warning: PTE recorded a deficit of ${usd(num(d.deficit) || 0)} on ${ev.accountId} (T${ta.id}).`));
      return;
    case 'RISK_UPDATED':
      return onRiskUpdated(t, st, ev, at);
    case 'RULES_SCHEDULED': case 'RULES_APPLIED': case 'RULES_CANCELLED': case 'RULES_REJECTED': case 'RULES_REPLAYED':
      st.audits.push(['trade.pte_rules', rulesMeta(ev)]);
      return handOff(t, st, ev, 'rules');
    case 'PERSONAL_LIMITS_CHANGED': case 'PERSONAL_LIMITS_REJECTED': case 'PERSONAL_LIMITS_UPDATED': case 'PERSONAL_LIMITS_REPLAYED':
      st.audits.push(['trade.pte_personal', personalMeta(ev)]);
      return handOff(t, st, ev, 'personal');
    case 'FUNDING_SKIPPED':
      st.audits.push(['trade.pte_funding_skipped', fundingSkippedMeta(ev)]);
      return;
    case 'PAYOUT_PAID': case 'PAYOUT_CANCELED':
      return payoutUnexpected(t, st, ev, at);
    case 'RISK_FLAG': {
      // normally sequence 0 (handleZero); one in the journal is saved the same way
      const why = await saveFlag(t, ev);
      if (why) st.audits.push(['trade.pte_bad_event', { type: 'RISK_FLAG', seq: ev.sequence, why }]);
      return;
    }
    default:
      // orders, cancels, triggers, marks, PHASE_STARTED, LIQUIDATED (named on its fill): cursor only. Types added later: cursor only,
      // logged once per type (status().unknownTypes)
      if (!QUIET.has(ev.type)) noteUnknown(ev, 'journal');
      return;
  }
}
async function payoutHook(t, st, ev) {
  const P = deps.payouts();
  if (P && typeof P.onEvent === 'function') await P.onEvent(t, st.ta, ev);
}
// A journal event we cannot read is never guessed at: audited, alerted, and passed over so the account does not stop
function badEvent(st, ev, why) {
  st.audits.push(['trade.pte_bad_event', { type: clip(ev.type, 60), seq: ev.sequence, why }]);
  st.after.push(() => deps.alert(`:warning: PTE ingest passed over ${ev.type} #${ev.sequence} on ${ev.accountId}: ${why}. Check the account against the engine.`));
}
// ---------- v1 event types (Platform API v1, gap report row D) ----------
// Journal events the v1 engine added. None of them changes the account's status. Each is audited on T<id> (staff can answer a
// trader later); the ones another lane owns are handed to that lane's module when it exists (handOff, evHooks):
//   RISK_UPDATED        onRiskUpdated(t, st, ev, at): a risk change with no business event; ev.risk is the RiskSnapshot (replace
//                       the whole object by sequence; keep the prior one when absent). Lane A fills it; until then cursor only.
//   RULES_SCHEDULED / RULES_APPLIED / RULES_CANCELLED / RULES_REJECTED / RULES_REPLAYED
//                       audit 'trade.pte_rules' (the decision and the changed config keys, scalar values before -> after; never the
//                       whole config), then evHooks.rules() onEvent(t, ta, ev) (server/pte/rulesedit.js, staff rule edits) when it
//                       exists. No trader email here: the staff rule edit lane decides what a change tells the trader.
//   PERSONAL_LIMITS_CHANGED / _REJECTED / _UPDATED / _REPLAYED
//                       audit 'trade.pte_personal' (version, current, pending, pause), then evHooks.personal() onEvent(t, ta, ev)
//                       (server/pte/personal.js, personal risk controls) when it exists.
//   FUNDING_SKIPPED     no balance change (skipped hours are never charged later): audit 'trade.pte_funding_skipped'.
//   PAYOUT_PAID / PAYOUT_CANCELED  the engine's separate settlement profile (FUNDEDSKY_V1), which we do not use (DECISIONS Dec 31).
//                       PAID mirrors the debit the engine made (balanceAfter; today's start moves with it, never a daily loss);
//                       CANCELED takes nothing. Both leave payout review, are audited 'trade.pte_payout_unexpected' and alerted.
//   BALANCE_ADJUSTED    (applyOne) also goes to payouts.onEvent, for payouts taken by balance adjustment; a payout's adjustment id
//                       (fs-pay-<id> or fs-pay-<id>:<suffix>) is marked payout: <id> in the 'adjusted' outbox data.
//   DAY_ROLLED          (applyOne) data.previousDay (daily totals v2) goes into the 'day_closed' data as engine; when complete and
//                       our tally of that day differs (realized, fees, funding by more than a cent, or the fill count):
//                       audit 'trade.pte_day_mismatch' and an alert. Our trade_days row is not rewritten.
//   RISK_FLAG           in the journal (normally sequence 0): saved to pte_flags as handleZero does.
//   other types         cursor only; a type not in QUIET is logged once per process and counted (status().unknownTypes).
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const usIso = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? new Date(Math.floor(n / 1000)).toISOString() : null; };
const optionalMod = (name) => { try { require.resolve(name); } catch (e) { return null; } return require(name); };
// Replaceable in tests (ingest._evHooks)
const evHooks = { rules: () => optionalMod('./rulesedit'), personal: () => optionalMod('./personal') };
async function handOff(t, st, ev, which) {
  const M = evHooks[which] ? evHooks[which]() : null;
  if (M && typeof M.onEvent === 'function') await M.onEvent(t, st.ta, ev);
}

// RISK_UPDATED: lane A (risk snapshot) applies ev.risk here, or for every event in applyTx and leaves this empty.
async function onRiskUpdated(t, st, ev, at) {
  return undefined;
}

// Config keys that differ between two flat configs: { key: [before, after] } for scalars, 'changed' for objects. At most 40 keys.
function configDiff(a, b) {
  if (!isPlain(a) || !isPlain(b)) return null;
  const scalar = (v) => v === null || v === undefined || ['string', 'number', 'boolean'].includes(typeof v);
  const out = {};
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].slice(0, 200)) {
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    const v = (x) => (x === undefined ? null : typeof x === 'string' ? clip(x, 80) : x);
    out[clip(k, 60)] = scalar(a[k]) && scalar(b[k]) ? [v(a[k]), v(b[k])] : 'changed';
    if (Object.keys(out).length >= 40) break;
  }
  return out;
}
function rulesMeta(ev) {
  const d = dataOf(ev);
  return { type: clip(ev.type, 40), requestId: clip(d.requestId, 64) || null, action: clip(d.action, 30) || null, rulesVersion: num(d.rulesVersion), expectedVersion: num(d.expectedVersion),
    scheduledRequestId: clip(d.scheduledRequestId, 64) || null, effectiveAt: usIso(d.effectiveUs), actor: clip(d.actor, 64) || null, byOperator: !!d.byOperator, automatic: !!d.automatic,
    migrateTerms: !!d.migrateTerms, code: clip(d.code, 60) || null, detail: clip(d.detail, 300) || null, reason: clip(d.reason, 300) || null,
    outcome: clip(d.outcome, 40) || null, originalSequence: num(d.originalSequence), changed: configDiff(d.previousConfig, d.config), event: clip(ev.eventId, 120) || null, seq: seqOf(ev) };
}
function limitsOf(x) {
  if (!isPlain(x)) return null;
  return { dailyLossAmount: num(x.dailyLossAmount), dailyProfitAmount: num(x.dailyProfitAmount), maxTradesPerDay: num(x.maxTradesPerDay), lockUntil: usIso(x.lockUntilUs), confirmOrderAmount: num(x.confirmOrderAmount) };
}
function personalMeta(ev) {
  const d = dataOf(ev); const s = isPlain(d.state) ? d.state : {};
  return { type: clip(ev.type, 40), requestId: clip(d.requestId, 64) || null, actor: clip(d.actor || s.actor, 64) || null, code: clip(d.code, 60) || null, detail: clip(d.detail, 300) || null,
    reason: clip(d.reason, 300) || null, version: num(s.version), current: limitsOf(s.current), pending: limitsOf(s.pending), effectiveAt: usIso(s.effectiveUs),
    pausedUntil: usIso(s.pausedUntilUs), pauseReason: clip(s.pauseReason, 120) || null, tradesToday: num(s.tradesToday),
    outcome: clip(d.outcome, 40) || null, originalSequence: num(d.originalSequence), event: clip(ev.eventId, 120) || null, seq: seqOf(ev) };
}
function fundingSkippedMeta(ev) {
  const d = dataOf(ev); const a = Number(d.fundingTsUs); const b = Number(d.throughTsUs);
  const hours = Number.isSafeInteger(a) && Number.isSafeInteger(b) && b >= a ? Math.floor((b - a) / 3600e6) + 1 : null;
  return { instrumentId: typeof d.instrumentId === 'string' ? (deps.ourId(d.instrumentId) || clip(d.instrumentId, 40)) : null, from: usIso(d.fundingTsUs), through: usIso(d.throughTsUs), hours, reason: clip(d.reason, 60) || null, seq: ev.sequence };
}
async function payoutUnexpected(t, st, ev, at) {
  const d = dataOf(ev); const ta = st.ta; const before = Number(ta.balance); const paid = ev.type === 'PAYOUT_PAID';
  if (['PAYOUT_REVIEW', 'AWAITING_PAYMENT'].includes(st.set.ext_status || ta.ext_status)) st.set.ext_status = 'ACTIVE';
  if (paid && num(d.balanceAfter) !== null) { setBal(st, d.balanceAfter); await shiftDay(t, st, at, r8(Number(ta.balance) - before)); }
  const pid = clip(d.payoutId, 64) || '(none)';
  st.audits.push(['trade.pte_payout_unexpected', { type: ev.type, payoutId: pid, paymentId: clip(d.paymentId, 64) || null, amount: num(d.amount), profit: num(d.profit), balanceBefore: r8(before), balanceAfter: paid ? num(d.balanceAfter) : null, reason: clip(d.reason, 300) || null, seq: ev.sequence }]);
  const taken = paid ? (num(d.balanceAfter) !== null ? 'The engine took ' + usd(Math.max(0, before - Number(ta.balance))) + ' off the simulated balance; our copy follows it.' : 'The engine says it debited the gross; it sent no balance.') : 'Nothing was deducted.';
  st.after.push(() => deps.alert(`:rotating_light: The trading engine reports ${ev.type} for payout ${pid} on ${ev.accountId} (T${ta.id}). FundedSky does not use the engine's payout settlement, so nobody here asked for this. ${taken} Check it.`));
  return payoutHook(t, st, ev);
}
// fs-pay-<id> or fs-pay-<id>:<suffix> (a payout's own balance adjustment, such as the credit back ':back') -> the payouts.id, else null
function payoutOfAdjustment(id) {
  const m = typeof id === 'string' && ids.valid(id) ? /^(fs-pay-[1-9][0-9]{0,15})(?::[A-Za-z0-9._-]{1,40})?$/.exec(id) : null;
  return m ? ids.parsePayout(m[1]) : null;
}
// DAY_ROLLED.data.previousDay (DayTotals) -> numbers, or null when absent (daily totals version 1)
const TOTALS = ['fills', 'closedTrades', 'realizedPnl', 'fees', 'grossProfit', 'grossLoss', 'funding', 'netPnl', 'netPnlWithFunding', 'closingBalance', 'balanceAdjustments', 'payoutDebits', 'balanceChange'];
function dayTotals(p) {
  if (!isPlain(p)) return null;
  const o = { tradingDay: num(p.tradingDay), complete: p.complete !== false };
  for (const k of TOTALS) o[k] = num(p[k]);
  return o;
}
// Our tally of the day just closed (trade_days row c) against the engine's; a difference is audited and alerted, never rewritten
function checkDayTotals(st, ev, c, E) {
  if (!E || !E.complete || !c) return;
  const pairs = [['realized', 'realizedPnl', 0.01], ['fees', 'fees', 0.01], ['funding', 'funding', 0.01], ['trades', 'fills', 0]];
  const diffs = {};
  for (const [ours, theirs, tol] of pairs) { const a = num(c[ours]); const b = E[theirs]; if (a !== null && b !== null && Math.abs(a - b) > tol + 1e-9) diffs[ours] = { ours: r8(a), engine: r8(b) }; }
  if (!Object.keys(diffs).length) return;
  st.audits.push(['trade.pte_day_mismatch', { day: String(c.day), tradingDay: E.tradingDay, diffs, seq: ev.sequence }]);
  st.after.push(() => deps.alert(`:warning: PTE day totals differ on ${ev.accountId} (T${st.ta.id}) for ${String(c.day)}: ${Object.entries(diffs).map(([k, v]) => k + ' ours ' + v.ours + ', engine ' + v.engine).join('; ')}. Check the account against the engine.`));
}
// A RISK_FLAG (no published schema: read defensively) -> pte_flags. flag_id is the engine's own flag id as text (Back Office reviews
// by it). The flag may be data or data.flag; the account is the event's, else data.accountId, else the first of data.accounts
// (strings or { accountId }). -> null when saved (or already there), else why not. q: a transaction or db.
async function saveFlag(q, ev) {
  const d = dataOf(ev); const f = isPlain(d.flag) ? d.flag : d;
  const raw = f.id != null ? f.id : f.flagId;
  if (raw == null || raw === '' || !['string', 'number'].includes(typeof raw)) return 'flag without an id';
  const accts = Array.isArray(f.accounts) ? f.accounts.map((x) => (typeof x === 'string' ? x : isPlain(x) && typeof x.accountId === 'string' ? x.accountId : null)).filter(Boolean) : [];
  const ext = [ev.accountId, f.accountId, accts[0]].find((x) => typeof x === 'string' && x.trim()) || null;
  const ta = ext && ids.valid(ext) ? await q.one('SELECT id FROM trade_accounts WHERE ext_id=$1', [ext]) : null;
  const kind = [f.detector, f.kind, f.type].find((x) => typeof x === 'string' && x) || '';
  const body = JSON.stringify(d);
  await q.q('INSERT INTO pte_flags(flag_id, ext_acct, acct_id, kind, data) VALUES($1,$2,$3,$4,$5) ON CONFLICT (flag_id) DO NOTHING',
    [clip(String(raw), 200), ext ? clip(ext, 64) : null, ta ? ta.id : null, clip(kind, 60), body.length <= 20000 ? body : JSON.stringify({ truncated: true, keys: Object.keys(d).slice(0, 50) })]);
  return null;
}
// Types we know and leave at cursor only (journal), or handle elsewhere (sequence 0)
const QUIET = new Set(['ORDER_ACCEPTED', 'ORDER_REJECTED', 'ORDER_TRIGGERED', 'ORDER_CANCELED', 'ORDER_REPLACED', 'REPLACE_REJECTED', 'CANCEL_REJECTED', 'CANCEL_REQUESTED',
  'COMMAND_REJECTED', 'MARK_APPLIED', 'PHASE_STARTED', 'LIQUIDATED', 'TRAILING_STOP_UPDATED', 'LEVERAGE_CHANGED', 'CHASE_REPRICED', 'PAYOUT_PREVIEW', 'PAYOUT_REPLAYED',
  'RULES_PREVIEW', 'PING', 'DAILY_REPORT']);
const unknownTypes = new Map(); // type -> { n, first, where }
function noteUnknown(ev, where) {
  const ty = clip(ev && ev.type, 60).replace(/[^A-Za-z0-9_.:-]/g, '?') || '?';
  const u = unknownTypes.get(ty);
  if (u) { u.n++; return; }
  if (unknownTypes.size >= 100) return;
  unknownTypes.set(ty, { n: 1, first: new Date().toISOString(), where });
  opts.log('[pte ingest] event type ' + ty + ' is not handled (' + where + ', seq ' + seqOf(ev) + '): passed over; logged once');
}
// A sequence-0 RULES_* / PERSONAL_LIMITS_* item (a refusal or a replay outside the journal) on one of our accounts: audit once by event id
async function zeroAccountAudit(ev, action, meta) {
  const acct = typeof ev.accountId === 'string' ? ev.accountId.trim() : '';
  const ta = acct && ids.valid(acct) ? await db.one('SELECT id, fs_account FROM trade_accounts WHERE ext_id=$1', [acct]) : null;
  if (!ta) return 'account is not ours';
  await db.q(`INSERT INTO audit(actor_id,action,target,meta) SELECT NULL,$1,$2,$3 WHERE $4::text IS NULL OR NOT EXISTS (SELECT 1 FROM audit WHERE action=$1 AND target=$2 AND meta->>'event'=$4)`,
    [action, 'T' + ta.id, JSON.stringify(Object.assign({ fsAccount: ta.fs_account || null, source: 'pte' }, meta)), meta.event || null]);
  return null;
}

// The entry price before a fill (trade history Open / Close): the last mirrored fill of that market, moved by its own size.
// A stock, index or commodity is looked up under its old id too (AAPL-PERP before XYZ-AAPL-PERP, instruments.aliases), so a
// position opened before the id changed still gets its entry.
async function entryOf(t, acctId, market, posBefore) {
  const p = await t.one('SELECT side, sz, px, pos_before, entry_before FROM trade_fills WHERE acct_id=$1 AND market = ANY($2::text[]) AND ext_seq IS NOT NULL ORDER BY ext_seq DESC LIMIT 1', [acctId, INS.aliases(market)]);
  if (!p || p.pos_before == null) return null;
  const pb = Number(p.pos_before); const s = (p.side === 'buy' ? 1 : -1) * Number(p.sz); const pa = r8(pb + s);
  if (!pa || Math.abs(pa - posBefore) > 1e-9) return null;
  if (!pb || Math.sign(pa) !== Math.sign(pb)) return Number(p.px);
  if (Math.sign(s) === Math.sign(pb)) return p.entry_before == null ? null : r8((Number(p.entry_before) * Math.abs(pb) + Number(p.px) * Math.abs(s)) / Math.abs(pa));
  return p.entry_before == null ? null : Number(p.entry_before);
}

// ---------- sequence-0 items ----------
const seenZero = new Map(); // eventId -> time (a webhook and the stream can both bring one)
async function handleZero(ev) {
  if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') return { done: true, error: 'not an event' };
  const id = clip(ev.eventId, 200);
  if (id && seenZero.has(id)) return { done: true, repeat: true };
  const d = dataOf(ev); let out = { done: true };
  switch (ev.type) {
    case 'TRADING_MODE_SET': {
      const k = typeof d.instrumentId === 'string' && d.instrumentId ? clip(d.instrumentId, 64) : '*';
      const v = { mode: clip(String(d.mode || '').replace(/^TRADING_/, ''), 20), byOperator: !!d.byOperator, automatic: !!d.automatic, reason: clip(d.reason, 300) || null, at: tsOf(ev).toISOString(), event: id || null };
      // A general restriction has an empty accountId (spec). One naming an account is never a platform-wide change: an account that
      // isn't ours is passed over; one of ours is only noted (its own journal, sequence > 0, changes the account).
      const acct = typeof ev.accountId === 'string' ? ev.accountId.trim() : '';
      if (acct) {
        const ta = ids.valid(acct) ? await db.one('SELECT id, fs_account FROM trade_accounts WHERE ext_id=$1', [acct]) : null;
        if (!ta) { out = { done: true, error: 'account is not ours' }; break; }
        await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'pte.trading_mode','pte',$1)", [JSON.stringify(Object.assign({ instrumentId: k, account: ta.id, scope: 'account' }, v))]);
        break;
      }
      await db.q("INSERT INTO kv(k,v) VALUES('pte.trading', jsonb_build_object($1::text, $2::jsonb)) ON CONFLICT (k) DO UPDATE SET v = kv.v || jsonb_build_object($1::text, $2::jsonb), updated_at=now()", [k, JSON.stringify(v)]);
      // the market status every engine account sees (server/pte/restrict.js reads kv pte.trading when the engine does not answer)
      try { deps.restrict().note(k, v); } catch (e) { opts.warn('[pte ingest] restriction note: ' + errMsg(e)); }
      await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'pte.trading_mode','pte',$1)", [JSON.stringify(Object.assign({ instrumentId: k }, v))]);
      break;
    }
    case 'RISK_FLAG': {
      // flag_id is the engine's own flag id as text: Back Office reviews by it (POST /v1/risk/flags/{id}/review). No published
      // schema: saveFlag reads it defensively.
      const why = await saveFlag(db, ev);
      if (why) out = { done: true, error: why };
      break;
    }
    case 'DAILY_REPORT': {
      // No published schema: kept as sent, unless it is very large (then its keys and reportUrl only)
      const body = JSON.stringify(d);
      const data = body.length <= 65536 ? d : { truncated: true, keys: Object.keys(d).slice(0, 50), reportUrl: typeof d.reportUrl === 'string' ? clip(d.reportUrl, 500) : null };
      await db.q("INSERT INTO kv(k,v) VALUES('pte.daily_report',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify({ at: tsOf(ev).toISOString(), event: id || null, data })]);
      break;
    }
    case 'PING':
      // Back Office Send Test: the last signed PING that reached us
      await db.q("INSERT INTO kv(k,v) VALUES('pte.webhook.ping',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify({ at: tsOf(ev).toISOString(), receivedAt: new Date().toISOString(), event: id || null })]);
      break;
    case 'RULES_SCHEDULED': case 'RULES_APPLIED': case 'RULES_CANCELLED': case 'RULES_REJECTED': case 'RULES_REPLAYED': {
      const why = await zeroAccountAudit(ev, 'trade.pte_rules', rulesMeta(ev));
      if (why) out = { done: true, error: why };
      break;
    }
    case 'PERSONAL_LIMITS_CHANGED': case 'PERSONAL_LIMITS_REJECTED': case 'PERSONAL_LIMITS_UPDATED': case 'PERSONAL_LIMITS_REPLAYED': {
      const why = await zeroAccountAudit(ev, 'trade.pte_personal', personalMeta(ev));
      if (why) out = { done: true, error: why };
      break;
    }
    default:
      // account-scoped refusals outside the journal (sequence 0) and types added later: nothing; a new type is logged once
      if (!QUIET.has(ev.type)) noteUnknown(ev, 'sequence 0');
      break;
  }
  if (id) { seenZero.set(id, Date.now()); if (seenZero.size > 5000) seenZero.delete(seenZero.keys().next().value); }
  return out;
}

// ---------- webhook inbox ----------
let sweeping = null;
// Rows with done_at IS NULL (or one row by eventId). A journal row is applied through its account's queue (REST fills anything
// before it) and marked done once the cursor covers it; sequence-0 rows are handled here. -> { done, waiting }
async function sweepInbox(o = {}) {
  if (sweeping && !o.eventId) return sweeping;
  const p = (async () => {
    const rows = await db.all(`SELECT id, event_id, type, account_id, seq, body, tries FROM pte_inbox WHERE done_at IS NULL ${o.eventId ? 'AND event_id=$2' : ''} ORDER BY id LIMIT $1`, o.eventId ? [200, String(o.eventId)] : [200]);
    let done = 0; let waiting = 0;
    const finish = async (r, err) => { await db.q('UPDATE pte_inbox SET done_at=now(), tries=tries+1, error=$2 WHERE id=$1 AND done_at IS NULL', [r.id, err ? clip(err, 300) : null]); done++; };
    const later = async (r, err) => { if ((r.tries || 0) + 1 >= opts.inboxMaxTries) return finish(r, 'Gave up: ' + err); waiting++; await db.q('UPDATE pte_inbox SET tries=tries+1, error=$2 WHERE id=$1 AND done_at IS NULL', [r.id, clip(err, 300)]); };
    for (const r of rows) {
      try {
        const ev = r.body && typeof r.body === 'object' ? r.body : {};
        const seq = r.seq == null ? seqOf(ev) : Number(r.seq);
        if (seq === 0) { const h = await handleZero(ev); await finish(r, h.error || null); continue; }
        if (seq === null || !r.account_id || !ids.valid(r.account_id)) { await finish(r, 'no account or sequence'); continue; }
        const cur = await cursorOf(r.account_id);
        if (cur === null) { await later(r, 'unknown account'); continue; }
        if (seq > cur) {
          if (!(wellFormed(ev) && ev.accountId === r.account_id && seqOf(ev) === seq)) { await finish(r, 'body is not a journal event'); continue; }
          const s = qOf(r.account_id); if (!s.pending.has(seq)) s.pending.set(seq, ev);
          try { await run(r.account_id, true); } catch (e) { /* recorded on the queue (failures, alert); the row waits */ }
        }
        const now = await cursorOf(r.account_id);
        if (now !== null && now >= seq) await finish(r, null); else await later(r, 'waiting for earlier events (cursor ' + now + ')');
      } catch (e) { await later(r, errMsg(e)).catch(() => {}); }
    }
    return { done, waiting };
  })();
  if (!o.eventId) sweeping = p.finally(() => { sweeping = null; });
  return p;
}

// server/pte/hook.js, after the 200: only the runner applies (another instance's row waits for the runner's sweep)
function kick(ev) {
  if (!leader || !running) return;
  const id = ev && typeof ev.eventId === 'string' ? ev.eventId : '';
  return db.job(() => (id ? sweepInbox({ eventId: id }) : sweepInbox())).catch((e) => opts.warn('[pte ingest] kick: ' + errMsg(e)));
}

// ---------- runner: lease, stream, follow list ----------
let lease = null; let stream = null; let streamStarted = false; const timers = []; let tickBusy = false; let startTimer = null;
const followed = new Set();
const refused = new Map(); // extId -> { n, nextAt, code }
const resubscribed = new Map(); // extId -> { n, at }: the count of the refusals before the last resubscribe

async function configured() { try { await deps.client().wsUrl(); return true; } catch (e) { return false; } }
async function tick() {
  if (tickBusy || !running) return;
  tickBusy = true;
  try {
    if (lease && lease.lost) resign('lease lost');
    if (!lease) {
      if (!(await configured())) return;
      const L = await deps.lease().acquire(LEASE_KEY, { staleSec: opts.leaseStaleSec, maxSec: 1e9 });
      if (!L) return;
      lease = L;
      try { await lead(); } catch (e) { resign('could not start: ' + errMsg(e)); throw e; }
    }
  } catch (e) { opts.warn('[pte ingest] runner: ' + errMsg(e)); } finally { tickBusy = false; }
}
async function lead() {
  leader = true;
  const client = deps.client();
  stream = deps.createStream({
    url: await client.wsUrl(),
    getToken: ({ force } = {}) => (client.tokenInfo ? client.tokenInfo(PLATFORM_AS, !!force) : client.token(PLATFORM_AS, !!force)),
    getCursors: async (list) => Object.fromEntries((await db.all("SELECT ext_id, ext_seq FROM trade_accounts WHERE ext_id = ANY($1) AND engine='pte'", [list])).map((r) => [r.ext_id, Number(r.ext_seq) || 0])),
    log: (s) => opts.log(s),
    // the platform subject's connection cap is shared with market.js's stream (server/pte/capacity.js sets the pool's limits)
    pool: 'platform'
  });
  streamStarted = false;
  stream.on('event', onStreamEvent);
  stream.on('warn', onWarn);
  stream.on('state', (s) => { if (s && s.state === 'closed' && s.reason && !/^(STOP|IDLE|TOKEN_REFRESH)$/.test(s.reason)) opts.log('[pte ingest] stream conn ' + s.conn + ' closed (' + s.reason + ')'); });
  opts.log('[pte ingest] runner started (lease ' + LEASE_KEY + ')');
  const every = (ms, fn) => { const h = setInterval(() => { if (leader) db.job(fn).catch((e) => opts.warn('[pte ingest] ' + errMsg(e))); }, ms); if (h.unref) h.unref(); timers.push(h); };
  every(opts.followEveryMs, followAll);
  every(opts.sweepEveryMs, () => sweepInbox());
  every(opts.retryTickMs, retryRefused);
  await followAll();
  await sweepInbox();
}
function resign(why) {
  if (!leader && !stream && !lease) return;
  opts.warn('[pte ingest] runner stopped: ' + why);
  leader = false;
  for (const h of timers) clearInterval(h);
  timers.length = 0;
  if (stream) { try { stream.stop(); } catch (e) { /* closing */ } }
  stream = null; streamStarted = false; followed.clear(); refused.clear(); resubscribed.clear();
  for (const s of Q.values()) { clearTimeout(s.timer); s.pending.clear(); }
  const L = lease; lease = null;
  if (L && !L.lost && L.release) L.release().catch(() => {});
}
// Every PTE account that can still produce events: not closed, or closed less than closedGraceMs ago (the fills that flatten a
// closed account come after ACCOUNT_CLOSED). Provisioning accounts too: until the engine has them the subscribe is refused and
// retried (retryRefused). The socket opens only once there is an account to follow.
async function followAll() {
  if (!stream) return;
  const rows = await db.all(`SELECT ext_id, ext_seq FROM trade_accounts WHERE engine='pte' AND ext_id IS NOT NULL
    AND (status <> 'closed' OR closed_at IS NULL OR closed_at > now() - make_interval(secs => $1)) ORDER BY id`, [opts.closedGraceMs / 1000]);
  const want = new Set();
  for (const r of rows) {
    if (!ids.valid(r.ext_id)) continue;
    want.add(r.ext_id);
    if (!followed.has(r.ext_id) && stream.follow(r.ext_id, Number(r.ext_seq) || 0)) followed.add(r.ext_id);
  }
  for (const id of [...followed]) if (!want.has(id)) { stream.unfollow(id); followed.delete(id); refused.delete(id); }
  if (followed.size && !streamStarted) { streamStarted = true; stream.start(); }
}
// An account was just opened on the engine (provision.js 'active'): follow it now instead of at the next followAll, and drop a
// refusal from a subscribe that came before the engine had it. Only the runner; another instance's followAll picks it up.
async function followNow(extId) {
  if (!leader || !stream || !ids.valid(extId)) return;
  const cur = await cursorOf(extId);
  if (cur === null || !stream) return;
  if (refused.delete(extId) && followed.delete(extId)) stream.unfollow(extId);
  if (!followed.has(extId) && stream.follow(extId, cur)) followed.add(extId);
  if (followed.size && !streamStarted) { streamStarted = true; stream.start(); }
}
const onActive = (a) => { db.job(() => followNow(a && a.extId)).catch((e) => opts.warn('[pte ingest] follow new account: ' + errMsg(e))); };
// How long after the n-th earlier refusal to try again. An account the engine does not have yet is normally there within seconds
// (newRetryMs); other refusals (limits, permissions) start at refusedBaseMs. Both then double up to refusedMaxMs.
function refusedWait(code, n) {
  const isNew = /^(NOT_FOUND|UNKNOWN_ACCOUNT)$/.test(String(code || ''));
  if (isNew && n < opts.newRetryMs.length) return opts.newRetryMs[n];
  return Math.min(opts.refusedMaxMs, opts.refusedBaseMs * 2 ** Math.min(10, isNew ? n - opts.newRetryMs.length : n));
}
function onStreamEvent(ev) {
  if (!leader || !wellFormed(ev)) return;
  // server/pte/live.js: the newest sequence seen per account, so a cached account read is trusted only while nothing newer came
  deps.seen(ev);
  if (ev.sequence === 0) { db.job(() => handleZero(ev)).catch((e) => opts.warn('[pte ingest] sequence-0 ' + ev.type + ': ' + errMsg(e))); return; }
  if (!followed.has(ev.accountId)) return;
  refused.delete(ev.accountId);
  push(ev);
}
const REFUSALS = /^(NOT_FOUND|UNKNOWN_ACCOUNT|FORBIDDEN|RATE_LIMITED|LIMIT|UNAUTHORIZED)$/;
function onWarn(w) {
  if (!w || !w.accountId || !followed.has(w.accountId) || !REFUSALS.test(String(w.code || ''))) {
    if (w && w.code && w.code !== 'GAP') opts.warn('[pte ingest] stream: ' + w.code + ' ' + clip(w.message, 200));
    return;
  }
  // a refusal straight after a resubscribe carries on the same count
  const last = resubscribed.get(w.accountId);
  const r = refused.get(w.accountId) || { n: last && Date.now() - last.at < opts.refusedBaseMs ? last.n : 0 };
  resubscribed.delete(w.accountId);
  r.code = w.code; r.nextAt = Date.now() + refusedWait(r.code, r.n);
  refused.set(w.accountId, r);
  opts.warn('[pte ingest] subscribe refused for ' + w.accountId + ' (' + w.code + '); retry in ' + Math.round((r.nextAt - Date.now()) / 1000) + ' s');
}
// Accounts refused at subscribe: read their journal over REST (that also tells whether the engine has them yet), then subscribe
// again from the new cursor. Another refusal comes back through onWarn with a longer wait.
async function retryRefused() {
  if (!stream) return;
  for (const [id, r] of [...refused]) {
    if (Date.now() < r.nextAt || !followed.has(id)) continue;
    try {
      await catchUp(id);
      const cur = await cursorOf(id);
      refused.delete(id); resubscribed.set(id, { n: r.n + 1, at: Date.now() });
      stream.unfollow(id); followed.delete(id);
      if (cur !== null && stream.follow(id, cur)) followed.add(id);
    } catch (e) {
      r.n++; r.nextAt = Date.now() + refusedWait(r.code, r.n);
      if (e && e.code !== 'NOT_FOUND' && e.code !== 'UNKNOWN_ACCOUNT') opts.warn('[pte ingest] ' + id + ' retry: ' + errMsg(e));
    }
  }
}

function start() {
  if (running) return;
  running = true;
  deps.provision().on('active', onActive);
  startTimer = setInterval(() => db.job(tick).catch(() => {}), opts.leaseEveryMs); if (startTimer.unref) startTimer.unref();
  const h = setTimeout(() => db.job(tick).catch(() => {}), 2000); if (h.unref) h.unref();
}
async function stop() {
  running = false;
  deps.provision().off('active', onActive);
  clearInterval(startTimer); startTimer = null;
  resign('shutdown');
  await Promise.allSettled([...Q.values()].map((s) => s.running).filter(Boolean));
}
// 'conn:generation' while the stream has a confirmed subscription for the account on this instance (server/pte/ws.js liveness),
// else null (not the runner, not followed, reconnecting). server/pte/live.js reads it.
function streamLive(extId) { return leader && stream && followed.has(extId) && !refused.has(extId) ? stream.liveness(extId) : null; }
function status() {
  return {
    running, leader, stream: stream ? stream.status() : [], followed: followed.size,
    refused: [...refused].map(([id, r]) => ({ id, code: r.code, retryAt: new Date(r.nextAt).toISOString(), tries: r.n })),
    failing: [...Q].filter(([, s]) => s.fails).map(([id, s]) => ({ id, tries: s.fails, error: s.lastError })),
    held: [...Q].filter(([, s]) => s.pending.size).map(([id, s]) => ({ id, events: s.pending.size })),
    unknownTypes: [...unknownTypes].map(([type, u]) => ({ type, events: u.n, first: u.first, where: u.where }))
  };
}
// Tests: act as the runner without a lease or a stream (apply, catchUp, sweepInbox, kick)
function _lead(v) { leader = !!v; running = !!v; }
function _reset() { resign('reset'); for (const s of Q.values()) clearTimeout(s.timer); Q.clear(); seenZero.clear(); unknownTypes.clear(); leader = false; running = false; }

module.exports = { start, stop, kick, status, streamLive, events, apply, catchUp, repair, sweepInbox, handleZero, push, run, configure, breachMsg, LEASE_KEY, opts,
  onRiskUpdated, dayTotals, payoutOfAdjustment, configDiff, _line: { lineState, trackLine, engineLine }, _evHooks: evHooks, _unknownTypes: unknownTypes,
  _lead, _reset, _queues: Q, _followAll: followAll, _onStreamEvent: onStreamEvent, _onWarn: onWarn, _retryRefused: retryRefused, _followNow: followNow, _refusedWait: refusedWait, _tick: tick, _refused: refused, _followed: followed };

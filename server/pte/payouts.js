'use strict';
// Payouts on Paper Trading Engine (PTE) accounts (plan /tmp/team/pte/plan.md 1.6, lane 13). Money: reviewer sign-off before deploy.
//
// What stays ours (unchanged for engine 'fs' and 'pte' alike): eligibility (rules.payoutQuote / trade/payquote.js is the only check),
// KYC, risk holds, the monthly limit, the split (accounts are opened with profitShareRate "1", so the engine's amount is the gross and
// our ledger applies 80/90 %, Split Boost, Fee Back), the payouts table, and the USDC send (Rise, key 'fs-' + payouts.code).
// What the engine does: takes the gross off the simulated balance when it approves (PAYOUT_APPROVED), and keeps its own record.
//
// One payouts row <-> one pte_payouts row <-> one engine payoutId 'fs-pay-<payouts.id>' (ids.payout), sent with the same body on every
// try, so a retry is a replay (200, replayed:true) and never a second payout.
//
// Flow (core.js is not changed; server/trade/bridge.js sends engine 'pte' rows here, see "Wiring" below):
//   request   core.requestPayout -> payRun -> withFs (this file) -> hold(): pte_payouts row 'sending' in the payout's transaction (no
//             network call inside a transaction) -> lockSync(): trade_accounts.pay_lock set, so the proxy refuses new exposure.
//             After commit the worker cancels the account's open engine orders and POSTs the payout -> 'review' (account PAYOUT_REVIEW).
//   approve   core.reviewPayout 'approve' -> worker POSTs .../review {approve:true} with the reviewer token staff:<payouts.reviewed_by>
//             -> PAYOUT_APPROVED -> 'approved' -> PUT trading CLOSE_ONLY ("Payout <code> waiting to be paid"): the engine ends
//             PAYOUT_REVIEW at approval, our pay lock lasts until the money is sent.
//   send      sendGate(): Rise / Mark Sent only once the engine's approval is confirmed (status 'approved'), so money never leaves for
//             a payout the engine did not deduct. Engine events never start a send: the only settlement is core 'pay' with the
//             payout's own key (settleKey ties it to tenant/account/payoutId).
//   paid      the worker PUTs trading OPEN (only if the engine still shows our CLOSE_ONLY), then clears pay_lock (lockSync).
//   deny      before the engine decided: review {approve:false}. After the engine approved (a failed send then denied): the gross is
//   cancel    credited back once (balance adjustment '<payoutId>:back', COUNT_AS_PROFIT, so it is profit again), then OPEN as above.
//   refused   an engine refusal at request (OPEN_POSITIONS, NO_PROFIT, ACCOUNT_LOCKED, ...): 'failed', a 'payout' alert and an audit
//             row; nothing was deducted, staff deny it. sendGate keeps it from being sent.
//
// Pay lock (controller, Dec 27 2026: the Back Office API refuses OPEN on an engine account while pay_lock is set): pay_lock is the open
// payout's code from the request, and stays set after the payout is final for as long as the engine account is CLOSE_ONLY for it
// (pte.payout.close_only recorded, pte.payout.open not yet). The reopen step sets OPEN on the engine first, then clears pay_lock in a
// transaction; the trader's "Trading resumed" notice goes then. A payout denied or cancelled here while the engine still has it open
// (sending or review) also keeps pay_lock until the engine accepts the rejection (or the request is dropped); unlock() then clears it
// and the notice goes once. If the engine keeps refusing the rejection, the lock stays and staff see it in Finance (stuckRejections).
//
// The worker is state driven: each step reads the payouts row and the engine (GET payouts first, by id) and does only what is missing,
// so a crash, a timeout (uncertain), a 202 or a repeated approval just runs the same step again. Steps that have no pte_payouts
// status of their own (CLOSE_ONLY, OPEN, the credit back) are recorded as audit rows on the payout code (pte.payout.*), which is
// also the trail staff read. Engine decisions arriving on the journal (server/pte/ingest.js) go through onEvent(): forward only,
// never a change to our payouts row (an engine-side decision we did not ask for is alerted for staff instead).
//
// Wiring other lanes do (bridge.js is lane 9's file):
//   bridge.withFs(fsId, fn)        -> payouts.withFs for an engine 'pte' trade account (engine.withFs refuses them)
//   bridge.holdIn(t, ta, p, actor) -> payouts.hold;  bridge.releaseIn -> payouts.release;  bridge.payLockSync -> payouts.lockSync
//   core.sendCheck (or flows.riseSend + Mark Sent) -> payouts.sendGate(c, p): a non-empty sentence refuses the send
//   ingest.js: PAYOUT_* journal events -> payouts.onEvent(t, ta, ev) inside its transaction
//   boot: payouts.start() (one cheap query every 10 s while there are no PTE payouts; single runner by lease)

const db = require('../db');
const ids = require('./ids');
const { bad } = require('../util');
const U = () => require('../util');

const pte = () => require('./client');
const core = () => require('../core');
const I = () => require('../integrations');

const r2 = (x) => Math.round(Number(x) * 100) / 100;
const dec2 = (x) => r2(x).toFixed(2);
const money = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PLATFORM_AS = { role: 'platform', subject: ids.PLATFORM };
const isPte = (ta) => !!ta && ta.engine === 'pte';
// our payout statuses: the engine should have approved it (YES) or should not pay it (NO)
const YES = ['approved', 'failed', 'paid'];
const NO = ['denied', 'cancelled'];
const PAY_WORD = { paid: 'sent', denied: 'not approved', cancelled: 'cancelled' };
// engine errors worth trying again later (nothing decided): the row keeps its status and last_error
const RETRY = new Set(['NOT_CONFIGURED', 'TIMEOUT', 'NETWORK', 'RATE_LIMITED', 'INTERNAL', 'BAD_RESPONSE', 'UNAUTHORIZED', 'AUTH_FAILED', 'TRADING_HALTED', 'OPEN_ORDERS', 'CANCEL_PENDING', 'FEED_NOT_LIVE']);
const retryable = (e) => !!e && (e.uncertain || RETRY.has(e.code) || (e.status >= 500));
// a final payout the engine account is still held for (the lock stays until the engine lets go of it):
//   - approved on the engine and still CLOSE_ONLY for it (until the reopen step), or
//   - denied or cancelled here while the engine still has it open (sending or review, PAYOUT_REVIEW there): until the engine accepts
//     the rejection (or the request is dropped before it reached the engine), so the trader is not told "Trading resumed" too early
const HELD = `SELECT p.code FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id
  WHERE x.acct_id=$1 AND (
    (x.status='approved'
      AND EXISTS (SELECT 1 FROM audit a WHERE a.target=p.code AND a.action='pte.payout.close_only')
      AND NOT EXISTS (SELECT 1 FROM audit a WHERE a.target=p.code AND a.action='pte.payout.open'))
    OR (x.status IN ('sending','review') AND p.status IN ('denied','cancelled')))
  ORDER BY x.id DESC LIMIT 1`;

// ---------- in the payout's transaction (core.payRun) ----------
// fn(t, ta, fs, positions) with the PTE trade account locked first, then the FundedSky account (the same lock order as engine.withFs).
// Positions live on the engine (the payout quote reads the mirror). After the commit the worker is kicked.
async function withFs(fsId, fn) {
  const out = await db.tx(async (t) => {
    const ta = await t.one('SELECT * FROM trade_accounts WHERE fs_account=$1 FOR UPDATE', [String(fsId || '')]);
    if (!ta) bad('That account has no trade account.', 404);
    if (!isPte(ta)) bad('This account does not trade on the new trading engine.', 409);
    const fs = await t.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [ta.fs_account]);
    return fn(t, ta, fs, []);
  });
  kick();
  return out;
}

// The request's "hold" (bridge.holdIn): nothing leaves the balance yet (the engine deducts on approval). Queues the engine request,
// same body on every try. -> { balance } (the balance once it is approved: payouts.balance_after, the payout window's base) | { dup }
async function hold(t, ta, p) {
  if (!isPte(ta)) bad('This account does not trade on the new trading engine.', 409);
  if (!ta.ext_id || ta.status !== 'active') bad('This account is not ready on the trading engine yet. Nothing was requested; try again shortly.', 409);
  const gross = r2(p.gross);
  if (!(gross > 0)) bad('The payout amount must be above zero.');
  const xp = ids.payout(p.id);
  const body = { payoutId: xp, amount: dec2(gross) };
  const row = await t.one('INSERT INTO pte_payouts(payout_id, ext_payout_id, acct_id, ext_acct, amount, body) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (payout_id) DO NOTHING RETURNING id', [p.id, xp, ta.id, ta.ext_id, gross, JSON.stringify(body)]);
  if (!row) return { dup: true, balance: r2(ta.balance) };
  return { balance: r2(+ta.balance - gross), queued: row.id };
}

// bridge.releaseIn (a deny or a cancel): the worker reads the payout's new status after the commit and rejects it on the engine, or
// credits the gross back if the engine had already approved it. Nothing to do in the transaction.
async function release(t, ta, p) {
  const x = await t.one('SELECT id, status FROM pte_payouts WHERE payout_id=$1', [p.id]);
  if (!x) { console.error(`[pte] payout ${p.code}: nothing was queued for the engine, nothing to release`); return { none: true }; }
  return { queued: x.id, status: x.status };
}

// bridge.payLockSync for a PTE account: the same contract, audit rows and texts as the FundedSky Trade lock. pay_lock = the code of
// the account's open payout; else of a final payout the engine account is still CLOSE_ONLY for (HELD); else NULL. Orders live on the
// engine, so they are cancelled by the worker before the request is sent (cancelled is 0 here; the worker audits and tells the count).
async function lockSync(t, ta, o = {}) {
  if (!ta || !ta.fs_account) return { locked: false, changed: false, cancelled: 0 };
  const open = await t.one('SELECT code FROM payouts WHERE account_id=$1 AND status = ANY($2) ORDER BY id LIMIT 1', [ta.fs_account, core().OPEN_PAY]);
  const held = open ? null : await t.one(HELD, [ta.id]);
  const want = open ? open.code : held ? held.code : null;
  const had = ta.pay_lock || null;
  kick(250);
  if (want === had) return { locked: !!want, code: want, changed: false, cancelled: 0, held: !!held };
  await t.q('UPDATE trade_accounts SET pay_lock=$2 WHERE id=$1', [ta.id, want]);
  ta.pay_lock = want;
  const was = had && !want ? await t.one('SELECT status FROM payouts WHERE code=$1', [had]) : null;
  await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [o.actor || null, want ? 'trade.pay_lock' : 'trade.pay_unlock', 'T' + ta.id,
    JSON.stringify({ fsAccount: ta.fs_account, payout: want || had, from: want && had ? had : undefined, status: was ? was.status : undefined, engine: 'pte', held: held ? true : undefined, by: o.why || 'payout' })]);
  if (want && !had && o.why === 'sweep') {
    await core().notify(t, ta.user_id, `Trading paused on ${ta.fs_account}`, `Payout ${want} is being reviewed. Trading on ${ta.fs_account} is paused until the payout is sent or not approved, or you cancel the request.`, 'payouts');
  }
  if (!want && o.why !== 'sweep') {
    const w = PAY_WORD[was && was.status] || (was && was.status) || 'closed';
    await core().notify(t, ta.user_id, `Trading resumed on ${ta.fs_account}`, `Payout ${had} was ${w}, so you can trade on this account again.`, 'account?acct=' + ta.fs_account);
  }
  return { locked: !!want, code: want, changed: true, cancelled: 0, from: had, held: !!held };
}

// ---------- before money leaves ----------
// The engine refused our review call (review(): 409 ACCOUNT_LOCKED, ...) and that is still the row's last answer: x = pte_payouts, p = payouts.
// The worker keeps trying with a backoff (sweep); staff see "Engine Refused Approval" in Finance (admin.js: payouts[].eng).
const REVIEW_REFUSED = `(x.status='review' AND x.last_error IS NOT NULL AND EXISTS (SELECT 1 FROM audit ra WHERE ra.target=p.code AND ra.action='pte.payout.review_refused' AND x.last_error LIKE (ra.meta->>'code') || ':%'))`;
// '' when the payout may be sent; otherwise a staff sentence. Only PTE payouts are gated: the engine must have confirmed the approval.
// core.reviewPayout uses it for Mark Sent, Mark Failed and Retry alike (the trader is told nothing about sending before "Approved").
async function sendGate(c, p) {
  const q = c || db;
  const x = await q.one(`SELECT x.status, x.last_error, ${REVIEW_REFUSED} AS refused FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id WHERE x.payout_id=$1`, [p.id]);
  if (!x) {
    const ta = await q.one('SELECT engine FROM trade_accounts WHERE fs_account=$1', [String(p.account_id || '')]);
    return isPte(ta) ? 'This payout was never placed on the trading engine, so it cannot be sent. Deny it instead.' : '';
  }
  if (x.status === 'approved') return '';
  if (x.status === 'rejected') return 'The trading engine rejected this payout, so it cannot be sent. Deny it instead.';
  if (x.status === 'failed') return `The trading engine refused this payout${x.last_error ? ` (${x.last_error})` : ''}, so it cannot be sent. Deny it instead.`;
  if (x.refused) return `The trading engine refused the approval (${x.last_error}). We try again every few minutes; it cannot be sent until the engine confirms it. Fix the account on the trading engine, or deny the payout.`;
  return 'The trading engine has not confirmed the approval yet. Wait a few seconds, then try again.';
}
// Back Office (admin.js, Finance): payouts denied or cancelled here whose rejection the engine refused, so the engine still has them
// open (REQUESTED). The worker keeps trying (sweep backoff); staff see them listed until the engine accepts. -> [{ code, status, account, err }]
async function stuckRejections() {
  return (await db.all(`SELECT p.code, p.status, p.account_id AS account, x.last_error AS err FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id
    WHERE p.status IN ('denied','cancelled') AND ${REVIEW_REFUSED} ORDER BY x.id LIMIT 100`)).map((r) => ({ code: r.code, status: r.status, account: r.account, err: r.err }));
}
// Back Office (admin.js Finance lists): per payout id, where the engine has it, for payouts on engine accounts only.
// -> { [payoutId]: { ok, st: 'approved'|'waiting'|'refused'|'rejected'|'failed'|'none', err } }
async function gateStates(ids) {
  const list = (ids || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!list.length) return {};
  const rows = await db.all(`SELECT p.id, x.status, x.last_error, ${REVIEW_REFUSED} AS refused, t.engine
    FROM payouts p LEFT JOIN pte_payouts x ON x.payout_id=p.id LEFT JOIN trade_accounts t ON t.fs_account=p.account_id WHERE p.id = ANY($1::int[]) AND (x.id IS NOT NULL OR t.engine='pte')`, [list]);
  const out = {};
  for (const r of rows) {
    const st = !r.status ? 'none' : r.status === 'approved' ? 'approved' : r.status === 'rejected' ? 'rejected' : r.status === 'failed' ? 'failed' : r.refused ? 'refused' : 'waiting';
    out[r.id] = { ok: st === 'approved', st, err: st === 'approved' || st === 'waiting' ? null : (r.last_error || null) };
  }
  return out;
}

// The settlement key per tenant, account and payout id (engine guide section 7). One payouts row per engine payoutId, so this and the
// Rise key 'fs-<payouts.code>' name the same single settlement; it is written on the approval's audit row.
function settleKey(tenantId, x) { return `pte:${tenantId || '-'}:${x.ext_acct}:${x.ext_payout_id}`; }
async function tenant() { try { const c = await I().cfg('pte'); return (c && c.tenantId) || ''; } catch (e) { return ''; } }

// core.requestPayout, before its transaction: how many positions the FundedSky account has open on the engine (trade_positions is not
// mirrored for engine accounts). 0 for an account that does not trade on the engine; throws a plain refusal when the engine cannot be
// read, so a payout is never requested on an account that may still hold a position (the engine would refuse it: OPEN_POSITIONS).
async function openPositions(fsId) {
  const ta = await db.one('SELECT engine, ext_id, status FROM trade_accounts WHERE fs_account=$1', [String(fsId || '')]);
  if (!isPte(ta) || !ta.ext_id) return 0;
  let r;
  try { r = await pte().call('GET', `/v1/accounts/${ta.ext_id}`, { as: PLATFORM_AS }); } catch (e) {
    console.error(`[pte] payout request on ${fsId}: positions not readable: ${why(e)}`);
    bad('We could not check your open positions on the trading platform. Nothing was requested; try again in a minute.', 503);
  }
  const list = r && r.data && Array.isArray(r.data.positions) ? r.data.positions : null;
  if (!list) bad('We could not check your open positions on the trading platform. Nothing was requested; try again in a minute.', 503);
  return list.filter((p) => p && Number(p.qty) !== 0 && Number.isFinite(Number(p.qty))).length;
}

// ---------- state ----------
// forward-only moves: an older answer (a replay, a late journal event) never takes a row back
const FROM = { review: ['sending', 'failed'], approved: ['sending', 'failed', 'review'], rejected: ['sending', 'failed', 'review'], failed: ['sending'] };
async function move(q, id, to, set = {}) {
  const cols = Object.keys(set);
  const sql = `UPDATE pte_payouts SET status=$2, updated_at=now()${'last_error' in set ? '' : ', last_error=NULL'}${cols.map((k, i) => `, ${k}=$${i + 4}`).join('')}${to === 'approved' || to === 'rejected' ? ', decided_at=COALESCE(decided_at, now())' : ''} WHERE id=$1 AND status = ANY($3) RETURNING *`;
  return q.one(sql, [id, to, FROM[to], ...cols.map((k) => set[k])]);
}
const note = (id, why) => db.q('UPDATE pte_payouts SET last_error=$2, updated_at=now() WHERE id=$1', [id, String(why || '').slice(0, 300)]);
const audit = (q, actor, action, code, meta) => q.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, action, code, JSON.stringify(meta || {})]);
async function markers(code) { return new Set((await db.all("SELECT action FROM audit WHERE target=$1 AND action LIKE 'pte.payout.%'", [code])).map((r) => r.action)); }
function alert(text, data) { setImmediate(() => { try { I().alert('payout', text, data); } catch (e) { console.error('[pte] payout alert', e.message); } }); }
const why = (e) => `${e.code || 'ERROR'}: ${e.message}`;

async function load(id) {
  return db.one(`SELECT x.*, p.code, p.status AS pstatus, p.reviewed_by, p.user_id, p.account_id, p.amount AS pamount, p.method AS pmethod, p.fee_refund AS pfee_refund, t.status AS tstatus, t.closed_reason, t.pay_lock, t.engine
    FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id JOIN trade_accounts t ON t.id=x.acct_id WHERE x.id=$1`, [id]);
}
// the engine's record of this payout (GET, retried by the client), or null
async function find(x) {
  const r = await pte().call('GET', `/v1/accounts/${x.ext_acct}/payouts`, { as: PLATFORM_AS });
  const list = Array.isArray(r.data) ? r.data : [];
  return { ep: list.find((y) => y && y.payoutId === x.ext_payout_id) || null, list };
}
const ENGINE_TO = { REQUESTED: 'review', APPROVED: 'approved', REJECTED: 'rejected' };
const EVENT_TO = { PAYOUT_REQUESTED: 'review', PAYOUT_APPROVED: 'approved', PAYOUT_REJECTED: 'rejected' };

// The engine said where the payout is (a Payout record or a PAYOUT_* event): move the row, audit the move once (the move's winner)
async function adopt(q, x, to, o = {}) {
  const set = {};
  if (o.seq != null && Number.isFinite(Number(o.seq)) && to !== 'review') set.ext_seq = Number(o.seq);
  if (o.reason && to === 'rejected') set.reason = String(o.reason).slice(0, 300);
  if (to === 'approved' && x.reviewed_by) set.reviewer_id = x.reviewed_by;
  const m = await move(q, x.id, to, set);
  if (!m) return null;
  const meta = { engine: 'pte', payoutId: x.ext_payout_id, account: x.ext_acct, amount: Number(x.amount), via: o.via || 'engine', seq: o.seq != null ? Number(o.seq) : undefined, reviewer: o.reviewer || undefined, replayed: o.replayed || undefined };
  if (to === 'approved') meta.settleKey = settleKey(await tenant(), x);
  if (to === 'rejected' && o.reason) meta.reason = String(o.reason).slice(0, 300);
  await audit(q, null, { review: 'pte.payout.sent', approved: 'pte.payout.approved', rejected: 'pte.payout.rejected' }[to], x.code, meta);
  // the engine's amount must be the gross (profitShareRate "1"): the split is ours. Anything else is a config error worth a person
  if (o.profit != null && r2(o.profit) !== r2(x.amount)) alert(`:warning: Payout ${x.code}: the trading engine has ${money(o.profit)} for it, we sent ${money(x.amount)}. Check the account's engine settings before sending.`, { payout: x.code, engine: 'pte', profit: Number(o.profit), amount: Number(x.amount) });
  if (o.share != null && Number(o.share) !== 1) alert(`:warning: Payout ${x.code}: the trading engine applied a ${o.share} profit share; FundedSky accounts must be opened with profitShareRate 1 (the split is in our ledger).`, { payout: x.code, engine: 'pte', shareRate: String(o.share) });
  return m;
}
const adoptPayout = (x, ep, via, replayed) => (ENGINE_TO[ep.status] ? adopt(db, x, ENGINE_TO[ep.status], { via, reason: ep.reason, reviewer: ep.reviewer, profit: ep.profit, replayed }) : null);

// ---------- engine steps (after the commit; each one safe to repeat) ----------
async function cancelOrders(x) {
  const r = await pte().call('GET', `/v1/accounts/${x.ext_acct}/orders`, { as: PLATFORM_AS, query: { status: 'OPEN', limit: 1000 } });
  const open = (Array.isArray(r.data) ? r.data : []).filter((o) => o && o.status === 'OPEN' && ids.valid(o.clientOrderId));
  let n = 0;
  for (const o of open) {
    try { await pte().call('DELETE', `/v1/accounts/${x.ext_acct}/orders/${o.clientOrderId}`, { as: PLATFORM_AS, read: false }); n++; } catch (e) {
      // already gone or already being cancelled: fine; anything else stops the request until the next try
      if (!['UNKNOWN_ORDER', 'CANCEL_PENDING', 'NOT_FOUND'].includes(e.code)) throw e;
    }
  }
  return n;
}

async function send(x) {
  const n = await cancelOrders(x);
  if (n > 0) {
    await audit(db, null, 'pte.payout.orders_cancelled', x.code, { engine: 'pte', account: x.ext_acct, cancelled: n });
    await db.tx((c) => core().notify(c, x.user_id, `Orders cancelled on ${x.account_id}`, `${n} waiting ${n === 1 ? 'order was' : 'orders were'} cancelled because payout ${x.code} is being reviewed. Trading is paused until the payout is sent or not approved, or you cancel the request.`, 'payouts')).catch((e) => console.error('[pte] payout notify', e.message));
    // the engine cancels after its short delay: the request goes on the next try
    await note(x.id, `Waiting for ${n} engine order${n === 1 ? '' : 's'} to be cancelled`);
    kick(1000);
    return { step: 'cancelling', cancelled: n };
  }
  let r;
  try {
    r = await pte().call('POST', `/v1/accounts/${x.ext_acct}/payouts`, { as: PLATFORM_AS, body: x.body, read: false });
  } catch (e) {
    if (e.code === 'PAYOUT_PENDING' || e.code === 'DUPLICATE_PAYOUT_ID') {
      // the same id, already there (read lag or an earlier try that did land): reconcile by id
      const f = await find(x);
      if (f.ep) { await adoptPayout(x, f.ep, 'reconcile'); return { step: 'reconciled', engine: f.ep.status }; }
      const other = f.list.find((y) => y && y.status === 'REQUESTED');
      if (!other) { await note(x.id, why(e) + ' (not visible yet; will check again)'); return { step: 'retry', code: e.code }; }
    }
    if (retryable(e)) throw e;
    return refuse(x, e);
  }
  if (r.pending) { await note(x.id, 'The engine recorded the request; waiting for its outcome'); return { step: 'pending' }; }
  const d = r.data || {};
  if (r.replayed && d.payout) { await adoptPayout(x, d.payout, 'replay', true); return { step: 'replayed', engine: d.payout.status }; }
  const ev = d.event;
  if (ev && ev.type === 'PAYOUT_REQUESTED' && ev.data && ev.data.payoutId === x.ext_payout_id) {
    await adopt(db, x, 'review', { via: 'request', seq: ev.sequence, profit: ev.data.profit, share: ev.data.shareRate });
    return { step: 'sent' };
  }
  // an answer we cannot read: look the payout up by id next time
  await note(x.id, 'Unexpected answer to the payout request; will check by id');
  return { step: 'retry' };
}

// an engine refusal at request time: nothing was deducted; staff decide (deny gives nothing back on the engine, there is nothing)
async function refuse(x, e) {
  const m = await move(db, x.id, 'failed', { last_error: why(e).slice(0, 300) });
  if (!m) return { step: 'raced' };
  await audit(db, null, 'pte.payout.refused', x.code, { engine: 'pte', account: x.ext_acct, code: e.code, detail: e.detail || undefined });
  // a request still waiting for review is cancelled with the trader told why, and the pay lock lifts (core.engineRefused); one staff
  // already approved stays for staff to deny (core refuses approving or sending a refused payout)
  let cancelled = null;
  try { cancelled = await core().engineRefused(x.code, e.code); } catch (err) { console.error(`[pte] payout ${x.code}: cancel after the engine refusal failed: ${err.message}`); }
  alert(`:x: Payout ${x.code} was refused by the trading engine (${e.code}: ${e.message}). Nothing was taken from the account. ${cancelled ? 'It was cancelled and the trader was told; trading is open again.' : 'Deny it in Risk, Payouts.'}`, { payout: x.code, engine: 'pte', status: 'refused', code: e.code, cancelled: !!cancelled });
  return { step: 'refused', code: e.code, cancelled: !!cancelled };
}

async function review(x, approve) {
  const as = x.reviewed_by ? { role: 'reviewer', subject: ids.staff(x.reviewed_by) } : PLATFORM_AS;
  const body = { approve, reason: approve ? `Approved by FundedSky (${x.code})` : (x.pstatus === 'cancelled' ? 'Cancelled by the trader' : `Not approved by FundedSky (${x.code})`) };
  let r;
  try {
    r = await pte().call('POST', `/v1/accounts/${x.ext_acct}/payouts/${x.ext_payout_id}/review`, { as, body, read: false });
  } catch (e) {
    // already decided (a repeated approval, or the engine decided on its own): reconcile by id
    if (e.code === 'UNKNOWN_PAYOUT' || e.code === 'DUPLICATE_PAYOUT_ID') {
      const f = await find(x);
      if (f.ep && f.ep.status !== 'REQUESTED') { await adoptPayout(x, f.ep, 'reconcile'); return { step: 'reconciled', engine: f.ep.status }; }
    }
    if (retryable(e) || e.code === 'UNKNOWN_PAYOUT') throw e;
    await note(x.id, why(e));
    // one audit row per refusal code and direction (REVIEW_REFUSED reads it); one staff alert per direction (an approval, then a
    // rejection after staff deny it, are two different problems). sweep backs off before the next try.
    const first = await db.tx(async (c) => {
      const had = await c.all("SELECT meta->>'code' AS code, meta->>'approve' AS approve FROM audit WHERE target=$1 AND action='pte.payout.review_refused'", [x.code]);
      if (!had.some((h) => h.code === String(e.code) && h.approve === String(approve))) await audit(c, null, 'pte.payout.review_refused', x.code, { engine: 'pte', account: x.ext_acct, code: String(e.code), approve, payout: x.pstatus, detail: String(e.message || '').slice(0, 200) });
      return !had.some((h) => h.approve === String(approve));
    });
    if (first) alert(approve
      ? `:warning: Payout ${x.code}: the trading engine refused the approval (${e.code}: ${e.message}). It will not be sent until the engine confirms it; FundedSky tries again every few minutes.`
      : `:warning: Payout ${x.code} is ${x.pstatus} here, but the trading engine refused the rejection (${e.code}: ${e.message}), so the engine still has the payout open and the account may stay in payout review there. FundedSky tries again every few minutes; check the account in Trading Engine.`, { payout: x.code, engine: 'pte', code: e.code, approve });
    return { step: 'review_refused', code: e.code };
  }
  if (r.pending) { await note(x.id, 'The engine recorded the decision; waiting for its outcome'); return { step: 'pending' }; }
  const ev = r.data && r.data.event;
  const to = ev && ev.data && ev.data.payoutId === x.ext_payout_id ? EVENT_TO[ev.type] : null;
  if (!to || to === 'review') { await note(x.id, 'Unexpected answer to the review; will check by id'); return { step: 'retry' }; }
  await adopt(db, x, to, { via: 'review', seq: ev.sequence, reason: ev.data.reason, reviewer: ev.data.reviewer });
  return { step: to };
}

async function closeOnly(x) {
  const reason = `Payout ${x.code} waiting to be paid`;
  const r = await pte().call('PUT', `/v1/accounts/${x.ext_acct}/trading`, { as: PLATFORM_AS, body: { mode: 'CLOSE_ONLY', reason }, read: false });
  if (r.pending) { await note(x.id, 'Close-only recorded by the engine; confirming'); return { step: 'pending' }; }
  await audit(db, null, 'pte.payout.close_only', x.code, { engine: 'pte', account: x.ext_acct, reason });
  return { step: 'close_only' };
}

// A denied or cancelled payout the engine has let go of (rejected, dropped, refused, or approved and given back without CLOSE_ONLY):
// the pay lock it held is cleared under the payout locks (lockSync), which sends the trader's "Trading resumed" notice once.
async function unlock(x) {
  const lock = await withFs(x.account_id, (t, ta) => lockSync(t, ta, { why: 'engine_rejected' }));
  return { step: 'unlocked', unlocked: !lock.locked };
}

// Back to OPEN once the payout is final (only if the engine still shows our CLOSE_ONLY), then pay_lock is cleared under the payout
// locks (lockSync: no open payout and nothing HELD any more), which tells the trader.
async function reopen(x) {
  // another payout on the account is open (requested after this one was final): it holds the lock; this one reopens after it
  if (x.pay_lock && x.pay_lock !== x.code) return { step: 'waiting_other', other: x.pay_lock };
  let skip = null;
  if (['breached', 'closed', 'passed', 'liquidated'].includes(x.tstatus)) skip = 'account is ' + x.tstatus;
  // a staff or risk pause is not ours to lift (the mirror keeps the engine's reason in closed_reason)
  else if (x.tstatus === 'paused' && !String(x.closed_reason || '').includes(x.code)) skip = 'account is paused by staff';
  if (!skip) {
    const a = await pte().call('GET', `/v1/accounts/${x.ext_acct}`, { as: PLATFORM_AS });
    const mode = a.data && a.data.tradingMode && a.data.tradingMode.platform;
    if (a.data && ['CLOSED', 'FAILED', 'PASSED'].includes(a.data.status)) skip = 'engine account is ' + a.data.status;
    else if (mode !== 'CLOSE_ONLY') skip = 'engine mode is ' + (mode || 'unknown');
  }
  if (!skip) {
    const r = await pte().call('PUT', `/v1/accounts/${x.ext_acct}/trading`, { as: PLATFORM_AS, body: { mode: 'OPEN', reason: `Payout ${x.code} ${PAY_WORD[x.pstatus] || 'closed'}` }, read: false });
    if (r.pending) { await note(x.id, 'Reopen recorded by the engine; confirming'); return { step: 'pending' }; }
  }
  const lock = await withFs(x.account_id, async (t, ta) => {
    await audit(t, null, 'pte.payout.open', x.code, { engine: 'pte', account: x.ext_acct, skipped: skip || undefined, payout: x.pstatus });
    return lockSync(t, ta, { why: 'engine_open' });
  });
  return { step: skip ? 'open_skipped' : 'open', skipped: skip || undefined, unlocked: !lock.locked };
}

// The trader is told "approved" (payok email, bell, dashboard) only now, once the engine has approved and deducted it (owner, Dec 27
// 2026): core.reviewPayout skips both for engine accounts, and server/trader.js shows the payout as still in review until then. Once
// per payout: the marker audit row is written with the bell in one transaction, the email goes after the commit.
async function tell(x) {
  const told = await db.tx(async (c) => {
    const p = await c.one('SELECT id, status FROM payouts WHERE id=$1 FOR UPDATE', [x.payout_id]);
    if (!p || p.status !== 'approved') return false;
    if (await c.one("SELECT 1 FROM audit WHERE target=$1 AND action='pte.payout.told'", [x.code])) return false;
    await audit(c, null, 'pte.payout.told', x.code, { engine: 'pte', account: x.ext_acct, payoutId: x.ext_payout_id });
    await core().notify(c, x.user_id, `Payout ${x.code} approved`, `${U().money(x.pamount)} is being sent to ${x.pmethod}.`, 'payouts');
    return true;
  });
  if (told) require('../mail').t('payok', x.user_id, { amount: U().money(x.pamount), method: x.pmethod, url: require('../auth').BASE() + '/app#payouts', payout: x.code, fee_refund: Number(x.pfee_refund) || '' });
  return { step: 'told', told };
}

// The engine approved (deducted) a payout we then did not pay: the gross goes back once, as profit (the deduction was profit)
async function giveBack(x) {
  const adjustmentId = x.ext_payout_id + ':back';
  const meta = { engine: 'pte', account: x.ext_acct, adjustmentId, amount: Number(x.amount), mode: 'COUNT_AS_PROFIT', payout: x.pstatus };
  try {
    const r = await pte().call('POST', `/v1/accounts/${x.ext_acct}/balance-adjustments`, { as: PLATFORM_AS, body: { adjustmentId, amount: dec2(x.amount), mode: 'COUNT_AS_PROFIT', reason: `Payout ${x.code} ${PAY_WORD[x.pstatus] || 'closed'}; amount returned` }, read: false });
    if (r.pending) { await note(x.id, 'Return recorded by the engine; confirming'); return { step: 'pending' }; }
  } catch (e) {
    if (e.code !== 'DUPLICATE_ADJUSTMENT_ID') {
      if (!retryable(e)) alert(`:warning: Payout ${x.code} was ${PAY_WORD[x.pstatus]} after the trading engine took ${money(x.amount)} off ${x.ext_acct}, and returning it failed (${e.code}: ${e.message}). Will retry; check the account balance.`, { payout: x.code, engine: 'pte', code: e.code });
      throw e;
    }
    meta.already = true;
  }
  await audit(db, null, 'pte.payout.returned', x.code, meta);
  return { step: 'returned' };
}

async function mismatch(x, what) {
  await audit(db, null, 'pte.payout.mismatch', x.code, { engine: 'pte', account: x.ext_acct, engineStatus: x.status, payout: x.pstatus, what });
  alert(`:rotating_light: Payout ${x.code}: ${what}. Check it before anything is sent.`, { payout: x.code, engine: 'pte', status: x.pstatus, engineStatus: x.status });
  return { step: 'mismatch' };
}

// One payout: do the next missing step, then look again (a few steps per call at most)
async function syncOne(id, depth = 0) {
  const x = await load(id);
  if (!x) return { none: true };
  if (!isPte(x)) return { step: 'not_pte' };
  const P = x.pstatus;
  const M = await markers(x.code);
  const again = async (r) => (depth < 4 && r && ['reconciled', 'replayed', 'sent', 'approved', 'rejected', 'close_only', 'returned', 'told', 'dropped'].includes(r.step) ? syncOne(id, depth + 1) : r);
  // denied or cancelled here, the engine no longer has it open, and its pay lock is still set (HELD no longer applies)
  const letGo = NO.includes(P) && x.pay_lock === x.code && x.status !== 'sending' && x.status !== 'review';
  try {
    if (x.status === 'sending') {
      const f = await find(x);
      if (f.ep) { await adoptPayout(x, f.ep, 'reconcile'); return again({ step: 'reconciled' }); }
      if (NO.includes(P)) {
        await move(db, x.id, 'rejected', { reason: 'Closed before it reached the trading engine' });
        await audit(db, null, 'pte.payout.dropped', x.code, { engine: 'pte', account: x.ext_acct, payout: P });
        return again({ step: 'dropped' });
      }
      return again(await send(x));
    }
    if (x.status === 'review') {
      if (P === 'requested') return { step: 'waiting' };
      return again(await review(x, YES.includes(P)));
    }
    if (x.status === 'approved') {
      if (P === 'requested') return M.has('pte.payout.mismatch') ? { step: 'waiting' } : mismatch(x, 'the trading engine approved it before FundedSky did');
      if (P === 'approved' && !M.has('pte.payout.told')) return again(await tell(x));
      if (P === 'approved' || P === 'failed') return M.has('pte.payout.close_only') ? { step: 'locked' } : again(await closeOnly(x));
      if (NO.includes(P) && !M.has('pte.payout.returned')) return again(await giveBack(x));
      if (M.has('pte.payout.close_only') && !M.has('pte.payout.open')) return await reopen(x);
      if (letGo) return await unlock(x);
      return { step: 'done' };
    }
    if (x.status === 'rejected' && YES.includes(P) && !M.has('pte.payout.mismatch')) return mismatch(x, `the trading engine rejected it${x.reason ? ` (${x.reason})` : ''} but it is ${P} here`);
    if (letGo) return await unlock(x);
    return { step: 'done' };
  } catch (e) {
    if (!(e && e.name === 'HttpError' && e.code)) throw e;
    await note(x.id, why(e));
    return { step: 'retry', code: e.code };
  }
}

// ---------- journal events (server/pte/ingest.js, inside its transaction) ----------
// PAYOUT_REQUESTED / PAYOUT_APPROVED / PAYOUT_REJECTED on account ta: moves pte_payouts forward (never our payouts row). -> null for
// other events; { unknown } for a payout that is not ours; { payout, status, moved }.
async function onEvent(t, ta, ev) {
  const to = ev && EVENT_TO[ev.type];
  if (!to) return null;
  const d = ev.data || {};
  const pid = String(d.payoutId || '');
  const x = ids.parsePayout(pid) ? await t.one('SELECT x.*, p.code, p.status AS pstatus, p.reviewed_by FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id WHERE x.ext_payout_id=$1 FOR UPDATE OF x', [pid]) : null;
  if (!x || !ta || String(x.acct_id) !== String(ta.id)) {
    await audit(t, null, 'pte.payout.unknown', ta ? 'T' + ta.id : String(ev.accountId || '').slice(0, 64), { engine: 'pte', account: ev.accountId || null, payoutId: pid.slice(0, 64), type: ev.type, seq: ev.sequence });
    alert(`:rotating_light: The trading engine reports ${ev.type} for payout id ${pid.slice(0, 64) || '(none)'} on ${ev.accountId || 'an account'}, which FundedSky did not request. Check it.`, { engine: 'pte', type: ev.type, account: ev.accountId || null });
    return { unknown: true };
  }
  const m = await adopt(t, x, to, { via: 'journal', seq: ev.sequence, reason: d.reason, reviewer: d.reviewer, profit: to === 'review' ? d.profit : undefined, share: to === 'review' ? d.shareRate : undefined });
  kick(250);
  return { payout: x.payout_id, code: x.code, status: m ? to : x.status, moved: !!m };
}

// ---------- worker ----------
const AUD = (a) => `EXISTS (SELECT 1 FROM audit a WHERE a.target=p.code AND a.action='${a}')`;
const DUE = `SELECT x.id FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id
  WHERE x.status='sending'
     OR (x.status='review' AND p.status <> 'requested')
     OR (x.status='approved' AND (
          (p.status='requested' AND NOT ${AUD('pte.payout.mismatch')})
       OR (p.status IN ('approved','failed') AND NOT ${AUD('pte.payout.close_only')})
       OR (p.status='approved' AND NOT ${AUD('pte.payout.told')})
       OR (p.status IN ('denied','cancelled') AND NOT ${AUD('pte.payout.returned')})
       OR (p.status IN ('paid','denied','cancelled') AND ${AUD('pte.payout.close_only')} AND NOT ${AUD('pte.payout.open')})))
     OR (x.status='rejected' AND p.status IN ('approved','failed','paid') AND NOT ${AUD('pte.payout.mismatch')})
     OR (x.status IN ('approved','rejected','failed') AND p.status IN ('denied','cancelled')
          AND EXISTS (SELECT 1 FROM trade_accounts t WHERE t.id=x.acct_id AND t.pay_lock=p.code))
  ORDER BY x.id LIMIT 200`;
const backoff = new Map();
let running = null; let rerun = false; let timer = null; let iv = null; let stopped = false;
const opts = { everyMs: 10000, lease: true };

async function sweep() {
  /* nothing to do (and no lease write or audit scan) while no account runs on the engine */
  if (!(await db.one("SELECT 1 FROM trade_accounts WHERE engine='pte' LIMIT 1"))) return { skipped: 'no engine accounts' };
  const L = opts.lease ? await require('../lease').acquire('pte.payouts', { staleSec: 120 }) : null;
  if (opts.lease && !L) return { skipped: 'lease' };
  const out = { done: 0, results: [] };
  try {
    const rows = await db.all(DUE);
    const now = Date.now();
    for (const r of rows) {
      const b = backoff.get(r.id);
      if (b && b.at > now) continue;
      let res;
      try { res = await syncOne(r.id); } catch (e) { console.error(`[pte] payout row ${r.id}: ${(e && e.message) || e}`); res = { step: 'error' }; }
      // backoff (2 s doubling, at most 5 min) for anything that did not move: a retryable error, or an engine refusal of our review
      if (res && (res.step === 'retry' || res.step === 'error' || res.step === 'review_refused')) { const n = b ? b.n + 1 : 0; backoff.set(r.id, { n, at: now + Math.min(300000, 2000 * 2 ** n) }); } else backoff.delete(r.id);
      out.results.push(Object.assign({ id: r.id }, res)); out.done++;
    }
  } finally { if (L) await L.release(); }
  return out;
}
// run soon (debounced, one at a time in this process; across instances by lease). Does nothing until start().
function kick(ms = 0) {
  if (stopped || !iv) return;
  if (running) { rerun = true; return; }
  if (timer) return;
  timer = setTimeout(() => { timer = null; run(); }, ms);
  if (timer.unref) timer.unref();
}
function run() {
  if (running || stopped) return running;
  running = (db.job ? db.job(() => sweep()) : sweep()).catch((e) => console.error('[pte] payouts sweep', e.message)).finally(() => { running = null; if (rerun && !stopped) { rerun = false; kick(0); } });
  return running;
}
function start(o = {}) {
  Object.assign(opts, o);
  stopped = false;
  if (iv) return;
  iv = setInterval(run, opts.everyMs);
  if (iv.unref) iv.unref();
  kick(2000);
}
function stop() { stopped = true; if (iv) clearInterval(iv); iv = null; if (timer) clearTimeout(timer); timer = null; return (running || Promise.resolve()).catch(() => {}); }

module.exports = { openPositions, isPte, withFs, hold, release, lockSync, sendGate, gateStates, stuckRejections, settleKey, onEvent, syncOne, sweep, kick, start, stop, _opts: opts, _backoff: backoff };

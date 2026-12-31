'use strict';
// Payouts on Paper Trading Engine (PTE) accounts, taken by balance adjustment (owner Dec 31 2026, docs/company/DECISIONS.md "Roman's
// Platform API v1"). Money: reviewer sign-off before deploy.
//
// What stays ours (unchanged for engine 'fs' and 'pte' alike): eligibility (rules.payoutQuote / trade/payquote.js is the only check),
// KYC, risk holds, the monthly limit, the split (80/90 %, Split Boost, Fee Back), the payouts table, and the USDC send (Rise, key
// 'fs-' + payouts.code). The engine's own payouts (POST /payouts, the FUNDEDSKY_V1 profile) are not used: accounts are opened with
// payoutsEnabled false (server/pte/config.js), and a PAYOUT_* event on one of our accounts is alerted as unexpected.
//
// The debit: one balance adjustment per payout, adjustmentId 'fs-pay-<payouts.id>' (ids.payout), amount -gross, mode PAYOUT_MODE,
// sent once through server/pte/adjust.js (intent -> posting -> applied | refused | conflict; after posting only lookups in the
// account's journal, so a timeout, a 202 or DUPLICATE_ADJUSTMENT_ID is settled by reading BALANCE_ADJUSTED, never by sending again).
// A deny or cancel reverses it once: 'fs-pay-<id>:back' with reverses 'fs-pay-<id>' (no amount or mode, the guide's reversal).
//
// Why COUNT_AS_PROFIT (Platform API v1 guide, "Balance adjustments" and "Closed balance drawdown"): KEEP_LIMITS and SCALE_LIMITS are
// capital changes. They move initialBalance, the working peak and the attained floor with the amount, so on a funded
// CLOSED_BALANCE_TRAILING account locked at 100,000 a 2,000 debit takes the max loss line to 98,000: a payout would move the line
// down (owner Dec 29 2026: it never does). COUNT_AS_PROFIT is not a capital change: initialBalance, the limit base, the peak and the
// floor stay; balance and profit go down by the gross, which is what a payout is (the next payout's profit base is right, and a payout
// can never take equity to the line: the engine refuses a debit that does not leave equity strictly above it, as payquote keeps $1).
// Every mode moves the day's opening values with the amount, so the debit and its reversal are never a daily gain or loss. Payouts only
// exist on funded accounts; an evaluation never gets one (hold refuses it). Open questions for the engine team: see the lane report.
//
// One payouts row <-> one pte_payouts row (status below) <-> one debit 'fs-pay-<id>' (+ at most one reversal ':back').
//   sending   queued at request (in core.requestPayout's transaction, nothing sent yet); the worker cancels the account's open engine
//             orders, then sends the debit
//   approved  the engine took the gross off (BALANCE_ADJUSTED for 'fs-pay-<id>'; ext_seq = its journal sequence). The name is the one
//             core.js, trader.js, admin.js and reconcile.js read as "the engine has deducted it": sendGate lets money go only now
//   failed    the engine refused the debit (INVALID_ADJUSTMENT, INSUFFICIENT_MARGIN, TRADING_HALTED, ...): nothing was taken; a request
//             still waiting for review is cancelled with the trader told (core.engineRefused)
//   rejected  closed (denied or cancelled) before the debit was sent: nothing was taken
//   review    the old engine-payout flow (before Dec 31); never written now, alerted as a mismatch if found
//
// Flow (core.js unchanged; server/trade/bridge.js sends engine 'pte' rows here):
//   request   core.requestPayout -> payRun -> withFs -> hold(): the pte_payouts row, in the payout's transaction (no network call inside
//             a transaction) -> lockSync(): trade_accounts.pay_lock set, so the proxy refuses new exposure at once.
//             After commit the worker: cancel open engine orders -> DEBIT FIRST (v1 refuses debits while trading is halted) -> 'approved'
//             -> PUT trading CLOSE_ONLY ("Payout <code>: trading paused ...") until the payout is paid, denied or cancelled.
//   approve   core.reviewPayout 'approve': no engine call (the decision is ours). The trader is told "Approved" (tell) once our approval
//             and the engine's debit are both there (owner Dec 27 2026: never before the engine deducted it).
//   send      sendGate(): Rise / Mark Sent only once the debit is confirmed (status 'approved'). Engine events never start a send.
//   paid      the worker PUTs trading OPEN (only if the engine still shows our CLOSE_ONLY), then clears pay_lock (lockSync).
//   deny      the reversal 'fs-pay-<id>:back' first (a credit, never blocked by CLOSE_ONLY), then OPEN as above; before the debit was
//   cancel    sent: dropped ('rejected'), nothing to give back. The trader hears "Trading resumed" only after the money is back.
//
// Pay lock (controller, Dec 27 2026: the Back Office API refuses OPEN on an engine account while pay_lock is set): pay_lock is the open
// payout's code from the request, and stays set after the payout is final while the engine still holds it for this payout (HELD): the
// debit taken and not yet given back (denied or cancelled), the debit still on its way (sending), or the account CLOSE_ONLY for it
// (pte.payout.close_only recorded, pte.payout.open not yet). reopen() sets OPEN on the engine first, then clears pay_lock.
//
// The worker is state driven: each step reads the payouts row, the adjustment records (adjust.load) and the engine, and does only what
// is missing, so a crash, a timeout or a repeated decision just runs the same step again. Steps without a pte_payouts status of their
// own (CLOSE_ONLY, OPEN, the reversal, the "approved" notice) are audit rows on the payout code (pte.payout.*), the trail staff read.
// The debit's BALANCE_ADJUSTED arriving on the journal (server/pte/ingest.js) goes through onEvent(): forward only.
//
// Wiring (bridge.js):
//   bridge.withFs(fsId, fn)        -> payouts.withFs for an engine 'pte' trade account (engine.withFs refuses them)
//   bridge.holdIn(t, ta, p, actor) -> payouts.hold;  bridge.releaseIn -> payouts.release;  bridge.payLockSync -> payouts.lockSync
//   core.sendCheck (or flows.riseSend + Mark Sent) -> payouts.sendGate(c, p): a non-empty sentence refuses the send
//   ingest.js: BALANCE_ADJUSTED and PAYOUT_* journal events -> payouts.onEvent(t, ta, ev) inside its transaction
//   boot: payouts.start() (one cheap query every 10 s while there are no PTE payouts; single runner by lease)

const db = require('../db');
const ids = require('./ids');
const { bad } = require('../util');
const U = () => require('../util');

const pte = () => require('./client');
const core = () => require('../core');
const I = () => require('../integrations');
const ADJ = () => require('./adjust');

const r2 = (x) => Math.round(Number(x) * 100) / 100;
const money = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PLATFORM_AS = { role: 'platform', subject: ids.PLATFORM };
const isPte = (ta) => !!ta && ta.engine === 'pte';
// The debit's mode (header: "Why COUNT_AS_PROFIT"). Saved with each adjustment intent, so a later change never alters one in flight.
const PAYOUT_MODE = 'COUNT_AS_PROFIT';
// the payout's two adjustments: the debit at request and, on a deny or cancel, its reversal
const debitId = (x) => x.ext_payout_id;
const backId = (x) => x.ext_payout_id + ':back';
// our payout statuses that must not be paid: the debit is dropped or reversed
const NO = ['denied', 'cancelled'];
const PAY_WORD = { paid: 'sent', denied: 'not approved', cancelled: 'cancelled' };
const RETURNED = (code) => `EXISTS (SELECT 1 FROM audit a WHERE a.target=${code} AND a.action='pte.payout.returned')`;
// a final payout the engine account is still held for (the lock stays until the engine lets go of it):
//   - the debit taken and the payout denied or cancelled, the reversal not confirmed yet (the money is not back), or
//   - the debit taken and the account CLOSE_ONLY for it, until the reopen step, or
//   - denied or cancelled while the debit is still on its way (sending): until it is dropped, or lands and is given back
const HELD = `SELECT p.code FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id
  WHERE x.acct_id=$1 AND (
    (x.status='approved' AND p.status IN ('denied','cancelled') AND NOT ${RETURNED('p.code')})
    OR (x.status='approved'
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

// The request's hold (bridge.holdIn): queues the debit for the worker (sent after the commit, orders cancelled first). Funded accounts
// only: an evaluation never pays out, so no payout adjustment can touch its target or loss lines.
// -> { balance } (the balance once the debit lands: payouts.balance_after, the payout window's base) | { dup }
async function hold(t, ta, p) {
  if (!isPte(ta)) bad('This account does not trade on the new trading engine.', 409);
  if (!ta.ext_id || ta.status !== 'active') bad('This account is not ready on the trading engine yet. Nothing was requested; try again shortly.', 409);
  if (ta.kind !== 'funded') bad('Payouts are only available on funded accounts.', 409);
  const gross = r2(p.gross);
  if (!(gross > 0)) bad('The payout amount must be above zero.');
  const xp = ids.payout(p.id);
  const body = { adjustmentId: xp, amount: (-gross).toFixed(2), mode: PAYOUT_MODE, reason: `Payout ${p.code} requested` };
  const row = await t.one('INSERT INTO pte_payouts(payout_id, ext_payout_id, acct_id, ext_acct, amount, body) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (payout_id) DO NOTHING RETURNING id', [p.id, xp, ta.id, ta.ext_id, gross, JSON.stringify(body)]);
  if (!row) return { dup: true, balance: r2(ta.balance) };
  return { balance: r2(+ta.balance - gross), queued: row.id };
}

// bridge.releaseIn (a deny or a cancel): the worker reads the payout's new status after the commit and drops the debit (not sent yet)
// or reverses it (taken). Nothing to do in the transaction.
async function release(t, ta, p) {
  const x = await t.one('SELECT id, status FROM pte_payouts WHERE payout_id=$1', [p.id]);
  if (!x) { console.error(`[pte] payout ${p.code}: nothing was queued for the engine, nothing to release`); return { none: true }; }
  return { queued: x.id, status: x.status };
}

// bridge.payLockSync for a PTE account: the same contract, audit rows and texts as the SkyX lock. pay_lock = the code of
// the account's open payout; else of a final payout the engine still holds for (HELD); else NULL. Orders live on the
// engine, so they are cancelled by the worker before the debit is sent (cancelled is 0 here; the worker audits and tells the count).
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
// '' when the payout may be sent; otherwise a staff sentence. Only PTE payouts are gated: the engine must have taken the gross off.
// core.reviewPayout uses it for Mark Sent, Mark Failed and Retry alike (the trader is told nothing about sending before "Approved").
async function sendGate(c, p) {
  const q = c || db;
  const x = await q.one('SELECT x.status, x.last_error FROM pte_payouts x WHERE x.payout_id=$1', [p.id]);
  if (!x) {
    const ta = await q.one('SELECT engine FROM trade_accounts WHERE fs_account=$1', [String(p.account_id || '')]);
    return isPte(ta) ? 'This payout was never placed on the trading engine, so it cannot be sent. Deny it instead.' : '';
  }
  if (x.status === 'approved') return '';
  if (x.status === 'rejected') return 'This payout was closed before it was taken off the trading account, so it cannot be sent. Deny it instead.';
  if (x.status === 'failed') return `The trading engine refused to take this payout off the account${x.last_error ? ` (${x.last_error})` : ''}, so it cannot be sent. Deny it instead.`;
  if (x.status === 'review') return 'This payout went through the trading engine\'s own payout flow, which FundedSky no longer uses. Check the account in Trading Engine before anything is sent.';
  return 'The trading engine has not confirmed taking this payout off the account yet. Wait a few seconds, then try again.';
}
// Back Office (admin.js, Finance): payouts denied or cancelled here whose reversal the engine refused, so the gross is still off the
// engine account. The worker keeps trying (sweep backoff); staff see them listed until it goes through. -> [{ code, status, account, err }]
async function stuckRejections() {
  return (await db.all(`SELECT p.code, p.status, p.account_id AS account, x.last_error AS err FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id
    WHERE p.status IN ('denied','cancelled') AND x.status='approved' AND NOT ${RETURNED('p.code')}
      AND EXISTS (SELECT 1 FROM audit ra WHERE ra.target=p.code AND ra.action='pte.payout.return_refused') ORDER BY x.id LIMIT 100`)).map((r) => ({ code: r.code, status: r.status, account: r.account, err: r.err }));
}
// Back Office (admin.js Finance lists): per payout id, where the engine has it, for payouts on engine accounts only.
// -> { [payoutId]: { ok, st: 'approved'|'waiting'|'refused'|'rejected'|'failed'|'none', err } } ('refused': an old-flow row)
async function gateStates(list0) {
  const list = (list0 || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!list.length) return {};
  const rows = await db.all(`SELECT p.id, x.status, x.last_error, t.engine
    FROM payouts p LEFT JOIN pte_payouts x ON x.payout_id=p.id LEFT JOIN trade_accounts t ON t.fs_account=p.account_id WHERE p.id = ANY($1::int[]) AND (x.id IS NOT NULL OR t.engine='pte')`, [list]);
  const out = {};
  for (const r of rows) {
    const st = !r.status ? 'none' : r.status === 'approved' ? 'approved' : r.status === 'rejected' ? 'rejected' : r.status === 'failed' ? 'failed' : r.status === 'review' ? 'refused' : 'waiting';
    out[r.id] = { ok: st === 'approved', st, err: st === 'approved' || st === 'waiting' ? null : (r.last_error || null) };
  }
  return out;
}

// The settlement key per tenant, account and payout id (engine guide section 7). One payouts row per debit id, so this and the
// Rise key 'fs-<payouts.code>' name the same single settlement; it is written on the debit's audit row.
function settleKey(tenantId, x) { return `pte:${tenantId || '-'}:${x.ext_acct}:${x.ext_payout_id}`; }
async function tenant() { try { const c = await I().cfg('pte'); return (c && c.tenantId) || ''; } catch (e) { return ''; } }

// core.requestPayout, before its transaction: how many positions the FundedSky account has open on the engine (trade_positions is not
// mirrored for engine accounts). 0 for an account that does not trade on the engine; throws a plain refusal when the engine cannot be
// read, so a payout is never requested on an account that may still hold a position.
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
// forward-only moves: an older answer (a late journal event) never takes a row back
const FROM = { approved: ['sending', 'failed', 'review'], rejected: ['sending'], failed: ['sending'] };
async function move(q, id, to, set = {}) {
  const cols = Object.keys(set);
  const sql = `UPDATE pte_payouts SET status=$2, updated_at=now()${'last_error' in set ? '' : ', last_error=NULL'}${cols.map((k, i) => `, ${k}=$${i + 4}`).join('')}${to === 'approved' || to === 'rejected' ? ', decided_at=COALESCE(decided_at, now())' : ''} WHERE id=$1 AND status = ANY($3) RETURNING *`;
  return q.one(sql, [id, to, FROM[to], ...cols.map((k) => set[k])]);
}
const note = (id, w) => db.q('UPDATE pte_payouts SET last_error=$2, updated_at=now() WHERE id=$1', [id, String(w || '').slice(0, 300)]);
const audit = (q, actor, action, code, meta) => q.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, action, code, JSON.stringify(meta || {})]);
async function markers(code) { return new Set((await db.all("SELECT action FROM audit WHERE target=$1 AND action LIKE 'pte.payout.%'", [code])).map((r) => r.action)); }
function alert(text, data) { setImmediate(() => { try { I().alert('payout', text, data); } catch (e) { console.error('[pte] payout alert', e.message); } }); }
const why = (e) => `${e.code || 'ERROR'}: ${e.message}`;

async function load(id) {
  return db.one(`SELECT x.*, p.code, p.status AS pstatus, p.reviewed_by, p.user_id, p.account_id, p.amount AS pamount, p.method AS pmethod, p.fee_refund AS pfee_refund, t.status AS tstatus, t.closed_reason, t.pay_lock, t.engine
    FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id JOIN trade_accounts t ON t.id=x.acct_id WHERE x.id=$1`, [id]);
}

// The engine took the gross off (our debit's BALANCE_ADJUSTED, from the adjustment's outcome or the journal): 'approved', audited
// once by the move's winner. -> the moved row, or null when it had already moved
async function taken(q, x, o = {}) {
  const m = await move(q, x.id, 'approved', o.seq != null && Number.isFinite(Number(o.seq)) ? { ext_seq: Number(o.seq) } : {});
  if (!m) {
    // adopted earlier from the journal without a sequence, or the other way round: keep the sequence (bridge.preload reads it)
    if (o.seq != null && Number.isFinite(Number(o.seq))) await q.q('UPDATE pte_payouts SET ext_seq=COALESCE(ext_seq, $2) WHERE id=$1', [x.id, Number(o.seq)]);
    return null;
  }
  await audit(q, null, 'pte.payout.taken', x.code, { engine: 'pte', account: x.ext_acct, adjustmentId: debitId(x), amount: Number(x.amount), mode: o.mode || PAYOUT_MODE, seq: o.seq != null ? Number(o.seq) : undefined,
    balanceAfter: o.balanceAfter != null ? Number(o.balanceAfter) : undefined, via: o.via || 'engine', settleKey: settleKey(await tenant(), x) });
  return m;
}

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

// Write the adjustment intent for id (in its own transaction, the trade account locked as adjust.intent expects) unless one is open
// or applied. -> '' or the reason the account cannot take it (adjust.refusal)
async function intentFor(x, o) {
  return db.tx(async (t) => {
    const ta = await t.one('SELECT * FROM trade_accounts WHERE id=$1 FOR UPDATE', [x.acct_id]);
    const no = ADJ().refusal(ta); if (no) return no;
    await ADJ().intent(t, ta, Object.assign({ kind: 'payout', ref: x.code, actor: null }, o));
    return '';
  });
}

// The debit (status 'sending'): orders cancelled first, then the one adjustment 'fs-pay-<id>' (adjust.send: sent once, then lookups)
async function take(x) {
  const id = debitId(x);
  let st = await ADJ().load(id);
  // denied or cancelled before the debit was sent: dropped, nothing to give back
  if (NO.includes(x.pstatus) && (!st.intent || (st.outcome && st.outcome.action === 'pte.adjust.refused'))) {
    const m = await move(db, x.id, 'rejected', { reason: 'Closed before it was taken off the trading account' });
    if (m) await audit(db, null, 'pte.payout.dropped', x.code, { engine: 'pte', account: x.ext_acct, payout: x.pstatus });
    return { step: 'dropped' };
  }
  if (!st.intent) {
    const n = await cancelOrders(x);
    if (n > 0) {
      await audit(db, null, 'pte.payout.orders_cancelled', x.code, { engine: 'pte', account: x.ext_acct, cancelled: n });
      await db.tx((c) => core().notify(c, x.user_id, `Orders cancelled on ${x.account_id}`, `${n} waiting ${n === 1 ? 'order was' : 'orders were'} cancelled because payout ${x.code} is being reviewed. Trading is paused until the payout is sent or not approved, or you cancel the request.`, 'payouts')).catch((e) => console.error('[pte] payout notify', e.message));
      // the engine cancels after its short delay: the debit goes on the next try
      await note(x.id, `Waiting for ${n} engine order${n === 1 ? '' : 's'} to be cancelled`);
      kick(1000);
      return { step: 'cancelling', cancelled: n };
    }
    const no = await intentFor(x, { adjustmentId: id, amount: -Number(x.amount), mode: PAYOUT_MODE, reason: `Payout ${x.code} requested` });
    if (no) return refuse(x, { code: 'ACCOUNT_NOT_OPEN', message: no });
    st = await ADJ().load(id);
  }
  if (st.outcome && st.outcome.action === 'pte.adjust.refused') return refuse(x, { code: st.outcome.meta.code, message: st.outcome.meta.message });
  const r = await ADJ().send(id);
  if (r.state === 'applied') {
    const ev = await ADJ().load(id); const m = (ev.outcome && ev.outcome.meta) || {};
    await taken(db, x, { seq: r.seq, balanceAfter: r.balanceAfter, mode: m.mode, via: r.already ? 'reconcile' : 'debit' });
    return { step: 'taken' };
  }
  if (r.state === 'refused') return refuse(x, { code: r.code, message: r.message });
  if (r.state === 'conflict') return mismatch(x, `the trading engine has a different adjustment with id ${id} (${r.message})`);
  await note(x.id, `Debit ${id} sent; waiting for the trading engine to confirm${r.lookupError || r.code ? ` (${r.lookupError || r.code})` : ''}`);
  return { step: 'retry', code: r.lookupError || r.code || 'PENDING' };
}

// The engine refused the debit: nothing was taken; a request still in review is cancelled with the trader told (core.engineRefused)
async function refuse(x, e) {
  const m = await move(db, x.id, 'failed', { last_error: why(e).slice(0, 300) });
  if (!m) return { step: 'raced' };
  await audit(db, null, 'pte.payout.refused', x.code, { engine: 'pte', account: x.ext_acct, adjustmentId: debitId(x), code: e.code, detail: e.message || undefined });
  let cancelled = null;
  try { cancelled = await core().engineRefused(x.code, e.code); } catch (err) { console.error(`[pte] payout ${x.code}: cancel after the engine refusal failed: ${err.message}`); }
  alert(`:x: Payout ${x.code}: the trading engine refused to take ${money(x.amount)} off ${x.ext_acct} (${e.code}: ${e.message}). Nothing was taken from the account. ${cancelled ? 'It was cancelled and the trader was told; trading is open again.' : 'Deny it in Risk, Payouts.'}`, { payout: x.code, engine: 'pte', status: 'refused', code: e.code, cancelled: !!cancelled });
  return { step: 'refused', code: e.code, cancelled: !!cancelled };
}

// Pause trading on the engine for the payout (after the debit: v1 refuses debits while trading is halted). The reason starts with
// "Payout": ingest.js keeps the account 'active' for it, and reopen() lifts only this pause.
async function closeOnly(x) {
  const reason = `Payout ${x.code}: trading paused until it is paid, denied or cancelled`;
  const r = await pte().call('PUT', `/v1/accounts/${x.ext_acct}/trading`, { as: PLATFORM_AS, body: { mode: 'CLOSE_ONLY', reason }, read: false });
  if (r.pending) { await note(x.id, 'Close-only recorded by the engine; confirming'); return { step: 'pending' }; }
  await audit(db, null, 'pte.payout.close_only', x.code, { engine: 'pte', account: x.ext_acct, reason });
  return { step: 'close_only' };
}

// A denied or cancelled payout the engine has let go of (dropped, refused, or given back without CLOSE_ONLY): the pay lock it held is
// cleared under the payout locks (lockSync), which sends the trader's "Trading resumed" notice once.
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

// The trader is told "approved" (payok email, bell, dashboard) only once staff approved it and the engine has deducted it (owner,
// Dec 27 2026): core.reviewPayout skips both for engine accounts, and server/trader.js shows the payout as still in review until then.
// Once per payout: the marker audit row is written with the bell in one transaction, the email goes after the commit.
async function tell(x) {
  const told = await db.tx(async (c) => {
    const p = await c.one('SELECT id, status FROM payouts WHERE id=$1 FOR UPDATE', [x.payout_id]);
    if (!p || p.status !== 'approved') return false;
    if (await c.one("SELECT 1 FROM audit WHERE target=$1 AND action='pte.payout.told'", [x.code])) return false;
    await audit(c, null, 'pte.payout.told', x.code, { engine: 'pte', account: x.ext_acct, adjustmentId: debitId(x) });
    await core().notify(c, x.user_id, `Payout ${x.code} approved`, `${U().money(x.pamount)} is being sent to ${x.pmethod}.`, 'payouts');
    return true;
  });
  if (told) require('../mail').t('payok', x.user_id, { amount: U().money(x.pamount), method: x.pmethod, url: require('../auth').BASE() + '/app#payouts', payout: x.code, fee_refund: Number(x.pfee_refund) || '' });
  return { step: 'told', told };
}

// Denied or cancelled after the debit landed: the debit is reversed once ('fs-pay-<id>:back' reverses 'fs-pay-<id>'). A refusal
// (the account closed on the engine, ...) is audited and alerted once per code, and tried again with the sweep's backoff.
async function giveBack(x) {
  const id = backId(x);
  let st = await ADJ().load(id);
  if (!st.intent || (st.outcome && st.outcome.action === 'pte.adjust.refused')) {
    const no = await intentFor(x, { adjustmentId: id, reverses: debitId(x), reason: `Payout ${x.code} ${PAY_WORD[x.pstatus] || 'closed'}; amount returned` });
    if (no) return returnRefused(x, { code: 'ACCOUNT_NOT_OPEN', message: no });
    st = await ADJ().load(id);
  }
  const r = st.outcome && st.outcome.action === 'pte.adjust.applied' ? Object.assign({ state: 'applied', already: true }, st.outcome.meta) : await ADJ().send(id);
  if (r.state === 'applied') {
    await audit(db, null, 'pte.payout.returned', x.code, { engine: 'pte', account: x.ext_acct, adjustmentId: id, reverses: debitId(x), amount: Number(x.amount), seq: r.seq != null ? Number(r.seq) : undefined, payout: x.pstatus, already: r.already || undefined });
    return { step: 'returned' };
  }
  if (r.state === 'refused') return returnRefused(x, { code: r.code, message: r.message });
  if (r.state === 'conflict') return mismatch(x, `returning it: the trading engine has a different adjustment with id ${id} (${r.message})`);
  await note(x.id, `Return ${id} sent; waiting for the trading engine to confirm`);
  return { step: 'retry', code: r.lookupError || r.code || 'PENDING' };
}
async function returnRefused(x, e) {
  await note(x.id, why(e));
  const first = await db.tx(async (c) => {
    const had = await c.all("SELECT meta->>'code' AS code FROM audit WHERE target=$1 AND action='pte.payout.return_refused'", [x.code]);
    if (!had.some((h) => h.code === String(e.code))) await audit(c, null, 'pte.payout.return_refused', x.code, { engine: 'pte', account: x.ext_acct, adjustmentId: backId(x), code: String(e.code), payout: x.pstatus, detail: String(e.message || '').slice(0, 200) });
    return !had.length;
  });
  if (first) alert(`:warning: Payout ${x.code} is ${x.pstatus}, but the trading engine refused to give ${money(x.amount)} back to ${x.ext_acct} (${e.code}: ${e.message}). Nothing will be sent; FundedSky tries again every few minutes. Check the account in Trading Engine.`, { payout: x.code, engine: 'pte', code: e.code });
  return { step: 'return_refused', code: e.code };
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
  const again = async (r) => (depth < 5 && r && ['taken', 'close_only', 'returned', 'told', 'dropped'].includes(r.step) ? syncOne(id, depth + 1) : r);
  // denied or cancelled here, the engine no longer holds it, and its pay lock is still set (HELD no longer applies)
  const letGo = NO.includes(P) && x.pay_lock === x.code && x.status !== 'sending' && !(x.status === 'approved' && !M.has('pte.payout.returned'));
  try {
    if (x.status === 'sending') return again(await take(x));
    if (x.status === 'review') return M.has('pte.payout.mismatch') ? { step: 'waiting' } : mismatch(x, 'it is in the trading engine\'s own payout flow, which FundedSky no longer uses (debit by balance adjustment since Dec 31 2026)');
    if (x.status === 'approved') {
      if (NO.includes(P)) {
        if (!M.has('pte.payout.returned')) return again(await giveBack(x));
        if (M.has('pte.payout.close_only') && !M.has('pte.payout.open')) return await reopen(x);
        if (letGo) return await unlock(x);
        return { step: 'done' };
      }
      // requested, approved, failed (a send to try again) or paid: paused on the engine until it is final
      if (P !== 'paid' && !M.has('pte.payout.close_only')) return again(await closeOnly(x));
      if (P === 'approved' && !M.has('pte.payout.told')) return again(await tell(x));
      if (P === 'paid' && M.has('pte.payout.close_only') && !M.has('pte.payout.open')) return await reopen(x);
      return { step: P === 'paid' ? 'done' : P === 'requested' ? 'held' : 'locked' };
    }
    if (letGo) return await unlock(x);
    return { step: 'done' };
  } catch (e) {
    if (!(e && e.name === 'HttpError' && e.code)) throw e;
    await note(x.id, why(e));
    return { step: 'retry', code: e.code };
  }
}

// ---------- journal events (server/pte/ingest.js, inside its transaction) ----------
// BALANCE_ADJUSTED for a payout debit 'fs-pay-<id>': moves the row to 'approved' (forward only, the sequence kept for bridge.preload);
// an amount or mode other than ours is a mismatch for staff. The reversal ':back' only wakes the worker (it records the return).
// PAYOUT_REQUESTED / _APPROVED / _REJECTED: the engine's own payouts, which we do not use: audited and alerted, nothing moves.
// -> null for other events; { unknown } for one that is not ours; { payout, code, status, moved }
async function onEvent(t, ta, ev) {
  const type = ev && ev.type; const d = (ev && ev.data) || {};
  if (type === 'BALANCE_ADJUSTED') {
    const aid = String(d.adjustmentId || '');
    const back = /:back$/.test(aid); const pid = back ? aid.slice(0, -5) : aid;
    if (!ids.parsePayout(pid)) return null;
    const x = await t.one('SELECT x.*, p.code, p.status AS pstatus FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id WHERE x.ext_payout_id=$1 FOR UPDATE OF x', [pid]);
    if (!x || !ta || String(x.acct_id) !== String(ta.id)) return unknown(t, ta, ev, aid);
    kick(250);
    if (back) return { payout: x.payout_id, code: x.code, status: x.status, moved: false, back: true };
    if (r2(d.amount) !== -r2(x.amount) || (d.mode && d.mode !== PAYOUT_MODE) || d.reverses) {
      await audit(t, null, 'pte.payout.mismatch', x.code, { engine: 'pte', account: x.ext_acct, payout: x.pstatus, what: 'debit differs', amount: Number(d.amount), mode: d.mode || null, seq: ev.sequence });
      alert(`:rotating_light: Payout ${x.code}: the trading engine applied adjustment ${aid} as ${d.amount} (${d.mode || 'no mode'}), FundedSky sent ${(-r2(x.amount)).toFixed(2)} (${PAYOUT_MODE}). Check it before anything is sent.`, { payout: x.code, engine: 'pte', amount: Number(d.amount), mode: d.mode || null });
      return { payout: x.payout_id, code: x.code, status: x.status, moved: false, mismatch: true };
    }
    const m = await taken(t, x, { seq: ev.sequence, balanceAfter: d.balanceAfter, mode: d.mode, via: 'journal' });
    return { payout: x.payout_id, code: x.code, status: m ? 'approved' : x.status, moved: !!m };
  }
  if (!['PAYOUT_REQUESTED', 'PAYOUT_APPROVED', 'PAYOUT_REJECTED'].includes(type)) return null;
  return unknown(t, ta, ev, String(d.payoutId || ''));
}
async function unknown(t, ta, ev, pid) {
  await audit(t, null, 'pte.payout.unknown', ta ? 'T' + ta.id : String(ev.accountId || '').slice(0, 64), { engine: 'pte', account: ev.accountId || null, payoutId: pid.slice(0, 64), type: ev.type, seq: ev.sequence });
  alert(`:rotating_light: The trading engine reports ${ev.type} for ${pid.slice(0, 64) || '(no id)'} on ${ev.accountId || 'an account'}, which FundedSky did not request (payouts are taken by balance adjustment). Check it.`, { engine: 'pte', type: ev.type, account: ev.accountId || null });
  return { unknown: true };
}

// ---------- worker ----------
const AUD = (a) => `EXISTS (SELECT 1 FROM audit a WHERE a.target=p.code AND a.action='${a}')`;
const DUE = `SELECT x.id FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id
  WHERE x.status='sending'
     OR (x.status='review' AND NOT ${AUD('pte.payout.mismatch')})
     OR (x.status='approved' AND (
          (p.status IN ('requested','approved','failed') AND NOT ${AUD('pte.payout.close_only')})
       OR (p.status='approved' AND NOT ${AUD('pte.payout.told')})
       OR (p.status IN ('denied','cancelled') AND NOT ${AUD('pte.payout.returned')})
       OR (p.status IN ('paid','denied','cancelled') AND ${AUD('pte.payout.close_only')} AND NOT ${AUD('pte.payout.open')})))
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
      // backoff (2 s doubling, at most 5 min) for anything that did not move: an engine error, an unconfirmed debit or return, or a refused return
      if (res && (res.step === 'retry' || res.step === 'error' || res.step === 'return_refused')) { const n = b ? b.n + 1 : 0; backoff.set(r.id, { n, at: now + Math.min(300000, 2000 * 2 ** n) }); } else backoff.delete(r.id);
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

module.exports = { PAYOUT_MODE, openPositions, isPte, withFs, hold, release, lockSync, sendGate, gateStates, stuckRejections, settleKey, onEvent, syncOne, sweep, kick, start, stop, _opts: opts, _backoff: backoff };

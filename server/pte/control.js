'use strict';
// Paper Trading Engine (PTE): account controls our own code sends (not staff on the Trading Engine page, server/pte/adminapi.js).
// server/perpsw.js close / pause / unpause route engine accounts here, so a refund, chargeback, dispute, ban or data deletion,
// inactivity, Phase 2 blocked, a pack reversal and the Users › Tools buttons act on engine accounts as they do on ours.
//
//   close    POST /v1/accounts/:ext/close             (the engine cancels orders and closes positions)
//   pause    PUT  /v1/accounts/:ext/trading CLOSE_ONLY (new exposure refused; closing allowed)
//   unpause  PUT  /v1/accounts/:ext/trading OPEN
//
// One pte_controls row per key: a repeat (retried webhook, second refund call) changes nothing. Nothing is written to
// trade_accounts here: the engine's journal (ACCOUNT_CLOSED, TRADING_MODE_SET) reaches it through server/pte/ingest.js, which
// tells the trader once. The trader-facing wording is the caller's reason (the same strings our own engine shows, e.g.
// 'Order refunded'), saved as the audit row's meta.public, which ingest.js reads; the engine gets only a neutral reason.
//
// Never silently left trading: a send that fails (engine down, timeout, 429, 5xx, a pending payout refusing the close) stays
// queued and is retried with backoff (5 s doubling, at most 5 minutes) until the account reaches the state; risk is alerted on the
// first failure and every ALERT_AT tries after. 400 / 422 (our request refused) stop with an alert. The engine answering that the
// account is already closed counts as done. Sending the same control twice is harmless (close and a trading mode are states).
const db = require('../db');
const ids = require('./ids');

const MAX_BACKOFF = 300e3;
const ALERT_AT = 10;
const CLAIM_SEC = 60;
const DEFER_SEC = 60;
const OPS = ['close', 'pause', 'unpause'];
const client = () => require('./client');
const isEng = (e) => !!e && e instanceof client().HttpError;
const backoffMs = (tries) => Math.min(MAX_BACKOFF, 5000 * 2 ** Math.max(0, tries - 1));
const alert = (text) => require('../integrations').alert('risk', text).catch(() => {});
const audit = (actor, action, target, meta) => require('../core').audit(actor || null, action, target, meta).catch((e) => console.error('[pte control] audit', e.message));
const PLATFORM = { role: 'platform', subject: ids.PLATFORM };
const VERB = { close: 'closed', pause: 'paused', unpause: 'reopened' };
const AFTER = { close: 'closed', pause: 'paused', unpause: 'active' };
const engineReason = (actor) => { try { return actor ? 'FundedSky staff action (' + ids.staff(actor) + ')' : 'FundedSky system action'; } catch (e) { return 'FundedSky system action'; } };
const errText = (e) => (isEng(e) ? e.message + (e.code ? ' (' + e.code + ')' : '') : String((e && e.message) || e)).slice(0, 300);

// The account is where this control would put it (or further: closed beats paused)
function reached(op, ta) {
  if (!ta) return true;
  const ended = ['closed', 'breached', 'liquidated'].includes(ta.status) || ta.ext_status === 'CLOSED';
  if (op === 'close') return ended;
  if (op === 'pause') return ended || ta.status === 'paused';
  return ended || ta.status !== 'paused';
}
// Not sendable yet (no engine account, or a payout lock that only the payout may lift): wait without counting a try
const waits = (op, ta) => ta.status === 'provisioning' || !ta.ext_id || !ids.valid(ta.ext_id) || (op === 'unpause' && !!ta.pay_lock);

async function send(row, ta) {
  const path = '/v1/accounts/' + ta.ext_id + (row.op === 'close' ? '/close' : '/trading');
  const body = row.op === 'close' ? { reason: engineReason(row.actor) } : { mode: row.op === 'pause' ? 'CLOSE_ONLY' : 'OPEN', reason: engineReason(row.actor) };
  return client().call(row.op === 'close' ? 'POST' : 'PUT', path, { as: PLATFORM, body });
}

// One attempt at a claimed row. Returns { done, pending } or { queued, error } or { failed, error }.
async function attempt(row) {
  const ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [row.acct_id]);
  const finish = (err) => db.q("UPDATE pte_controls SET status='done', last_error=$2, updated_at=now() WHERE id=$1", [row.id, err || null]);
  if (!ta || reached(row.op, ta)) { await finish(null); return { done: true, already: true, status: ta && ta.status }; }
  if (waits(row.op, ta)) {
    await db.q('UPDATE pte_controls SET next_at = now() + make_interval(secs => $2), last_error=$3, updated_at=now() WHERE id=$1', [row.id, DEFER_SEC, ta.pay_lock && row.op === 'unpause' ? 'Waiting for the payout lock to clear' : 'Waiting for the engine account to open']);
    return { queued: true, waiting: true, status: ta.status };
  }
  const tries = row.tries + 1;
  const action = row.op === 'close' ? 'pte.account.close' : 'pte.account.trading';
  const meta = { reason: row.reason, public: row.reason, key: row.key, ext: ta.ext_id, user: ta.user_id, status: ta.status, system: true, tries };
  if (row.op !== 'close') meta.mode = row.op === 'pause' ? 'CLOSE_ONLY' : 'OPEN';
  try {
    const out = await send(row, ta);
    // written before the engine's event is ingested in most cases; ingest.js looks it up by action, account and mode
    await audit(row.actor, action, ta.fs_account, Object.assign(meta, out && out.pending ? { pending: true, commandId: out.commandId } : {}));
    await finish(null);
    if (tries > 1) alert(`:white_check_mark: ${ta.fs_account} (trading engine) is now ${VERB[row.op]} (${row.reason}) after ${tries} tries.`);
    return { done: true, pending: !!(out && out.pending), status: AFTER[row.op] };
  } catch (e) {
    if (!isEng(e)) throw e;
    if (e.code === 'ACCOUNT_CLOSED') { await audit(row.actor, action + '.already', ta.fs_account, Object.assign(meta, { code: e.code })); await finish('The engine says the account is already closed'); return { done: true, already: true, status: 'closed' }; }
    const stop = [400, 422].includes(e.status) && !e.uncertain;
    const err = errText(e);
    if (tries === 1 || stop || tries % ALERT_AT === 0) await audit(row.actor, action + '.failed', ta.fs_account, Object.assign(meta, { code: e.code, status: e.status, uncertain: !!e.uncertain, queued: !stop }));
    if (stop) {
      await db.q("UPDATE pte_controls SET status='failed', tries=$2, last_error=$3, updated_at=now() WHERE id=$1", [row.id, tries, err]);
      alert(`:red_circle: ${ta.fs_account} (trading engine) could not be ${VERB[row.op]} after "${row.reason}": the engine refused it (${err}). It is NOT retried. Do it on the Trading Engine page now.`);
      return { failed: true, error: err, status: ta.status };
    }
    const wait = Math.max(backoffMs(tries), Math.min(MAX_BACKOFF, e.retryAfterMs || 0));
    await db.q('UPDATE pte_controls SET tries=$2, last_error=$3, next_at = now() + make_interval(secs => $4), updated_at=now() WHERE id=$1', [row.id, tries, err, wait / 1000]);
    if (tries === 1 || tries % ALERT_AT === 0) alert(`:warning: ${ta.fs_account} (trading engine) is not ${VERB[row.op]} yet after "${row.reason}" (${err}). It is queued and retried every few minutes until it is; do it on the Trading Engine page if it does not clear.`);
    return { queued: true, error: err, status: ta.status };
  }
}

// From server/perpsw.js: ta is the trade account (engine 'pte'), o = { reason (trader-facing), key?, actor? }.
// The same answers as our own engine where they mean the same: { already }, { skipped }, { dup }, else { status } once the engine
// took it, or { queued: true, error } while it is retried. Throws only on our own errors (database).
async function request(ta, op, o = {}) {
  if (!OPS.includes(op)) throw new Error('pte control: unknown op ' + op);
  if (op === 'close') { if (ta.status === 'closed' || ta.ext_status === 'CLOSED') return { pte: true, already: true, status: 'closed' }; if (['breached', 'liquidated'].includes(ta.status)) return { pte: true, skipped: ta.status, status: ta.status }; }
  if (op === 'pause') { if (ta.status === 'paused') return { pte: true, already: true, status: ta.status }; if (!['active', 'provisioning'].includes(ta.status)) return { pte: true, skipped: ta.status, status: ta.status }; }
  if (op === 'unpause' && ta.status !== 'paused') return { pte: true, skipped: ta.status, status: ta.status };
  const reason = String(o.reason || (op === 'close' ? 'Closed by FundedSky' : op === 'pause' ? 'Under review' : 'Trading open again')).slice(0, 300);
  const key = o.key ? op + ':' + String(o.key).slice(0, 200) : op + ':' + ta.id + ':' + Date.now() + ':' + Math.random().toString(36).slice(2, 8);
  const actor = Number.isInteger(Number(o.actor)) && Number(o.actor) > 0 ? Number(o.actor) : null;
  const row = await db.one(`INSERT INTO pte_controls(acct_id, op, key, reason, actor, next_at) VALUES($1,$2,$3,$4,$5, now() + make_interval(secs => $6))
    ON CONFLICT (key) DO NOTHING RETURNING *`, [ta.id, op, key, reason, actor, CLAIM_SEC]);
  if (!row) { const old = await db.one('SELECT status FROM pte_controls WHERE key=$1', [key]); return { pte: true, dup: true, status: ta.status, queued: !!old && old.status === 'queued' }; }
  const r = await attempt(row);
  return Object.assign({ pte: true }, r);
}

// The worker: due rows, claimed so two app instances never send the same row at once
async function run() {
  const rows = await db.all(`UPDATE pte_controls SET next_at = now() + make_interval(secs => $1), updated_at=now() WHERE id IN (
    SELECT id FROM pte_controls WHERE status='queued' AND next_at <= now() ORDER BY next_at LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *`, [CLAIM_SEC]);
  const out = [];
  for (const row of rows) { try { out.push(await attempt(row)); } catch (e) { console.error('[pte control]', row.key, e.message); } }
  return out;
}
// Open (queued) controls on these trade accounts, for the Back Office
async function openFor(acctIds) { return acctIds.length ? db.all("SELECT acct_id, op, reason, tries, last_error, created_at FROM pte_controls WHERE status='queued' AND acct_id = ANY($1::bigint[]) ORDER BY id", [acctIds]) : []; }

let timer = null; let running = null;
function tick() { if (running) return; running = (db.job ? db.job(run) : run()).catch((e) => console.error('[pte control] run', e.message)).finally(() => { running = null; }); }
function start() { if (timer) return; timer = setInterval(tick, 5000); if (timer.unref) timer.unref(); }
function stop() { if (timer) clearInterval(timer); timer = null; return (running || Promise.resolve()).catch(() => {}); }

module.exports = { request, run, openFor, reached, start, stop, ALERT_AT };

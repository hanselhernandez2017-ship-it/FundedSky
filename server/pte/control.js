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
//
// A newer control wins over an older one still queued: a new pause or close marks a queued unpause on the same account done
// ('Superseded by ...'), a new unpause marks a queued pause done, before anything else (also when the new one has nothing to do,
// e.g. the account is already paused). Staff changes on the Trading Engine page supersede both (server/pte/adminapi.js). A repeat of
// a key already used supersedes nothing.
// Everything after the repeat check runs inside serial(acct): one control per account at a time in this process, so a send in
// flight (up to the client's 10 s timeout) finishes before the next control re-reads the account, supersedes, decides already /
// skipped and sends. A row is also checked again just before it is sent. Whether the engine was told a pause or unpause is kept in
// sent_at (set on success and on an uncertain answer, when the engine may have acted), never inferred from last_error: the
// account's status only follows when ingest.js applies the engine's event, seconds later. A 'Superseded' note is never overwritten.
const db = require('../db');
const ids = require('./ids');

const MAX_BACKOFF = 300e3;
const ALERT_AT = 10;
const CLAIM_SEC = 60;
const DEFER_SEC = 60;
// a trade account still provisioning after this many deferrals (about a minute each) is alerted, then every DEFER_ALERT_EVERY after
const DEFER_ALERT_AT = 30; const DEFER_ALERT_EVERY = 360;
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

// One send at a time per trade account in this process: a worker retry in flight finishes before a newer control is sent
const chains = new Map();
function serial(acctId, fn) {
  const k = String(acctId); const prev = chains.get(k) || Promise.resolve();
  const p = prev.catch(() => {}).then(fn);
  const tail = p.catch(() => {}); chains.set(k, tail); tail.then(() => { if (chains.get(k) === tail) chains.delete(k); });
  return p;
}
// Queued controls a newer one replaces: pause and close replace unpause, unpause replaces pause; 'staff' (Trading Engine page) replaces both
const SUPERSEDES = { pause: ['unpause'], close: ['unpause'], unpause: ['pause'], staff: ['pause', 'unpause'] };
async function supersede(acctId, by, key) {
  const ops = SUPERSEDES[by] || []; if (!ops.length) return [];
  return db.all("UPDATE pte_controls SET status='done', last_error=$3, updated_at=now() WHERE acct_id=$1 AND status='queued' AND op = ANY($2::text[]) RETURNING id, op, key",
    [acctId, ops, ('Superseded by ' + by + (key ? ' ' + key : '')).slice(0, 300)]);
}

// The pause or unpause we last sent to the engine for this account (done with no error = sent), recently: trade_accounts.status
// follows only when ingest.js has applied the engine's event (seconds later), so until then this is what the engine was told.
const RECENT_SEC = 900;
async function lastSent(acctId, notId) {
  const r = await db.one(`SELECT op FROM pte_controls WHERE acct_id=$1 AND id <> $2 AND op IN ('pause', 'unpause') AND sent_at IS NOT NULL
    AND sent_at > now() - make_interval(secs => $3) ORDER BY sent_at DESC, id DESC LIMIT 1`, [acctId, notId || 0, RECENT_SEC]);
  return r ? r.op : null;
}
// The account is where this control would put it (or further: closed beats paused). last: lastSent() for this account.
function reached(op, ta, last) {
  if (!ta) return true;
  const ended = ['closed', 'breached', 'liquidated'].includes(ta.status) || ta.ext_status === 'CLOSED';
  if (op === 'close') return ended;
  if (op === 'pause') return ended || (ta.status === 'paused' && last !== 'unpause');
  return ended || (ta.status !== 'paused' && last !== 'pause');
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
  const now = await db.one('SELECT status FROM pte_controls WHERE id=$1', [row.id]);
  if (!now || now.status !== 'queued') return { done: true, superseded: true };
  const ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [row.acct_id]);
  // sent: the engine took it (sent_at, read by lastSent). A note left by supersede() stays.
  const finish = (err, sent) => db.q(`UPDATE pte_controls SET status='done', last_error = CASE WHEN last_error LIKE 'Superseded%' THEN last_error ELSE $2 END,
    sent_at = CASE WHEN $3::boolean THEN now() ELSE sent_at END, updated_at=now() WHERE id=$1`, [row.id, err || null, !!sent]);
  if (!ta || reached(row.op, ta, row.op === 'close' ? null : await lastSent(ta.id, row.id))) { await finish('Nothing to send: the account is already ' + (ta ? ta.status : 'gone')); return { done: true, already: true, status: ta && ta.status }; }
  if (waits(row.op, ta)) {
    const opening = !(ta.pay_lock && row.op === 'unpause');
    const w = await db.one('UPDATE pte_controls SET defers = defers + 1, next_at = now() + make_interval(secs => $2), last_error=$3, updated_at=now() WHERE id=$1 RETURNING defers', [row.id, DEFER_SEC, opening ? 'Waiting for the engine account to open' : 'Waiting for the payout lock to clear']);
    const n = w ? w.defers : 0;
    if (opening && (n === DEFER_ALERT_AT || (n > DEFER_ALERT_AT && (n - DEFER_ALERT_AT) % DEFER_ALERT_EVERY === 0))) alert(`:warning: ${ta.fs_account} (trading engine) is still not open on the engine after about ${n} minutes, so "${row.reason}" (${row.op}) is waiting. Check its provisioning on the Trading Engine page.`);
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
    await finish(null, true);
    if (tries > 1) alert(`:white_check_mark: ${ta.fs_account} (trading engine) is now ${VERB[row.op]} (${row.reason}) after ${tries} tries.`);
    return { done: true, pending: !!(out && out.pending), status: AFTER[row.op] };
  } catch (e) {
    if (!isEng(e)) throw e;
    if (e.code === 'ACCOUNT_CLOSED') { await audit(row.actor, action + '.already', ta.fs_account, Object.assign(meta, { code: e.code })); await finish('The engine says the account is already closed'); return { done: true, already: true, status: 'closed' }; }
    const stop = [400, 422].includes(e.status) && !e.uncertain;
    const err = errText(e);
    if (tries === 1 || stop || tries % ALERT_AT === 0) await audit(row.actor, action + '.failed', ta.fs_account, Object.assign(meta, { code: e.code, status: e.status, uncertain: !!e.uncertain, queued: !stop }));
    if (stop) {
      await db.q("UPDATE pte_controls SET status = CASE WHEN status = 'queued' THEN 'failed' ELSE status END, tries=$2, last_error = CASE WHEN last_error LIKE 'Superseded%' THEN last_error ELSE $3 END, updated_at=now() WHERE id=$1", [row.id, tries, err]);
      alert(`:red_circle: ${ta.fs_account} (trading engine) could not be ${VERB[row.op]} after "${row.reason}": the engine refused it (${err}). It is NOT retried. Do it on the Trading Engine page now.`);
      return { failed: true, error: err, status: ta.status };
    }
    const wait = Math.max(backoffMs(tries), Math.min(MAX_BACKOFF, e.retryAfterMs || 0));
    // uncertain (timeout, 5xx on a change): the engine may have acted, so lastSent() counts it until a newer control is sent
    await db.q(`UPDATE pte_controls SET tries=$2, last_error = CASE WHEN last_error LIKE 'Superseded%' THEN last_error ELSE $3 END, next_at = now() + make_interval(secs => $4),
      sent_at = CASE WHEN $5::boolean THEN now() ELSE sent_at END, updated_at=now() WHERE id=$1`, [row.id, tries, err, wait / 1000, !!e.uncertain]);
    if (tries === 1 || tries % ALERT_AT === 0) alert(`:warning: ${ta.fs_account} (trading engine) is not ${VERB[row.op]} yet after "${row.reason}" (${err}). It is queued and retried every few minutes until it is; do it on the Trading Engine page if it does not clear.`);
    return { queued: true, error: err, status: ta.status };
  }
}

// From server/perpsw.js: ta is the trade account (engine 'pte'), o = { reason (trader-facing), key?, actor? }.
// The same answers as our own engine where they mean the same: { already }, { skipped }, { dup }, else { status } once the engine
// took it, or { queued: true, error } while it is retried. Throws only on our own errors (database).
async function request(ta, op, o = {}) {
  if (!OPS.includes(op)) throw new Error('pte control: unknown op ' + op);
  const key = o.key ? op + ':' + String(o.key).slice(0, 200) : op + ':' + ta.id + ':' + Date.now() + ':' + Math.random().toString(36).slice(2, 8);
  // a repeat of a key already used (retried webhook): nothing at all, and it never cancels a newer control
  if (o.key) { const old = await db.one('SELECT status FROM pte_controls WHERE key=$1', [key]); if (old) return { pte: true, dup: true, status: ta.status, queued: old.status === 'queued' }; }
  // after any send in flight for this account; the row the caller read may be stale by then
  return serial(ta.id, async () => {
    ta = await db.one('SELECT * FROM trade_accounts WHERE id=$1', [ta.id]);
    if (!ta) return { pte: true, skipped: 'no trade account' };
    // a twin of the same webhook may have inserted its row while this one waited: it must not supersede anything
    if (o.key) { const old = await db.one('SELECT status FROM pte_controls WHERE key=$1', [key]); if (old) return { pte: true, dup: true, status: ta.status, queued: old.status === 'queued' }; }
    const superseded = await supersede(ta.id, op, key);
    if (op === 'close') { if (ta.status === 'closed' || ta.ext_status === 'CLOSED') return { pte: true, already: true, status: 'closed' }; if (['breached', 'liquidated'].includes(ta.status)) return { pte: true, skipped: ta.status, status: ta.status }; }
    const last = op === 'close' ? null : await lastSent(ta.id);
    if (op === 'pause') { if (ta.status === 'paused' && last !== 'unpause') return { pte: true, already: true, status: ta.status }; if (!['active', 'provisioning', 'paused'].includes(ta.status)) return { pte: true, skipped: ta.status, status: ta.status }; }
    if (op === 'unpause' && ta.status !== 'paused' && last !== 'pause') return { pte: true, skipped: ta.status, status: ta.status };
    const reason = String(o.reason || (op === 'close' ? 'Closed by FundedSky' : op === 'pause' ? 'Under review' : 'Trading open again')).slice(0, 300);
    const actor = Number.isInteger(Number(o.actor)) && Number(o.actor) > 0 ? Number(o.actor) : null;
    const row = await db.one(`INSERT INTO pte_controls(acct_id, op, key, reason, actor, next_at) VALUES($1,$2,$3,$4,$5, now() + make_interval(secs => $6))
      ON CONFLICT (key) DO NOTHING RETURNING *`, [ta.id, op, key, reason, actor, CLAIM_SEC]);
    if (!row) { const old = await db.one('SELECT status FROM pte_controls WHERE key=$1', [key]); return { pte: true, dup: true, status: ta.status, queued: !!old && old.status === 'queued' }; }
    const r = await attempt(row);
    return Object.assign({ pte: true }, r, superseded.length ? { superseded: superseded.map((x) => x.key) } : {});
  });
}

// The worker: due rows, claimed so two app instances never send the same row at once
async function run() {
  const rows = await db.all(`UPDATE pte_controls SET next_at = now() + make_interval(secs => $1), updated_at=now() WHERE id IN (
    SELECT id FROM pte_controls WHERE status='queued' AND next_at <= now() ORDER BY next_at LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *`, [CLAIM_SEC]);
  const out = [];
  for (const row of rows) { try { out.push(await serial(row.acct_id, () => attempt(row))); } catch (e) { console.error('[pte control]', row.key, e.message); } }
  return out;
}
// Open (queued) controls on these trade accounts, for the Back Office
async function openFor(acctIds) { return acctIds.length ? db.all("SELECT acct_id, op, reason, tries, last_error, created_at FROM pte_controls WHERE status='queued' AND acct_id = ANY($1::bigint[]) ORDER BY id", [acctIds]) : []; }

let timer = null; let running = null;
function tick() { if (running) return; running = (db.job ? db.job(run) : run()).catch((e) => console.error('[pte control] run', e.message)).finally(() => { running = null; }); }
function start() { if (timer) return; timer = setInterval(tick, 5000); if (timer.unref) timer.unref(); }
function stop() { if (timer) clearInterval(timer); timer = null; return (running || Promise.resolve()).catch(() => {}); }

module.exports = { request, run, openFor, reached, supersede, serial, start, stop, ALERT_AT, DEFER_ALERT_AT };

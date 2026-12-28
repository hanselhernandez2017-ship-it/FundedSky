'use strict';
// Paper Trading Engine (PTE) provisioning: opening the engine account of a new prop account. Plan: /tmp/team/pte/plan.md, 1.5.
//
// enqueue(c, a, { S, req?, actor })   inside the purchase transaction (bridge.openFor, when server/pte/switch.js picks 'pte'). Writes the
//     trade_accounts row (engine 'pte', ext_id fs-<accounts.id>, status 'provisioning', ext_cfg = the AccountConfig) and a
//     pte_provision row holding the full CreateAccountRequest, and marks accounts.engine 'pte'. No network call inside the
//     transaction: a rollback leaves nothing behind. A repeat (retried webhook) returns the existing row with created false.
// run()   the worker (after commit, every 5 s, at boot). Claims due rows with FOR UPDATE SKIP LOCKED and pushes next_at forward, so
//     two app instances (Railway during a deploy) never send the same row at once; then POST /v1/accounts with the stored body
//     (the same body every time, so a retry is a replay, never a second account):
//       201 / 200 replayed   -> activate: trade account 'active', first trade day, outbox 'opened' (bridge delivers it), done.
//       202 pending          -> 'pending' with the commandId; the same body is sent again later (200 replay once it exists).
//       409                  -> GET the account and compare trader, balance and every config field we sent: same -> activate;
//                               not readable yet (404) -> retry; different -> 'failed' + risk alert (never overwritten).
//       422 / 400            -> 'failed' + risk alert, no retry (our config was refused; staff fix and requeue).
//       401/403/429/5xx/timeout/uncertain/not configured -> retry with backoff (5 s doubling, at most 5 minutes); one alert
//                               after ALERT_AT tries. An uncertain POST is safe to repeat: same id and body.
//   Every outcome is audited on the FundedSky account (pte.provision.*). Errors are kept as plain sentences with the engine's
//   code; never a header, token or response body.
// created(t, accountId, event)   for the ingester (lane 10): ACCOUNT_CREATED seen in the journal activates the same way (idempotent).
// on('active', fn({ acctId, extId, fsAccount }))   after an activation commits (the ingester follows the account from here).

const EventEmitter = require('events');
const db = require('../db');
const ids = require('./ids');
const CFG = require('./config');
const R = require('../rules');

const ev = new EventEmitter();
const MAX_BACKOFF = 300e3;
const ALERT_AT = 10;
const CLAIM_SEC = 60;
const r6 = (x) => Math.round(Number(x) * 1e6) / 1e6;
const client = () => require('./client');
const backoffMs = (tries) => Math.min(MAX_BACKOFF, 5000 * 2 ** Math.max(0, tries - 1));
const alert = (text) => require('../integrations').alert('risk', text).catch(() => {});

// Fees and the position cap the engine is told, from our engine's settings (kv trade.cfg), so both engines charge the same
async function cfgOpts(q) {
  const r = await q.one("SELECT v FROM kv WHERE k='trade.cfg'").catch(() => null); const v = (r && r.v) || {}; const o = {};
  for (const k of ['takerBps', 'makerBps', 'maxPositionNotional', 'minNotional', 'maxOpenOrders']) if (v[k] != null && v[k] !== '' && Number.isFinite(+v[k]) && +v[k] >= 0) o[k] = +v[k];
  return o;
}

// The CreateAccountRequest for a FundedSky account and its snapshot (throws on a snapshot the engine must never get)
async function requestFor(q, a, S) {
  const m = CFG.configFor(S, await cfgOpts(q));
  return { body: { accountId: ids.account(a.id), traderId: ids.trader(a.user_id), initialBalance: m.initialBalance, config: m.config }, unsupported: m.unsupported };
}

async function enqueue(c, a, o = {}) {
  const S = o.S || o.rules; if (!S || S.mode !== 'perps') throw new Error('pte provision: a perps rules snapshot is needed');
  const uid = parseInt(a.user_id, 10); const fsId = String(a.id || '');
  const { body, unsupported } = o.req || await requestFor(c, a, S);
  const start = r6(S.start); const kind = S.kind;
  const ta = await c.one(`INSERT INTO trade_accounts(user_id,kind,fs_account,start_balance,balance,rules,day_start_equity,day_start_at,high_water,engine,ext_id,status,ext_cfg)
    VALUES($1,$2,$3,$4,$4,$5,$4,$6,$4,'pte',$7,'provisioning',$8) ON CONFLICT (fs_account) WHERE fs_account IS NOT NULL DO NOTHING RETURNING *`,
  [uid, kind, fsId, start, JSON.stringify(S), R.utcMidnight(new Date()), body.accountId, JSON.stringify(body.config)]);
  if (!ta) {
    const old = await c.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [fsId]);
    if (!old || old.user_id !== uid) throw Object.assign(new Error('That FundedSky account already has a trade account for another trader.'), { status: 409 });
    return Object.assign(old, { created: false });
  }
  await c.q('INSERT INTO pte_provision(acct_id,ext_id,body) VALUES($1,$2,$3)', [ta.id, body.accountId, JSON.stringify(body)]);
  await c.q("UPDATE accounts SET engine='pte' WHERE id=$1", [fsId]);
  await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [o.actor || null, 'pte.provision.queued', fsId,
    JSON.stringify({ trade: 'T' + ta.id, ext: body.accountId, kind, start, phase: body.config.phase, why: o.why || null, unsupported: unsupported.map((x) => x.rule) })]);
  soon();
  return Object.assign(ta, { created: true });
}

// ---------- activation ----------
// In t: the trade account by PTE id, locked. -> { acctId, extId, fsAccount } when this call activated it, else null
async function activateIn(t, extId, o = {}) {
  const ta = await t.one('SELECT * FROM trade_accounts WHERE ext_id=$1 FOR UPDATE', [extId]); if (!ta) return null;
  await t.q("UPDATE pte_provision SET status='done', last_error=NULL, updated_at=now() WHERE acct_id=$1 AND status <> 'done'", [ta.id]);
  if (ta.status !== 'provisioning') return null;
  const now = new Date();
  // the day's base for the Daily Loss line: the starting balance when the row has none (an account made outside enqueue), so the
  // meter is right from the first minute, before the engine's first DAY_ROLLED
  await t.q("UPDATE trade_accounts SET status='active', ext_status='ACTIVE', day_start_equity=COALESCE(day_start_equity, start_balance), day_start_at=$2, updated_at=now() WHERE id=$1", [ta.id, R.utcMidnight(now)]);
  await t.q('INSERT INTO trade_days(acct_id,day,start_equity) VALUES($1,$2,$3) ON CONFLICT (acct_id,day) DO NOTHING', [ta.id, R.utcDay(now), r6(ta.start_balance)]);
  const S = ta.rules || {};
  await t.q('INSERT INTO trade_events(acct_id,fs_account,kind,key,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT (key) WHERE key IS NOT NULL DO NOTHING', [ta.id, ta.fs_account, 'opened', 'opened:' + ta.fs_account,
    JSON.stringify({ fsAccount: ta.fs_account, kind: ta.kind, start: r6(ta.start_balance), plan: S.plan || null, size: S.size || null, user: ta.user_id, engine: 'pte', ext: extId })]);
  await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['pte.provision.done', ta.fs_account || 'T' + ta.id, JSON.stringify({ trade: 'T' + ta.id, ext: extId, via: o.via || 'create', seq: o.seq != null ? o.seq : undefined })]);
  return { acctId: Number(ta.id), extId, fsAccount: ta.fs_account };
}
function announce(r) {
  if (!r) return;
  try { require('../trade/bridge').drain().catch((e) => console.error('[pte] outbox', e.message)); } catch (e) { /* bridge not loaded */ }
  ev.emit('active', r);
}
async function activate(extId, o) { const r = await db.tx((t) => activateIn(t, extId, o)); announce(r); return r; }
// The ingester saw ACCOUNT_CREATED: same activation, in the ingester's transaction (announce after its commit with the return value)
async function created(t, accountId, event) { return activateIn(t, String(accountId || ''), { via: 'journal', seq: event && event.sequence != null ? Number(event.sequence) : undefined }); }

// ---------- worker ----------
async function note(row, set, msg, audit) {
  const ks = Object.keys(set);
  await db.tx(async (t) => {
    await t.q(`UPDATE pte_provision SET ${ks.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 AND status <> 'done'`, [row.id, ...ks.map((k) => set[k])]);
    if (audit) await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [audit, row.fs_account || 'T' + row.acct_id, JSON.stringify({ trade: 'T' + row.acct_id, ext: row.ext_id, error: msg || undefined, tries: row.tries })]);
  });
}
const errText = (e) => (e && e.code ? `${e.message} (${e.code}${e.status ? ' ' + e.status : ''})${e.detail ? ': ' + e.detail : ''}` : String((e && e.message) || e)).slice(0, 400);
const decEq = (x, y) => (typeof x === 'string' || typeof x === 'number') && (typeof y === 'string' || typeof y === 'number') && x !== '' && y !== '' && Number.isFinite(Number(x)) && Number(x) === Number(y);
function same(x, y) {
  if (decEq(x, y)) return true;
  if (x && y && typeof x === 'object' && typeof y === 'object') return Object.keys(x).every((k) => same(x[k], y[k]));
  return x === y;
}
// The fields that differ between what we sent and the engine's account (only the fields we sent; the record may add defaults)
function diff(body, acct) {
  const out = [];
  if (!acct || acct.traderId !== body.traderId) out.push('traderId');
  if (!acct || !decEq(acct.initialBalance, body.initialBalance)) out.push('initialBalance');
  const rc = (acct && acct.config) || {};
  for (const k of Object.keys(body.config || {})) if (!same(body.config[k], rc[k])) out.push('config.' + k);
  return out;
}

async function sendOne(row) {
  const C = client(); const body = row.body; const ext = row.ext_id; const as = { role: 'platform', subject: ids.PLATFORM };
  const retry = (e, extra) => note(row, Object.assign({ status: extra && extra.status ? extra.status : row.status, next_at: new Date(Date.now() + backoffMs(row.tries)), last_error: errText(e) }, extra && extra.command_id ? { command_id: extra.command_id } : {}), errText(e),
    row.tries === ALERT_AT ? 'pte.provision.stuck' : null).then(() => { if (row.tries === ALERT_AT) alert(`:warning: Trading Engine account ${ext} (${row.fs_account}) is still not open after ${row.tries} tries: ${errText(e)}. The trader cannot trade it yet.`); return 'retry'; });
  const fail = async (msg) => { await note(row, { status: 'failed', last_error: msg }, msg, 'pte.provision.failed'); alert(`:warning: Trading Engine refused to open ${ext} (${row.fs_account}): ${msg}. Nothing will be retried; fix and requeue it in Back Office.`); return 'failed'; };
  let r;
  try { r = await C.call('POST', '/v1/accounts', { as, body, read: false }); } catch (e) {
    if (e && e.status === 409) {
      let g; try { g = await C.call('GET', '/v1/accounts/' + encodeURIComponent(ext), { as }); } catch (e2) { return retry(e2); }
      const d = diff(body, g.data);
      if (d.length) return fail(`an account ${ext} already exists on the engine with a different ${d.join(', ')}`);
      await activate(ext, { via: 'conflict_match' }); return 'active';
    }
    if (e && (e.status === 422 || e.status === 400)) return fail(errText(e));
    return retry(e);
  }
  if (r.pending) return retry({ message: 'The engine accepted the request and is still opening the account', code: 'PENDING' }, { status: 'pending', command_id: r.commandId || null });
  if (r.status === 201 || r.status === 200) {
    const seq = r.data && r.data.event && r.data.event.sequence;
    await activate(ext, { via: r.replayed ? 'replay' : 'create', seq }); return 'active';
  }
  return retry({ message: 'Unexpected answer ' + r.status, code: 'BAD_RESPONSE' });
}

let running = null;
// One pass over the due rows. -> { sent, active, retry, failed }
function run(limit = 20) {
  if (running) return running;
  running = (async () => {
    const out = { sent: 0, active: 0, retry: 0, failed: 0 };
    const rows = await db.tx((t) => t.all(`UPDATE pte_provision p SET tries=p.tries+1, next_at=now() + make_interval(secs => $2), updated_at=now()
      FROM (SELECT id FROM pte_provision WHERE status IN ('queued','pending') AND next_at <= now() ORDER BY next_at LIMIT $1 FOR UPDATE SKIP LOCKED) d
      WHERE p.id=d.id RETURNING p.*, (SELECT fs_account FROM trade_accounts WHERE id=p.acct_id) AS fs_account`, [limit, CLAIM_SEC]));
    for (const row of rows) {
      out.sent++;
      try { const k = await sendOne(row); out[k] = (out[k] || 0) + 1; } catch (e) { out.retry++; console.error(`[pte] provision ${row.ext_id}: ${errText(e)}`); }
    }
    return out;
  })().finally(() => { running = null; });
  return running;
}
// Staff: put a failed row back in the queue (after fixing the cause). -> true when requeued
async function requeue(acctId, actorId) {
  return db.tx(async (t) => {
    const p = await t.one("UPDATE pte_provision SET status='queued', next_at=now(), tries=0, updated_at=now() WHERE acct_id=$1 AND status='failed' RETURNING ext_id", [acctId]); if (!p) return false;
    const ta = await t.one('SELECT fs_account FROM trade_accounts WHERE id=$1', [acctId]);
    await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actorId || null, 'pte.provision.requeue', (ta && ta.fs_account) || 'T' + acctId, JSON.stringify({ trade: 'T' + acctId, ext: p.ext_id })]);
    soon(); return true;
  });
}

const job = (fn) => (db.job ? db.job(fn) : fn());
let timer = null; let stopped = false;
const tick = () => job(() => run()).catch((e) => console.error('[pte] provision', e.message));
// After the purchase commits (enqueue cannot see the commit; a run before it finds nothing and the 5 s timer picks it up)
function soon() { if (stopped || !timer) return; const h = setTimeout(tick, 500); if (h.unref) h.unref(); }
function start() { if (timer) return; stopped = false; timer = setInterval(tick, 5000); if (timer.unref) timer.unref(); const h = setTimeout(tick, 3000); if (h.unref) h.unref(); }
function stop() { stopped = true; if (timer) clearInterval(timer); timer = null; return (running || Promise.resolve()).catch(() => {}); }

module.exports = { enqueue, requestFor, cfgOpts, run, created, activate, requeue, diff, start, stop, on: (k, fn) => ev.on(k, fn), off: (k, fn) => ev.off(k, fn), ALERT_AT };

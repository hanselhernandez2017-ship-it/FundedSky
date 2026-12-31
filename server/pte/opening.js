'use strict';
// Paper Trading Engine (PTE): engine account openings that went wrong, for Back Office > Trading Engine > Account Opening
// (server/pte/adminapi.js) and the trader's bell. Audit /tmp/team/engine-parity/audit.md G5, lane C. Owner decision Q1 (default):
// staff requeue + trader bell; no automatic refund (a refund stays a staff action on the order).
//
// checks()                   the read-back of opened accounts (lane A): counts, and the mismatched or unreadable ones.
// list()                     openings that need a person: pte_provision 'failed', or still 'queued'/'pending' LATE_MIN minutes after
//                            the purchase, with the order, trader, plan, error and age. Database only.
// requeue(tradeId, u, why)   one transaction: lock the pte_provision row, check it may be sent again, put it back in the queue
//                            (failed -> queued, tries 0; late queued/pending the worker has tried -> due now, tries 0) and audit pte.provision.requeue with the
//                            staff member and reason. Then the worker runs (server/pte/provision.js run()). The worker always sends the
//                            stored body (same accountId), so a requeue is a replay, never a second engine account: 201/200 -> active,
//                            409 with the same config -> active, a different one -> failed again. A second requeue of a row that is
//                            already queued, or already open, is refused (409) and changes nothing.
//                            Refused also when the FundedSky account is no longer open (closed, refunded) or its order is not paid.
// bells()                    the trader's bell, once each (auto_sent, in the same transaction as the notification):
//                              pte.open.wait.<pte_provision id>   "Your account <id> is being set up" when the opening failed or is late;
//                              pte.open.ready.<pte_provision id>  "Your account <id> is ready" once it opens: after a wait bell, or
//                                                                  for every account bought on the engine (core.fulfilOrder no longer
//                                                                  says "ready" at purchase for one; it writes the audit row
//                                                                  pte.ready.deferred, and the purchase's own bell and 'ready' email,
//                                                                  core.readyNote, go here instead). One key, so exactly one ready.
//                                                                  A Phase 2 opened on the engine (core.openPhase2 writes
//                                                                  pte.phase2.deferred) gets "Your Phase 2 account <id> is ready"
//                                                                  and the 'phase2' email here instead (core.phase2Note).
//                                                                  A funded account opened on the engine (core.activateFunded
//                                                                  writes pte.funded.deferred) gets "You're funded" and the
//                                                                  'funded' email here instead (core.fundedNote).
// start() / stop()           bells() every minute and shortly after an activation (provision 'active'); server/automations.js.

const db = require('../db');

const LATE_MIN = 10;
const opts = { everyMs: 60 * 1000, firstMs: 15 * 1000, readyDays: 14 };
const bad = (m, s) => require('../util').bad(m, s);

const WAIT = (id) => ({ title: `Your account ${id} is being set up`, body: 'Opening it on SkyX is taking longer than usual. Our team is on it, and we will tell you here as soon as it is ready. You do not need to do anything.' });
const READY = (id) => ({ title: `Your account ${id} is ready`, body: 'It is open on SkyX now. Your rules are on the account page.' });

// The rows the page lists (newest problem first is less useful than oldest: oldest first, failed before late)
async function list(o = {}) {
  const late = Number.isFinite(o.lateMin) ? o.lateMin : LATE_MIN; const limit = Math.max(1, Math.min(500, o.limit || 200));
  const rows = await db.all(`SELECT p.acct_id, p.ext_id, p.status, p.tries, p.last_error, p.created_at, p.updated_at, p.next_at, p.command_id,
      t.fs_account, t.status AS trade_status, t.user_id, t.rules->>'plan' AS rplan, t.start_balance, u.tid, u.first, u.last, a.plan, a.size, a.kind, a.phase, a.parent_id,
      o.code AS order_code, o.status AS order_status, rq.created_at AS requeued_at, rq.actor_id AS requeued_by
    FROM pte_provision p JOIN trade_accounts t ON t.id=p.acct_id
      LEFT JOIN users u ON u.id=t.user_id
      LEFT JOIN accounts a ON a.id=t.fs_account
      LEFT JOIN accounts pa ON pa.id=a.parent_id
      LEFT JOIN orders o ON o.id=COALESCE(a.order_id, pa.order_id)
      LEFT JOIN LATERAL (SELECT created_at, actor_id FROM audit WHERE target=t.fs_account AND action='pte.provision.requeue' ORDER BY id DESC LIMIT 1) rq ON t.fs_account IS NOT NULL
    WHERE p.status='failed' OR (p.status IN ('queued','pending') AND p.created_at < now() - make_interval(mins => $1))
    ORDER BY (p.status='failed') DESC, p.created_at LIMIT $2`, [late, limit]);
  const now = Date.now();
  const planName = await planNamer();
  return rows.map((r) => {
    const why = blocked(r, late);
    return {
      trade: Number(r.acct_id), account: r.fs_account, ext: r.ext_id, status: r.status, tries: r.tries,
      error: r.last_error ? String(r.last_error).slice(0, 400) : null, createdAt: r.created_at, updatedAt: r.updated_at,
      nextAt: ['queued', 'pending'].includes(r.status) ? r.next_at : null, ageSec: Math.max(0, Math.round((now - new Date(r.created_at).getTime()) / 1000)),
      order: r.order_code || null, orderStatus: r.order_status || null, phase2: !!r.parent_id && r.kind !== 'funded', plan: planName(r.plan || r.rplan), size: r.size != null ? Number(r.size) : r.start_balance != null ? Number(r.start_balance) : null, kind: r.kind || null,
      trader: r.user_id ? { id: r.user_id, tid: r.tid, name: `${r.first || ''} ${r.last || ''}`.trim() || r.tid } : null,
      requeuedAt: r.requeued_at || null, canRequeue: !why, why: why || null
    };
  });
}

// The read-back of opened accounts (server/pte/provision.js verify, lane A; the same state names as provision.checkOf):
// counts per state, and the accounts that need a person ('mismatch': the engine holds other rules than we sent, or rules we did not
// send; 'unread': it could not be read back). -> { counts: { ok, mismatch, unread, checking }, rows }
async function checks(o = {}) {
  const limit = Math.max(1, Math.min(500, o.limit || 200));
  const [c, rows] = await Promise.all([
    db.one(`SELECT count(*) FILTER (WHERE verify='ok')::int ok, count(*) FILTER (WHERE verify='mismatch')::int mismatch,
      count(*) FILTER (WHERE verify='unread')::int unread, count(*) FILTER (WHERE verify IS NULL)::int checking FROM pte_provision WHERE status='done'`),
    db.all(`SELECT p.acct_id, p.ext_id, p.verify, p.verify_diff, p.verify_error, p.verified_at, t.fs_account, t.user_id, t.rules->>'plan' AS rplan, t.start_balance,
        u.tid, u.first, u.last, a.plan, a.size
      FROM pte_provision p JOIN trade_accounts t ON t.id=p.acct_id LEFT JOIN users u ON u.id=t.user_id LEFT JOIN accounts a ON a.id=t.fs_account
      WHERE p.status='done' AND p.verify IN ('mismatch','unread') ORDER BY p.verified_at DESC NULLS LAST LIMIT $1`, [limit])
  ]);
  const planName = await planNamer();
  return {
    counts: c,
    rows: rows.map((r) => {
      const d = r.verify_diff || {};
      const diffs = (Array.isArray(d.diffs) ? d.diffs : []).map((x) => ({ field: x.field, sent: x.sent, held: x.held }))
        .concat((Array.isArray(d.extra) ? d.extra : []).map((x) => ({ field: x.field, sent: null, held: x.held, extra: true }))).slice(0, 30);
      return { trade: Number(r.acct_id), account: r.fs_account, ext: r.ext_id, state: r.verify, diffs, error: r.verify_error ? String(r.verify_error).slice(0, 300) : null, at: r.verified_at,
        plan: planName(r.plan || r.rplan), size: r.size != null ? Number(r.size) : r.start_balance != null ? Number(r.start_balance) : null,
        trader: r.user_id ? { id: r.user_id, tid: r.tid, name: `${r.first || ''} ${r.last || ''}`.trim() || r.tid } : null };
    })
  };
}
async function planNamer() {
  let cat = null; try { cat = await require('../core').catalog(); } catch (e) { cat = null; }
  return (id) => { if (!id) return null; try { return require('../catalog').displayName(id, { cat }) || id; } catch (e) { return id; } };
}

// Why a row may not be sent again, or '' (the same check runs inside requeue's transaction on the locked row)
function blocked(r, late) {
  if (r.status === 'done' || r.trade_status !== 'provisioning') return 'This account is already open on the engine.';
  if (r.phase && r.phase !== 'active') return `The FundedSky account is ${r.phase}, so it is not opened on the engine. Nothing to requeue.`;
  if (r.order_status && r.order_status !== 'paid') return `The order is ${r.order_status}, so the account is not opened. A refund stays with Finance.`;
  if (r.status === 'queued' && !(r.tries > 0)) return 'This opening is already queued. The engine is asked within a few seconds.';
  if (['queued', 'pending'].includes(r.status) && new Date(r.created_at).getTime() > Date.now() - (late == null ? LATE_MIN : late) * 60000) return 'This account is still being opened. It can be requeued once it is ' + LATE_MIN + ' minutes old.';
  return '';
}

function runSoon() {
  const P = require('./provision');
  const go = () => (db.job ? db.job(() => P.run()) : P.run());
  const h = setTimeout(() => { Promise.resolve().then(go).catch((e) => console.error('[pte opening] run', e.message)); }, 200); if (h.unref) h.unref();
}

// -> { ok, account, from, tries }   (bad() 404 / 409 when there is nothing to send again)
async function requeue(tradeId, u, reason) {
  const id = parseInt(tradeId, 10); if (!(id > 0)) bad('That account opening was not found.', 404);
  const out = await db.tx(async (t) => {
    const p = await t.one('SELECT * FROM pte_provision WHERE acct_id=$1 FOR UPDATE', [id]);
    if (!p) bad('That account opening was not found.', 404);
    const r = await t.one(`SELECT t.fs_account, t.status AS trade_status, t.user_id, a.phase, o.status AS order_status
      FROM trade_accounts t LEFT JOIN accounts a ON a.id=t.fs_account LEFT JOIN accounts pa ON pa.id=a.parent_id
      LEFT JOIN orders o ON o.id=COALESCE(a.order_id, pa.order_id) WHERE t.id=$1`, [id]);
    const why = blocked(Object.assign({}, r, { status: p.status, tries: p.tries, created_at: p.created_at }));
    if (why) bad(why, 409);
    await t.q("UPDATE pte_provision SET status='queued', next_at=now(), tries=0, updated_at=now() WHERE id=$1", [p.id]);
    const meta = { trade: 'T' + id, ext: p.ext_id, from: p.status, tries: p.tries, error: p.last_error ? String(p.last_error).slice(0, 200) : null, reason, user: r.user_id };
    await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [u.id, 'pte.provision.requeue', r.fs_account || 'T' + id, JSON.stringify(meta)]);
    return { ok: true, account: r.fs_account, from: p.status, tries: p.tries };
  });
  runSoon();
  return out;
}

// ---------- trader bell ----------
async function bellOnce(key, userId, msg, go) {
  return db.tx(async (t) => {
    const got = await t.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', [key]);
    if (!got) return false;
    await require('../core').notify(t, userId, msg.title, msg.body, go);
    return true;
  });
}
async function readyOnce(key, userId, fsId) {
  return db.tx(async (t) => {
    const got = await t.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', [key]);
    if (!got) return false;
    await require('../core').readyNote(t, userId, fsId);
    return true;
  });
}
// a Phase 2 opened on the engine (core.openPhase2 deferred it): "Your Phase 2 account is ready" bell, then the 'phase2' email after commit
async function phase2Once(key, userId, fsId) {
  let send = null;
  const ok = await db.tx(async (t) => {
    const got = await t.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', [key]);
    if (!got) return false;
    send = await require('../core').phase2Note(t, userId, fsId);
    return true;
  });
  if (ok && send) { try { send(); } catch (e) { console.error('[pte opening] phase2 email', e.message); } }
  return ok;
}
// a funded account opened on the engine (core.activateFunded deferred it): "You're funded" bell, then the 'funded' email after commit
async function fundedOnce(key, userId, fsId) {
  let send = null;
  const ok = await db.tx(async (t) => {
    const got = await t.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', [key]);
    if (!got) return false;
    send = await require('../core').fundedNote(t, userId, fsId);
    return true;
  });
  if (ok && send) { try { send(); } catch (e) { console.error('[pte opening] funded email', e.message); } }
  return ok;
}
let busy = null;
function bells() {
  if (busy) return busy;
  busy = (async () => {
    const out = { wait: 0, ready: 0 };
    const waits = await db.all(`SELECT p.id, t.fs_account, t.user_id FROM pte_provision p JOIN trade_accounts t ON t.id=p.acct_id
      LEFT JOIN accounts a ON a.id=t.fs_account
      WHERE (p.status='failed' OR (p.status IN ('queued','pending') AND p.created_at < now() - make_interval(mins => $1)))
        AND t.status='provisioning' AND t.fs_account IS NOT NULL AND COALESCE(a.phase,'active')='active'
        AND NOT EXISTS (SELECT 1 FROM auto_sent s WHERE s.key='pte.open.wait.' || p.id) ORDER BY p.id LIMIT 200`, [LATE_MIN]);
    for (const w of waits) if (await bellOnce('pte.open.wait.' + w.id, w.user_id, WAIT(w.fs_account), 'account?acct=' + w.fs_account)) out.wait++;
    const ready = await db.all(`SELECT p.id, t.fs_account, t.user_id, EXISTS (SELECT 1 FROM audit d WHERE d.action='pte.ready.deferred' AND d.target=t.fs_account) AS deferred,
        EXISTS (SELECT 1 FROM audit d WHERE d.action='pte.phase2.deferred' AND d.target=t.fs_account) AS phase2,
        EXISTS (SELECT 1 FROM audit d WHERE d.action='pte.funded.deferred' AND d.target=t.fs_account) AS funded
      FROM pte_provision p JOIN trade_accounts t ON t.id=p.acct_id
      WHERE p.status='done' AND p.updated_at > now() - make_interval(days => $1) AND t.status IN ('active','paused') AND t.fs_account IS NOT NULL
        AND (EXISTS (SELECT 1 FROM auto_sent s WHERE s.key='pte.open.wait.' || p.id) OR EXISTS (SELECT 1 FROM audit d WHERE d.action IN ('pte.ready.deferred','pte.phase2.deferred','pte.funded.deferred') AND d.target=t.fs_account))
        AND NOT EXISTS (SELECT 1 FROM auto_sent s WHERE s.key='pte.open.ready.' || p.id) ORDER BY p.id LIMIT 200`, [opts.readyDays]);
    // deferred at purchase: the purchase's own bell and 'ready' email (core.readyNote); otherwise (bought before the deferral, then late) the short ready bell
    // a Phase 2 deferred by core.openPhase2: "Your Phase 2 account is ready" and the 'phase2' email (core.phase2Note)
    // a funded account deferred by core.activateFunded: "You're funded" and the 'funded' email (core.fundedNote)
    for (const w of ready) if (w.funded ? await fundedOnce('pte.open.ready.' + w.id, w.user_id, w.fs_account) : w.phase2 ? await phase2Once('pte.open.ready.' + w.id, w.user_id, w.fs_account) : w.deferred ? await readyOnce('pte.open.ready.' + w.id, w.user_id, w.fs_account) : await bellOnce('pte.open.ready.' + w.id, w.user_id, READY(w.fs_account), 'account?acct=' + w.fs_account)) out.ready++;
    return out;
  })().finally(() => { busy = null; });
  return busy;
}

let timers = []; let onActive = null;
const tick = () => (db.job ? db.job(() => bells()) : bells()).catch((e) => console.error('[pte opening] bells', e.message));
function start() {
  if (timers.length) return;
  const keep = (h) => { if (h.unref) h.unref(); timers.push(h); };
  keep(setTimeout(() => { keep(setInterval(tick, opts.everyMs)); tick(); }, opts.firstMs));
  // an account opened (worker or journal): its ready bell goes in a couple of seconds, not at the next minute
  onActive = () => { const h = setTimeout(tick, 2000); if (h.unref) h.unref(); };
  try { require('./provision').on('active', onActive); } catch (e) { console.error('[pte opening] provision events', e.message); }
}
function stop() {
  timers.forEach((h) => clearTimeout(h)); timers = [];
  if (onActive) { try { require('./provision').off('active', onActive); } catch (e) { /* not loaded */ } onActive = null; }
  return (busy || Promise.resolve()).catch(() => {});
}

module.exports = { list, checks, requeue, bells, start, stop, opts, LATE_MIN, WAIT, READY, _blocked: blocked };

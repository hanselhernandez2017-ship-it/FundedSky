'use strict';
// Balance adjustments on Paper Trading Engine (PTE) accounts (plan /tmp/team/pte/plan.md lane 17). Money: reviewer sign-off before deploy.
//
// Who calls it:
//   packs.useCard   the Balance Card ($500 boost) on an engine 'pte' account      id fs-card-<user_cards.id>   mode kv pte.cardMode
//   packs refund    a refunded order takes that boost back (a reversal)           id fs-card-<id>:back, reverses fs-card-<id>
//   admin.js        staff credit / debit (Back Office Adjust Balance)             id fs-adj-<audit id>         mode kv pte.staffAdjustMode
//   pte/payouts.js  a payout's debit and, on a deny or cancel, its reversal       id fs-pay-<id>, fs-pay-<id>:back   COUNT_AS_PROFIT
//                   (kind 'payout'; the mode is payouts.PAYOUT_MODE, never a setting: a payout must not move the max loss line)
//
// Modes (FIN + RISK decision still open, plan section 5 item 9): kv pte.cardMode is 'KEEP_LIMITS' (default) or 'SCALE_LIMITS';
// kv pte.staffAdjustMode is 'KEEP_LIMITS' (default), 'SCALE_LIMITS' or 'COUNT_AS_PROFIT'. A bare string or { mode } is read; anything
// else falls back to KEEP_LIMITS. The mode is saved with the intent, so a later change never alters an adjustment already started.
//
// Once per id. Every step is an audit row whose target is the adjustmentId (audit_target_id index):
//   pte.adjust.intent    written in the caller's transaction (card marked used, staff request recorded): exactly what will be sent,
//                        plus fromSeq (our journal cursor then; the engine's adjustment can only come after it)
//   pte.adjust.posting   committed just before the one POST, claimed under an advisory lock, so two processes never both send
//   pte.adjust.applied | pte.adjust.refused | pte.adjust.conflict    the outcome; final for that intent
//   pte.adjust.stuck     staff were alerted that it is still unconfirmed (we keep looking, we never resend)
// After pte.adjust.posting the only thing ever done for that intent is a lookup: the account's journal (GET /events after fromSeq)
// for BALANCE_ADJUSTED with our adjustmentId. An uncertain answer (timeout, dropped connection, 5xx), 202 PENDING and
// DUPLICATE_ADJUSTMENT_ID all go to that lookup. A plain refusal (422 and other non-uncertain errors) means nothing was applied: the
// outcome is 'refused' and a new intent for the same id may be written later (a Balance Card used again after it came back).
//
// The balance is mirrored by server/pte/ingest.js from that same BALANCE_ADJUSTED event, and the trader's bell comes from the
// bridge's 'adjusted' delivery, so this file never writes trade_accounts or accounts.balance.
//
// Wiring for wave 3 (server/index.js): adjust.start() at boot, adjust.stop() at shutdown (sweep every 30 s, single runner by lease).

const db = require('../db');
const ids = require('./ids');
const { bad } = require('../util');

const pte = () => require('./client');
const I = () => require('../integrations');

const PLATFORM_AS = { role: 'platform', subject: ids.PLATFORM };
const MODES = ['KEEP_LIMITS', 'SCALE_LIMITS', 'COUNT_AS_PROFIT'];
const CARD_MODES = ['KEEP_LIMITS', 'SCALE_LIMITS'];
const DEFAULT_MODE = 'KEEP_LIMITS';
const OUTCOMES = ['pte.adjust.applied', 'pte.adjust.refused', 'pte.adjust.conflict'];
// the client's sentences are written for orders; these read right for a balance adjustment
const WORDS = { INSUFFICIENT_MARGIN: 'The account does not have enough free margin for this debit.', PAYOUT_PENDING: 'A payout is waiting for review on this account. Try again after it is decided.', TRADING_HALTED: 'Trading is halted on the engine right now, so a debit cannot be made. Try again later.' };
const opts = { everyMs: 30000, minAgeMs: 30000, stuckMs: 15 * 60000, maxAgeDays: 14, pageLimit: 1000, maxPages: 50, lease: true };

const r2 = (x) => Math.round(Number(x) * 100) / 100;
const dec2 = (x) => r2(x).toFixed(2);
const money = (v) => (Number(v) < 0 ? '-' : '') + '$' + Math.abs(Number(v)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isPte = (ta) => !!ta && ta.engine === 'pte';
const audit = (q, actor, action, target, meta) => q.one('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4) RETURNING id', [actor || null, action, target, JSON.stringify(meta || {})]);
function alert(text, data) { setImmediate(() => { try { Promise.resolve(I().alert('risk', text, data)).catch((e) => console.error('[pte] adjust alert', e.message)); } catch (e) { console.error('[pte] adjust alert', e.message); } }); }
const lockId = (q, id) => q.q('SELECT pg_advisory_xact_lock(hashtext($1))', ['pte.adjust:' + id]);

// ---------- settings ----------
async function modeSetting(q, key, allowed) {
  const row = await (q || db).one('SELECT v FROM kv WHERE k=$1', [key]).catch(() => null);
  const v = row ? row.v : null; const m = typeof v === 'string' ? v : v && typeof v === 'object' ? v.mode : null;
  if (m == null) return DEFAULT_MODE;
  if (allowed.includes(m)) return m;
  console.warn(`[pte] kv ${key} = ${JSON.stringify(m)} is not one of ${allowed.join(', ')}; using ${DEFAULT_MODE}`);
  return DEFAULT_MODE;
}
const cardMode = (q) => modeSetting(q, 'pte.cardMode', CARD_MODES);
const staffMode = (q) => modeSetting(q, 'pte.staffAdjustMode', MODES);

// Why an engine account cannot take an adjustment now, in words ('' when it can)
function refusal(ta) {
  if (!isPte(ta)) return 'This account does not trade on the new trading engine.';
  if (!ids.valid(ta.ext_id || '')) return `${ta.fs_account || 'This account'} is still being opened on the trading engine. Try again in a minute.`;
  if (!['active', 'paused'].includes(ta.status)) return `${ta.fs_account || 'This account'} is ${ta.status}, so its balance cannot be changed.`;
  return '';
}

// ---------- records ----------
// The latest round for an id: its intent and what followed it. -> { intent, posting, outcome, stuck } (intent null: none yet)
async function load(id, q) {
  const rows = await (q || db).all("SELECT id, action, meta, created_at FROM audit WHERE target=$1 AND action LIKE 'pte.adjust.%' ORDER BY id", [id]);
  let k = -1; rows.forEach((r, i) => { if (r.action === 'pte.adjust.intent') k = i; });
  if (k < 0) return { id, intent: null, posting: null, outcome: null, stuck: null };
  const after = rows.slice(k + 1); const find = (a) => after.find((r) => a.includes(r.action)) || null;
  return { id, intent: rows[k], posting: find(['pte.adjust.posting']), outcome: find(OUTCOMES), stuck: find(['pte.adjust.stuck']) };
}
// What an outcome row means for the caller
function result(st) {
  const o = st.outcome; const m = (o && o.meta) || {}; const base = { id: st.id, kind: st.intent && st.intent.meta.kind };
  if (!o) return Object.assign(base, { state: 'pending' });
  if (o.action === 'pte.adjust.applied') return Object.assign(base, { state: 'applied', balanceAfter: m.balanceAfter, seq: m.seq, already: !!m.already });
  if (o.action === 'pte.adjust.refused') return Object.assign(base, { state: 'refused', code: m.code, message: m.message });
  return Object.assign(base, { state: 'conflict', message: m.what });
}

// In the caller's transaction t, with the trade account locked by the caller: record what will be sent. Refuses while an earlier
// round for the same id is open or applied. o: { adjustmentId (omit for staff: fs-adj-<this audit id>), kind, amount, mode,
// reverses, reason, actor, ref, key }. -> { id, auditId }
async function intent(t, ta, o = {}) {
  const why = refusal(ta); if (why) bad(why, 409);
  const reversal = !!o.reverses;
  if (reversal ? !ids.valid(o.reverses) : !(Number.isFinite(Number(o.amount)) && r2(o.amount) !== 0 && Math.abs(r2(o.amount)) <= 1e6)) bad('Enter an amount for the adjustment.');
  if (!reversal && !MODES.includes(o.mode)) bad('The adjustment needs a mode.');
  const meta = { engine: 'pte', kind: String(o.kind || 'staff'), account: ta.fs_account, trade: ta.id, ext: ta.ext_id, amount: reversal ? null : r2(o.amount), mode: reversal ? null : o.mode,
    reverses: reversal ? o.reverses : undefined, reason: String(o.reason || 'Adjustment').slice(0, 300), ref: o.ref || undefined, key: o.key || undefined, fromSeq: Number(ta.ext_seq) || 0 };
  if (o.adjustmentId) {
    const id = String(o.adjustmentId); if (!ids.valid(id)) throw new TypeError('Invalid PTE adjustment id.');
    await lockId(t, id);
    const st = await load(id, t);
    if (st.intent && !st.outcome) bad('This adjustment is already on its way to the trading engine.', 409);
    if (st.intent && st.outcome.action !== 'pte.adjust.refused') bad('This adjustment was already applied.', 409);
    const r = await audit(t, o.actor, 'pte.adjust.intent', id, meta);
    return { id, auditId: r.id };
  }
  const r = await audit(t, o.actor, 'pte.adjust.intent', '', meta);
  const id = ids.adjustment(r.id);
  await t.q('UPDATE audit SET target=$2 WHERE id=$1', [r.id, id]);
  return { id, auditId: r.id };
}

// ---------- the one send, then lookups only ----------
// The engine's BALANCE_ADJUSTED for id on account ext, after afterSeq (null: not there yet). Throws on an engine error.
async function findEvent(ext, id, afterSeq) {
  let after = Math.max(0, Number(afterSeq) || 0);
  for (let p = 0; p < opts.maxPages; p++) {
    const r = await pte().call('GET', `/v1/accounts/${encodeURIComponent(ext)}/events?afterSeq=${after}&limit=${opts.pageLimit}`, { as: PLATFORM_AS });
    const L = Array.isArray(r.data) ? r.data : [];
    const hit = L.find((e) => e && e.type === 'BALANCE_ADJUSTED' && e.data && e.data.adjustmentId === id);
    if (hit) return hit;
    if (L.length < opts.pageLimit) return null;
    const last = Number(L[L.length - 1].sequence); if (!(last > after)) return null; after = last;
  }
  return null;
}

// Record an outcome once (a lookup in the sweep and the request may finish the same intent together)
async function finish(st, action, meta, ctx) {
  const wrote = await db.tx(async (t) => {
    await lockId(t, st.id);
    const now = await load(st.id, t);
    if (!now.intent || now.intent.id !== st.intent.id || now.outcome) return false;
    await audit(t, null, action, st.id, Object.assign({ engine: 'pte', account: st.intent.meta.account, intent: st.intent.id }, meta));
    return true;
  });
  const fresh = await load(st.id);
  if (wrote) await after(fresh, ctx || {});
  return result(fresh);
}
// What follows an outcome: a refused Balance Card goes back to the trader's collection; a conflict alerts staff
async function after(st, ctx) {
  const m = st.intent.meta; const o = st.outcome;
  if (o.action === 'pte.adjust.refused' && m.kind === 'card') {
    try { await require('../packs').pteCardBack(m, { quiet: !!ctx.sync, why: o.meta.message }); } catch (e) { console.error(`[pte] adjust ${st.id}: card not returned: ${e.message}`); alert(`:warning: Balance Card adjustment ${st.id} on ${m.account} was refused by the trading engine, and returning the card failed (${e.message}). Return it by hand.`, { adjustmentId: st.id }); }
  }
  if (o.action === 'pte.adjust.conflict') alert(`:rotating_light: Balance adjustment ${st.id} on ${m.account} (${m.kind}, ${m.amount != null ? money(m.amount) : 'reversal of ' + m.reverses}): ${o.meta.what}. Check the account on the trading engine.`, { adjustmentId: st.id, account: m.account });
}

// Does the engine event match what we sent?
function matches(m, ev) {
  const d = ev.data || {};
  if (m.reverses) return d.reverses === m.reverses;
  return r2(d.amount) === r2(m.amount) && d.mode === m.mode && !d.reverses;
}
async function lookup(st, why = {}, ctx) {
  const m = st.intent.meta; let ev = null;
  try {
    ev = await findEvent(m.ext, st.id, why.dup ? 0 : m.fromSeq);
  } catch (e) {
    if (!(e && e.name === 'HttpError')) throw e;
    return Object.assign(result(st), { lookupError: e.code });
  }
  if (ev) {
    if (!matches(m, ev)) return finish(st, 'pte.adjust.conflict', { seq: ev.sequence, what: `the trading engine has an adjustment with this id for ${ev.data.amount} (${ev.data.mode || 'reversal'}), not what FundedSky sent` }, ctx);
    return finish(st, 'pte.adjust.applied', { seq: ev.sequence, balanceAfter: ev.data.balanceAfter != null ? Number(ev.data.balanceAfter) : null, amount: Number(ev.data.amount), mode: ev.data.mode || null, already: !!why.dup, lookedUp: true }, ctx);
  }
  if (why.dup) return finish(st, 'pte.adjust.conflict', { what: 'the trading engine says this adjustment id was already used, but its journal has no BALANCE_ADJUSTED with it' }, ctx);
  return Object.assign(result(st), why.code ? { code: why.code } : {});
}

// Send the latest intent for id at most once; afterwards only look it up. ctx.sync: the trader or staff member is waiting for the
// answer (they are told directly). -> { state: 'applied' | 'refused' | 'pending' | 'conflict', id, ... }
async function send(id, ctx = {}) {
  let st = await load(id);
  if (!st.intent) bad('That adjustment was not found.', 404);
  if (st.outcome) return result(st);
  if (st.posting) return lookup(st, {}, ctx);
  const claimed = await db.tx(async (t) => {
    await lockId(t, id);
    const now = await load(id, t);
    if (!now.intent || now.intent.id !== st.intent.id || now.posting || now.outcome) return false;
    await audit(t, null, 'pte.adjust.posting', id, { engine: 'pte', account: st.intent.meta.account, intent: st.intent.id });
    return true;
  });
  st = await load(id);
  if (!claimed) return st.outcome ? result(st) : lookup(st, {}, ctx);
  const m = st.intent.meta;
  const body = m.reverses ? { adjustmentId: id, reverses: m.reverses, reason: m.reason } : { adjustmentId: id, amount: dec2(m.amount), mode: m.mode, reason: m.reason };
  let r;
  try {
    r = await pte().call('POST', `/v1/accounts/${encodeURIComponent(m.ext)}/balance-adjustments`, { as: PLATFORM_AS, body, read: false });
  } catch (e) {
    if (!(e && e.name === 'HttpError')) throw e;
    if (e.code === 'DUPLICATE_ADJUSTMENT_ID') return lookup(st, { dup: true }, ctx);
    if (e.uncertain) return lookup(st, { code: e.code }, ctx);
    return finish(st, 'pte.adjust.refused', { code: e.code || 'REFUSED', message: WORDS[e.code] || e.message, status: e.status || 0 }, ctx);
  }
  if (r.pending) return lookup(st, { code: 'PENDING' }, ctx);
  const ev = r.data && r.data.event;
  if (!ev || !ev.data || ev.data.adjustmentId !== id) return lookup(st, { code: 'BAD_RESPONSE' }, ctx);
  return finish(st, 'pte.adjust.applied', { seq: ev.sequence, balanceAfter: ev.data.balanceAfter != null ? Number(ev.data.balanceAfter) : null, amount: Number(ev.data.amount), mode: ev.data.mode || null }, ctx);
}

// ---------- staff credit / debit ----------
// fsId: the FundedSky account; o: { amount, reason (sent to the engine; shown to the trader in the bell), actor, key (one request:
// a repeat with the same key looks up the first instead of making a second) }. -> send()'s result, plus { mode }
async function staff(fsId, o = {}) {
  const mode = await staffMode();
  const it = await db.tx(async (t) => {
    const ta = await t.one('SELECT * FROM trade_accounts WHERE fs_account=$1 FOR UPDATE', [String(fsId || '')]);
    if (!ta) bad('That account has no trading account yet.', 409);
    if (o.key) {
      await lockId(t, 'key:' + o.key);
      const old = await t.one("SELECT target FROM audit WHERE action='pte.adjust.intent' AND target LIKE 'fs-adj-%' AND meta->>'key' = $1 AND created_at > now() - interval '60 days' ORDER BY id DESC LIMIT 1", [String(o.key)]);
      if (old) return { id: old.target, repeat: true };
    }
    return intent(t, ta, { kind: 'staff', amount: o.amount, mode, reason: o.reason || 'Staff adjustment', actor: o.actor, key: o.key });
  });
  const r = await send(it.id, { sync: true });
  return Object.assign(r, { repeat: !!it.repeat });
}

// ---------- sweep: intents that were never sent (a crash) and answers still unknown ----------
const DUE = `SELECT a.target FROM audit a WHERE a.action='pte.adjust.intent' AND a.target <> ''
    AND a.created_at > now() - ($1::int * interval '1 day') AND a.created_at < now() - ($2::int * interval '1 millisecond')
    AND NOT EXISTS (SELECT 1 FROM audit b WHERE b.target=a.target AND b.id > a.id AND b.action = ANY($3))
  ORDER BY a.id LIMIT 200`;
async function sweep() {
  /* nothing to do (and no lease write or audit scan) while no account runs on the engine */
  if (!(await db.one("SELECT 1 FROM trade_accounts WHERE engine='pte' LIMIT 1"))) return { skipped: 'no engine accounts' };
  const L = opts.lease ? await require('../lease').acquire('pte.adjust', { staleSec: 120 }) : null;
  if (opts.lease && !L) return { skipped: 'lease' };
  const out = [];
  try {
    const rows = await db.all(DUE, [opts.maxAgeDays, opts.minAgeMs, OUTCOMES]);
    for (const { target } of rows) {
      let r;
      try { r = await send(target); } catch (e) { console.error(`[pte] adjust ${target}: ${(e && e.message) || e}`); r = { state: 'error' }; }
      if (r.state === 'pending' || r.state === 'error') {
        const st = await load(target);
        if (st.intent && !st.outcome && !st.stuck && Date.now() - new Date(st.intent.created_at).getTime() > opts.stuckMs) {
          const m = st.intent.meta;
          await audit(db, null, 'pte.adjust.stuck', target, { engine: 'pte', account: m.account, intent: st.intent.id });
          alert(`:warning: Balance adjustment ${target} on ${m.account} (${m.kind}, ${m.amount != null ? money(m.amount) : 'reversal of ' + m.reverses}) is still not confirmed by the trading engine. It is not sent again; check the account's events on the engine.`, { adjustmentId: target, account: m.account });
        }
      }
      out.push(Object.assign({ id: target }, r));
    }
  } finally { if (L) await L.release(); }
  return out;
}
let iv = null; let running = null;
function start(o = {}) {
  Object.assign(opts, o); if (iv) return;
  iv = setInterval(() => { if (running) return; running = (db.job ? db.job(() => sweep()) : sweep()).catch((e) => console.error('[pte] adjust sweep', e.message)).finally(() => { running = null; }); }, opts.everyMs);
  if (iv.unref) iv.unref();
}
function stop() { if (iv) clearInterval(iv); iv = null; return (running || Promise.resolve()).catch(() => {}); }

module.exports = { MODES, CARD_MODES, DEFAULT_MODE, cardMode, staffMode, refusal, intent, send, staff, load, findEvent, sweep, start, stop, _opts: opts };

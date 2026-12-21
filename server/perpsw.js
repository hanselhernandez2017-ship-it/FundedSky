// Writers for FundedSky Trade (perps) accounts: the one place the back office, payments, packs, automations and competitions ask
// "is this FundedSky account perps?" and send its money and status changes through the engine (server/trade/engine.js).
//
// A FundedSky account is perps when it has a trade account (trade_accounts.fs_account) or its rule set is perps (rules.isPerps:
// the purchase snapshot, else the catalog). Old futures accounts are untouched by everything here.
//
// Rules for callers (docs/plans/perps-conversion.md "Rule engine contract"):
//   - never write accounts.balance (or reset) for a perps account; use adjust() here. The bridge mirrors balance and phase back
//     into accounts inside the engine's transaction (engine.onTx).
//   - the engine locks trade_accounts first, then accounts. Never call these while your own transaction holds a lock on the same
//     accounts row: run them before your transaction or after its commit, or do your writes inside the engine's (withFs).
//   - every adjustment has a unique key (outbox adjusted:<key>): a repeat with the same key changes nothing.
'use strict';
const db = require('./db');
const R = require('./rules');
const { bad } = require('./util');

let ENG = null;
// The engine, with the bridge's mirror attached (accounts follows every committed change). Tests set their own with setEngine.
const eng = () => { const E = ENG || require('./trade/engine').get(); require('./trade/bridge').attach(E); return E; };
const setEngine = (e) => { ENG = e; };

// The same words core.resetAccount uses (core.PERPS_NO_RESET)
const NO_RESET = 'FundedSky Trade evaluations cannot be reset. Start a new evaluation from the plans page instead.';

// The trade account of a FundedSky account, or null (q: a transaction client, else the pool)
async function tradeOf(fsId, q) { if (!fsId) return null; return (q || db).one('SELECT * FROM trade_accounts WHERE fs_account=$1', [String(fsId)]); }
// fsId -> trade account row, for many FundedSky accounts at once
async function tradeMap(ids, q) {
  const L = [...new Set((ids || []).filter(Boolean).map(String))]; if (!L.length) return new Map();
  return new Map((await (q || db).all('SELECT * FROM trade_accounts WHERE fs_account = ANY($1::text[])', [L])).map((t) => [t.fs_account, t]));
}
// Is this FundedSky account (a row from accounts) perps? cat: the catalog when the caller has it
async function isPerps(a, cat, q) {
  if (!a) return false;
  if (await tradeOf(a.id, q)) return true;
  try { return R.isPerps(cat || await require('./core').catalog(), a); } catch (e) { return false; }
}
async function refuseReset(a, cat, q) { if (await isPerps(a, cat, q)) bad(NO_RESET, 409); }
// A perps account with no trade account yet cannot take a money change: refused, never written to accounts.balance
async function needTrade(fsId, q) { const t = await tradeOf(fsId, q); if (!t) bad(`${fsId} is a FundedSky Trade account without its trading account yet, so its balance cannot be changed. Try again in a minute or contact a developer.`, 409); return t; }

// Add amount (negative takes) to a perps account's balance, once per key, in the engine's own transaction.
// o: { amount, key, reason, actor, shiftDay, also(t, tradeAcct, fsAcct) runs inside the same transaction after the adjustment }
async function adjust(fsId, o = {}) {
  await needTrade(fsId); const E = eng();
  return E.withFs(fsId, async (t, ta, fs) => {
    const r = await E.adjust(t, ta, { amount: o.amount, key: o.key, reason: o.reason, actor: o.actor, shiftDay: !!o.shiftDay });
    if (o.also && !r.dup) await o.also(t, ta, fs, r);
    return Object.assign({ tradeId: ta.id, status: ta.status }, r);
  });
}
// Pause (dispute, review): only an active trade account can be paused; any other status is left as it is ({ skipped })
async function pause(fsId, o = {}) {
  const E = eng(); const t0 = await tradeOf(fsId); if (!t0) return { skipped: 'no trade account' };
  return E.withFs(fsId, async (t, ta) => {
    if (ta.status !== 'active' && ta.status !== 'paused') return { skipped: ta.status, status: ta.status };
    return E.pauseIn(t, ta, { reason: o.reason, key: o.key, actor: o.actor });
  });
}
// Unpause: only a paused trade account; others are left as they are
async function unpause(fsId, o = {}) {
  const E = eng(); const t0 = await tradeOf(fsId); if (!t0) return { skipped: 'no trade account' };
  if (t0.status !== 'paused') return { skipped: t0.status, status: t0.status };
  return E.unpause(t0.id, { reason: o.reason, key: o.key, actor: o.actor });
}
// Close for good (refund, chargeback lost, inactivity, competition, staff): orders cancelled, positions closed at the mark. Already
// closed returns { already }; a breached account stays breached ({ skipped }: it is already stopped and keeps its breach reason).
// Refused (409) while a market it holds has no live price.
async function close(fsId, o = {}) {
  const E = eng(); const t0 = await tradeOf(fsId); if (!t0) return { skipped: 'no trade account' };
  return E.withFs(fsId, (t, ta) => (['breached', 'liquidated'].includes(ta.status) ? { skipped: ta.status, status: ta.status } : E.closeIn(t, ta, { reason: o.reason, key: o.key, actor: o.actor })));
}
async function reinstate(fsId, o = {}) { const t0 = await needTrade(fsId); return eng().reinstate(t0.id, { reason: o.reason, key: o.key, actor: o.actor }); }

// What staff see for a perps account (accounts/:id/full, support tickets): null for a futures account
async function engineView(fsId, q) {
  const ta = await tradeOf(fsId, q); if (!ta) return null;
  // equity on live prices from the engine; with a position whose market has no live price it is unknown (null, stale: true)
  let equity = null, stale = false, positions = 0;
  try {
    const st = await eng().state(ta.id);
    positions = st && st.sum && Array.isArray(st.sum.positions) ? st.sum.positions.length : 0; stale = !!(st && st.acct && st.acct.stale && positions);
    if (st && st.sum && Number.isFinite(+st.sum.equity) && !stale) equity = +st.sum.equity;
  } catch (e) { equity = null; }
  const dse = ta.day_start_equity == null ? null : +ta.day_start_equity;
  return { id: ta.id, tid: 'T' + ta.id, kind: ta.kind, status: ta.status, closed_reason: ta.closed_reason || null, balance: +ta.balance, equity, stale, positions, dayStartEquity: dse,
    // lev: the leverage caps by market class from the rules snapshot (btc_eth, top10, ...; 0 = off); levChosen: the trader's own choice per market
    lev: Object.assign({}, (ta.rules || {}).lev || {}), levChosen: ta.lev || {}, lines: R.perpsLines(ta.rules || {}, dse), updatedAt: ta.updated_at };
}

// Health board: FundedSky Trade at a glance. Each part is null when it is not known here.
//   priceFeed { at, source }: the last message from the price feed in this process (null while the platform is off here)
//   engine { at }: the last change the engine committed (trade_accounts.updated_at: every engine transaction writes it)
//   outbox { pending, oldestAt }: trade_events not delivered yet
//   dayRoll { at, ok, behind }: the latest UTC day start on an open prop account; ok false when an open account is still on an
//   earlier day more than 5 minutes after 00:00 UTC (behind: how many)
async function health(now = new Date()) {
  const out = { priceFeed: null, engine: null, outbox: null, dayRoll: null };
  try { const FD = require('./trade/feed'); if (FD.enabled()) { const F = FD.get(); out.priceFeed = { at: F.lastMsg ? new Date(F.lastMsg).toISOString() : null, source: (F.t && F.t.name) || FD.mode() }; } } catch (e) { out.priceFeed = null; }
  try {
    const mid = R.utcMidnight(now); const late = now - mid > 5 * 60000;
    const r = await db.one(`SELECT (SELECT max(updated_at) FROM trade_accounts) eng,
      (SELECT count(*)::int FROM trade_events WHERE done_at IS NULL) pend, (SELECT min(created_at) FROM trade_events WHERE done_at IS NULL) oldest,
      (SELECT max(day_start_at) FROM trade_accounts WHERE kind <> 'practice' AND status IN ('active','paused')) roll,
      (SELECT count(*)::int FROM trade_accounts WHERE kind <> 'practice' AND status IN ('active','paused')) open,
      (SELECT count(*)::int FROM trade_accounts WHERE kind <> 'practice' AND status IN ('active','paused') AND (day_start_at IS NULL OR day_start_at < $1)) behind`, [mid]);
    out.engine = { at: r.eng || null };
    out.outbox = { pending: r.pend, oldestAt: r.oldest || null };
    out.dayRoll = r.open ? { at: r.roll || null, ok: !(late && r.behind > 0), behind: r.behind } : { at: null, ok: null, behind: 0 };
  } catch (e) { /* trade tables missing: unknown */ }
  return out;
}

// One-time: Support's saved replies (kv store.support.macros) back to the new FundedSky Trade defaults (web/admin/pages/support.js
// MACROS), only when staff never edited them: the stored list (ids, names, topics and texts; use counts ignored) is exactly the old
// futures defaults. Deleting the key is the reset (the board falls back to its defaults). Edited lists are kept and logged.
// Claimed once (kv migr.supportmacros.perps.v1) before anything changes; the claim keeps the result.
const MACROS_OLD_FP = '27b8a95b4af228104bdd9a8796e75dfe04752905cc718f320d3a299eb2aac2c3';
const macrosFp = (L) => require('crypto').createHash('sha256').update(JSON.stringify(L.map((m) => [m && m.id, m && m.name, m && m.cat, m && m.body]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))).digest('hex');
async function macrosOnce() {
  const K = 'migr.supportmacros.perps.v1';
  const claim = await db.one("INSERT INTO kv(k,v) VALUES($1, jsonb_build_object('at', now()::text, 'state', 'claimed')) ON CONFLICT (k) DO NOTHING RETURNING k", [K]); if (!claim) return null;
  const row = await db.one("SELECT v FROM kv WHERE k='store.support.macros'"); let result;
  if (!row || row.v == null) result = 'none';
  else if (Array.isArray(row.v) && macrosFp(row.v) === MACROS_OLD_FP) { await db.q("DELETE FROM kv WHERE k='store.support.macros'"); result = 'reset'; }
  else result = 'kept';
  await db.q("UPDATE kv SET v = v || jsonb_build_object('state', 'done', 'result', $2::text), updated_at=now() WHERE k=$1", [K, result]);
  if (result !== 'none') await db.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [result === 'reset' ? 'support.macros.reset' : 'support.macros.kept', 'support.macros', JSON.stringify({ migration: K, reason: result === 'reset' ? 'Saved replies were the old futures defaults: replaced by the FundedSky Trade defaults' : 'Saved replies were edited by staff: kept as they are' })]);
  if (result === 'kept') console.log('[migr] support saved replies were edited by staff, so they were kept (' + K + ')');
  return result;
}

// ---------- validation on save (the same ranges as the Catalog page, web/admin/pages/catalog.js perpsErrors) ----------
// Units as stored: targetPct, dllPct, maxLossPct, capPctFirst, capPctLater, profDayPct, oiPct and split are percents; bestDayPct is
// a FRACTION (0.4 = 40%); dll, maxLoss, target, cap.first/later and winDayMin are dollars of the size and must match the percents.
const LEV_KEYS = [['btc_eth', 'BTC and ETH'], ['top10', 'Top 10 Coins'], ['crypto', 'Other Crypto'], ['equity', 'Stocks and Indices'], ['metals_energy', 'Metals and Energy'], ['fx', 'Forex']];
const inRange = (v, lo, hi, loOpen) => v !== '' && v !== null && v !== undefined && typeof v !== 'boolean' && Number.isFinite(+v) && (loOpen ? +v > lo : +v >= lo) && +v <= hi;
const isInt = (v) => Number.isInteger(+v);
const r2 = (x) => Math.round(x * 100) / 100;
function perpsSetErrors(P, size) {
  const out = []; const E = (P && P.eval) || {}, U = (P && P.funded) || {}; size = Number(size);
  const usdOk = (have, pct) => have == null || (Number.isFinite(+have) && Math.abs(+have - r2(size * +pct / 100)) <= 0.011);
  const phase = (o, label, ev) => {
    if (ev && !inRange(o.targetPct, 0, 100, true)) out.push(`${label} profit target must be above 0% and at most 100%`);
    if (!inRange(o.dllPct, 0, 100, true)) out.push(`${label} daily loss must be above 0% and at most 100%`);
    if (!inRange(o.maxLossPct, 0, 100, true)) out.push(`${label} max loss must be above 0% and at most 100%`);
    if (inRange(o.dllPct, 0, 100, true) && inRange(o.maxLossPct, 0, 100, true) && +o.dllPct > +o.maxLossPct) out.push(`${label} daily loss can't be above the max loss`);
    for (const [k, l] of LEV_KEYS) if (!inRange((o.lev || {})[k], 0, 125)) out.push(`${label} leverage for ${l} must be from 0 to 125`);
    if (!inRange(o.oiPct, 0, 100, true)) out.push(`${label} open interest cap must be above 0% and at most 100%`);
    if (size > 0) {
      if (inRange(o.dllPct, 0, 100, true) && !usdOk(o.dll, o.dllPct)) out.push(`${label} daily loss in dollars doesn't match ${o.dllPct}% of the size`);
      if (inRange(o.maxLossPct, 0, 100, true) && !usdOk(o.maxLoss, o.maxLossPct)) out.push(`${label} max loss in dollars doesn't match ${o.maxLossPct}% of the size`);
      if (ev && inRange(o.targetPct, 0, 100, true) && !usdOk(o.target, o.targetPct)) out.push(`${label} profit target in dollars doesn't match ${o.targetPct}% of the size`);
    }
  };
  phase(E, 'Evaluation', true); phase(U, 'Funded', false);
  if (!inRange(U.split, 50, 100)) out.push('Profit split must be from 50% to 100%');
  if (!inRange(U.capPctFirst, 0, 100, true)) out.push('First payout cap must be above 0% and at most 100%');
  if (!inRange(U.capPctLater, 0, 100, true)) out.push('Later payout cap must be above 0% and at most 100%');
  if (!inRange(U.capFirstN, 0, 100) || !isInt(U.capFirstN)) out.push('Payouts on the first cap must be a whole number from 0 to 100');
  if (!inRange(U.firstDays, 0, 60) || !isInt(U.firstDays)) out.push('Profitable days for the first payout must be a whole number from 0 to 60');
  if (!inRange(U.profDayPct, 0, 100)) out.push('Profitable day minimum must be from 0% to 100% of the starting balance');
  if (!inRange(U.bestDayPct, 0, 1, true)) out.push('Best day limit must be above 0% and at most 100% of the window profit (stored as a fraction: 0.4 = 40%)');
  if (!inRange(U.payoutMin, 0, 1000000)) out.push('Minimum payout must be from $0 to $1,000,000');
  if (size > 0 && U.cap && typeof U.cap === 'object') {
    if (inRange(U.capPctFirst, 0, 100, true) && !usdOk(U.cap.first, U.capPctFirst)) out.push(`First payout cap in dollars doesn't match ${U.capPctFirst}% of the size`);
    if (inRange(U.capPctLater, 0, 100, true) && !usdOk(U.cap.later, U.capPctLater)) out.push(`Later payout cap in dollars doesn't match ${U.capPctLater}% of the size`);
  }
  return out;
}
// Every perps rule set of a plan still on sale (retired plans are read only and keep what accounts bought), and traderCaps.
// -> [message] (empty: fine)
function catalogErrors(c) {
  const out = []; if (!c || typeof c !== 'object') return ['The catalog could not be read.'];
  const isSet = (o) => !!o && typeof o === 'object' && (o.mode === 'perps' || (o.eval && o.eval.mode === 'perps') || (o.funded && o.funded.mode === 'perps'));
  const K = (n) => '$' + Math.round(Number(n) / 1000) + 'K';
  for (const p of Array.isArray(c.plans) ? c.plans : []) {
    if (p.active === false || p.forSale === false) continue;
    const sets = ((c.planRules || {})[p.id]) || {};
    for (const z of p.sizes || []) { const o = sets[z.size]; if (!isSet(o)) continue; for (const m of perpsSetErrors(o, z.size)) out.push(`${p.short || p.name || p.id} ${K(z.size)}: ${m}`); }
  }
  if (c.traderCaps != null) {
    const T = c.traderCaps; if (typeof T !== 'object' || Array.isArray(T)) out.push('Per-trader caps could not be read.');
    else for (const [k, l] of [['eval', 'evaluation'], ['funded', 'funded']]) if (T[k] != null && T[k] !== '' && (!inRange(T[k], 0, 1e8, true) || !isInt(T[k]))) out.push(`The per-trader ${l} cap must be a whole dollar amount above $0`);
  }
  return out;
}
// Settings › Payouts › Perps Payouts (kv store.payouts.perps): each value given must pass payquote's own checks; an invalid one is
// refused (payquote.normalizeSettings would quietly fall back to the default). -> { errors, value } (value: the full normalized object)
const PAY_LABEL = { payoutMin: ['Minimum payout', 'from $0 to $1,000,000,000'], bestDayPct: ['Best day limit', 'above 0 and at most 1 (a fraction: 0.4 = 40%)'], firstDays: ['Profitable days for the first payout', 'a whole number from 0 to 100'],
  profDayPct: ['Profitable day minimum', 'from 0% to 100%'], capPctFirst: ['First payout cap', 'above 0% and at most 100%'], capPctLater: ['Later payout cap', 'above 0% and at most 100%'], capFirstN: ['Payouts on the first cap', 'a whole number from 0 to 1,000'] };
function payoutSettingsCheck(v) {
  const PQ = require('./trade/payquote'); const errors = [];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { errors: ['The payout settings could not be read.'], value: null };
  for (const k of Object.keys(v)) {
    if (k === 'newDay') { if (typeof v.newDay !== 'boolean') errors.push('One New Profitable Day Between Payouts must be on or off.'); continue; }
    if (!(k in PAY_LABEL)) { errors.push(`${String(k).slice(0, 40)} is not a payout setting.`); continue; }
    const x = v[k]; if (x === null || x === undefined || x === '') continue;
    const n = PQ.normalizeSettings({ [k]: x })[k];
    if (typeof x === 'boolean' || !Number.isFinite(Number(x)) || n !== Number(x)) errors.push(`${PAY_LABEL[k][0]} must be ${PAY_LABEL[k][1]}.`);
  }
  return { errors, value: errors.length ? null : PQ.normalizeSettings(v) };
}

module.exports = { macrosOnce, macrosFp, MACROS_OLD_FP, health, perpsSetErrors, catalogErrors, payoutSettingsCheck, eng, setEngine, NO_RESET, tradeOf, tradeMap, isPerps, refuseReset, needTrade, adjust, pause, unpause, close, reinstate, engineView };

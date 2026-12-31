// Writers for SkyX (perps) accounts: the one place the back office, payments, packs, automations and competitions ask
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
const NO_RESET = 'SkyX evaluations cannot be reset. Start a new evaluation from the plans page instead.';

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
// what: what cannot happen, in words (default: its balance cannot be changed)
// Paper Trading Engine accounts (trade_accounts.engine 'pte'): money changes go through server/pte (adjust.js, payouts.js); adjust,
// advance, endReview and reinstate here refuse them in plain words. close, pause and unpause are sent to the engine through
// server/pte/control.js (idempotent per key, audited, queued and retried until done, alerted on failure), so a refund, chargeback,
// dispute, ban or inactivity never leaves an engine account trading.
function notPte(ta) { if (ta && ta.engine === 'pte') bad(`${ta.fs_account || 'This account'} trades on the new trading engine; this change is made from its engine tools instead.`, 409); return ta; }
async function needTrade(fsId, q, what) { const t = await tradeOf(fsId, q); if (!t) bad(`${fsId} is a SkyX account without its trading account yet, so ${what || 'its balance cannot be changed'}. Try again in a minute or contact a developer.`, 409); return t; }

// Add amount (negative takes) to a perps account's balance, once per key, in the engine's own transaction.
// o: { amount, key, reason, actor, shiftDay, also(t, tradeAcct, fsAcct) runs inside the same transaction after the adjustment }
async function adjust(fsId, o = {}) {
  notPte(await needTrade(fsId)); const E = eng();
  return E.withFs(fsId, async (t, ta, fs) => {
    const r = await E.adjust(t, ta, { amount: o.amount, key: o.key, reason: o.reason, actor: o.actor, shiftDay: !!o.shiftDay });
    if (o.also && !r.dup) await o.also(t, ta, fs, r);
    return Object.assign({ tradeId: ta.id, status: ta.status }, r);
  });
}
// Pause (dispute, review): only an active trade account can be paused; any other status is left as it is ({ skipped })
async function pause(fsId, o = {}) {
  const t0 = await tradeOf(fsId); if (!t0) return { skipped: 'no trade account' };
  if (t0.engine === 'pte') return require('./pte/control').request(t0, 'pause', o);
  const E = eng();
  return E.withFs(fsId, async (t, ta) => {
    if (ta.status !== 'active' && ta.status !== 'paused') return { skipped: ta.status, status: ta.status };
    return E.pauseIn(t, ta, { reason: o.reason, key: o.key, actor: o.actor });
  });
}
// Unpause: only a paused trade account; others are left as they are
async function unpause(fsId, o = {}) {
  const t0 = await tradeOf(fsId); if (!t0) return { skipped: 'no trade account' };
  if (t0.engine === 'pte') return require('./pte/control').request(t0, 'unpause', o);
  const E = eng();
  if (t0.status !== 'paused') return { skipped: t0.status, status: t0.status };
  return E.unpause(t0.id, { reason: o.reason, key: o.key, actor: o.actor });
}
// Close for good (refund, chargeback lost, inactivity, competition, staff): orders cancelled, positions closed at the mark. Already
// closed returns { already }; a breached account stays breached ({ skipped }: it is already stopped and keeps its breach reason).
// Refused (409) while a market it holds has no live price.
async function close(fsId, o = {}) {
  const t0 = await tradeOf(fsId); if (!t0) return { skipped: 'no trade account' };
  if (t0.engine === 'pte') return require('./pte/control').request(t0, 'close', o);
  const E = eng();
  return E.withFs(fsId, (t, ta) => (['breached', 'liquidated'].includes(ta.status) ? { skipped: ta.status, status: ta.status } : E.closeIn(t, ta, { reason: o.reason, key: o.key, actor: o.actor })));
}
async function reinstate(fsId, o = {}) { const t0 = notPte(await needTrade(fsId)); return eng().reinstate(t0.id, { reason: o.reason, key: o.key, actor: o.actor }); }

// The outbox is drained every 5 s by the bridge; a row written here (not by the engine's own event()) is delivered at once too
function kick() { setImmediate(() => db.job(() => require('./trade/bridge').drain()).catch((e) => console.error('[perpsw] outbox', e.message))); }
// Mark a trade account passed inside the caller's transaction t, with the trade account locked (engine.withFs) or just made in t
// (a competition prize). Same writes as the engine's own pass: open orders cancelled, status 'passed', a 'passed' outbox row with
// its audit row ('trade.passed'). Only an active, flat evaluation passes. fs: the locked accounts row, whose phase follows through
// the bridge's own mirror (rule.pass audit row); null when the caller sets the phase itself.
// o: { reason, actor, key, prize } (prize: the competition id; the outbox then tells no one: comps.js tells the winner itself)
// -> { status: 'passed', tradeId, event, key } | { already: true }
async function passIn(t, ta, fs, o = {}) {
  notPte(ta);
  if (ta.kind !== 'eval') bad(ta.kind === 'comp' ? 'Competition accounts are ranked on their leaderboard and never pass.' : 'Only an evaluation can pass.', 409);
  if (ta.status === 'passed') return { already: true, status: 'passed', tradeId: ta.id };
  if (ta.status !== 'active') bad(ta.status === 'paused' ? `The trading account T${ta.id} is paused. Resume it before advancing it.` : `The trading account T${ta.id} is ${ta.status}. Reinstate it first if that was a mistake.`, 409);
  const P = await t.all('SELECT market FROM trade_positions WHERE acct_id=$1', [ta.id]);
  if (P.length) bad(`T${ta.id} still has ${P.length === 1 ? 'an open position' : P.length + ' open positions'}. An evaluation passes only when flat: ask the trader to close ${P.length === 1 ? 'it' : 'them'} first.`, 409);
  const bal = Math.round(+ta.balance * 1e6) / 1e6; const dse = ta.day_start_equity == null ? bal : +ta.day_start_equity;
  const k = R.perpsCheck(ta.rules || {}, { equity: bal, dayStartEquity: dse, open: false, status: 'active' });
  if (k.breach) bad(`T${ta.id} is past a rule line (${k.breach.msg}), so it cannot pass. Adjust the balance first if that is a mistake.`, 409);
  const n = await t.q("UPDATE trade_orders SET status='cancelled', reason='The evaluation passed', updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [ta.id]);
  await t.q("UPDATE trade_accounts SET status='passed', passed_at=now(), updated_at=now() WHERE id=$1", [ta.id]); ta.status = 'passed';
  // the engine's own key scheme (passed:<acct>:<n>), so a later engine pass after a reinstatement never collides with this one
  const key = o.key ? 'passed:' + String(o.key).slice(0, 180) : `passed:${ta.id}:${(await t.one("SELECT count(*)::int n FROM trade_events WHERE acct_id=$1 AND kind='passed'", [ta.id])).n + 1}`;
  const d = { fsAccount: ta.fs_account || null, equity: bal, balance: bal, target: k.lines && k.lines.target != null ? k.lines.target : null, cancelled: n.rowCount, staff: true, reason: o.reason || null, prize: o.prize || undefined };
  const ev = await t.one('INSERT INTO trade_events(acct_id,fs_account,kind,key,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT (key) WHERE key IS NOT NULL DO NOTHING RETURNING id, key', [ta.id, ta.fs_account || null, 'passed', key, JSON.stringify(d)]);
  if (!ev) bad('This pass was already recorded.', 409);
  await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [o.actor || null, 'trade.passed', 'T' + ta.id, JSON.stringify(Object.assign({ key, event: ev.id }, d))]);
  // accounts.phase follows by the bridge's mirror, exactly as after an engine pass (an evaluation, never a competition account)
  if (fs) await require('./trade/bridge').mirror(t, ta, { events: [{ id: ev.id, acctId: ta.id, kind: 'passed', key }] });
  return { status: 'passed', tradeId: ta.id, event: ev.id, key };
}
// Advance Phase on a perps evaluation (staff pass): passIn in the engine's transaction (trade_accounts, then accounts). The outbox
// 'passed' row then runs the same after-pass steps as a pass on the price loop (sim.afterPass: bell, credits, Passed email,
// agreement ready, team alert), once; the funded account comes from the agreement as after every pass.
async function advance(fsId, o = {}) {
  notPte(await needTrade(fsId));
  const r = await eng().withFs(fsId, async (t, ta, fs) => {
    if (!fs || fs.kind !== 'evaluation' || fs.comp || fs.phase !== 'active') bad('Only an active evaluation can be advanced.', 409);
    return passIn(t, ta, fs, o);
  });
  if (!r.already) kick();
  return r;
}
// End Review on a perps funded account. Review is a FundedSky-side phase (core.reviewPayout): the engine never paused the trade
// account for it, so only accounts.phase goes back to active, written in the engine's transaction (trade_accounts locked first).
// A trade account paused for another reason (staff, dispute, risk scan) stays paused; a stopped one (breached, closed) is refused.
async function endReview(fsId) {
  notPte(await needTrade(fsId));
  return eng().withFs(fsId, async (t, ta, fs) => {
    if (!fs || fs.phase !== 'review') bad(fs && fs.phase === 'active' ? 'This account is not in review: it is already active.' : 'Only an account in review can have its review ended.');
    if (!['active', 'paused'].includes(ta.status)) bad(`The trading account T${ta.id} is ${ta.status}, so this account cannot open again by ending its review. Reinstate it if that was a mistake.`, 409);
    await t.q("UPDATE accounts SET phase='active', reinstated_at=now(), halted_today=false WHERE id=$1 AND phase='review'", [fs.id]);
    return { status: ta.status, tradeId: ta.id };
  });
}

// What staff see for a perps account (accounts/:id/full, support tickets): null for a futures account
async function engineView(fsId, q) {
  const ta = await tradeOf(fsId, q); if (!ta) return null;
  // equity on live prices from the engine; with a position whose market has no live price it is unknown (null, stale: true)
  let equity = null, stale = false, positions = 0, personal = null, rd = null;
  // an engine (PTE) account: its positions are on the engine only (server/pte/live.js); unreadable -> equity and positions unknown
  if (ta.engine === 'pte') {
    const L = require('./pte/live');
    if (!L.canHold(ta)) equity = +ta.balance;
    else { const v = await L.read(ta).catch(() => null); if (v) { rd = v; equity = v.equity; positions = v.positions; } else { stale = true; positions = null; } }
  } else try {
    const st = await eng().state(ta.id);
    positions = st && st.sum && Array.isArray(st.sum.positions) ? st.sum.positions.length : 0; stale = !!(st && st.acct && st.acct.stale && positions);
    if (st && st.sum && Number.isFinite(+st.sum.equity) && !stale) equity = +st.sum.equity;
    // the trader's personal risk controls (server/trade/personal.js): settings, pending loosening, lock; a hit is never a breach
    personal = st && st.acct ? st.acct.personal || null : null;
  } catch (e) { equity = null; }
  const personalLog = ta.engine === 'pte' ? [] : (await (q || db).all("SELECT l.created_at at, l.action, l.meta, s.first, s.last, s.role FROM audit l LEFT JOIN users s ON s.id=l.actor_id WHERE l.target=$1 AND l.action LIKE 'trade.personal.%' ORDER BY l.id DESC LIMIT 30", ['T' + ta.id]).catch(() => []))
    .map((l) => ({ at: l.at, action: l.action.replace('trade.personal.', ''), meta: l.meta || {}, by: l.first ? `${l.first} ${l.last || ''}`.trim() : null, role: l.role || null }));
  // Day Start Equity on an engine account: the dashboard's and SkyX's rule (server/pte/live.js dayBase). dayStale: the engine's day roll
  // for today's UTC day has not reached us (shown, with when the base was last set); the engine's own day base (risk.dailyLossBase on
  // the account read) is never stale. The max loss and daily lines are the engine's when its risk snapshot has them (floorSrc 'engine',
  // from this read or the snapshot ingest kept in rules.risk), else ours from its config.
  // engineRisk: what the engine's snapshot says beyond the lines, for staff (null without one): tradingState, reasons, peaks, whether
  // the trailing line is locked, historyComplete / trackingSince (false: a migrated account, peaks only from then), startOfDayQuality.
  let dse = ta.day_start_equity == null ? null : +ta.day_start_equity; let dayStale = false; let dayStartSrc = null; let S = ta.rules || {}; let floorSrc = null; let engineRisk = null;
  if (ta.engine === 'pte') {
    const L = require('./pte/live'); const d = L.dayBase(ta, rd, equity); dayStale = d.stale; dayStartSrc = d.src; if (d.src === 'engine') dse = d.dse;
    const em = L.withEngineMax(S, rd); S = em.S; floorSrc = em.src;
    const k = rd && rd.risk ? rd.risk : (ta.rules && ta.rules.risk) || null;
    engineRisk = k ? { live: !!(rd && rd.risk), state: k.state || null, reasons: k.reasons || [], maxLossLevel: k.max != null ? k.max : null, dailyLossLevel: k.daily != null ? k.daily : null, dailyLossBase: k.base != null ? k.base : null, peakClosedBalance: k.peakClosed != null ? k.peakClosed : null, peakEquity: k.peakEq != null ? k.peakEq : null, trailingLocked: k.locked != null ? k.locked : null, historyComplete: k.historyComplete != null ? k.historyComplete : null, trackingSince: k.trackingSinceUs ? new Date(Math.floor(k.trackingSinceUs / 1000)).toISOString() : null, quality: k.quality || null, seq: k.seq != null ? k.seq : null } : null;
  }
  return { id: ta.id, tid: 'T' + ta.id, engine: ta.engine === 'pte' ? 'pte' : 'fs', kind: ta.kind, status: ta.status, closed_reason: ta.closed_reason || null, payLock: ta.pay_lock || null, balance: +ta.balance, equity, stale, positions, dayStartEquity: dse,
    dayStartAt: ta.day_start_at || null, dayStale, dayStartSrc, floorSrc, engineRisk,
    // lev: the leverage caps by market class from the rules snapshot (btc_eth, top10, ...; 0 = off); levChosen: the trader's own choice per market
    lev: Object.assign({}, (ta.rules || {}).lev || {}), levChosen: ta.lev || {}, lines: R.perpsLines(S, dayStale ? null : dse), updatedAt: ta.updated_at, personal, personalLog };
}

// Health board: SkyX at a glance. Each part is null when it is not known here.
//   priceFeed { at, source }: the last message from the price feed in this process (null while the platform is off here)
//   engine { at, price, roll, funding }: when the engine's loops last finished in this process (engine.lastTick(): at is the later
//   of the price loop and the day roll pass, which run every 5 and 15 s). null while the platform is off here (no loop runs).
//   outbox { pending, oldestAt }: trade_events not delivered yet
//   dayRoll { at, ok, behind }: the latest UTC day start on an open prop account; ok false when an open account is still on an
//   earlier day more than 5 minutes after 00:00 UTC (behind: how many)
async function health(now = new Date()) {
  const out = { priceFeed: null, engine: null, outbox: null, dayRoll: null };
  try { const FD = require('./trade/feed'); if (FD.enabled()) { const F = FD.get(); out.priceFeed = { at: F.lastMsg ? new Date(F.lastMsg).toISOString() : null, source: (F.t && F.t.name) || FD.mode() }; } } catch (e) { out.priceFeed = null; }
  try {
    const FD = require('./trade/feed');
    if (ENG || FD.enabled()) { const L = eng().lastTick(); const iso = (d) => (d ? d.toISOString() : null); out.engine = { at: iso(L.at), price: iso(L.price), roll: iso(L.roll), funding: iso(L.funding) }; }
  } catch (e) { out.engine = null; }
  try {
    const mid = R.utcMidnight(now); const late = now - mid > 5 * 60000;
    const r = await db.one(`SELECT (SELECT count(*)::int FROM trade_events WHERE done_at IS NULL) pend, (SELECT min(created_at) FROM trade_events WHERE done_at IS NULL) oldest,
      (SELECT max(day_start_at) FROM trade_accounts WHERE kind <> 'practice' AND status IN ('active','paused')) roll,
      (SELECT count(*)::int FROM trade_accounts WHERE kind <> 'practice' AND status IN ('active','paused')) open,
      (SELECT count(*)::int FROM trade_accounts WHERE kind <> 'practice' AND status IN ('active','paused') AND (day_start_at IS NULL OR day_start_at < $1)) behind`, [mid]);
    out.outbox = { pending: r.pend, oldestAt: r.oldest || null };
    out.dayRoll = r.open ? { at: r.roll || null, ok: !(late && r.behind > 0), behind: r.behind } : { at: null, ok: null, behind: 0 };
  } catch (e) { /* trade tables missing: unknown */ }
  return out;
}

// One-time: Support's saved replies (kv store.support.macros) back to the new SkyX defaults (web/admin/pages/support.js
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
  if (result !== 'none') await db.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [result === 'reset' ? 'support.macros.reset' : 'support.macros.kept', 'support.macros', JSON.stringify({ migration: K, reason: result === 'reset' ? 'Saved replies were the old futures defaults: replaced by the SkyX defaults' : 'Saved replies were edited by staff: kept as they are' })]);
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
// The highest leverage a rule set may give each class: what its markets allow (trade/instruments.js maxLev, never above our
// TRADE_LEV_CAP ceiling), from the live market list when the feed is running here, else the ceiling.
function levMax() {
  const INS = require('./trade/instruments'); let list = null;
  try { const FD = require('./trade/feed'); if (FD.enabled()) list = FD.get().list(); } catch (e) { list = null; }
  return INS.classMaxLev(list, (i) => R.levClass(i), LEV_KEYS.map((x) => x[0]));
}
function perpsSetErrors(P, size, mx) {
  const out = []; const E = (P && P.eval) || {}, U = (P && P.funded) || {}; size = Number(size); const LM = mx || levMax();
  const usdOk = (have, pct) => have == null || (Number.isFinite(+have) && Math.abs(+have - r2(size * +pct / 100)) <= 0.011);
  const phase = (o, label, ev) => {
    if (ev && !inRange(o.targetPct, 0, 100, true)) out.push(`${label} profit target must be above 0% and at most 100%`);
    if (!inRange(o.dllPct, 0, 100, true)) out.push(`${label} daily loss must be above 0% and at most 100%`);
    if (!inRange(o.maxLossPct, 0, 100, true)) out.push(`${label} max loss must be above 0% and at most 100%`);
    if (inRange(o.dllPct, 0, 100, true) && inRange(o.maxLossPct, 0, 100, true) && +o.dllPct > +o.maxLossPct) out.push(`${label} daily loss can't be above the max loss`);
    for (const [k, l] of LEV_KEYS) if (!inRange((o.lev || {})[k], 0, LM[k]) || !isInt((o.lev || {})[k])) out.push(`${label} leverage for ${l} must be a whole number from 0 to ${LM[k]}x (the most its markets allow)`);
    if (!inRange(o.oiPct, 0, 100, true)) out.push(`${label} open interest cap must be above 0% and at most 100%`);
    if (size > 0) {
      if (inRange(o.dllPct, 0, 100, true) && !usdOk(o.dll, o.dllPct)) out.push(`${label} daily loss in dollars doesn't match ${o.dllPct}% of the size`);
      if (inRange(o.maxLossPct, 0, 100, true) && !usdOk(o.maxLoss, o.maxLossPct)) out.push(`${label} max loss in dollars doesn't match ${o.maxLossPct}% of the size`);
      if (ev && inRange(o.targetPct, 0, 100, true) && !usdOk(o.target, o.targetPct)) out.push(`${label} profit target in dollars doesn't match ${o.targetPct}% of the size`);
    }
  };
  // a two-step set (steps 2 or Phase 2 rules): Phase 1 is eval; Phase 2 is eval with eval2's own values over it (target, and its loss
  // limits when it has them), checked as a whole the same way
  const two = !!P && (P.steps === 2 || P.eval2 != null);
  phase(E, two ? 'Phase 1' : 'Evaluation', true);
  if (U.maxLossType != null && !['static', 'trailing_lock'].includes(U.maxLossType)) out.push('Funded max loss type must be static or trailing (locks at the starting balance)');
  if (two) {
    const E2 = P.eval2;
    if (P.steps !== 2) out.push('A rule set with Phase 2 rules must be marked two-step (steps 2)');
    if (!E2 || typeof E2 !== 'object' || Array.isArray(E2)) out.push('Phase 2 rules are missing: a two-step rule set needs its Phase 2 profit target');
    else {
      if (E2.targetPct == null || E2.targetPct === '') out.push('Phase 2 profit target is missing');
      phase(Object.assign({}, E, E2), 'Phase 2', true);
    }
  }
  phase(U, 'Funded', false);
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
// Every perps rule set of a plan on sale or in Draft (retired plans are read only and keep what accounts bought), the two-step
// structure of every plan (any status), and traderCaps. prev (optional): the catalog live now; a plan or rule set that is two-step
// there must stay two-step (an older Catalog page in an open tab would otherwise drop family, steps and eval2 on publish).
// -> [message] (empty: fine)
function catalogErrors(c, prev) {
  const out = []; if (!c || typeof c !== 'object') return ['The catalog could not be read.'];
  const C = require('./catalog');
  const isSet = (o) => !!o && typeof o === 'object' && (o.mode === 'perps' || (o.eval && o.eval.mode === 'perps') || (o.funded && o.funded.mode === 'perps'));
  const K = (n) => '$' + Math.round(Number(n) / 1000) + 'K'; const LM = levMax();
  const plans = (Array.isArray(c.plans) ? c.plans : []).filter((p) => p && typeof p === 'object');
  const label = (p) => p.short || p.name || p.id;
  for (const p of plans) {
    const sets = ((c.planRules || {})[p.id]) || {};
    // two-step structure: the known two-step ids, a plan marked steps 2, or a plan whose rule sets have Phase 2 rules
    const known = C.TWO_STEP[p.id]; const hasP2 = Object.values(sets).some((o) => o && typeof o === 'object' && (o.steps === 2 || o.eval2 != null));
    if (p.steps != null && p.steps !== 1 && p.steps !== 2) out.push(`${label(p)}: the step type must be 1 or 2`);
    if (known || p.steps === 2 || hasP2) {
      if (p.steps !== 2) out.push(p.steps === 1 ? `${label(p)}: a one-step plan can't have Phase 2 rules` : `${label(p)}: a two-step plan must keep its step type (2-Step)`);
      if (typeof p.family !== 'string' || !p.family) out.push(`${label(p)}: a two-step plan must keep its plan family`);
      else if (known && p.family !== known.family) out.push(`${label(p)}: its plan family must stay ${C.familyName(known.family, c)}`);
      else if (!plans.some((x) => x.id === p.family && C.stepsOf(x.id, c) === 1)) out.push(`${label(p)}: its plan family (${p.family}) is not a one-step plan in the catalog`);
      for (const z of p.sizes || []) { if (z.active === false) continue; const o = sets[z.size];
        if (!o || typeof o !== 'object' || o.steps !== 2 || !o.eval2 || typeof o.eval2 !== 'object') out.push(`${label(p)} ${K(z.size)}: the two-step rule set must keep its Phase 2 rules`); }
    }
    if ((p.active === false && !C.isDraft(c, p)) || p.forSale === false) continue;
    for (const z of p.sizes || []) { const o = sets[z.size]; if (!isSet(o)) continue; for (const m of perpsSetErrors(o, z.size, LM)) out.push(`${label(p)} ${K(z.size)}: ${m}`); }
  }
  if (prev && Array.isArray(prev.plans)) for (const lp of prev.plans) {
    if (!lp || !lp.id) continue; const np = plans.find((x) => x.id === lp.id); const was2 = C.stepsOf(lp.id, prev) === 2;
    if (!np) { if (was2) out.push(`${label(lp)}: a two-step plan can't be removed (retire it instead)`); continue; }
    if (typeof lp.family === 'string' && lp.family && C.familyOf(np.id, c) !== lp.family) out.push(`${label(np)}: its plan family can't change (it was ${C.familyName(lp.family, prev)})`);
    if (was2 && np.steps !== 2 && !C.TWO_STEP[np.id]) out.push(`${label(np)}: a two-step plan must keep its step type (2-Step)`);
    const ls = ((prev.planRules || {})[lp.id]) || {}; const ns = ((c.planRules || {})[lp.id]) || {};
    for (const [z, o] of Object.entries(ls)) if (o && typeof o === 'object' && o.eval2 && !C.TWO_STEP[np.id] && (np.sizes || []).some((y) => Number(y.size) === Number(z) && y.active !== false) && (!ns[z] || !ns[z].eval2)) out.push(`${label(np)} ${K(z)}: the two-step rule set must keep its Phase 2 rules`);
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
  profDayPct: ['Profitable day minimum', 'from 0% to 100%'], capPctFirst: ['First payout cap', 'above 0% and at most 100%'], capPctLater: ['Later payout cap', 'above 0% and at most 100%'], capFirstN: ['Payouts on the first cap', 'a whole number from 0 to 1,000'],
  daysBetween: ['Days between payouts', 'a whole number from 0 to 365'], monthCap: ['Monthly payout limit per trader', 'from $0 (no limit) to $1,000,000,000'] };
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

module.exports = { macrosOnce, macrosFp, MACROS_OLD_FP, health, perpsSetErrors, levMax, catalogErrors, payoutSettingsCheck, eng, setEngine, NO_RESET, tradeOf, tradeMap, isPerps, refuseReset, needTrade, notPte, adjust, pause, unpause, close, reinstate, engineView, passIn, advance, endReview, kick };

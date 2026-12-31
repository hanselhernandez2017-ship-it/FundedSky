// SkyX bridge: ties purchases, the FundedSky accounts table and payouts to the trade engine (server/trade/engine.js).
// docs/plans/perps-conversion.md, "Bridge". Money and payouts: reviewer sign-off before deploy.
//
// Purchases   core.createAccount calls openFor(c, account) in the purchase's own transaction: a perps account (rules.isPerps) gets its
//             trade account from engine.openProp with the rules.snapshotForTrade snapshot. A rollback leaves neither row; a repeated
//             call (retried webhook) returns the existing trade account. Futures accounts get nothing (null).
// Mirror      an engine.onTx hook (mirror) runs inside every committed prop change, after the engine locked trade_accounts. It locks
//             the accounts row second and copies: balance (cash), today's P&L and today_date from the current trade day, last trade
//             time; and from the change's events: day_closed -> a closed days row (start_equity/end_equity, pnl = end - start) and the
//             day counters; breached -> phase 'breached' with the rule as breach_reason; passed -> phase 'passed' (evaluations only,
//             never competition accounts); closed -> 'closed'; reinstated -> 'active'. Each phase change writes an audit row on the
//             FundedSky account. Nothing else changes phase here (a pause stays a trade-side state). Staff Advance Phase and a
//             competition prize pass in perpsw.passIn, which calls this mirror itself with its 'passed' row.
// Outbox      drain() delivers trade_events once each: the row is locked (SKIP LOCKED), handled, and marked done in one transaction;
//             emails and alerts go after the commit. A missing email template is logged and skipped (the row is still done). A
//             failure retries with backoff (5 s doubling, at most 1 hour; kept in memory, so a restart retries at once); after
//             MAX_TRIES the row is marked done with its error and an admin alert. Runs every 5 s and when the engine reports new rows.
// Two-step    a 'passed' row of a two-step Phase 1 (core.isPhase1) opens its Phase 2 (core.openPhase2: once, in the row's transaction)
//             instead of sim.afterPass; Phase 2's pass is an ordinary pass (agreement, then the funded account). openMissingPhase2
//             (boot, automations, nightly) opens any Phase 2 the outbox missed. docs/plans/two-step-plan.md section 3.
// Payouts     holdIn / releaseIn: engine.adjust inside engine.withFs (trade_accounts, then accounts, then the payout row) with keys
//             payout:<id>:hold and payout:<id>:release (a key used twice does nothing). shiftDay: a hold or release is never a daily
//             gain or loss. A release without a recorded hold does nothing.
// Pay lock    payLockSync: while a payout on the account is open (requested, approved, failed; a held Rise send too) the trade account
//             is locked (trade_accounts.pay_lock): waiting orders cancelled, no new exposure or leverage change. core.payRun calls it
//             after every payout change; payLockSweep resyncs at boot and nightly.
// Quotes      rules.payoutQuote for perps calls payquote.quoteFor synchronously: quoteFor here reads what preload(rows) loaded (trade
//             account, open positions, trade days, payouts, kv store.payouts.perps, the evaluation fee) for each funded perps account.
//             Every caller runs preload before payoutQuote. No data (or older than TTL) throws, and rules.js fails closed.
// Reconcile   once a night (after 03:00 UTC, claimed in auto_sent) compares trade_accounts with accounts: balance, phase, a perps
//             account without a trade account. Drift is logged, kept in kv trade.reconcile.report and sent as a 'risk' admin alert.
//             Nothing is fixed automatically.
'use strict';

const db = require('../db');
const R = require('../rules');
const PQ = require('./payquote');

const PLATFORM = 'FundedSky Trade';
const TRADE_CTA = 'Open SkyX';
const r2 = (x) => Math.round(Number(x) * 100) / 100;
const core = () => require('../core');

let ENGINE = null;
const hooked = new WeakSet();
// The engine the bridge works with: the app's (engine.get()) unless a test set its own with use()
function eng() { const E = ENGINE || require('./engine').get(); attach(E); return E; }
function attach(E) {
  if (!E || hooked.has(E)) return E; hooked.add(E);
  E.onTx(mirror);
  if (typeof E.on === 'function') E.on('outbox', () => kick());
  return E;
}
function use(E) { ENGINE = E; attach(E); return E; }

// A FundedSky account trades on SkyX: its plan and size (or its own snapshot) are a perps rule set
const isPerps = (cat, a) => !!a && R.isPerps(cat, a);
const tradeUrl = () => { try { const H = require('../hosts'); if (H.BASE()) return H.urlFor('trade', '/'); } catch (e) { /* production address */ } return 'https://trade.fundedsky.com'; };

// ---------- purchases ----------
// a: the accounts row just written in transaction c. -> the trade account (created true|false), or null for a futures account
// Paper Trading Engine: server/pte/switch.js picks the engine (kv pte.mode; default off, so nobody). 'pte' writes the trade account
// (engine 'pte', status 'provisioning') and its pte_provision row in this transaction; server/pte/provision.js opens it on the engine
// after the commit. An existing trade account (a repeated call) is returned as it is, on whichever engine it lives.
async function openFor(c, a, opt = {}) {
  const cat = opt.cat || await core().catalog();
  const S = R.snapshotForTrade(cat, a); if (!S) return null;
  const old = await c.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [String(a.id || '')]);
  if (old && old.engine === 'pte') { if (old.user_id !== a.user_id) { const e = new Error('That FundedSky account already has a trade account for another trader.'); e.status = 409; throw e; } return Object.assign(old, { created: false }); }
  if (!old) {
    const pk = await require('../pte/switch').pick(c, a, S);
    if (pk.engine === 'pte') {
      // a snapshot the engine config cannot express: a new journey opens on our engine instead (a paid order is always fulfilled);
      // a Phase 2 / funded account of a PTE journey refuses (the outbox retries and alerts; staff decide)
      const PV = require('../pte/provision'); let req = null;
      try { req = await PV.requestFor(c, a, S); } catch (e) {
        if (pk.why === 'inherit') throw e;
        console.error(`[bridge] ${a.id}: not opened on the Trading Engine (${e.message}); opened on SkyX`);
        require('../integrations').alert('risk', `:warning: ${a.id} could not be opened on the Trading Engine (${e.message}). It opened on SkyX instead.`).catch(() => {});
      }
      if (req) return PV.enqueue(c, a, { S, req, actor: opt.actor || null, why: pk.why });
    }
  }
  return eng().openProp(c, { kind: S.kind, fsAccount: a.id, userId: a.user_id, start: S.start, rules: S, actor: opt.actor || null });
}
const tradeOf = (fsId, c) => (c || db).one('SELECT * FROM trade_accounts WHERE fs_account=$1', [String(fsId || '')]);
// fn(c, tradeAcct, fsAccount, positions) in one transaction: trade_accounts locked first, then accounts (engine.withFs). A PTE trade
// account goes through server/pte/payouts.js withFs instead (same lock order, positions [] because they live on the engine; it kicks
// the payout worker after the commit): our engine refuses PTE rows. core.payRun reaches both through here.
const PTE = () => require('../pte/payouts');
async function withFs(fsId, fn) {
  const r = await db.one('SELECT engine FROM trade_accounts WHERE fs_account=$1', [String(fsId || '')]);
  if (r && r.engine === 'pte') return PTE().withFs(fsId, (t, ta, fs, P) => fn(t, ta, fs, P));
  return eng().withFs(fsId, (t, ta, fs, P) => fn(t, ta, fs, P));
}

// ---------- mirror (engine.onTx) ----------
async function mirror(t, ta, ctx) {
  if (!ta || !ta.fs_account) return;
  const fs = await t.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [ta.fs_account]); if (!fs) return;
  const evs = (ctx && ctx.events) || [];
  const set = {}; const audits = [];
  const bal = r2(ta.balance); if (r2(fs.balance) !== bal) set.balance = bal;
  // the max loss line (a trailing funded line moves up with the highest closed balance: rules.trailLines) and that high, so every
  // accounts reader (payout send checks, Back Office lists, emails) sees the line the engine judges
  { const L = ta.rules && ta.rules.lines; const ln = L && L.max != null ? r2(+L.max) : null; if (ln != null && Number.isFinite(ln) && r2(fs.floor) !== ln) set.floor = ln;
    const hi = R.isTrail(ta.rules) && ta.rules.trail ? r2(+ta.rules.trail.high) : null; if (hi != null && Number.isFinite(hi) && r2(fs.peak_eod) !== hi) set.peak_eod = hi; }
  const cur = await t.one('SELECT * FROM trade_days WHERE acct_id=$1 ORDER BY day DESC LIMIT 1', [ta.id]);
  if (cur) {
    const tp = r2(+cur.realized - +cur.fees + +cur.funding); if (r2(fs.today_pnl) !== tp) set.today_pnl = tp;
    if (R.dayOf(fs.today_date) !== R.dayOf(cur.day)) set.today_date = R.dayOf(cur.day);
  }
  const lf = await t.one('SELECT created_at FROM trade_fills WHERE acct_id=$1 ORDER BY id DESC LIMIT 1', [ta.id]);
  if (lf && (!fs.last_trade_at || new Date(lf.created_at) > new Date(fs.last_trade_at))) set.last_trade_at = lf.created_at;
  const data = evs.length ? Object.fromEntries((await t.all('SELECT id, data FROM trade_events WHERE id = ANY($1::bigint[])', [evs.map((e) => e.id)])).map((r) => [String(r.id), r.data || {}])) : {};
  let phase = fs.phase;
  for (const e of evs) {
    const d = data[String(e.id)] || {};
    if (e.kind === 'day_closed') await dayClosed(t, ta, fs, d, set);
    else if (e.kind === 'breached' && ['active', 'review'].includes(phase)) {
      phase = set.phase = 'breached'; set.breached_at = new Date(); set.breach_reason = String(d.msg || ta.closed_reason || 'A rule was broken');
      audits.push(['rule.breach', { reason: set.breach_reason, rule: d.rule || null, line: d.line != null ? d.line : null, equity: d.equity != null ? d.equity : null, balance: bal, trade: 'T' + ta.id, event: e.key }]);
    } else if (e.kind === 'passed' && phase === 'active' && fs.kind === 'evaluation' && !fs.comp) {
      // Phase 1 of a two-step: passed (steps.passed) but passed_at stays empty, so certificates, recaps and milestones count the
      // final pass only; its outbox row opens Phase 2 (core.openPhase2)
      const p1 = core().isPhase1(await core().catalog(), fs);
      phase = set.phase = 'passed'; if (!p1) set.passed_at = new Date(); set.steps = Object.assign({}, fs.steps || {}, { passed: new Date().toISOString() });
      audits.push(['rule.pass', Object.assign({ equity: d.equity != null ? d.equity : null, target: d.target != null ? d.target : null, balance: bal, trade: 'T' + ta.id, event: e.key }, p1 ? { phase: 1 } : R.stageOf(fs) === 2 ? { phase: 2 } : {})]);
    } else if (e.kind === 'closed' && phase !== 'closed') {
      phase = set.phase = 'closed'; set.closed_at = new Date(); set.breach_reason = String(d.reason || ta.closed_reason || 'Closed by FundedSky');
      audits.push(['account.close', { reason: set.breach_reason, trade: 'T' + ta.id, event: e.key }]);
    } else if (e.kind === 'reinstated' && ['breached', 'closed', 'passed'].includes(phase) && !(await t.one('SELECT 1 FROM accounts WHERE parent_id=$1', [fs.id]))) {
      phase = set.phase = 'active'; set.breach_reason = null; set.breached_at = null; set.closed_at = null; set.reinstated_at = new Date();
      audits.push(['account.reinstate', { from: fs.phase, reason: d.reason || null, trade: 'T' + ta.id, event: e.key }]);
    }
  }
  // trading days as Trade 2 counts them: every UTC day with a fill, today and the day of a breach included (a breached account never rolls)
  const td = (await t.one('SELECT count(*)::int AS n FROM trade_days WHERE acct_id=$1 AND trades > 0', [ta.id])).n;
  if (td !== fs.days_traded) set.days_traded = td; else delete set.days_traded;
  const ks = Object.keys(set);
  if (ks.length) await t.q(`UPDATE accounts SET ${ks.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [fs.id, ...ks.map((k) => (k === 'steps' ? JSON.stringify(set[k]) : set[k]))]);
  for (const [action, meta] of audits) await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', [action, fs.id, JSON.stringify(meta)]);
  if (set.phase) require('../discord').syncSoon(fs.user_id);
}
// A closed UTC day: the days row (pnl = end - start equity, the payout quote's day profit) and the account's day counters
async function dayClosed(t, ta, fs, d, set) {
  if (!d.day) return;
  const end = +d.endEquity; const start = d.startEquity != null ? +d.startEquity : end; if (!Number.isFinite(end)) return;
  const pnl = r2(end - start); const n = parseInt(d.trades, 10) || 0;
  const floor = ta.rules && ta.rules.lines && ta.rules.lines.max != null ? +ta.rules.lines.max : +fs.floor;
  const had = await t.one('SELECT closed FROM days WHERE account_id=$1 AND day=$2', [fs.id, d.day]);
  await t.q(`INSERT INTO days(account_id,day,pnl,n_trades,eod_balance,floor,closed,start_equity,end_equity) VALUES($1,$2,$3,$4,$5,$6,true,$7,$8)
    ON CONFLICT (account_id,day) DO UPDATE SET pnl=$3, n_trades=$4, eod_balance=$5, floor=$6, closed=true, start_equity=$7, end_equity=$8`, [fs.id, d.day, pnl, n, r2(d.balance != null ? d.balance : ta.balance), floor, r2(start), r2(end)]);
  if (had && had.closed) return;
  if (n > 0) {
    const best = set.best_day != null ? set.best_day : +fs.best_day; if (pnl > best) set.best_day = pnl;
    if (fs.kind === 'funded') {
      const r = R.rulesFor(await core().catalog(), fs);
      if (pnl >= +r.winDayMin) set.cycle_win_days = (set.cycle_win_days != null ? set.cycle_win_days : (fs.cycle_win_days || 0)) + 1;
      const cb = set.cycle_best != null ? set.cycle_best : +fs.cycle_best; if (pnl > cb) set.cycle_best = pnl;
    }
  }
}

// ---------- payouts ----------
const holdKey = (p) => `payout:${p.id}:hold`;
// Take the payout's gross out of the locked trade account (inside withFs). -> engine.adjust's result ({ dup } on a repeat)
async function holdIn(t, ta, p, actor) {
  // PTE: the debit is a balance adjustment the worker sends after the commit (server/pte/payouts.js hold queues it)
  if (ta && ta.engine === 'pte') return PTE().hold(t, ta, p, actor);
  return eng().adjust(t, ta, { amount: -r2(p.gross), key: holdKey(p), reason: `Payout ${p.code} requested`, shiftDay: true, actor: actor || null });
}
// Give it back (a deny or a cancel). Only a payout whose hold is recorded is released, once.
async function releaseIn(t, ta, p, actor) {
  if (ta && ta.engine === 'pte') return PTE().release(t, ta, p, actor);
  if (!(await t.one('SELECT 1 FROM trade_events WHERE key=$1', ['adjusted:' + holdKey(p)]))) { console.error(`[bridge] payout ${p.code}: no hold recorded on T${ta.id}, nothing released`); return { none: true }; }
  return eng().adjust(t, ta, { amount: r2(p.gross), key: `payout:${p.id}:release`, reason: `Payout ${p.code} returned`, shiftDay: true, actor: actor || null });
}

// ---------- payout lock ----------
// Owner, Dec 22 2026: a payout request locks its funded account until the payout is final, so nothing can breach it while it is
// reviewed. The request needs no open positions (payquote 'open_positions'); its waiting orders are cancelled when the lock is set.
// trade_accounts.pay_lock = the code of the account's open payout (core.OPEN_PAY: requested, approved or failed, which covers a Rise
// send that is claimed or unknown, core.RISE_HELD), else NULL. Only cancels and reduce/close orders pass while it is set
// (engine.gateIn, api.gate). It clears when the payout is paid, denied or cancelled.
// payLockSync(t, ta): inside the payout's transaction (core.payRun holds trade_accounts, then accounts, then the payout row), so the
// lock always matches the payouts table when the change commits. Audited as trade.pay_lock / trade.pay_unlock on T<id>.
const LOCK_CANCEL = 'Cancelled: trading is paused while your payout is reviewed';
const PAY_WORD = { paid: 'sent', denied: 'not approved', cancelled: 'cancelled' };
// events 'pay_lock' (trade account id) after a lock was set or cleared: a nudge only, sent a moment later (the change commits with the
// caller's transaction); Copy Trading re-reads pay_lock then (and its sweeper every few seconds anyway)
const events = new (require('events'))(); events.setMaxListeners(20);
const nudge = (ta, r) => { if (r && r.changed) setImmediate(() => { try { events.emit('pay_lock', +ta.id); } catch (e) { console.error('[trade] pay_lock listener', e && e.message); } }); return r; };
async function payLockSync(t, ta, o = {}) {
  if (!ta || !ta.fs_account) return { locked: false, changed: false, cancelled: 0 };
  // PTE: server/pte/payouts.js lockSync keeps the same contract, audit rows and bell texts, plus the engine side (pay_lock stays set
  // while the engine account is CLOSE_ONLY for a final payout, until its worker reopens it; engine orders are cancelled by the worker)
  if (ta.engine === 'pte') return nudge(ta, await PTE().lockSync(t, ta, o));
  const open = await t.one('SELECT code FROM payouts WHERE account_id=$1 AND status = ANY($2) ORDER BY id LIMIT 1', [ta.fs_account, core().OPEN_PAY]);
  const want = open ? open.code : null; const had = ta.pay_lock || null;
  if (want === had) return { locked: !!want, code: want, changed: false, cancelled: 0 };
  let cancelled = 0;
  if (want) cancelled = (await t.q("UPDATE trade_orders SET status='cancelled', reason=$2, updated_at=now() WHERE acct_id=$1 AND status IN ('open','waiting')", [ta.id, LOCK_CANCEL])).rowCount || 0;
  await t.q('UPDATE trade_accounts SET pay_lock=$2 WHERE id=$1', [ta.id, want]); ta.pay_lock = want;
  const was = had && !want ? await t.one('SELECT status FROM payouts WHERE code=$1', [had]) : null;
  await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [o.actor || null, want ? 'trade.pay_lock' : 'trade.pay_unlock', 'T' + ta.id,
    JSON.stringify({ fsAccount: ta.fs_account, payout: want || had, from: want && had ? had : undefined, status: was ? was.status : undefined, cancelled: want ? cancelled : undefined, by: o.why || 'payout' })]);
  // the sweep set a lock the request did not (a payout from before the lock existed, or data changed outside core.payRun): the
  // trader hears it as on a request, so trading pausing and cancelled orders are never a surprise
  if (want && !had && o.why === 'sweep') {
    await core().notify(t, ta.user_id, `Trading paused on ${ta.fs_account}`, `Payout ${want} is being reviewed. Trading on ${ta.fs_account} is paused until the payout is sent or not approved, or you cancel the request${cancelled ? `; ${cancelled} waiting ${cancelled === 1 ? 'order was' : 'orders were'} cancelled` : ''}.`, 'payouts');
  }
  if (!want && o.why !== 'sweep') {
    const w = PAY_WORD[was && was.status] || (was && was.status) || 'closed';
    await core().notify(t, ta.user_id, `Trading resumed on ${ta.fs_account}`, `Payout ${had} was ${w}, so you can trade on this account again.`, 'account?acct=' + ta.fs_account);
  }
  return nudge(ta, { locked: !!want, code: want, changed: true, cancelled, from: had });
}
// fn(t, tradeAcct, fsAccount) for a PTE trade account only (refuses an 'fs' one): server/pte/payouts.js withFs
const withPte = (fsId, fn) => PTE().withFs(fsId, (t, ta, fs) => fn(t, ta, fs));
// Boot and nightly: any trade account whose pay_lock does not match its payouts (data changed outside core.payRun, or accounts with
// an open payout from before the lock existed) is synced under its own locks. -> { fixed: [{ trade, from, to }] }
async function payLockSweep(opt = {}) {
  const rows = await db.all(`SELECT t.id, t.fs_account, t.pay_lock, (SELECT p.code FROM payouts p WHERE p.account_id=t.fs_account AND p.status = ANY($1) ORDER BY p.id LIMIT 1) AS want
    FROM trade_accounts t WHERE t.fs_account IS NOT NULL AND (t.pay_lock IS NOT NULL OR EXISTS (SELECT 1 FROM payouts p WHERE p.account_id=t.fs_account AND p.status = ANY($1)))
    AND ($2::bigint[] IS NULL OR t.id = ANY($2::bigint[]))`, [core().OPEN_PAY, Array.isArray(opt.ids) && opt.ids.length ? opt.ids.map(Number) : null]);
  const out = { fixed: [] };
  for (const r of rows.filter((x) => (x.pay_lock || null) !== (x.want || null))) {
    try {
      // withFs sends PTE rows through server/pte/payouts.js (our engine refuses them); its lockSync decides their lock
      const s = await withFs(r.fs_account, (t, ta) => payLockSync(t, ta, { why: opt.why || 'sweep' }));
      if (s.changed) out.fixed.push({ trade: 'T' + r.id, from: s.from || null, to: s.code || null });
    }
    catch (e) { console.error(`[bridge] payout lock T${r.id}: ${(e && e.message) || e}`); }
  }
  if (out.fixed.length) console.log(`[bridge] payout lock synced on ${out.fixed.length} trade account${out.fixed.length === 1 ? '' : 's'}: ` + out.fixed.slice(0, 10).map((x) => `${x.trade} ${x.from || '-'} -> ${x.to || '-'}`).join(', '));
  return out;
}

// ---------- payout quotes ----------
const CACHE = new Map(); // accounts.id -> { at, ta, pos, days, pays, settings, feeCents }
const TTL = 15000;
// Load what quoteFor needs for these accounts (rows or one row). opt.c: read inside that transaction (requestPayout). Futures and
// evaluation accounts are skipped. Returns rows, so a caller can write: await B.preload(rows).
async function preload(rows, opt = {}) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter((a) => a && a.id && a.kind === 'funded');
  if (!list.length) return rows;
  const cat = await core().catalog(); const L = list.filter((a) => isPerps(cat, a)); if (!L.length) return rows;
  const q = opt.c || db; const ids = L.map((a) => String(a.id));
  const T = await q.all('SELECT * FROM trade_accounts WHERE fs_account = ANY($1)', [ids]); const tids = T.map((x) => x.id);
  const P = tids.length ? await q.all('SELECT acct_id, market, sz, entry_px FROM trade_positions WHERE acct_id = ANY($1::bigint[])', [tids]) : [];
  const D = tids.length ? await q.all('SELECT acct_id, day, start_equity, end_equity FROM trade_days WHERE acct_id = ANY($1::bigint[]) ORDER BY day', [tids]) : [];
  const Y = await q.all('SELECT id, account_id, status, requested_at, gross, balance_after, quote FROM payouts WHERE account_id = ANY($1) ORDER BY id', [ids]);
  // Engine 'pte' accounts: our payout hold takes nothing off the mirrored balance in the request; the engine takes the gross off with
  // the debit 'fs-pay-<id>' (BALANCE_ADJUSTED, journal sequence pte_payouts.ext_seq), and our balance shows it once the ingester's cursor
  // (trade_accounts.ext_seq) has passed that event. Until then the payout window must not add the gross back (QA1 finding 4: $5,746
  // shown for $3,246 of real profit), so it counts as 0 there. Our own engine's accounts are unchanged.
  const pteT = T.filter((x) => x.engine === 'pte').map((x) => x.id);
  const cut = new Set(pteT.length ? (await q.all("SELECT x.payout_id FROM pte_payouts x JOIN trade_accounts t ON t.id=x.acct_id WHERE x.acct_id = ANY($1::bigint[]) AND x.status='approved' AND x.ext_seq IS NOT NULL AND x.ext_seq <= t.ext_seq", [pteT])).map((x) => Number(x.payout_id)) : []);
  const grossOf = (ta, x) => (ta.engine === 'pte' && !cut.has(Number(x.id)) ? 0 : x.gross);
  // offBal: per PTE account, the gross that is off the mirrored balance but still the trader's (heldOf, the dashboard's Max Loss Room):
  // taken by the engine and mirrored (as cut), and the payout still open, or denied / cancelled with the reversal
  // ('<payoutId>:back', server/pte/payouts.js giveBack) not mirrored yet. Before the debit lands nothing is off the balance.
  const offBal = {}; if (pteT.length) (await q.all(`SELECT p.account_id, COALESCE(sum(p.gross),0)::float n FROM pte_payouts x JOIN trade_accounts t ON t.id=x.acct_id JOIN payouts p ON p.id=x.payout_id
    WHERE x.acct_id = ANY($1::bigint[]) AND x.status='approved' AND x.ext_seq IS NOT NULL AND x.ext_seq <= t.ext_seq
      AND (p.status = ANY($2) OR (p.status IN ('denied','cancelled') AND NOT EXISTS (SELECT 1 FROM trade_events e WHERE e.key = 'adjusted:pte:' || t.id || ':' || x.ext_payout_id || ':back')))
    GROUP BY p.account_id`, [pteT, core().OPEN_PAY])).forEach((x) => { offBal[String(x.account_id)] = Number(x.n) || 0; });
  const settings = ((await q.one("SELECT v FROM kv WHERE k=$1", [PQ.KV_KEY])) || {}).v || {};
  const fee = await feeCents(q, L);
  // the trader's share already taken this UTC month (all their accounts and every sign-up that shares their identity, the same
  // person as core.monthPay; requested, approved, paid or failed), for the monthly limit
  const mStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const owners = await q.all('SELECT id, user_id FROM accounts WHERE id = ANY($1)', [ids]);
  const PM = await require('../identity').personMap(owners.map((x) => x.user_id), q); const allIds = [...new Set(Object.values(PM).flat())];
  const UP = allIds.length ? await q.all('SELECT user_id, COALESCE(sum(amount),0)::float n FROM payouts WHERE user_id = ANY($1::int[]) AND status = ANY($2) AND requested_at >= $3 GROUP BY user_id', [allIds, PQ.COUNTED, mStart]) : [];
  const upOf = Object.fromEntries(UP.map((x) => [Number(x.user_id), Number(x.n) || 0]));
  // n: the person's total (the limit's maths); own: this login's alone (what the trader may be shown)
  const MP = owners.map((x) => ({ id: x.id, n: (PM[Number(x.user_id)] || [Number(x.user_id)]).reduce((s, u) => s + (upOf[u] || 0), 0), own: upOf[Number(x.user_id)] || 0 }));
  const at = Date.now();
  for (const a of L) {
    const ta = T.find((x) => x.fs_account === String(a.id)); if (!ta) { CACHE.delete(String(a.id)); continue; }
    CACHE.set(String(a.id), { at, ta, held: ta.engine === 'pte' ? offBal[String(a.id)] || 0 : null, pos: P.filter((x) => x.acct_id === ta.id), days: D.filter((x) => x.acct_id === ta.id).map((x) => ({ day: R.dayOf(x.day), start_equity: x.start_equity, end_equity: x.end_equity })),
      pays: Y.filter((x) => x.account_id === String(a.id)).map((x) => ({ status: x.status, requested_at: x.requested_at, gross: grossOf(ta, x), balance_after: x.balance_after, quote: x.quote })), settings, feeCents: fee[String(a.id)] || 0,
      monthPaid: Math.max(0, Number((MP.find((x) => x.id === String(a.id)) || {}).n) || 0), monthOwn: Math.max(0, Number((MP.find((x) => x.id === String(a.id)) || {}).own) || 0) });
  }
  if (CACHE.size > 5000) for (const [k, v] of CACHE) if (at - v.at > TTL) CACHE.delete(k);
  return rows;
}
// The evaluation fee Fee Back refunds, in cents: the price the account was sold with (accounts.fees, copied from its evaluation),
// never more than this account's own share of what its order was paid. The order is the evaluation's (parent_id), or the account's
// own for an account bought funded. Share = order total x price / order subtotal (list prices of every account and add-on in it,
// before discounts), so the refunds of all accounts from one order never add up to more than that order was paid. No order (staff,
// competition or pack accounts) or an order paid nothing: no refund. Rounded down to the cent.
async function feeCents(q, L) {
  const out = {}; const src = [...new Set(L.map((a) => a.parent_id || a.id).filter(Boolean).map(String))];
  const ps = src.length ? await q.all('SELECT a.id, a.fees, o.total, o.subtotal FROM accounts a LEFT JOIN orders o ON o.id=a.order_id WHERE a.id = ANY($1)', [src]) : [];
  for (const a of L) {
    const p = ps.find((x) => x.id === String(a.parent_id || a.id)) || {}; const price = Number(((a.fees || p.fees) || {}).price) || 0;
    const total = Number(p.total); const sub = Number(p.subtotal);
    let fee = 0;
    if (p.total != null && Number.isFinite(total) && total > 0 && price > 0) fee = Math.min(price, total, sub > 0 ? total * price / sub : total);
    out[String(a.id)] = Number.isFinite(fee) && fee > 0 ? Math.floor(fee * 100 + 1e-6) : 0;
  }
  return out;
}
// computeQuote's input for one account from preloaded data e (exported for tests). quote(m): the price for open positions.
function inputsFor(r, a, e, opts = {}) {
  const ta = e.ta; let upnl = 0;
  const qf = opts.quote || e.quote;
  for (const p of e.pos) { const q = qf ? qf(p.market) : null; if (q && +q.mark > 0) upnl += +p.sz * (+q.mark - +p.entry_px); }
  const capPct = (v) => (Number(a.size) > 0 && Number(v) > 0 ? Math.round(Number(v) / Number(a.size) * 10000) / 100 : undefined);
  const rules = { payoutMin: r.payoutMin, bestDayPct: r.consOff ? 1 : (Number(r.bestDayPct) > 1 && Number(r.bestDayPct) <= 100 ? Number(r.bestDayPct) / 100 : Number(r.bestDayPct) > 0 && Number(r.bestDayPct) <= 1 ? Number(r.bestDayPct) : undefined), firstDays: r.firstDays, profDayPct: r.profDayPct,
    capPctFirst: capPct(r.capFirst), capPctLater: capPct(r.capLater), capFirstN: r.capFirstN, newDay: typeof r.newDay === 'boolean' ? r.newDay : undefined };
  return {
    // a trade account that is not active (paused, breached, closed) is not active for payouts either, whatever accounts.phase says
    account: { kind: r.kind, phase: ta.status && ta.status !== 'active' ? String(ta.status) : String(a.phase), today: R.utcDay(), startBalance: +ta.start_balance, equity: Math.round((+ta.balance + upnl) * 1e6) / 1e6, splitPct: Math.round(Number(r.split)), openPositions: e.pos.length + (Number(opts.enginePos) > 0 ? Number(opts.enginePos) : 0), feeBack: !!r.feeBack,
      // the max loss line the engine judges (a trailing line moves up: rules.trailLines) and the monthly limit already used
      maxLine: (() => { const m = ta.rules && ta.rules.mode === 'perps' ? R.perpsLines(ta.rules, null).max : null; return m != null && Number.isFinite(+m) ? Math.round(+m * 1e6) / 1e6 : null; })(), monthPaid: Math.round((Number(e.monthPaid) || 0) * 1e6) / 1e6 },
    days: e.days, payouts: e.pays, settings: PQ.withRules(e.settings, rules), feeRefundCents: e.feeCents, stop: opts.stop ? String(opts.stop) : ''
  };
}
// Money off the account's balance for a payout that is still the trader's, for the Max Loss Room (trader.acctView), or null when the
// account is not on the engine 'pte' (our engine takes the gross off at request: every open payout's gross) or was not preloaded.
function heldOf(a) { const e = a && CACHE.get(String(a.id)); return e && e.held != null && Date.now() - e.at <= TTL ? e.held : null; }
// rules.payoutQuote's shape for a perps account (synchronous; throws without fresh preloaded data, so rules.js fails closed)
function quoteFor(r, a, opts = {}) {
  const e = a && CACHE.get(String(a.id)); if (!e || Date.now() - e.at > TTL) throw new Error('payout data was not loaded (bridge.preload)');
  const q = PQ.computeQuote(inputsFor(r, a, e, opts));
  // The limit is worked out on the person (monthPaid: this login and its linked sign-ups), but this quote reaches the trader (the
  // dashboard, the checklist, payouts.quote): it shows this login's own figure, and when a linked sign-up's payouts count it shows
  // none at all (only what is left), so the trader never learns of or about the other login. monthLinked is on the hidden units.
  { const own = Math.round((Number(e.monthOwn) || 0) * 1e6) / 1e6; const linked = Math.round((Number(e.monthPaid) || 0) * 1e6) / 1e6 > own + 1e-6;
    q.monthPaid = linked ? null : own;
    q.reasonsBlocked.forEach((x) => { if (x.code === 'monthly_cap') { if (linked) delete x.paid; else x.paid = own; } });
    Object.defineProperty(q, 'monthLinked', { value: linked, enumerable: false }); }
  // consistency switched off on this account: the best-day rule never blocks (bestDayLimit 1 also hides its check below)
  if (r.consOff) { q.reasonsBlocked = q.reasonsBlocked.filter((x) => x.code !== 'best_day'); q.eligible = q.reasonsBlocked.length === 0; }
  const why = (c) => q.reasonsBlocked.find((x) => x.code === c);
  const checks = [];
  if (q.requiredDays > 0) checks.push({ k: 'win', label: `${q.requiredDays} profitable days of $${Math.round(Number(q.units.threshold) / 1e4) / 100}+ before the first payout`, ok: !why('profitable_days'), have: Math.min(q.profitableDays, q.requiredDays), need: q.requiredDays });
  if (q.newDayRequired) checks.push({ k: 'newday', label: 'One new profitable day since the last payout', ok: !why('new_day_required'), have: Math.min(1, q.daysSinceLastPayout || 0), need: 1 });
  if (q.bestDayLimit < 1) checks.push({ k: 'cons', label: `Best day at or under ${Math.round(q.bestDayLimit * 1000) / 10}% of the window's profit`, ok: !why('best_day'), have: q.bestDayShare == null ? 0 : Math.round(q.bestDayShare * 100), need: Math.round(q.bestDayLimit * 100) });
  if (q.daysBetween > 0 && q.lastPayoutDay) checks.push({ k: 'gap', label: `${q.daysBetween} days since the last payout on this account (next from ${q.nextPayoutDay})`, ok: !why('payout_gap'), have: Math.max(0, q.gapDays || 0), need: q.daysBetween });
  // have: this login's own requests this month; null when a linked sign-up counts (left: what is left, shown instead)
  if (q.monthCap > 0) checks.push({ k: 'month', label: `Monthly payout limit of $${Number(q.monthCap).toLocaleString('en-US')} per trader (UTC month, all accounts)`, ok: !why('monthly_cap'), have: q.monthPaid == null ? null : Math.floor(q.monthPaid), need: q.monthCap, left: q.monthLeft == null ? null : Math.floor(q.monthLeft) });
  if (q.maxLine != null && why('max_loss_line')) checks.push({ k: 'line', label: 'Balance stays above the max loss line after the payout', ok: false, have: q.maxLine, need: q.maxLine });
  checks.push({ k: 'flat', label: 'No open positions', ok: !why('open_positions'), have: e.pos.length + (Number(opts.enginePos) > 0 ? Number(opts.enginePos) : 0), need: 0 });
  checks.push({ k: 'min', label: `At least $${q.payoutMin} available`, ok: !why('below_minimum'), have: Math.floor(q.traderUsdc), need: q.payoutMin });
  if (why('pending_payout')) checks.push({ k: 'open', label: 'No other payout in review on this account', ok: false, have: r2(opts.held || 0), need: 0 });
  return { ok: q.eligible, reasons: q.reasonsBlocked.map((x) => x.message), checks, max: Math.floor(q.traderUsdc), split: q.split, cap: q.cap, lifetime: Infinity, lifetimeLeft: Infinity,
    number: q.seq, cycleProfit: q.windowProfit, best: q.bestDayProfit, withdrawable: q.requestable, payoutMin: q.payoutMin, profitPct: null, profitMax: null, limitBy: q.limitBy === 'month' || q.limitBy === 'line' ? q.limitBy : null,
    feeRefund: q.feeRefundUsdc, perps: true, quote: q };
}

// ---------- outbox ----------
const MAX_TRIES = 12;
const back = new Map(); // event id -> time it may be tried again
let current = null; let again = false;
// stopped: after stop() (shutdown) nothing new starts: kick() and drain() do nothing, and a running drain finishes its row and ends
let stopped = false;
function kick() { if (stopped) return; if (current) { again = true; return; } setImmediate(() => job(() => drain()).catch((e) => console.error('[bridge] outbox', e.message))); }
const job = (fn) => (db.job ? db.job(fn) : fn());
// One run at a time: a call during a run asks for another pass and waits for the same run (so the caller sees its rows delivered)
function drain(limit = 50) {
  if (stopped) return current || Promise.resolve(0);
  if (current) { again = true; return current; }
  current = (async () => {
    let n = 0;
    do {
      again = false;
      const rows = await db.all('SELECT id FROM trade_events WHERE done_at IS NULL ORDER BY id LIMIT $1', [limit]);
      for (const r of rows) { if (stopped) break; if ((back.get(r.id) || 0) > Date.now()) continue; if (await deliverOne(r.id)) n++; }
    } while (again && !stopped);
    return n;
  })().finally(() => { current = null; });
  return current;
}
async function deliverOne(id) {
  const after = [];
  try {
    const ok = await db.tx(async (c) => {
      const ev = await c.one('SELECT * FROM trade_events WHERE id=$1 AND done_at IS NULL FOR UPDATE SKIP LOCKED', [id]); if (!ev) return false;
      await handle(c, ev, after);
      await c.q('UPDATE trade_events SET done_at=now(), tries=tries+1, last_error=NULL WHERE id=$1', [id]);
      return true;
    });
    back.delete(id);
    if (ok) for (const f of after) { try { await f(); } catch (e) { console.error('[bridge] after event ' + id, e.message); } }
    return ok;
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 500);
    const r = await db.one('UPDATE trade_events SET tries=tries+1, last_error=$2 WHERE id=$1 AND done_at IS NULL RETURNING tries, kind, key', [id, msg]).catch(() => null);
    const n = r ? r.tries : 1; console.error(`[bridge] event ${id} failed (try ${n}): ${msg}`);
    if (r && n >= MAX_TRIES) {
      back.delete(id); await db.q('UPDATE trade_events SET done_at=now(), last_error=$2 WHERE id=$1', [id, `Gave up after ${n} tries: ${msg}`]).catch(() => {});
      require('../integrations').alert('risk', `:warning: SkyX event ${r.kind} (${r.key}) could not be delivered after ${n} tries: ${msg}`).catch(() => {});
    } else back.set(id, Date.now() + Math.min(3600e3, 5000 * 2 ** Math.max(0, n - 1)));
    return false;
  }
}
// SkyX days run on UTC, so the times in its emails are UTC too (d: when it happened; default now)
const utcTime = (d) => new Date(d || Date.now()).toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' UTC';
// What a rules change changed, in words, for the ruleschg email (before/after: trade_accounts.rules snapshots)
const LEV_NAME = { btc_eth: 'BTC and ETH', top10: 'Top 10 Coins', crypto: 'Other Crypto', equity: 'Stocks and Indices', metals_energy: 'Metals and Energy', fx: 'Forex' };
function changesText(before, after) {
  const b = before || {}; const a = after || {}; const out = [];
  const money = (v) => (v == null || v === '' ? 'none' : usd(v)); const pct = (v) => (v == null || v === '' ? 'none' : Number(v) + '%'); const lev = (v) => (Number(v) > 0 ? Number(v) + 'x' : 'not tradable');
  const add = (label, x, y, f) => { if (JSON.stringify(x == null ? null : x) !== JSON.stringify(y == null ? null : y)) out.push(`${label}: ${f(x)} to ${f(y)}`); };
  add('Max loss line', (b.lines || {}).max, (a.lines || {}).max, money);
  add('Daily loss limit', b.dll, a.dll, money);
  add('Profit target', (b.lines || {}).target, (a.lines || {}).target, money);
  for (const k of Object.keys(Object.assign({}, b.lev || {}, a.lev || {}))) add(`Leverage (${LEV_NAME[k] || k})`, (b.lev || {})[k], (a.lev || {})[k], lev);
  add('Open interest cap', b.oiPct, a.oiPct, pct);
  const bp = b.payout || {}; const ap = a.payout || {};
  add('Profit split', bp.split, ap.split, pct); add('First payouts cap', bp.capFirst, ap.capFirst, money); add('Later payouts cap', bp.capLater, ap.capLater, money);
  add('Profitable days for the first payout', bp.firstDays, ap.firstDays, (v) => (v == null ? 'none' : String(v))); add('Best day limit', bp.bestDayPct, ap.bestDayPct, pct); add('Minimum payout', bp.payoutMin, ap.payoutMin, money);
  return out.length ? out.join('; ') + '.' : 'Some rule details on this account were updated. See the account page for the full list.';
}
const usd = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// An email by template key after the commit; a template that does not exist (yet) is logged and skipped
async function mailLater(after, key, uid, vars) {
  const M = require('../mail'); let ok = true;
  try { ok = !!M.tplOf(await M.cfg(), key); } catch (e) { ok = true; }
  if (!ok) { console.log(`[bridge] no email template '${key}'; skipped`); return; }
  after.push(() => M.t(key, uid, vars));
}
// One outbox row, inside its transaction c. after: functions run once it is committed.
async function handle(c, ev, after) {
  const d = ev.data || {}; const fs = ev.fs_account ? await c.one('SELECT * FROM accounts WHERE id=$1', [ev.fs_account]) : null;
  if (!fs) return;
  const C = core(); const uid = fs.user_id; const go = 'account?acct=' + fs.id; const url = require('../auth').BASE() + '/app#' + go;
  const ta = await c.one('SELECT * FROM trade_accounts WHERE id=$1', [ev.acct_id]);
  switch (ev.kind) {
    case 'opened':
      // a competition account marked after it was opened (comps.js sets accounts.comp after createAccount): re-snapshot as 'comp'
      if (fs.comp && ta && ta.kind !== 'comp') after.push(() => fixComp(fs.id));
      return;
    case 'day_closed':
      return mailLater(after, 'dayclose', uid, { account: fs.id, day: d.day, day_pnl: usd(r2((+d.endEquity || 0) - (+d.startEquity || +d.endEquity || 0))), balance: usd(d.balance), floor: ta && ta.rules && ta.rules.lines ? usd(ta.rules.lines.max) : '',
        dll_level: ta && ta.rules && ta.rules.dll && d.next ? usd(r2(+d.next.startEquity - +ta.rules.dll)) : '', next_start: d.next ? usd(d.next.startEquity) : '', url });
    case 'breached': {
      const rule = d.rule === 'dll' ? 'Daily Loss Limit' : d.rule === 'maxLoss' ? 'Max Loss' : d.rule === 'margin' ? 'Margin' : 'Account Rule';
      await C.notify(c, uid, `${fs.id} breached`, `${d.msg || 'A rule was broken'}. ${fs.kind === 'funded' ? 'Funded accounts cannot be reset. The account is closed.' : 'The account is closed.'}`, go);
      await mailLater(after, fs.kind === 'funded' ? 'fbreach' : 'breach', uid, { account: fs.id, size: C.kLabel(fs.size), rule, rule_kind: d.rule === 'dll' ? 'daily' : d.rule === 'maxLoss' ? 'max' : '', equity: d.equity != null ? usd(d.equity) : '', balance: usd(d.balance != null ? d.balance : fs.balance),
        floor: d.line != null ? usd(d.line) : '', day_start: d.dayStartEquity != null ? usd(d.dayStartEquity) : '', time: utcTime(ev.created_at), url });
      const wu = await c.one('SELECT tid, email FROM users WHERE id=$1', [uid]); const I = require('../integrations');
      after.push(() => I.outHooks('breach', `${fs.id} broke a rule`, { account: fs.id, kind: fs.kind, plan: fs.plan, size: fs.size, rule, reason: String(d.msg || ''), balance: Number(d.balance != null ? d.balance : fs.balance), floor: d.line != null ? Number(d.line) : Number(fs.floor), breachedAt: fs.breached_at || ev.created_at, user: wu ? { id: wu.tid, email: wu.email } : null }));
      if (fs.kind === 'funded') after.push(() => I.alert('breach', `:red_circle: Funded account ${fs.id} breached`));
      return;
    }
    case 'passed':
      if (fs.phase !== 'passed') { console.log(`[bridge] ${fs.id}: pass event but the account is ${fs.phase}; nothing sent`); return; }
      // a competition prize account opens passed (perpsw.passIn from comps.sendPrize), which tells the winner itself: sent once, there
      if (d.prize) return;
      { const cat = await C.catalog();
        // Phase 1 of a two-step (engine pass or staff Advance Phase): its Phase 2 opens here, once (core.openPhase2 is idempotent);
        // no agreement, credits or Passed email until Phase 2 passes. Not in mirror: openProp must not run inside the engine's tx.
        if (C.isPhase1(cat, fs)) { await C.openPhase2(c, fs, { after, why: d.staff ? 'staff' : 'pass' }); return; }
        // emails and the team alert go after this row's commit (after), so a retried row never sends them twice
        return require('../sim').afterPass(c, cat, fs, fs, after); }
    case 'closed':
      await C.notify(c, uid, `${fs.id} closed`, String(d.reason || 'This account was closed by FundedSky.'), go);
      return mailLater(after, 'acctclosed', uid, { account: fs.id, reason: String(d.reason || ''), time: utcTime(ev.created_at), url });
    case 'paused':
      await C.notify(c, uid, `${fs.id} paused`, `${d.reason || 'Under review'}. You can close positions; new trades wait until it is unpaused.`, go);
      return mailLater(after, 'paused', uid, { account: fs.id, reason: String(d.reason || ''), time: utcTime(ev.created_at), url });
    case 'unpaused': {
      await C.notify(c, uid, `${fs.id} is active again`, 'Trading is open again on this account.', go);
      const lv = await require('../fills').loginVars(fs.platform, fs.id, c);
      return mailLater(after, 'unpaused', uid, Object.assign({ account: fs.id, url }, lv));
    }
    case 'reinstated':
      await C.notify(c, uid, `${fs.id} reinstated`, 'This account is open again.', go);
      return mailLater(after, 'reinstated', uid, { account: fs.id, balance: usd(d.balance != null ? d.balance : fs.balance), voided: '', url });
    case 'rules_changed':
      await C.notify(c, uid, `Rules updated on ${fs.id}`, 'The rules on this account changed. See the account page.', go);
      return mailLater(after, 'ruleschg', uid, { account: fs.id, changes: changesText(d.before, d.after), note: String(d.reason || ''), when: utcTime(ev.created_at), url });
    case 'adjusted':
      // payout holds and releases are told by the payout itself (SkyX keys payout:<id>:*, engine 'pte' debits fs-pay-<id>[:back])
      if (/^payout:/.test(String(d.key || '')) || d.payout) return;
      return C.notify(c, uid, `Balance adjusted on ${fs.id}`, `${Number(d.amount) >= 0 ? '+' : '-'}${usd(Math.abs(Number(d.amount) || 0))}: ${d.reason || 'Adjustment'}.`, go);
    default:
      console.log(`[bridge] event kind '${ev.kind}' has no delivery; marked done`);
  }
}
async function fixComp(fsId) {
  const cat = await core().catalog();
  return withFs(fsId, async (t, ta, fs) => {
    if (!fs || !fs.comp || ta.kind === 'comp') return;
    const S = R.snapshotForTrade(cat, fs); if (!S) return;
    await t.q("UPDATE trade_accounts SET kind='comp', rules=$2 WHERE id=$1", [ta.id, JSON.stringify(S)]); ta.kind = 'comp'; ta.rules = S;
    await t.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'trade.kind','T' || $1::text,$2)", [ta.id, JSON.stringify({ from: 'eval', to: 'comp', fsAccount: fs.id, comp: fs.comp })]);
  });
}

// ---------- reconcile ----------
const PHASE_OK = { active: ['active', 'review'], provisioning: ['active', 'review'], paused: ['active', 'review'], breached: ['breached'], passed: ['passed'], closed: ['closed'] };
async function reconcile() {
  const rows = await db.all(`SELECT t.id, t.status, t.balance, t.fs_account, a.id AS aid, a.phase, a.balance AS abal, EXISTS (SELECT 1 FROM accounts k WHERE k.parent_id=a.id) AS kid
    FROM trade_accounts t LEFT JOIN accounts a ON a.id=t.fs_account WHERE t.fs_account IS NOT NULL ORDER BY t.id`);
  const drift = [];
  for (const r of rows) {
    if (!r.aid) { drift.push({ trade: 'T' + r.id, account: r.fs_account, what: 'missing account' }); continue; }
    if (Math.abs(r2(r.balance) - r2(r.abal)) >= 0.01) drift.push({ trade: 'T' + r.id, account: r.aid, what: 'balance', trade_value: r2(r.balance), account_value: r2(r.abal) });
    const ok = (PHASE_OK[r.status] || []).concat(r.status === 'passed' && r.kid ? ['closed'] : []);
    if (!ok.includes(r.phase)) drift.push({ trade: 'T' + r.id, account: r.aid, what: 'status', trade_value: r.status, account_value: r.phase });
  }
  const cat = await core().catalog();
  for (const a of await db.all("SELECT * FROM accounts a WHERE phase IN ('active','review','passed') AND NOT EXISTS (SELECT 1 FROM trade_accounts t WHERE t.fs_account=a.id)")) {
    if (isPerps(cat, a)) drift.push({ trade: null, account: a.id, what: 'no trade account' });
  }
  const rep = { at: new Date().toISOString(), checked: rows.length, n: drift.length, drift: drift.slice(0, 200) };
  await db.q("INSERT INTO kv(k,v) VALUES('trade.reconcile.report',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(rep)]);
  // the caller (tests, a staff script) also gets every drift row; the stored report keeps the first 200
  Object.defineProperty(rep, 'all', { value: drift, enumerable: false });
  if (drift.length) {
    console.warn(`[bridge] reconcile: ${drift.length} of ${rows.length} trade accounts differ from accounts: ` + drift.slice(0, 5).map((x) => `${x.account} ${x.what}`).join(', '));
    require('../integrations').alert('risk', `:warning: SkyX reconcile: ${drift.length} account${drift.length === 1 ? '' : 's'} differ (${drift.slice(0, 5).map((x) => `${x.account} ${x.what}`).join(', ')}${drift.length > 5 ? ', ...' : ''}). Nothing was changed; see kv trade.reconcile.report.`).catch(() => {});
  }
  return rep;
}
// Deploy overlap: a perps account written without its trade account (bought while the old code was still running, or any path that
// missed openFor) gets one here, at boot and before the nightly reconcile. Only an untouched account is opened: active or in review,
// no futures trades, balance still the starting balance of its perps snapshot. Anything else is left for staff (reconcile reports
// it as 'no trade account'). Idempotent: the accounts row is locked, and the unique index on trade_accounts.fs_account makes a
// second opening return the first. Each opening is logged and audited (trade.account.backfill on the FundedSky account).
async function openMissing(opt = {}) {
  const cat = await core().catalog(); const out = { opened: [], skipped: [] };
  const rows = await db.all("SELECT * FROM accounts a WHERE phase IN ('active','review') AND NOT EXISTS (SELECT 1 FROM trade_accounts t WHERE t.fs_account=a.id) ORDER BY created_at LIMIT $1", [opt.limit || 500]);
  for (const a0 of rows) {
    if (!isPerps(cat, a0)) continue;
    try {
      const r = await db.tx(async (c) => {
        const a = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [a0.id]); if (!a || !['active', 'review'].includes(a.phase)) return null;
        if (await c.one('SELECT 1 FROM trade_accounts WHERE fs_account=$1', [a.id])) return null;
        const S = R.snapshotForTrade(cat, a); if (!S) return { skip: 'no perps rules' };
        if (await c.one('SELECT 1 FROM trades WHERE account_id=$1 LIMIT 1', [a.id])) return { skip: 'has futures trades' };
        if (Math.abs(r2(a.balance) - r2(S.start)) >= 0.01) return { skip: `balance ${r2(a.balance)} is not the starting balance ${r2(S.start)}` };
        const ta = await openFor(c, a, { cat }); if (!ta) return { skip: 'no perps rules' };
        if (!ta.created) return null;
        if (a.platform !== PLATFORM) await c.q('UPDATE accounts SET platform=$2 WHERE id=$1', [a.id, PLATFORM]);
        await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['trade.account.backfill', a.id, JSON.stringify({ trade: 'T' + ta.id, kind: ta.kind, start: +ta.start_balance, platform: a.platform !== PLATFORM ? { from: a.platform, to: PLATFORM } : undefined, why: opt.why || 'sweep' })]);
        return { ta };
      });
      if (r && r.ta) out.opened.push({ account: a0.id, trade: 'T' + r.ta.id }); else if (r && r.skip) out.skipped.push({ account: a0.id, why: r.skip });
    } catch (e) { out.skipped.push({ account: a0.id, why: String((e && e.message) || e).slice(0, 200) }); console.error(`[bridge] open missing trade account for ${a0.id}: ${(e && e.message) || e}`); }
  }
  if (out.opened.length) { console.log(`[bridge] opened ${out.opened.length} missing trade account${out.opened.length === 1 ? '' : 's'}: ` + out.opened.slice(0, 10).map((x) => `${x.account} ${x.trade}`).join(', ')); kick(); }
  if (out.skipped.length) console.warn(`[bridge] ${out.skipped.length} perps account${out.skipped.length === 1 ? '' : 's'} without a trade account left for staff: ` + out.skipped.slice(0, 10).map((x) => `${x.account} (${x.why})`).join(', '));
  return out;
}
// Two-step cover for the outbox: a passed Phase 1 with no Phase 2 (its 'passed' row failed for good, or was lost) gets its Phase 2
// here, through the same core.openPhase2 (idempotent: Phase 1 is locked, an existing child is returned). Rows passed less than
// opt.graceMs ago (2 minutes) are left to the outbox. Runs at boot, every automations run (15 minutes) and nightly.
async function openMissingPhase2(opt = {}) {
  const C = core(); const cat = await C.catalog(); const out = { opened: [], failed: [] }; const grace = opt.graceMs != null ? opt.graceMs : 120000;
  // two-step rows only, before the LIMIT (by plan, or by the purchase snapshot), so passed 1-Step evaluations waiting for their
  // agreement never crowd a stuck Phase 1 out; isPhase1 below is still the test
  const two = [...new Set([].concat((cat.plans || []).map((p) => p && p.id), Object.keys(cat.planRules || {})).filter(Boolean))].filter((id) => R.isTwoStep(cat, id));
  const rows = await db.all(`SELECT * FROM accounts a WHERE kind='evaluation' AND phase='passed' AND stage=1 AND NOT EXISTS (SELECT 1 FROM accounts k WHERE k.parent_id=a.id)
    AND (a.plan = ANY($2::text[]) OR a.rs->'o'->>'steps' = '2' OR jsonb_typeof(a.rs->'o'->'eval2') = 'object') ORDER BY created_at LIMIT $1`, [opt.limit || 200, two]);
  for (const a of rows) {
    if (!C.isPhase1(cat, a)) continue;
    const at = Date.parse((a.steps || {}).passed || ''); if (Number.isFinite(at) && Date.now() - at < grace) continue;
    try { const r = await C.openPhase2(null, a.id, { why: opt.why || 'sweep' }); if (r && r.created) out.opened.push({ phase1: a.id, phase2: r.id }); else if (r && r.blocked) (out.blocked = out.blocked || []).push({ phase1: a.id, why: r.blocked }); }
    catch (e) { out.failed.push({ phase1: a.id, why: String((e && e.message) || e).slice(0, 200) }); console.error(`[bridge] open Phase 2 for ${a.id}: ${(e && e.message) || e}`); }
  }
  if (out.opened.length) { console.log(`[bridge] opened ${out.opened.length} missing Phase 2 account${out.opened.length === 1 ? '' : 's'}: ` + out.opened.slice(0, 10).map((x) => `${x.phase1} -> ${x.phase2}`).join(', ')); kick(); }
  if (out.failed.length) require('../integrations').alert('risk', `:warning: ${out.failed.length} passed Phase 1 account${out.failed.length === 1 ? '' : 's'} could not open Phase 2: ${out.failed.slice(0, 5).map((x) => `${x.phase1} (${x.why})`).join(', ')}`).catch(() => {});
  return out;
}
async function nightly(now = new Date()) {
  if (now.getUTCHours() < 3) return null;
  const got = await db.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', ['trade:reconcile:' + R.utcDay(now)]);
  if (!got) return null;
  await openMissing({ why: 'nightly' }).catch((e) => console.error('[bridge] open missing', e.message));
  await openMissingPhase2({ why: 'nightly' }).catch((e) => console.error('[bridge] open missing Phase 2', e.message));
  await payLockSweep({ why: 'sweep' }).catch((e) => console.error('[bridge] payout lock sweep', e.message));
  return reconcile();
}

// ---------- start / stop ----------
const timers = [];
function start() {
  if (timers.length) return;
  stopped = false;
  // payquote.quoteFor is read by rules.payoutQuote for every perps funded account
  PQ.quoteFor = quoteFor;
  try { eng(); } catch (e) { console.error('[bridge] engine', e.message); }
  // Paper Trading Engine accounts queued by openFor (server/pte/provision.js): one indexed query every 5 s while the queue is empty
  try { require('../pte/provision').start(); } catch (e) { console.error('[bridge] pte provision', e.message); }
  // Engine account controls (close / pause / unpause) that failed to send: retried every 5 s while due (server/pte/control.js)
  try { require('../pte/control').start(); } catch (e) { console.error('[bridge] pte control', e.message); }
  const every = (ms, fn) => { const h = setInterval(() => job(fn).catch((e) => console.error('[bridge]', e.message)), ms); if (h.unref) h.unref(); timers.push(h); };
  every(5000, () => drain()); every(30 * 60000, () => nightly());
  const h = setTimeout(() => job(() => drain()).catch((e) => console.error('[bridge]', e.message)), 4000); if (h.unref) h.unref(); timers.push(h);
  // accounts bought while the previous version was still running get their trade accounts once this one is up
  const h2 = setTimeout(() => job(() => openMissing({ why: 'boot' })).catch((e) => console.error('[bridge] open missing', e.message)), 8000); if (h2.unref) h2.unref(); timers.push(h2);
  // a passed two-step Phase 1 whose Phase 2 did not open (outbox row given up, or lost in a restart)
  const h3 = setTimeout(() => job(() => openMissingPhase2({ why: 'boot' })).catch((e) => console.error('[bridge] open missing Phase 2', e.message)), 12000); if (h3.unref) h3.unref(); timers.push(h3);
  // payout locks for open payouts made before the lock existed (deploy), or changed outside core.payRun
  const h4 = setTimeout(() => job(() => payLockSweep({ why: 'sweep' })).catch((e) => console.error('[bridge] payout lock sweep', e.message)), 6000); if (h4.unref) h4.unref(); timers.push(h4);
}
// Shutdown: no new runs; returns the drain that is running (or a resolved promise) so the caller can await it before db.end()
function stop() { stopped = true; for (const h of timers) { clearInterval(h); clearTimeout(h); } timers.length = 0; try { require('../pte/provision').stop(); } catch (e) { /* not loaded */ } try { require('../pte/control').stop(); } catch (e) { /* not loaded */ } return (current || Promise.resolve(0)).catch(() => 0); }
// quoteFor is set when this file loads too, so a caller that preloads works before start() (tests, scripts)
PQ.quoteFor = quoteFor;

module.exports = { PLATFORM, TRADE_CTA, tradeUrl, isPerps, use, attach, openFor, tradeOf, withFs, mirror, holdIn, releaseIn, payLockSync, payLockSweep, events, withPte, LOCK_CANCEL, preload, heldOf, inputsFor, quoteFor, drain, kick, deliverOne, handle, reconcile, nightly, openMissing, openMissingPhase2, changesText, fixComp, start, stop, _cache: CACHE, MAX_TRIES };

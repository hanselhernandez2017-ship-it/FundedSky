// Builds the trader app's data (same shapes the front end was designed around) from the database.
const db = require('./db');
const core = require('./core');
const R = require('./rules');
// Certificates (IDs, on/off switches, who holds which) live in server/certs.js; the names below are kept here for older callers
const { certId, certIdOld, certOff, LIFE, lifeCerts } = require('./certs');
const content = require('./content');
const I = require('./integrations');
const flows = require('./flows');
const { shortDate, longDate, ago, tradeDate, bizDate, round2, sessId } = require('./util');

const K = (s) => s / 1000 + 'K';
const uaLabel = require('./util').uaLabel;
const tLabel = (ts) => new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

// A trader's reward and card codes. co: works at checkout, rs: works on a reset. plan: a free evaluation for that plan only (giveaway
// codes; core.priceCart). Expired and withdrawn codes are left out.
async function myCodes(uid, rewardsOn = true) {
  const rows = await db.all("SELECT * FROM coupons WHERE user_id=$1 AND COALESCE(expires_at, created_at + interval '90 days') > now() AND NOT (meta ? 'revoked') ORDER BY created_at DESC", [uid]);
  return rows.filter((c) => rewardsOn || c.source === 'card').map((c) => ({ code: c.code, label: c.label, used: c.used, kind: c.kind, pct: Number(c.pct), exp: longDate(c.expires_at || new Date(new Date(c.created_at).getTime() + 90 * 86400000)), co: ['discount', 'free_eval', 'free_addon', 'comeback'].includes(c.kind), rs: c.kind === 'free_reset' || c.kind === 'reset_discount' || (c.kind === 'discount' && (c.source === 'card' || !!(c.meta || {}).resets)), size: Number(c.size || (c.meta || {}).size) || 0, plan: (c.kind === 'free_eval' && (c.meta || {}).plan) || undefined, cplan: (c.meta || {}).plan || undefined,
    // csize: the size a Comeback code is for; cadd: the add-ons a card code comes off (free add-on cards, add-on % cards), for Use Now
    csize: c.kind === 'comeback' ? Number((c.meta || {}).size) || undefined : undefined, cadd: c.kind === 'free_addon' ? ({ split90: 'split90', feeBack: 'feeBack', both: 'split90,feeBack' })[(c.meta || {}).addon] : c.kind === 'discount' && (c.meta || {}).lines === 'addon' ? 'split90,feeBack' : undefined, ev: (c.kind === 'discount' && c.source !== 'staff') || c.kind === 'free_addon' }));
}
// Credits History: 25 lines a page, newest first, with the number of lines in all
const PTS_PAGE = 25;
const ptsRow = (p) => [p.label, (p.delta > 0 ? '+' : '−') + Math.abs(p.delta).toLocaleString('en-US'), shortDate(p.created_at), p.kind || ''];
async function pointsPage(uid, page) {
  const pg = Math.max(0, parseInt(page, 10) || 0); const n = (await db.one('SELECT count(*)::int n FROM points_log WHERE user_id=$1 AND delta<>0', [uid])).n;
  const rows = await db.all('SELECT * FROM points_log WHERE user_id=$1 AND delta<>0 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3', [uid, PTS_PAGE, pg * PTS_PAGE]);
  return { rows: rows.map(ptsRow), page: pg, total: n, per: PTS_PAGE };
}
// All-time totals from the whole ledger. They always add up: Earned − Spent − Taken Back ± Adjusted = Balance.
async function pointsTotals(uid, balance) {
  const t = await db.one(`SELECT COALESCE(sum(delta) FILTER (WHERE delta>0 AND kind NOT IN ('staff','grant')),0)::int earned,
    COALESCE(-sum(delta) FILTER (WHERE delta<0 AND kind NOT IN ('staff','grant','refund','chargeback')),0)::int spent,
    COALESCE(-sum(delta) FILTER (WHERE delta<0 AND kind IN ('refund','chargeback')),0)::int taken,
    COALESCE(sum(delta) FILTER (WHERE kind IN ('staff','grant')),0)::int adjusted, count(*) FILTER (WHERE delta<>0)::int n FROM points_log WHERE user_id=$1`, [uid]);
  t.adjusted += Number(balance) - (t.earned - t.spent - t.taken + t.adjusted); // a balance set outside the ledger shows as an adjustment
  return t;
}

// One trading account as its trader sees it: rules, status, progress, payout checks and the balance curve. boot() builds the
// dashboard with it, and the back office account view (server/admin.js, GET /accounts/:id/full) uses the same function, so staff see
// exactly the numbers the trader sees. C: { pays: the trader's payouts, ordById: their orders by id, cbOrders: orders with a chargeback,
// accts: all their accounts, compsAll: competitions, today: tradeDate(), dd: this account's days, trs: this account's trades }
// SkyX (perps) overlay on a trader's account view: the trade account (T<id>), its status and reason, the live rule lines from the
// account's own rule snapshot (rules.perpsCheck), the payout quote's reasons and what the trader receives. Nothing is hardcoded here: every number
// comes from the snapshot (trade_accounts.rules, else rules.snapshotForTrade) and the bridge's payout quote.
const bestPctOf = (v) => { const n = Number(v); return n > 0 && n <= 1 ? Math.round(n * 1000) / 10 : n; };
// L: server/pte/live.js many() for the trader's engine (PTE) accounts. Their positions are on the engine only (never in trade_positions),
// so equity comes from the engine; one that may hold positions but could not be read is unknown (shown as not live, never as room).
function liveEquity(ta, P, L) {
  const bal = Number(ta.balance);
  if (ta.engine === 'pte') return require('./pte/live').view(ta, L) || { eq: bal, live: false, open: false, unknown: false };
  try { const F = require('./trade/feed').get(); if (!F || !P.length) return { eq: bal, live: false }; const sm = require('./trade/engine').summary(ta, P, [], (id) => F.quote(id), (id) => F.instrument(id)); return Number.isFinite(sm.equity) ? { eq: sm.equity, live: true } : { eq: bal, live: false }; } catch (e) { return { eq: bal, live: false }; }
}
// The price-dependent part of the overlay: equity, the day's base, the rule lines and room, today's loss and whether the room is
// tight (Careful). Shared by perpsOverlay (the page) and live() (its refresh), so both show the same numbers. null without a snapshot.
// Engine (PTE) accounts, so the dashboard shows what the engine holds:
//   state     'opening' / 'setup' while the engine account is not open yet (live.openingOf): no equity read, no room, no target progress
//   eff       the status to show (live.effective: the engine's read wins over a mirror that still says active, as in SkyX)
//   dayStale  the day's base is not today's: the engine's DAY_ROLLED for this UTC day has not reached us (ingest sets day_start_at),
//             so Daily Loss Left and loss used today are not shown rather than worked out from yesterday's base. The engine's own
//             day base on the account read (v1 risk.dailyLossBase) is used instead and is never stale.
//   floorSrc  'engine' when the max loss line is the engine's (v1 risk.maxLossLevel, on the read or the snapshot ingest kept), else
//             'calculated' (our line from its config, ingest.engineLine). Shown to staff only.
function perpsLive(cat, a, ta, P, L) {
  const S0 = ta.rules && typeof ta.rules === 'object' && ta.rules.mode === 'perps' ? ta.rules : R.snapshotForTrade(cat, a); if (!S0) return null;
  const LV = require('./pte/live'); const pte = ta.engine === 'pte';
  const state = pte && ta.status === 'provisioning' ? (((L || {})[ta.id] || {}).opening || 'opening') : null;
  const { eq, live, open, unknown } = liveEquity(ta, P, L);
  const rd = pte && L && L[ta.id] && 'equity' in L[ta.id] ? L[ta.id] : null; const eff = LV.effective(ta, rd);
  let S = S0; let floorSrc = null;
  if (pte) { const em = LV.withEngineMax(S0, rd); S = em.S; floorSrc = em.src; }
  // the day's base: one rule with SkyX and the Back Office (live.dayBase)
  const db0 = pte ? LV.dayBase(ta, rd, eq) : { dse: ta.day_start_equity != null ? Number(ta.day_start_equity) : R.dayStartEquity(ta.balance, eq), stale: false };
  const dse = db0.dse; const dayStale = db0.stale;
  const ck = R.perpsCheck(S, { equity: eq, dayStartEquity: dse, open: open != null ? open : P.length > 0, status: eff.status });
  if (unknown || state) ck.left = Object.assign({}, ck.left, { daily: null, max: null });
  if (state) ck.left.target = null;
  if (dayStale) ck.left = Object.assign({}, ck.left, { daily: null });
  const used = dayStale || state ? 0 : Math.max(0, round2(dse - eq)); const dll = S.dll > 0 ? Number(S.dll) : 0; const ml = Number(S.maxLoss) || 0;
  const tight = (ck.left.max != null && ml > 0 && ck.left.max < ml * 0.3) || (ck.left.daily != null && dll > 0 && ck.left.daily < dll * 0.3);
  // dayAt: when the day base was set; the engine's base (live.dayBase src 'engine') is this UTC day's, never our mirror's older time
  const dayAt = db0.src === 'engine' ? R.utcMidnight(new Date()).toISOString() : ta.day_start_at || null;
  return { S, eq, live, open, unknown, dse, ck, used, dll, ml, tight, state, eff, dayStale, floorSrc, dayAt };
}
function perpsOverlay(cat, a, x, r, q, ta, C) {
  const P = (C.tpos || {})[ta.id] || [];
  const v = perpsLive(cat, a, ta, P, C.plive); if (!v) return;
  const { S, eq, live, unknown, dse, ck, used, dll, ml, state, eff, dayStale, floorSrc, dayAt } = v; const tst = state ? 'provisioning' : eff.status;
  let reason = ''; try { reason = require('./trade/api').reasonOf(Object.assign({}, ta, { status: eff.status, closed_reason: eff.closed_reason })) || ''; } catch (e) { reason = ''; }
  // the engine takes no orders but cancels (a halt or a full pause): its own sentence, as SkyX says it, never "you can close positions"
  if (eff.halt) reason = require('./pte/live').STOP_TEXT[eff.pause ? 'pause' : 'halt'];
  if (x.breach && tst === 'breached' && ta.status === 'breached') reason = x.breach;
  // an engine account being opened: 'Opening', or 'Setup Problem' when opening it failed or is stuck (live.openingOf)
  if (state) reason = require('./pte/live').OPENING_TEXT[state === 'setup' ? 'setup' : 'opening'].reason;
  const nm = state ? require('./pte/live').OPENING_TEXT[state === 'setup' ? 'setup' : 'opening'].name : (tst === 'paused' && eff.halt && !eff.pause ? 'Halted' : { active: 'Active', paused: 'Paused', breached: 'Breached', passed: 'Passed', closed: 'Closed' }[tst] || 'Active');
  const pay = S.payout || null; const tq = q && q.quote ? q.quote : null;
  const fee = q && q.feeRefund ? Number(q.feeRefund) || 0 : 0; const trader = tq ? Number(tq.traderUsdc) || 0 : 0;
  x.perps = { tid: 'T' + ta.id, tstatus: tst, tname: nm, state: state || null, reason: tst === 'active' && !ta.pay_lock ? '' : reason, payLock: ta.pay_lock || null, eq: round2(eq), live, unknown: !!unknown, dayStart: round2(dse), dayStartAt: dayAt, dayStale, floorSrc, lines: ck.lines, left: ck.left,
    dll, maxLoss: ml, target: S.target > 0 ? Number(S.target) : 0, lev: S.lev || {}, top10: S.top10 || [], oiPct: S.oiPct, kind: S.kind,
    payout: pay ? { split: pay.split, capFirstPct: pay.capFirstPct, capLaterPct: pay.capLaterPct, capFirstN: pay.capFirstN, firstDays: pay.firstDays, profDayPct: pay.profDayPct, winDayMin: pay.winDayMin, bestDayPct: bestPctOf(pay.bestDayPct), newDay: pay.newDay !== false, payoutMin: pay.payoutMin, feeBack: !!pay.feeBack } : null,
    quote: tq ? { requestable: Number(tq.requestable) || 0, trader, feeRefund: fee, total: round2(trader + fee), cap: Number(tq.cap) || 0, seq: tq.seq, profit: Number(tq.profit) || 0, profitableDays: tq.profitableDays, requiredDays: tq.requiredDays, bestShare: tq.bestDayShare, bestLimit: tq.bestDayLimit, windowStart: tq.windowStart, newDayRequired: !!tq.newDayRequired, newDays: tq.daysSinceLastPayout, gapNext: (tq.reasonsBlocked || []).some((y) => y.code === 'payout_gap') ? tq.nextPayoutDay : null, monthPaid: tq.monthPaid != null ? Number(tq.monthPaid) : null, monthLeft: tq.monthLeft != null ? Number(tq.monthLeft) : null, maxLine: tq.maxLine != null ? Number(tq.maxLine) : null, limitBy: tq.limitBy || null, blocked: (tq.reasonsBlocked || []).map((y) => ({ code: y.code, msg: y.message })) } : null };
  // trailing max loss (funded): the highest closed balance, the level the line stops at, and when it locked (null: still trailing)
  if (R.isTrail(S)) { const T = S.trail || {}; x.perps.trail = { high: round2(Number(T.high) || Number(S.start)), lock: round2(Number(T.lock) || Number(S.start)), locked: T.locked || null }; }
  x.platform = 'SkyX'; x.tid = x.perps.tid; x.tstatus = tst;
  // an evaluation's profit target: the line in the account's own rule snapshot (what was sold and sent to the engine), never the
  // catalog's value today. Progress is on the closed balance, the basis the engine passes on (target reached and no open position).
  if (a.kind === 'evaluation' && ck.lines.target != null) {
    x.target = ck.lines.target; x.goal = round2(ck.lines.target - x.start); x.perps.targetBasis = 'closed';
    if (x.checks && x.checks.target) x.checks.target = { ok: Number(a.balance) >= ck.lines.target, have: round2(Number(a.balance) - x.start), need: x.goal };
  }
  x.floor = ck.lines.max != null ? ck.lines.max : x.floor; x.ddAmt = ml || x.ddAmt; x.ddLabel = R.mlLabel(S); x.ddType = R.isTrail(S) ? R.TRAIL : 'static'; x.dll = dll; x.dllOff = !(dll > 0); x.dllUsed = used; x.dllMode = 'breach';
  x.ct = 0; x.ctMax = 0; x.scaling = false; x.minDays = 0; x.activation = 0; x.freeResets = 0; x.resetAddon = false; x.resetPrice = 0; x.idleDays = 0;
  x.cons = pay && pay.bestDayPct ? bestPctOf(pay.bestDayPct) : 0; x.consOff = !x.cons; x.consNow = 0;
  if (a.kind === 'funded') {
    x.winDayMin = pay ? pay.winDayMin : x.winDayMin; x.winDays = tq ? tq.profitableDays : 0; x.needWin = tq ? tq.requiredDays : 0;
    const cp = q ? Number(q.cycleProfit) || 0 : 0; x.consNow = tq && tq.bestDayShare != null ? Math.round(tq.bestDayShare * 100) : cp > 0 ? Math.round(((Number(q.best) || 0) / cp) * 100) : 0;
    x.lifetime = null; x.target = x.start; x.goal = 0;
  }
  if (tst !== 'active') { x.status = nm; x.st = tst === 'passed' ? 'ok' : tst === 'paused' ? 'wa' : tst === 'breached' || state === 'setup' ? 'no' : 'sk'; }
  else if (x.status === 'Careful' || x.status === 'On Track') { x.status = v.tight ? 'Careful' : 'Active'; x.st = v.tight ? 'no' : 'ok'; }
  // the trader's own lock (Risk Settings, trade/personal.js): the account stays Active, new trades are locked until a UTC time
  const prow = tst === 'active' && (C.plocks || {})[ta.id];
  if (prow) {
    const PS = require('./trade/personal'); const now = new Date(); const L = PS.lockOf(PS.effective(prow, now), now);
    if (L) x.perps.lock = { title: L.why === 'out' ? 'Lock Me Out Is On' : 'Locked By ' + (PS.TITLE[L.why] || 'Your Risk Settings'), until: PS.whenText(L.until, now) };
  }
  const url = (() => { try { return require('./trade/bridge').tradeUrl(); } catch (e) { return 'https://trade.fundedsky.com'; } })();
  x.perps.url = tst === 'active' || tst === 'paused' ? url + (url.endsWith('/') ? '' : '/') + '?acct=' + x.perps.tid : url;
}
// Rule and close dates on a perps account are UTC days, as the rules are (the futures catalog keeps New York, util.shortDate)
const utcShort = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
// An account closed by staff shows this instead of the staff reason, which can hold internal notes or Risk alert ids (the reason stays for staff and in the audit log)
const STAFF_CLOSED = 'Closed after a review by our risk team';
// Two-step accounts only (one-step output has no "two" key): the plan's name with its route, the phase this account is, the
// two phases' targets, the date Phase 1 passed (steps.passed on Phase 1, steps.phase1.passed_at on Phase 2; passed_at stays empty
// on Phase 1) and the ids of the neighbouring phases. stage: 1 = Phase 1, 2 = Phase 2, 3 = funded.
function twoView(cat, a, r, C) {
  const dayOf = R.isPerps(cat, a) ? utcShort : shortDate;
  const st = a.steps || {}; const funded = a.kind === 'funded'; const stage = funded ? 3 : R.stageOf(a) === 2 ? 2 : 1;
  const root = st.root || (stage === 1 ? a.id : ''); const ph1 = stage === 2 && st.phase1 ? st.phase1 : null;
  const p1id = stage === 1 ? a.id : root; const p1 = (C.accts || []).find((y) => y.id === p1id);
  const p1pass = stage === 1 ? st.passed : ph1 ? ph1.passed_at : p1 && p1.steps ? p1.steps.passed : '';
  const p2id = stage === 1 ? st.phase2 || '' : stage === 2 ? a.id : a.parent_id || '';
  return { name: require('./catalog').displayName(a.plan, { cat }), stage, p1: p1id && p1id !== a.id ? p1id : '', p2: p2id && p2id !== a.id ? p2id : '', p1passed: p1pass ? dayOf(p1pass) : '', targets: Array.isArray(r.targets) ? r.targets : [], passedP1: stage === 1 && !!st.passed };
}
function acctView(cat, a, C) {
  const { pays, ordById, cbOrders, accts, compsAll, today } = C; const OPEN = core.OPEN_PAY;
  const r = R.rulesFor(cat, a); const p0 = cat.plans.find((x) => x.id === a.plan) || { name: a.plan, short: a.plan }; const cmp = a.comp ? (compsAll.find((x) => x.id === a.comp) || { n: 'Competition' }) : null; const p = cmp ? { name: cmp.n, short: 'Competition' } : p0;
  const o = ordById[a.order_id]; const s = core.feesOf(cat, a, o); // the fees this account was sold with
  const bal = Number(a.balance), start = Number(a.start_bal);
  const breached = a.phase === 'breached';
  const kind = breached ? 'breached' : a.kind;
  const opn = pays.filter((x) => x.account_id === a.id && OPEN.includes(x.status)); const stop = a.kind === 'funded' ? R.payoutStop(a, R.cbFor(a, cbOrders)) : '';
  const pendGross = opn.reduce((s2, x) => s2 + Number(x.gross), 0);
  // heldBal: the part of it that is off the balance but still the trader's. Our engine takes the gross off at request (all of it); the
  // engine 'pte' only once it approves, and its approval stays off until the payout is sent or the credit back lands (bridge.heldOf)
  const hb = require('./trade/bridge').heldOf(a); const heldBal = hb != null ? hb : a.engine === 'pte' ? 0 : pendGross;
  const q = a.kind === 'funded' ? R.payoutQuote(cat, a, { pending: opn.some((x) => x.status !== 'failed'), failed: opn.some((x) => x.status === 'failed'), held: pendGross, stop }) : null;
  const pend = opn[0];
  const today_pnl = a.today_date === today ? Number(a.today_pnl) : 0;
  const floorGap = bal + heldBal - Number(a.floor); // money held for an unpaid payout still counts as in the account
  let status = 'On Track', st = 'ok';
  if (breached) { status = 'Breached'; st = 'no'; }
  else if (a.phase === 'passed' || (a.phase === 'closed' && a.steps && a.steps.passed && a.steps.phase2)) { status = 'Passed'; st = 'ok'; }
  else if (a.phase === 'review') { status = 'In Review'; st = 'sk'; }
  else if (a.phase === 'active' && a.sim && a.sim.paused) { status = 'Paused'; st = 'wa'; }
  else if (a.halted_today) { status = 'Paused Today'; st = 'no'; }
  else if (a.kind === 'funded' && q && q.ok) status = 'Payout Ready';
  else if (a.kind === 'funded' && pend && pend.status === 'failed') { status = 'Payout Not Sent'; st = 'no'; }
  else if (a.kind === 'funded' && pend) status = 'Payout in Review';
  else if (a.kind === 'funded') status = 'Funded';
  if (!breached && a.phase === 'active' && !a.halted_today && !(a.sim && a.sim.paused) && (floorGap < r.maxLoss * 0.3 || (!r.dllOff && r.dll > 0 && today_pnl < -r.dll * 0.5))) { status = 'Careful'; st = 'no'; } // a pause is the stronger state: Paused Today wins
  const dd = C.dd || [];
  const curve = [start].concat(dd.map((d) => Number(d.eod_balance)));
  if (a.today_date === today && today_pnl) curve.push(bal);
  const steps = [];
  const sp = a.steps || {};
  const perps = R.isPerps(cat, a); const dayOf = perps ? utcShort : shortDate; const closedAt = a.breached_at || a.closed_at;
  if (sp.passed) steps.push(['Passed', dayOf(sp.passed)]);
  if (sp.agreement) steps.push(['Agreement Signed', dayOf(sp.agreement)]);
  if (sp.activation) steps.push(['Activation Fee Paid', dayOf(sp.activation)]);
  if (sp.funded) steps.push(['Funded Account Created', dayOf(sp.funded)]);
  const x = {
    id: a.id, kind, base: a.kind, phase: a.phase, pid: a.plan, instant: a.plan === 'instant', size: K(a.size), sz: a.size, platform: require('./util').platformName(a.platform),
    bal: round2(bal), held: round2(heldBal), onHold: round2(pendGross), start, today: round2(today_pnl), dllUsed: Math.max(0, -today_pnl), days: a.days_traded, best: Number(a.best_day),
    status, st, bought: shortDate(a.created_at), order: o ? o.code : '', peak: Number(a.peak_eod), addons: a.addons || [],
    cycle: (a.payout_count || 0) + 1, paid: Number(a.paid_total), payouts: a.payout_count || 0, funded: a.funded_at ? dayOf(a.funded_at) : '', steps,
    closed: closedAt ? dayOf(closedAt) + (perps ? ' UTC' : '') : '', breach: a.sim && a.sim.staffClosed ? STAFF_CLOSED : a.breach_reason || '',
    plan: p.name, planShort: p.short, rv: 1, dll: r.dllOff ? 0 : r.dll, dllOff: !!r.dllOff || !r.dll, dllMode: r.dllMode, ddAmt: r.maxLoss, ddLabel: { eod: 'Max Loss (Trailing, End of Day)', intraday: 'Max Loss (Trailing, Intraday)', static: 'Max Loss (Static)', [R.TRAIL]: R.ML_LABEL[R.TRAIL] }[r.ddType] || 'Max Loss (Trailing, End of Day)', ct: R.allowedContracts(r, a), ctMax: r.fullContracts || r.contracts, scaling: !!r.scaling, minDays: r.minDays || 0, consOff: !!r.consOff, newsTxt: r.news ? `No new orders ${r.news.win} min before and after` : 'Allowed', holdTxt: r.overnight === false ? `Flat by ${require('./ruletable').t12(r.closeAt)} ET each day` : r.weekend === false ? `Flat by ${require('./ruletable').t12(r.closeAt)} ET Friday` : 'Allowed', scalpTxt: r.scalp ? `Trades under ${r.scalp.hold}s: max ${r.scalp.pct}% of profit` : 'Allowed', idleDays: r.inactivity || 0,
    cons: r.consistency, split: r.split || cat.fundedCommon.split, buffer: r.kind === 'funded' ? (r.buffer != null ? r.buffer : r.cushion) || 0 : 0,
    floor: Number(a.floor), price: s.price, activation: s.activation || 0, payoutMin: r.payoutMin, winDayMin: r.winDayMin, freeResets: a.free_resets, resetAddon: (a.addons || []).includes('reset'), resets: a.reset_count,
    halted: a.halted_today, comp: a.comp || null, curve, created: a.created_at, parent: a.parent_id,
    // since: the day the current attempt began (bought, or the last reset); resets from before reset_at was saved start at the first day left
    since: String(new Date(a.reset_at || (a.reset_count > 0 && dd.length ? dd[0].day + 'T12:00:00Z' : a.created_at)).toLocaleDateString('en-CA', { timeZone: 'UTC' })), attempt: (a.reset_count || 0) + 1,
    // a funded account from an evaluation: the evaluation's own purchase (its order is the activation fee, or none)
    ...(() => { const pa = a.parent_id && accts.find((y) => y.id === a.parent_id); const po = pa && ordById[pa.order_id]; return pa ? { pBought: shortDate(pa.created_at), pOrder: po ? po.code : '' } : {}; })(),
    dl: dd.map((d) => ({ iso: d.day, pnl: Number(d.pnl) })).concat(a.today_date === today && today_pnl ? [{ iso: today, pnl: round2(today_pnl) }] : []),
    maxQty: (C.trs || []).reduce((m, t) => Math.max(m, t.qty), 0), posViol: (C.trs || []).filter((t) => t.over_limit != null).length
  };
  if (a.kind === 'evaluation') {
    x.target = start + r.target; x.goal = r.target;
    const profit = bal - start; x.consNow = profit > 0 ? Math.round((x.best / profit) * 100) : 0;
    x.checks = R.evalChecks(cat, a);
    x.resetPrice = s.reset;
    // Keep 100% bought with the evaluation: it starts on the funded account (the evaluation's snapshot carries it, rules.fundedOf)
    if ((a.addons || []).includes(R.KEEP100.id)) { const fr0 = R.fundedOf(cat, a); x.keepEval = { of: fr0.splitFirstCount || R.KEEP100.splitFirstCount, then: fr0.splitLater != null ? fr0.splitLater : fr0.split, txt: `Keep 100%: your first ${fr0.splitFirstCount || R.KEEP100.splitFirstCount} payouts once funded` }; }
    // the funded account's payout limits this evaluation leads to (its own snapshot): caps and the share of profit per payout
    { const fr1 = R.fundedOf(cat, a); x.fCaps = { first: fr1.capFirst || null, later: fr1.capLater || null, lifetime: fr1.lifetime && isFinite(fr1.lifetime) ? fr1.lifetime : null, profitPct: fr1.profitPct || null }; }
    // the funded rules the agreement quotes: this account's own funded account, from its purchase snapshot (rules.fundedOf)
    if (a.phase === 'passed') { const fr = R.fundedOf(cat, a); x.fLock = fr.lockAt; x.fReview = fr.reviewAfter || null;
      x.fPay = { winDays: fr.daily ? 1 : fr.winDays, winDayMin: fr.winDayMin, cons: fr.consOff || fr.daily ? 0 : fr.consistency, split: R.splitText(fr), payoutMin: fr.payoutMin, dd: fr.ddType }; }
  } else {
    x.target = start + (r.instant && !(a.payout_count > 0) ? r.goal : Math.ceil(r.payoutMin / (r.split / 100)) + r.cushion);
    // Keep 100% (Instant add-on): { of, used, left, then } and its line ("Keep 100%: 2 of 3 payouts left"); paid payouts only
    { const k = R.keep100Of(a, r); if (k) x.keep = Object.assign(k, { txt: R.keep100Text(k) }); }
    x.goal = r.goal || 0;
    // priHours: a Priority Payout card waiting on this account for its next payout request (packs_launch.usePriority)
    x.priHours = a.perks && a.perks.priority ? Number(a.perks.priority.hours) || 24 : 0;
    x.avail = q && q.ok ? q.max : 0; x.maxAvail = q ? q.max : 0; x.quote = q; x.cap = r.cap; x.lifetime = r.lifetime; x.profitPct = r.profitPct || null; x.capFirst = r.capFirst || null; x.capLater = r.capLater || null; x.winDays = a.cycle_win_days; x.needWin = (a.addons || []).includes('daily') ? 1 : r.winDays;
    // the best day counts today's P&L while the day is open (rules.cycleBest), as the payout quote does
    if ((a.addons || []).includes('daily')) x.consOff = true; // Daily Payouts: one winning day per cycle, so the best-day rule does not apply (rules.payoutQuote)
    const cp = q ? q.cycleProfit : 0; x.consNow = cp > 0 ? Math.round((R.cycleBest(a) / cp) * 100) : 0;
    x.pending = pend ? { code: pend.code, amt: Number(pend.amount), st: pend.status } : null; x.pendAll = opn.map((y) => ({ code: y.code, amt: Number(y.amount), gross: Number(y.gross), st: y.status })); x.stop = stop;
  }
  // every two-step account, breached ones too (their plan name and phase still show; the dashboard hides the phase path itself)
  if (R.isTwoStep(cat, a)) x.two = twoView(cat, a, r, C);
  // Funded on the engine (owner Dec 31 2026): the funded account is a new engine account, shown as the evaluation promoted.
  // promo on the funded account: the evaluation it came from; promoTo on that evaluation (closed, frozen): its funded account.
  // Only when both ran on the engine (kv pte.funded on), so accounts funded on our engine look as they always have.
  if (a.kind === 'funded' && a.engine === 'pte' && a.parent_id) { const pa = (accts || []).find((y) => y.id === a.parent_id); if (pa && pa.engine === 'pte') { const ps = pa.passed_at || (pa.steps || {}).passed; x.promo = { from: pa.id, passed: ps ? dayOf(ps) : '' }; } }
  if (a.kind === 'evaluation' && a.phase === 'closed' && a.engine === 'pte') { const ch = (accts || []).find((y) => y.parent_id === a.id && y.kind === 'funded' && y.engine === 'pte'); if (ch) x.promoTo = ch.id; }
  if (C.tas && C.tas[a.id] && R.isPerps(cat, a)) perpsOverlay(cat, a, x, r, q, C.tas[a.id], C);
  return x;
}

async function boot(user, sessToken, host) {
  await require('./comps').syncSoon().catch((e) => console.error('comps sync', e.message));
  const cat = await core.catalog();
  const uid = user.id;
  await require('./announce').deliver(user).catch((e) => console.error('announce', e.message));
  const [accts, days, trades, pays, orders, notes, tickets, msgs, sess, plog, coupons, methods, refs] = await Promise.all([
    db.all("SELECT * FROM accounts WHERE user_id=$1 ORDER BY (phase='breached'), (phase='closed'), created_at DESC", [uid]),
    db.all('SELECT d.* FROM days d JOIN accounts a ON a.id=d.account_id WHERE a.user_id=$1 ORDER BY day', [uid]),
    // futures trades rows only: a SkyX account's trades are its fills (round trips below), never these rows as well
    db.all("SELECT t.* FROM trades t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=$1 AND t.day > (now() - interval '730 days')::date AND NOT EXISTS (SELECT 1 FROM trade_accounts ta WHERE ta.fs_account=t.account_id) ORDER BY ts", [uid]),
    db.all('SELECT * FROM payouts WHERE user_id=$1 ORDER BY requested_at DESC', [uid]),
    db.all('SELECT * FROM orders WHERE user_id=$1 AND status<>$2 ORDER BY created_at DESC', [uid, 'canceled']),
    // categories the trader switched off are filtered below, so read further back to still fill the list
    db.all('SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2', [uid, require('./notifcat').offList((user.settings || {}).bellOff).length ? 200 : 30]),
    db.all('SELECT * FROM tickets WHERE user_id=$1 ORDER BY updated_at DESC', [uid]),
    db.all('SELECT m.*, u.first AS afirst FROM ticket_msgs m JOIN tickets t ON t.id=m.ticket_id LEFT JOIN users u ON u.id=m.author_id WHERE t.user_id=$1 AND m.internal=false ORDER BY m.created_at', [uid]),
    db.all('SELECT * FROM sessions WHERE user_id=$1 AND expires_at > now() ORDER BY seen_at DESC LIMIT 30', [uid]),
    db.all('SELECT * FROM points_log WHERE user_id=$1 AND delta<>0 ORDER BY created_at DESC, id DESC LIMIT $2', [uid, PTS_PAGE]),
    myCodes(uid),
    db.all('SELECT * FROM payout_methods WHERE user_id=$1 ORDER BY is_default DESC, created_at', [uid]),
    db.all("SELECT u.first, u.last, u.created_at, (SELECT min(paid_at) FROM orders o WHERE o.user_id=u.id AND o.status='paid') bought, (SELECT o.meta FROM orders o WHERE o.user_id=u.id AND o.status IN ('paid','refunded') AND o.kind NOT IN ('reset','credits') ORDER BY (o.meta ? 'refReward') DESC, (o.meta ? 'selfRef') DESC, o.paid_at, o.id LIMIT 1) m FROM users u WHERE referred_by=$1 ORDER BY u.created_at DESC LIMIT 500", [uid])
  ]);
  // Link clicks: the personal link plus the affiliate code, whatever letter case the link was typed in
  // Journal history from attempts before a reset (core.resetAccount): shown in the Journal, never in an account's live stats
  const [oldDays, oldTrades] = await Promise.all([
    db.all('SELECT d.* FROM days_reset d JOIN accounts a ON a.id=d.account_id WHERE a.user_id=$1 ORDER BY day', [uid]),
    db.all("SELECT t.* FROM trades_reset t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=$1 AND t.day > (now() - interval '730 days')::date ORDER BY ts", [uid])
  ]);
  // Perps accounts: Journal trades are the closed round trips of their SkyX fills (UTC). Their days rows count fills, so trade counts come from the round trips instead.
  const perpsAcc = new Set(); let perpsTr = [];
  try {
    (await db.all('SELECT fs_account FROM trade_accounts WHERE user_id=$1 AND fs_account IS NOT NULL', [uid])).forEach((r) => perpsAcc.add(r.fs_account));
    if (perpsAcc.size) perpsTr = require('./journal_perps').roundTrips(await db.all("SELECT f.*, t.fs_account AS fs FROM trade_fills f JOIN trade_accounts t ON t.id=f.acct_id WHERE t.user_id=$1 AND t.fs_account IS NOT NULL AND f.created_at > now() - interval '730 days' ORDER BY f.acct_id, f.id LIMIT 100000", [uid]));
  } catch (e) { console.error('perps journal', e.message); }
  const AFFM = require('./affiliates'); const affMe = await AFFM.any(uid); const refN = await db.one("SELECT count(*)::int n, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='paid'))::int b FROM users u WHERE referred_by=$1 AND NOT ($2::boolean AND EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.meta ? 'selfRef'))", [uid, !!affMe]);
  const clicksMap = {}; (await db.all('SELECT v FROM kv WHERE upper(k) = ANY($1)', [[user.ref_code, affMe && affMe.code].filter(Boolean).map((c) => 'REFCLICKS.' + String(c).toUpperCase())])).forEach((r) => Object.entries(r.v || {}).forEach(([d, n]) => { clicksMap[d] = (clicksMap[d] || 0) + (+n || 0); }));
  const RSET = await core.referralSettings();
  // What each friend earned this trader: the reward recorded on the friend's order (orders from before it was recorded count as the usual reward)
  const refRw = (r) => { const m = r.m || {}; if (affMe) return { st: r.bought ? 'sale' : '' }; if (m.refReward) return m.refReward.back != null ? { st: 'back', pts: m.refReward.pts } : { st: 'ok', pts: m.refReward.pts }; if (m.selfRef) return { st: 'self' }; if (r.bought && !m.comm) return { st: 'ok', pts: RSET.pts }; return { st: r.bought ? 'none' : '' }; };
  const refPts = await db.one("SELECT COALESCE(sum(delta),0)::int n FROM points_log WHERE user_id=$1 AND label LIKE 'Friend%'", [uid]);
  const ordById = Object.fromEntries(orders.map((o) => [o.id, o]));
  const OPEN = core.OPEN_PAY; const cbOrders = orders.filter((o) => o.meta && o.meta.chargeback);
  const paySw = ((await db.one("SELECT v FROM kv WHERE k='store.risk.switches'")) || {}).v || {};

  const SUM = require('./ruletable').summary(cat); const PERPS_CAT = !!SUM.perps; // copy around the rule tables, from the engine's own rules
  const PLANS = cat.plans.filter((p) => p.active).map((p) => ({ id: p.id, n: p.name, short: p.short, kind: p.kind, family: require('./catalog').familyOf(p.id, cat), steps: require('./catalog').stepsOf(p.id, cat), desc: p.desc, billing: 'one-time', badge: p.badge, sizes: p.sizes.map((s) => [s.size, core.priceOf(s)]), act: Object.fromEntries(p.sizes.map((s) => [s.size, s.activation])), rst: Object.fromEntries(p.sizes.map((s) => [s.size, (core.feesNow(cat, p.id, s.size) || {}).reset || 0])), split: SUM.split[p.id] || '', plats: p.platforms, addons: (p.addons || []).filter((k) => core.addonOnSale((cat.addons || {})[k])), addonPct: Object.fromEntries((p.addons || []).filter((k) => cat.addons && cat.addons[k]).map((k) => [k, core.addonPct(cat.addons[k], p.id)])), rv: 1 }));
  const RULESET = Object.fromEntries(Object.entries(cat.evalRules).map(([z, r]) => [z, { target: r.target, dll: r.dll, dd: r.maxLoss, ct: r.contracts }]));
  // the fastest pass over every evaluation plan's own rules (Essential and Prime differ), and the credits a purchase earns per $1
  const evMin = cat.plans.filter((p) => p.active && p.kind === 'evaluation').flatMap((p) => p.sizes.map((z) => Number(((((cat.planRules || {})[p.id] || {})[z.size] || {}).eval || {}).minDays))).filter((v) => v > 0);
  const earnPer = Math.max(0, Number(((await require('./packs').config()).rules || {}).earnPerDollar) || 1);
  const RULE_ALL = { earn: earnPer, minDays: evMin.length ? Math.min(...evMin) : cat.evalCommon.minDays, evalCons: cat.evalCommon.consistency, cons: cat.fundedCommon.consistency, split: cat.fundedCommon.split, payoutMin: cat.fundedCommon.payoutMin, winDays: cat.fundedCommon.winDays, winDayMin: cat.fundedCommon.winDayMin, ddType: 'Trailing, end of day', news: SUM.news, newsWho: SUM.newsWho, newsWin: SUM.newsWin, consTxt: SUM.cons, lockTxt: SUM.lock, resetPct: cat.resetPct };
  if (PERPS_CAT) {
    // the firm-wide payout limits (trade/payquote.js: days between payouts on an account, most paid per trader per UTC month)
    { const PQ = require('./trade/payquote'); const PS = PQ.normalizeSettings(((await db.one('SELECT v FROM kv WHERE k=$1', [PQ.KV_KEY])) || {}).v); RULE_ALL.payGap = PS.daysBetween; RULE_ALL.monthCap = PS.monthCap; }
    // Perps: the figures come from the first perps plan's funded rules (planRules), never from the old futures blocks
    const pp = cat.plans.find((p) => p.active && require('./ruletable').isPerpsPlan(cat, p.id)); const z = pp && pp.sizes.find((y) => y.active !== false);
    const fr = z ? R.rulesFor(cat, { plan: pp.id, size: z.size, kind: 'funded', payout_count: 0, addons: [] }) : null;
    if (fr) Object.assign(RULE_ALL, { perps: true, minDays: 0, evalCons: null, cons: require('./ruletable').bestPct(fr.bestDayPct) || null, split: fr.split, payoutMin: fr.payoutMin, winDays: fr.firstDays, winDayMin: 0, profDayPct: fr.profDayPct, capFirstPct: round2(fr.capFirst / z.size * 100), capLaterPct: round2(fr.capLater / z.size * 100), capFirstN: fr.capFirstN, ddType: fr.ddType === R.TRAIL ? 'Trailing, locks at the starting balance' : 'Static', fundedTrail: fr.ddType === R.TRAIL, consTxt: SUM.cons, lockTxt: '', resetPct: 0, split90: R.rulesFor(cat, { plan: pp.id, size: z.size, kind: 'funded', payout_count: 0, addons: ['split90'] }).split });
  }

  const daysBy = {}; days.forEach((d) => { (daysBy[d.account_id] = daysBy[d.account_id] || []).push(d); });
  const tradesBy = {}; trades.forEach((t) => { (tradesBy[t.account_id] = tradesBy[t.account_id] || []).push(t); });
  const today = tradeDate();

  const compsAll = ((await content.all()).competitions || []);
  const ACC = []; const HIST = [];
  const tas = {}; const tpos = {}; try { (await db.all('SELECT * FROM trade_accounts WHERE user_id=$1 AND fs_account IS NOT NULL', [uid])).forEach((t) => { tas[t.fs_account] = t; }); (await db.all('SELECT p.* FROM trade_positions p JOIN trade_accounts t ON t.id=p.acct_id WHERE t.user_id=$1', [uid])).forEach((p) => { (tpos[p.acct_id] = tpos[p.acct_id] || []).push(p); }); } catch (e) { console.error('trade accounts', e.message); }
  const plocks = {}; try { const ids = Object.values(tas).filter((t) => t.engine !== 'pte').map((t) => t.id); if (ids.length) (await db.all('SELECT * FROM trade_personal WHERE acct_id = ANY($1::bigint[])', [ids])).forEach((p) => { plocks[p.acct_id] = p; }); } catch (e) { console.error('trader personal locks', e.message); } try { Object.assign(plocks, await require('./pte/personal').lockRows(Object.values(tas).filter((t) => t.engine === 'pte').map((t) => t.id))); } catch (e) { console.error('trader engine locks', e.message); }
  // engine (PTE) accounts: live equity and open positions from the engine (short cache; unreadable -> not live, see liveEquity)
  const plive = await require('./pte/live').many(Object.values(tas)).catch(() => ({}));
  await require('./trade/bridge').preload(accts); // perps payout quotes (rules.payoutQuote) read what this loads
  for (const a of accts) {
    const x = acctView(cat, a, { tas, tpos, plocks, plive, pays, ordById, cbOrders, accts, compsAll, today, dd: daysBy[a.id] || [], trs: tradesBy[a.id] || [] });
    (a.phase === 'closed' ? HIST : ACC).push(x);
  }

  // Daily P&L across the trader's accounts (weekdays only)
  // Days and trades from attempts before a reset count here too, so a reset never rewrites the Journal.
  // JD: the same per account ([iso, account, pnl, trades]) for the Journal's account filter.
  const byDay = {}; const jd = {}; const jAdd = (k, ac, pnl, n) => { byDay[k] = byDay[k] || { pnl: 0, n: 0 }; byDay[k].pnl += pnl; byDay[k].n += n; const key = k + '|' + ac; jd[key] = jd[key] || [k, ac, 0, 0]; jd[key][2] += pnl; jd[key][3] += n; };
  days.concat(oldDays).forEach((d) => jAdd(d.day, d.account_id, Number(d.pnl), perpsAcc.has(d.account_id) ? 0 : d.n_trades));
  perpsTr.forEach((t) => jAdd(t.day, t.acct, 0, 1));
  accts.forEach((a) => { if (a.today_date === today && Number(a.today_pnl)) jAdd(today, a.id, Number(a.today_pnl), 0); });
  trades.filter((t) => t.day === today).forEach((t) => jAdd(today, t.account_id, 0, 1));
  const first = accts.length ? accts.reduce((m, a) => (a.created_at < m ? a.created_at : m), accts[0].created_at) : new Date();
  const allDays = days.concat(oldDays).map((d) => d.day).sort();
  const firstDay = allDays.length ? new Date(allDays[0] + 'T12:00:00Z') : null; const startAt = firstDay && firstDay < new Date(first) ? firstDay : first;
  // Perps: every UTC day counts, weekends included. Old futures catalog: weekends and closed holidays (server/calendar.js) are left out unless trades landed on one
  const shutDays = new Set([-2, -1, 0].flatMap((k) => require('./calendar').holidays(Number(today.slice(0, 4)) + k)).filter((x) => x.t === 'closed').map((x) => x.d));
  const DAYS = []; let d0 = new Date(new Date(startAt).toISOString().slice(0, 10) + 'T12:00:00Z');
  const lim = new Date(Date.now() - 730 * 86400000); if (d0 < lim) d0 = lim; // the Journal reaches back two years
  for (let d = new Date(d0); d.toISOString().slice(0, 10) <= today; d = new Date(d.getTime() + 86400000)) {
    const k = d.toISOString().slice(0, 10);
    if (!PERPS_CAT && ([0, 6].includes(d.getUTCDay()) || (shutDays.has(k) && !(byDay[k] && byDay[k].n)))) { if (!(byDay[k] && (byDay[k].n || byDay[k].pnl))) continue; }
    DAYS.push({ iso: k, pnl: round2((byDay[k] || {}).pnl || 0), n: (byDay[k] || {}).n || 0 });
  }
  const JD = Object.values(jd).filter((r) => r[3] || r[2]).map((r) => [r[0], r[1], round2(r[2]), r[3]]);
  // old: the attempt a trade belongs to, for trades from before a reset (the account page shows the current attempt only)
  const TRADES = trades.map((t) => ({ day: t.day, t: tLabel(t.ts), ts: t.ts, ins: t.instrument, side: t.side, qty: t.qty, acct: t.account_id, pnl: Number(t.pnl), hold: t.hold_min + 'm', tag: t.tag }))
    .concat(oldTrades.map((t) => ({ day: t.day, t: tLabel(t.ts), ts: t.ts, ins: t.instrument, side: t.side, qty: t.qty, acct: t.account_id, pnl: Number(t.pnl), hold: t.hold_min + 'm', tag: t.tag, old: t.attempt })))
    .concat(perpsTr.map((t) => ({ day: t.day, t: tLabel(t.ts) + ' UTC', ts: t.ts, ins: t.ins, side: t.side, qty: t.qty, acct: t.acct, pnl: t.pnl, hold: t.hold, tag: t.tag })))
    .sort((x, y) => new Date(x.ts) - new Date(y.ts));

  // A request can be cancelled by the trader while it waits for review with no approval given yet (core.cancelPayout checks again)
  const firstOk = pays.some((p) => p.status === 'requested') ? (((await db.one("SELECT v FROM kv WHERE k='payout.firstok'")) || {}).v || {}) : {};
  const payHold = pays.some((p) => p.status === 'requested') ? (((await db.one("SELECT v FROM kv WHERE k='store.risk.payhold'")) || {}).v || {}) : {};
  // Engine (PTE) accounts: a payout staff approved is shown as still in review until the engine has approved and deducted it (owner,
  // Dec 27 2026; server/pte/payouts.js tell sends the "approved" email and bell then). Back Office shows the real status.
  const engWait = new Set(pays.some((p) => p.status === 'approved') ? (await db.all("SELECT p.code FROM payouts p JOIN accounts a ON a.id=p.account_id LEFT JOIN pte_payouts x ON x.payout_id=p.id WHERE p.user_id=$1 AND p.status='approved' AND a.engine='pte' AND x.status IS DISTINCT FROM 'approved'", [uid]).catch(() => pays.filter((p) => p.status === 'approved').map((p) => ({ code: p.code })))).map((r) => r.code) : []);
  const PAYOUTS = pays.map((p) => ({ id: p.code, acct: p.account_id, amt: Number(p.amount), gross: Number(p.gross), method: p.method, rail: p.rail, req: shortDate(p.requested_at), appr: p.approved_at && !engWait.has(p.code) ? shortDate(p.approved_at) : '', paid: p.paid_at ? shortDate(p.paid_at) : '', paidIso: p.paid_at, batch: p.batch || '', st: p.status === 'paid' ? 'paid' : p.status === 'denied' ? 'denied' : p.status === 'failed' ? 'failed' : p.status === 'cancelled' ? 'cancelled' : 'pending', stage: engWait.has(p.code) ? 'requested' : p.status, cycle: p.number, note: p.note, tx: p.tx_hash || '', cancel: p.status === 'requested' && !payHold[p.code] && !firstOk[p.code], hold: p.status === 'requested' && !!payHold[p.code], cancelled: p.cancelled_at ? shortDate(p.cancelled_at) : '',
    // Priority Payout card: the review target while the payout waits (a target, not a guarantee); what a split card added to it
    priorityDue: p.priority_due && ['requested', 'approved'].includes(p.status) ? new Date(p.priority_due).toISOString() : undefined, splitExtra: p.perks && p.perks.split ? Number(p.perks.split.extra) || undefined : undefined }));
  const kindName = { evaluation: 'Evaluation', instant: 'Instant', reset: 'Reset', activation: 'Activation', mixed: 'Evaluation and Instant', credits: 'Credits' };
  // act: an evaluation's activation fee due later (Starter), said in the order's details as at checkout (core.actNotes); not after a refund
  const ORDERS = orders.map((o) => ({ act: o.status === 'refunded' ? [] : core.actNotes(cat, o.items, o.kind).map(({ fee, txt }) => ({ fee, txt })), id: o.code, d: shortDate(o.paid_at || o.created_at), what: o.lines.filter((l) => l.kind === 'plan' || !l.kind).map((l) => l.label).join(', ') || kindName[o.kind], kind: kindName[o.kind] || o.kind, lines: o.lines.map((l) => [l.label, Number(l.amount)]), amt: Number(o.total), rf: (() => { const m = o.meta || {}; const pr = m.processorRefunded && Number(m.processorRefunded.amount) > 0 ? Number(m.processorRefunded.amount) : 0; return round2(pr + (o.status === 'refunded' ? (m.refundAmount != null ? Number(m.refundAmount) : Number(o.total) - pr) : 0)); })(), pay: o.pay_method || (o.provider === 'test' ? 'Test Card •••• 4242' : ''), st: o.status === 'paid' ? 'Paid' : o.status === 'refunded' ? 'Refunded' : o.status === 'refunding' ? 'Refunding' : o.status === 'pending' ? 'Pending' : 'Failed', note: [o.meta && o.meta.processorRefunded && Number(o.meta.processorRefunded.amount) > 0 ? require('./util').usd(o.meta.processorRefunded.amount) + ' refunded' + (o.meta.processorRefunded.at ? ' ' + shortDate(o.meta.processorRefunded.at) : '') : '', o.refunded_at ? (o.meta && o.meta.refundAmount != null && Number(o.meta.refundAmount) !== Number(o.total) ? require('./util').usd(o.meta.refundAmount) + ' refunded ' : 'Refunded ') + shortDate(o.refunded_at) + (o.meta && o.meta.refundTook ? ' · ' + o.meta.refundTook : '') : ''].filter(Boolean).join(' · '), accounts: (o.meta && o.meta.accounts) || [] }));
  const pkOn = await require('./packs').enabled(); // with Packs switched off, notices that only point at the hidden Packs page are left out
  // NUNREAD: every unread notification, not only the 30 newest the bell lists (the badge counts these)
  const NC = require('./notifcat'); const bellOff = NC.offList((user.settings || {}).bellOff); // bell categories the trader switched off (SkyX Trading Settings)
  const unreadSql = `FROM notifications WHERE user_id=$1 AND read=false${pkOn ? '' : " AND COALESCE(go,'')<>'packs'"}`;
  const NUNREAD = (user.settings || {}).nPush === false ? 0 : bellOff.length ? NC.visible(await db.all(`SELECT title, go ${unreadSql}`, [uid]), bellOff).length : (await db.one(`SELECT count(*)::int n ${unreadSql}`, [uid])).n;
  const NOTES = NC.visible((user.settings || {}).nPush === false ? [] : notes, bellOff).filter((n) => pkOn || n.go !== 'packs').slice(0, 30).map((n) => ({ id: 'n' + n.id, nid: n.id, t: n.title, s: n.body, ago: ago(n.created_at), go: n.go, read: n.read }));
  const TFILES = await require('./files').forTickets(tickets.map((t) => t.id), { trader: true }); // attachments on each message: the 4th value, [{ id, name, mime, size }]
  const TICKETS = tickets.map((t) => ({ id: t.id, s: t.subject, cat: t.category, ch: t.channel, st: t.status, rating: t.rating, upd: ago(t.updated_at), msgs: msgs.filter((m) => m.ticket_id === t.id).map((m) => [m.staff ? 'them' : 'me', m.body, new Date(m.created_at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + (m.staff ? ' · ' + (m.afirst || 'Support') : ''), TFILES[m.id] || []]) }));
  const SESS = sess.map((s) => [uaLabel(s.ua), s.ip ? 'IP ' + s.ip.replace(/^::ffff:/, '') : '', s.token === sessToken ? 'Active now' : /^just now$/i.test(ago(s.seen_at)) ? 'Active now' : 'Active ' + ago(s.seen_at).toLowerCase(), s.token === sessToken, sessId(s.token)]);
  const ag = user.agreements || {};
  const LEGAL = require('./legal'); const VERS = await LEGAL.versions(); const REACCEPT = await LEGAL.pending(user);
  const AGREE = VERS.filter((d) => ag[d.key]).map((d) => [d.name, 'v' + d.v, (REACCEPT.some((x) => x.key === d.key) ? 'New version to accept · last accepted ' : 'Accepted ') + longDate(ag[d.key]), d.url]);
  const PTS_LOG = plog.map(ptsRow); const PTS_TOT = await pointsTotals(uid, user.points);
  // Certificates, newest first. d is what the shared design (web/runtime/cert.js) draws; revoked ones are left out.
  const COFF = await certOff(); const CV = ((await db.one("SELECT v FROM kv WHERE k='certviews'")) || {}).v || {}; const REVK = await require('./certs').revoked();
  const CERTS = (await require('./certs').forUser(user, accts, pays, cat)).filter((c) => !REVK.includes(c.key)).map((c) => ({ id: c.id, k: c.k, v: c.v, n: c.n + ' ' + (c.day ? require('./util').dayLabel(c.day) + ', ' + c.day.slice(0, 4) : longDate(c.when)), views: CV[c.key] || 0, d: c.d }));

  const C = await content.all();
  const prog = (user.settings && user.settings.courses) || {};
  // Education switched off: no courses or lessons are sent at all. Otherwise only published courses that have lessons.
  const eduOn = (((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}).education !== false;
  const LIVEC = eduOn ? content.liveCourses(C) : [];
  // A course with modules counts the lessons marked done by key (dk); an older course counts lessons in order
  const COURSES = LIVEC.map(({ lessons, ...c }) => { if (c.modules && c.modules.length) { const dk = require('./edu').doneKeys(user.settings, { id: c.id, lessons }); return { ...c, done: dk.length, dk, paid: !!((user.settings || {}).coursesPaid || {})[c.id] }; } return { ...c, done: Math.max(0, Math.min(c.l, parseInt(prog[c.id], 10) || 0)) }; });
  const LESSONS = Object.fromEntries(LIVEC.map((c) => [c.id, c.lessons]));
  // Credits really paid for finished courses, from the ledger
  const eduPts = (await db.one("SELECT COALESCE(sum(delta),0)::int n FROM points_log WHERE user_id=$1 AND delta > 0 AND (ref LIKE 'course:%' OR (ref = '' AND label LIKE 'Finished %'))", [uid])).n;
  const fmt = (v) => '$' + Number(v).toLocaleString('en-US');
  const sizes = [25000, 50000, 100000, 150000];
  // Rules tables for Resources, from the same effective rules the engine uses. Plans with identical rules share one table.
  // Rules tables for Resources, from the same effective rules the engine uses (server/ruletable.js). Plans with identical rules share one table.
  // News calendar rows, with the Must Be Flat mark staff set in Risk > News Calendar as a fifth value
  const flatBy = ((await db.one("SELECT v FROM kv WHERE k='store.risk.news'")) || {}).v || {}; const NEWS = (C.news || []).map((n) => ((flatBy[n[0] + '|' + n[2]] || {}).flat ? [n[0], n[1], n[2], n[3], true] : n));
  // Holiday rows read the market hours the engine uses (server/calendar.js), so the news calendar and Trading Hours agree
  { const CALL = require('./calendar').calendar(); const yN = Number(today.slice(0, 4)); const isoN = (s) => { const m = /([A-Za-z]{3,})\s+(\d{1,2})\s*$/.exec(String(s || '')); if (!m) return ''; const c = [yN - 1, yN, yN + 1].map((yr) => new Date(`${m[1]} ${m[2]}, ${yr} 12:00:00 UTC`)).filter((d) => !isNaN(d)).sort((a, b) => Math.abs(a - Date.now()) - Math.abs(b - Date.now()))[0]; return c ? c.toISOString().slice(0, 10) : ''; };
    const t12 = (hm) => { const h = Number(hm.slice(0, 2)); return ((h + 11) % 12 + 1) + ':' + hm.slice(3) + ' ' + (h < 12 ? 'AM' : 'PM'); };
    NEWS.forEach((n, i) => { if (n[3] !== 'Holiday') return; const h = CALL.find((x) => x.d === isoN(n[0])); if (!h) return; const t = h.t === 'closed' ? 'Market Closed' : 'Early Close ' + t12(h.at); if (n[1] !== t12(h.at || '00:00')) NEWS[i] = [n[0], t].concat(n.slice(2)); }); }
  const RT = require('./ruletable'); const RULESETS = [];
  cat.plans.filter((p) => p.active && p.id !== 'instant' && p.kind !== 'funded').forEach((p) => { const t = RT.planTable(cat, p.id, { daysBetween: RULE_ALL.payGap, monthCap: RULE_ALL.monthCap }); if (!t) return; const same = RULESETS.find((x) => JSON.stringify(x.rows) === JSON.stringify(t.rows) && JSON.stringify(x.sizes) === JSON.stringify(t.sizes)); if (same) same.plans.push(p.short); else RULESETS.push({ plans: [p.short], rows: t.rows, sizes: t.sizes }); });
  RULESETS.forEach((x) => { x.names = x.plans.length > 1 ? x.plans.slice(0, -1).join(', ') + ' and ' + x.plans[x.plans.length - 1] : x.plans[0]; });
  const PLANRULES = RULESETS.length ? RULESETS[0].rows : [];
  const instP = cat.plans.find((p) => p.id === 'instant' && p.active); const instT = instP ? RT.planTable(cat, 'instant') : null;
  const INSTRULES = instT ? instT.rows : null; const INSTSIZES = instT ? instT.sizes : [];
  const nowIso = bizDate();
  // which plans each promotion covers and how they are named: the shared rule (web/runtime/plantext.js); an empty list is every plan on sale
  const PT = require('../web/runtime/plantext.js');
  const PROMOS = (cat.promos || []).filter((p) => p.active && !(Number(p.total) === 1) && (!p.ends || p.ends >= nowIso)).map((p) => ({ code: p.code, n: p.name, d: p.desc, pct: p.pct, plans: PT.ids(cat.plans, p.plans), names: PT.text(cat.plans, p.plans), noun: PT.noun(cat.plans, p.plans), when: (p.starts ? shortDate(p.starts + 'T12:00:00Z') : '') + (p.ends ? ' to ' + shortDate(p.ends + 'T12:00:00Z') : ''), ends: p.ends ? shortDate(p.ends + 'T12:00:00Z') : '', live: !p.starts || p.starts <= nowIso, note: p.once ? 'One use per trader. Not combined with bundles.' : '' }));

  return {
    payPaused: !!paySw.payouts, CAL: require('./calendar').calendar(),
    now: new Date().toISOString(), today, payMode: require('./payments').mode(), payCfg: (() => { const m = require('./payments').methods() || {}; return { card: m.card || 'test', wallets: String(m.card || '').startsWith('stripe') || m.backup === 'stripe', crypto: !!m.crypto }; })(), flags: Object.assign({ competitions: true, rewards: true, affiliates: true, education: true, cryptoPayouts: true, packs: true }, ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}), integ: { sumsub: await I.on('sumsub'), track1099: await I.on('track1099'), taxReq: await flows.taxRequired(), rise: await I.on('rise'), crisp: await I.on('crisp'), intercom: !!(await require('./intercom').messenger()) },
    // flair: equipped pack status items by slot (badge, frame, cardBack, role, foil), for the profile and the top bar
    ME: { flair: (await require('./packs_launch').flairOf([user.id]).catch(() => ({})))[user.id] || null, aff: await require('./affiliates').summary(user.id), first: user.first, last: (user.last || '').slice(0, 1) + '.', lastFull: user.last, full: `${user.first} ${user.last}`, ini: ([user.first, user.last].map((x) => (String(x || '').match(/[\p{L}\p{N}]/u) || [''])[0]).join('').toUpperCase() || '?'), email: user.email, country: user.country, phone: user.phone || '', phoneSplit: require('./phone').split(user.phone, (user.settings || {}).phoneIso, user.country), dials: require('./phone').DIAL, since: new Date(user.created_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }), tid: user.tid, ref: `${host}/?ref=${user.ref_code}`, refCode: user.ref_code, verified: user.verified, mfa: !!user.mfa_on, mfaLeft: user.mfa_on ? (user.mfa_backup || []).length : 0, bkNote: user.mfa_on && sess.some((x) => x.token === sessToken && x.bknote) ? (user.mfa_backup || []).length : null, kyc: user.kyc_status, kycReason: user.kyc_status === 'rejected' ? ((user.kyc || {}).rejectReason || '') : '', status: user.status, tax: await flows.taxSync(user), taxSelf: /^self:/.test(user.tax_ref || '') ? String(user.tax_ref).slice(5) : '', rise: user.rise_status, role: user.role, pts: user.points, settings: user.settings || {}, affAgain: (user.settings || {}).affDeclined ? new Date(new Date(user.settings.affDeclined).getTime() + AFFM.REAPPLY_DAYS * 86400000).toISOString() : null, refs: { n: refN.n, bought: refN.b, clicksAll: Object.values(clicksMap).reduce((a, v) => a + v, 0), list: refs.filter((r) => !(affMe && r.m && r.m.selfRef)).map((r) => ({ n: (r.first || '?')[0] + '•••• ' + (r.last || '?')[0] + '.', joined: shortDate(r.created_at), bought: r.bought ? shortDate(r.bought) : '', rw: refRw(r) })), clicks: Array.from({ length: 30 }, (_, i) => { const d = new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10); return clicksMap[d] || 0; }), pts: refPts.n } },
    PLANS, RULESET, RULE_ALL, INSTSIZES, ADDONS: Object.fromEntries(Object.entries(cat.addons).map(([k, a]) => [k, [a.name, a.flat != null && Number(a.flat) > 0 ? '+$' + Number(a.flat) : '+' + a.pct + '%', a.desc, core.addonOnSale(a)]])), PROMOS, BUNDLES: (cat.bundleMode || 'ladder') === 'ladder' ? (() => { const L = (Array.isArray(cat.bundleLadder) && cat.bundleLadder.length ? cat.bundleLadder : [0, 10, 15, 20, 100]).map((x) => Math.max(0, Math.min(100, Number(x) || 0))); const nth = (i) => ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'][i] || (i + 1) + 'th';
      return L.map((v, i) => [`${nth(i)} Account of a Plan`, v >= 100 ? 'Free' : v > 0 ? `${v}% off` : 'Full price']).slice(1).concat([['Most Off in Total', `${cat.maxDiscountPct == null ? 50 : Number(cat.maxDiscountPct)}% of the list price, codes and sales included`]]); })() : (cat.bundles || []).map((b) => [b.buy, b.get]),
    ACC, HIST, DAYS, JD, TRADES, PAYOUTS, ORDERS, NOTES, NUNREAD, COURSES, RELNOTES: (C.notes || []).filter((n) => n && n.st === 'published' && n.t).sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 5).map((n) => ({ t: String(n.t), items: [].concat(n.items || []).map(String).slice(0, 8), d: n.at ? shortDate(n.at) : '' })), LESSONS, EDUPTS: eduPts, REWARDS: await content.rewards(), EARN: C.earn, EARN_PER: Math.max(0, Number(((await require('./packs').config()).rules || {}).earnPerDollar) || 1), PTS_LOG, PTS_TOT, PTS_PER: PTS_PAGE, CERTS, CERT_LIFE: !COFF['Lifetime Payouts'], CERT_COMP: !COFF.Competition, CERT_FULL: (user.settings || {}).certFull === true,
    LB: C.leaderboard, COMPS: await require('./comps').forTrader(uid), CPRIZES: C.cprizes, HELP: await require('./helpcenter').light(), HELPVOTED: (await db.all("SELECT substr(title, 4) id FROM article_votes WHERE user_id=$1 AND title LIKE 'ic:%'", [uid])).map((r) => r.id), REACCEPT, SUPPORT: await require('./support').publicInfo(), PAYRAILS: await (async () => { const off = ((await db.one("SELECT v FROM kv WHERE k='store.finance.rails'")) || {}).v || {}; const fl = ((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}; return { Rise: off.rise !== false, USDC: off.usdc !== false && fl.cryptoPayouts !== false }; })(), TOPICS: C.topics, TICKETS, SESS, AGREE, NEWS, NEWSWK: content.newsWeek(C.news), PLANRULES, RULESETS, INSTRULES, AFFTIERS: (await require('./affiliates').tiers()).map((t) => [t.name, t.how, t.rate + '%', t.disc + '%']), AFFSET: await require('./affiliates').settings(), REFSET: RSET,
    DEXP: await require('./dataexport').forTrader(uid),
    // an open request to close the account (privacy request "Delete My Account"): Settings shows it as requested, with its ticket
    CLOSEREQ: await (async () => { const r = (((await db.one("SELECT v FROM kv WHERE k='store.users.datareq'")) || {}).v || []).find((x) => x && x.uid === uid && x.type === 'Delete My Account' && x.st !== 'done'); return r ? { at: shortDate(r.at), ticket: r.ticket } : null; })(),
    // Settings › Profile › Discord (server/discord.js): whether linking is set up, who is linked, Share My Wins on Discord
    DISCORD: await require('./discord').forTrader(user).catch(() => ({ on: false })),
    PAYHOLD: await require('./core').methodHoldHours(),
    METHODS: methods.map((m) => ({ id: m.id, rail: m.rail, label: m.label, def: m.is_default, locked: new Date(m.unlock_at) > new Date(), unlockIso: m.unlock_at, unlock: new Date(m.unlock_at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) + ' UTC' })),
    PACKS: await require('./packs').traderData(uid),
    COUPONS: coupons,
    caps: { funded: cat.fundedCaps, instant: cat.instantCaps, instantRules: cat.instantRules, instantCommon: cat.instantCommon, fundedCommon: cat.fundedCommon }
  };
}
// One-time: orders saved before order names read size, plan, then what was bought ("Prime $50K" -> "$50K Prime · Evaluation",
// "Reset · $25K Essential" -> "$25K Essential · Reset", "Activation Fee · $25K Essential" -> "$25K Essential · Activation Fee")
async function migrateOrderNames() {
  if (await db.one("SELECT 1 FROM kv WHERE k='mig.orders.names'")) return;
  const cat = await core.catalog(); const kindOf = {}; cat.plans.forEach((p) => { kindOf[p.short] = p.kind; });
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); const shorts = Object.keys(kindOf).map(esc).join('|');
  const name = (l) => { const s = String(l || ''); let m;
    if (shorts && (m = s.match(new RegExp('^(' + shorts + ') (\\$\\d+(?:\\.\\d+)?K)( × \\d+)?$')))) return `${m[2]} ${m[1]} · ${kindOf[m[1]] === 'funded' ? 'Funded Account' : 'Evaluation'}${m[3] || ''}`;
    if ((m = s.match(/^(Reset|Activation Fee) · (\$\d+(?:\.\d+)?K) (.+)$/))) return `${m[2]} ${m[3]} · ${m[1]}`;
    return s; };
  const rows = await db.all("SELECT id, lines FROM orders WHERE kind IN ('evaluation','instant','mixed','reset','activation')");
  for (const o of rows) { let ch = false; const L = (o.lines || []).map((l) => { if (l && (l.kind === 'plan' || !l.kind)) { const n = name(l.label); if (n !== l.label) { ch = true; return Object.assign({}, l, { label: n }); } } return l; });
    if (ch) await db.q('UPDATE orders SET lines=$2 WHERE id=$1', [o.id, JSON.stringify(L)]); }
  await db.q("INSERT INTO kv(k,v) VALUES('mig.orders.names','true'::jsonb) ON CONFLICT (k) DO NOTHING");
}
// GET /api/trader/live: the price-dependent SkyX figures of the trader's own perps accounts, for the dashboard to refresh its open
// Accounts and Account pages without reading the whole boot (web/src/tr_pages3.js liveTick, every 2 s while the page is visible).
// The same functions as boot() (perpsLive): our engine from trade_positions at the feed's marks, engine (PTE) accounts from the engine
// through pte/live.js (its 5 s cache: at most one engine read per account per 5 s however many tabs ask). Only this user's rows.
async function live(user) {
  const tas = await db.all('SELECT * FROM trade_accounts WHERE user_id=$1 AND fs_account IS NOT NULL', [user.id]); if (!tas.length) return { accounts: [] };
  const ids = tas.map((t) => t.id); const fsIds = tas.map((t) => t.fs_account);
  const [cat, A, P] = await Promise.all([core.catalog(), db.all('SELECT * FROM accounts WHERE user_id=$1 AND id = ANY($2::text[])', [user.id, fsIds]), db.all('SELECT * FROM trade_positions WHERE acct_id = ANY($1::bigint[])', [ids])]);
  const L = await require('./pte/live').many(tas).catch(() => ({}));
  const out = [];
  for (const ta of tas) {
    const a = A.find((x) => x.id === ta.fs_account); if (!a || !R.isPerps(cat, a)) continue;
    const v = perpsLive(cat, a, ta, P.filter((p) => String(p.acct_id) === String(ta.id)), L); if (!v) continue;
    out.push({ id: a.id, tstatus: v.state ? 'provisioning' : v.eff.status, state: v.state || null, eq: round2(v.eq), live: v.live, unknown: !!v.unknown, dayStart: round2(v.dse), dayStale: !!v.dayStale, lines: v.ck.lines, left: v.ck.left, dllUsed: v.used, tight: !!v.tight });
  }
  return { accounts: out, at: Date.now() };
}

module.exports = { live, perpsLive, migrateOrderNames, certId, certIdOld, boot, acctView, certOff, LIFE, lifeCerts, myCodes, pointsPage };

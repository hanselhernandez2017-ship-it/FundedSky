// Sky Data Connector: a read-only summary of one trader's own account data for Intercom's Fin AI agent ("Sky"), and a few
// low-risk actions Sky can do for that trader (POST /api/intercom/fin/actions/<name>, see "actions" below).
// Intercom calls GET /api/intercom/fin/summary?user_id=<id> from its servers (a Data connector set up in Intercom), with
// Authorization: Bearer <token>. Owner's setup steps: docs/integrations/intercom-sky-connector.md.
//
// Who the data is about: user_id is the Intercom "User ID" people attribute. Intercom only trusts that attribute when the
// Messenger booted with the Messenger Security JWT this server signed (GET /api/support/intercom-jwt, intercom.jwtFor), and the
// JWT's user_id is users.tid. So the answer is served only while Messenger Security is saved and confirmed enforced (the same
// check that links chats to traders, intercom.linkable); without it anyone could boot the Messenger as someone else.
// The connector in Intercom must also be limited to the Messenger channel and to JWT-authenticated users only (Fin and Security
// tabs): in email, SMS or WhatsApp a sender can be spoofed and matched to a trader by address or number.
//
// The token: made in Back Office > Settings > Integrations (admin only), shown once, and only its SHA-256 is kept (kv
// 'intercom.fin'). It is kept in kv rather than the integrations row: integrations.save rewrites the whole row from a cache that
// can be up to 10 seconds old, which could bring back a token that was just rotated.
//
// What is never sent: email, phone, address, IP, payment method or payout destination details, identity documents, names,
// dates of birth, tokens, staff notes, risk flags, or anything about another user. Numbers come from the same functions the
// dashboard uses (trader.acctView, rules.payoutQuote), so Sky and the dashboard always agree.
const crypto = require('crypto');
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const { round2, tradeDate, clean, bad } = require('./util');

const KV = 'intercom.fin';
const PATH = '/api/intercom/fin/summary';
const TOKEN_RE = /^Bearer ([A-Za-z0-9_-]{20,200})$/;
// the JWT's user_id is users.tid (for example T-30678); anything else is not a user here
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

// ---------- limits (per server process, like the other limits in index.js) ----------
// Intercom calls from a small set of shared addresses for every chat, so wrong tokens never lock anyone out: a request with the
// right token is never slowed by other callers' wrong ones.
// - ok:   right token, per address, 600 a minute (counts right-token requests only, so wrong ones cannot fill it)
// - user: right token, per trader, 20 a minute (summary)
// - act:  right token, per trader, 20 a minute (actions; each action has its own cooldowns on top)
// - bad:  wrong or missing token, per address, 10 a minute: further wrong ones from that address get 429 (right ones still pass)
// - badAll: wrong or missing token, all addresses, 50 in 10 minutes: further wrong ones still get 401 at once, but are no longer
//   written to the audit log, so a flood costs one database read each and nothing more
const LIM = { ok: [600, 60000], user: [20, 60000], act: [20, 60000], bad: [10, 60000], badAll: [50, 600000] };
const hits = new Map();
// Counts one request (add) and says whether the bucket is now over its limit. A bucket holds at most limit+1 times, so a flood
// does not grow memory.
function over(kind, key, add) {
  const [n, ms] = LIM[kind]; const k = kind + ':' + key; const now = Date.now();
  const h = (hits.get(k) || []).filter((t) => now - t < ms);
  if (add && h.length <= n) h.push(now);
  hits.set(k, h);
  return h.length > n;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (!h.some((t) => now - t < 600000)) hits.delete(k); }, 600000).unref();

// ---------- token (back office) ----------
async function conf() { return ((await db.one('SELECT v FROM kv WHERE k=$1', [KV])) || {}).v || {}; }
async function saveConf(v) { await db.q('INSERT INTO kv(k,v,updated_at) VALUES($1,$2,now()) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [KV, JSON.stringify(v)]); }
// Messenger Security saved and confirmed enforced (intercom.linkable), read from the stored row so it does not depend on the cache
async function enforced() {
  const r = await db.one("SELECT enabled, config FROM integrations WHERE id='intercom'");
  return !!(r && r.enabled && r.config && r.config.messengerSecret && String(r.config.enforced || '') === 'Yes');
}
// What the Settings panel shows: never the token or its hash
async function status() {
  const c = await conf(); const base = require('./auth').BASE().replace(/\/$/, '');
  return { url: base + PATH, actionsUrl: base + ACT_PATH, set: !!c.hash, tail: c.hash ? c.tail || '' : '', madeAt: c.at || null, madeBy: c.by || null, last: c.last || null, enforced: await enforced(), actions: await actList() };
}
// A new token replaces the old one at once. The plain token is returned to the admin once and never stored.
async function rotate(actorId) {
  const token = 'fsky_fin_' + crypto.randomBytes(32).toString('base64url');
  const c = await conf();
  await saveConf({ hash: sha(token).toString('hex'), tail: token.slice(-4), at: new Date().toISOString(), by: actorId, last: c.last || null });
  await core.audit(actorId, 'intercom.fin.token', c.hash ? 'rotated' : 'created', {});
  return { token };
}
async function remove(actorId) {
  const c = await conf(); if (!c.hash) return { ok: true };
  await saveConf({ last: c.last || null });
  await core.audit(actorId, 'intercom.fin.token', 'removed', {});
  return { ok: true };
}

// ---------- formatting ----------
const usd = (v) => { const n = round2(v); return { usd: n, text: (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }; };
// Times are UTC: the FundedSky X day runs 00:00 to 24:00 UTC
const utcWhen = (d) => (d ? new Date(d).toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' UTC' : null);
const utcDay = (d) => (d ? new Date(d).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }) : null);
const iso = (d) => (d ? new Date(d).toISOString() : null);
const when = (d) => (d ? { iso: iso(d), utc: utcWhen(d) } : null);
const pct = (have, need) => (need > 0 ? Math.max(0, Math.min(100, Math.round((have / need) * 100))) : null);

// status: active | passed | in review | paused | paused today | breached | closed, with a plain reason
function statusOf(a, x, accts) {
  // FundedSky X accounts: the engine's own status. A daily or max loss touch is a breach (closed, no reset), never a pause for the day
  if (x.perps) {
    const P = x.perps; const reason = P.reason || '';
    if (P.tstatus === 'breached') return { status: 'breached', reason: reason || x.breach || 'The max loss or the daily loss limit was reached. Open positions were closed and the account ended', at: when(a.breached_at) };
    if (P.tstatus === 'passed') return { status: 'passed', reason: 'Evaluation passed: flat and at the profit target. Next steps are on the account page', at: when(a.passed_at) };
    if (P.tstatus === 'closed') return { status: 'closed', reason: reason || 'Closed', at: when(a.closed_at) };
    if (P.tstatus === 'paused') return { status: 'paused', reason: reason || 'Paused by our team: positions can be reduced or closed, new ones cannot be opened. Contact support for details', at: null };
    if (P.payLock) return { status: 'paused', reason: reason || 'Trading is paused while a payout on this account is reviewed', at: null };
    return { status: 'active', reason: x.status, at: null };
  }
  if (a.phase === 'breached') return { status: 'breached', reason: x.breach || 'A trading rule was broken', at: when(a.breached_at) };
  if (a.phase === 'closed') {
    const child = accts.find((y) => y.parent_id === a.id);
    return { status: 'closed', reason: x.breach || (child ? `Evaluation finished; it became funded account ${child.id}` : 'Closed'), at: when(a.closed_at) };
  }
  if (a.phase === 'passed') return { status: 'passed', reason: x.activation ? (x.steps.some((s) => s[0] === 'Agreement Signed') ? `Evaluation passed and the agreement is signed. Next: pay the ${usd(x.activation)} activation fee (Pay Activation Fee on the account page) to open the funded account` : `Evaluation passed. Next: sign the Funded Trader Agreement on the account page, then pay the ${usd(x.activation)} activation fee to open the funded account`) : 'Evaluation passed. Next: sign the Funded Trader Agreement on the account page to get the funded account', at: when(a.passed_at) };
  if (a.phase === 'review') return { status: 'in review', reason: 'Under review by our team after reaching the payout review point', at: null };
  if (a.sim && a.sim.pausedFor) return { status: 'paused', reason: 'Paused while a payment dispute on the order is reviewed', at: null };
  if (a.sim && a.sim.paused) return { status: 'paused', reason: 'Paused by our team. Contact support for details', at: null };
  if (a.halted_today) return { status: 'paused today', reason: 'The daily loss limit was reached. Trading opens again at the next session', at: null };
  return { status: 'active', reason: x.status, at: null };
}
const kindOf = (a) => (a.comp ? 'competition' : a.plan === 'instant' ? 'instant' : a.kind);

// A FundedSky X (perps) account: the engine's equity and lines, in UTC. No contracts, resets or trading-day rules.
function perpsAccount(a, x, accts) {
  const P = x.perps; const st = statusOf(a, x, accts); const profit = x.bal - x.start; const eq = P.eq;
  const out = {
    code: a.id, tradeAccount: P.tid, plan: x.plan, size: x.sz, sizeText: '$' + x.size, kind: kindOf(a), status: st.status, statusReason: st.reason, statusSince: st.at,
    dashboardLabel: x.status, platform: 'FundedSky X', created: { iso: iso(a.created_at), utc: utcDay(a.created_at) },
    balance: usd(x.bal), equity: usd(eq), startBalance: usd(x.start), profit: usd(eq - x.start),
    maxLoss: P.trail ? { type: 'Trailing, locks at the starting balance', amount: usd(P.maxLoss), line: P.lines.max != null ? usd(P.lines.max) : null, roomLeft: P.left.max != null ? usd(P.left.max) : null, highestBalance: usd(P.trail.high), locked: P.lines.max != null && P.lines.max >= P.trail.lock,
      explain: 'The account ends if equity (balance plus open profit and loss) touches this line. The line is the highest closed balance minus the max loss: it moves up with each new high, never moves down, and stops at the starting balance' }
      : { type: 'Static, from the starting balance', amount: usd(P.maxLoss), line: P.lines.max != null ? usd(P.lines.max) : null, roomLeft: P.left.max != null ? usd(P.left.max) : null, explain: 'The account ends if equity (balance plus open profit and loss) touches this line. The line never moves' },
    dailyLossLimit: P.dll > 0 ? { limit: usd(P.dll), dayStartEquity: usd(P.dayStart), line: P.lines.daily != null ? usd(P.lines.daily) : null, roomLeft: P.left.daily != null ? usd(P.left.daily) : null, usedToday: usd(Math.max(0, P.dayStart - eq)), whenHit: 'account ends (breach)', explain: 'Measured from the day start equity: the higher of balance and equity at 00:00 UTC. A new day starts every day at 00:00 UTC, weekends included' } : 'none',
    todayPnl: usd(x.today),
    leverageByMarket: { 'BTC and ETH': P.lev.btc_eth, 'Top-10 coins': P.lev.top10, 'Other crypto': P.lev.crypto, 'Stocks and indices': P.lev.equity, 'Metals and energy': P.lev.metals_energy, Forex: P.lev.fx ? P.lev.fx : 'not available' },
    resets: 'No resets: a breached account cannot be reset. A new evaluation is a new purchase'
  };
  // an engine account whose open positions could not be read: no equity, room or loss used is given (the balance would overstate them)
  if (P.unknown) { out.equity = null; out.profit = null; out.liveNumbers = 'Not available right now: the trading platform could not be read. Equity, room left and loss used today show in FundedSky X.'; if (out.dailyLossLimit && typeof out.dailyLossLimit === 'object') out.dailyLossLimit.usedToday = null; }
  if (a.kind === 'evaluation') {
    out.profitTarget = P.target > 0 ? { amount: usd(P.target), targetEquity: P.lines.target != null ? usd(P.lines.target) : null, progressPct: profit > 0 ? pct(eq - x.start, P.target) : 0, left: P.left.target != null ? usd(P.left.target) : null, explain: 'Passed when equity is at or above the target and no positions are open' } : 'none';
    out.minimumTradingDays = 'none';
  } else {
    const q = P.quote;
    out.payoutRules = P.payout ? { splitPct: P.payout.split, firstPayoutNeeds: `${P.payout.firstDays} profitable days of at least ${P.payout.profDayPct}% of the starting balance`, capPctOfStartingBalance: { payouts1to3: P.payout.capFirstPct, after: P.payout.capLaterPct }, bestDayMaxPctOfWindowProfit: P.payout.bestDayPct, newProfitableDayBetweenPayouts: P.payout.newDay, minimumShare: usd(P.payout.payoutMin), feeBack: P.payout.feeBack } : null;
    if (q) out.payoutWindow = { profit: usd(q.profit), profitableDays: q.profitableDays, requiredDays: q.requiredDays, bestDayShareOfProfit: q.bestShare, bestDayLimit: q.bestLimit };
    out.payoutsTaken = x.payouts; out.paidOutTotal = usd(x.paid);
  }
  return out;
}

function account(cat, a, x, accts) {
  if (x.perps) return perpsAccount(a, x, accts);
  const r = R.rulesFor(cat, a);
  const profit = x.bal - x.start;
  const room = x.bal + (x.held || 0) - x.floor;
  const st = statusOf(a, x, accts);
  const out = {
    code: a.id, plan: x.plan, size: x.sz, sizeText: '$' + x.size, kind: kindOf(a), status: st.status, statusReason: st.reason, statusSince: st.at,
    dashboardLabel: x.status, platform: require('./util').platformName(a.platform), created: { iso: iso(a.created_at), utc: utcDay(a.created_at) },
    balance: usd(x.bal), startBalance: usd(x.start), profit: usd(profit),
    maxLoss: { type: x.ddLabel, amount: usd(x.ddAmt), floor: usd(x.floor), roomLeft: usd(room), explain: 'The account fails if the balance reaches the floor' + (x.held ? '. Money held for a payout in review still counts as in the account' : '') },
    dailyLossLimit: x.dllOff ? 'none' : { limit: usd(x.dll), usedToday: usd(x.dllUsed), leftToday: usd(Math.max(0, x.dll - x.dllUsed)), whenHit: x.dllMode === 'breach' ? 'account fails' : 'trading pauses until the next session' },
    todayPnl: usd(x.today),
    contracts: { allowedNow: x.ct, max: x.ctMax, scaling: x.scaling },
    resetsUsed: x.resets
  };
  if (a.kind === 'evaluation') {
    out.profitTarget = { amount: usd(x.goal), targetBalance: usd(x.target), progressPct: profit > 0 ? pct(profit, x.goal) : 0, left: usd(Math.max(0, x.goal - profit)) };
    out.tradingDays = { done: x.days, required: x.minDays };
    const ck = x.checks || {};
    out.consistency = x.consOff ? 'none' : { bestDayPctOfProfit: x.consNow, limitPct: x.cons, scope: 'whole evaluation' };
    // the one-time activation fee this evaluation was sold with (Starter), due only after passing; the funded payout limits it leads to
    out.activationFee = x.activation ? { amount: usd(x.activation), when: 'Only after passing, before the funded account opens', paid: x.steps.some((s) => s[0] === 'Activation Fee Paid') } : 'none';
    if (x.fCaps && x.fCaps.first) out.fundedPayoutLimits = { capPayouts1to3: usd(x.fCaps.first), capAfter: usd(x.fCaps.later || x.fCaps.first), perPayoutShareOfProfitPct: x.fCaps.profitPct || null };
    if (x.keepEval) out.keep100 = { text: x.keepEval.txt, splitAfter: x.keepEval.then };
    out.passChecks = [['Profit target', ck.target], ['Minimum trading days', ck.days], ['Consistency', ck.consistency && !ck.consistency.off ? ck.consistency : null]].filter((c) => c[1]).map(([label, c]) => ({ label, met: !!c.ok }));
  } else {
    out.tradingDays = { done: x.days, required: null };
    out.consistencyThisCycle = x.consOff ? 'none' : { bestDayPctOfCycleProfit: x.consNow, limitPct: x.cons, scope: 'current payout cycle' };
    out.winningDaysThisCycle = { done: x.winDays, required: x.needWin, minPerDay: usd(x.winDayMin) };
    if (r.instant && !(a.payout_count > 0) && x.goal) out.firstPayoutProfitGoal = { amount: usd(x.goal), progressPct: profit > 0 ? pct(profit, x.goal) : 0 };
    out.payoutsTaken = x.payouts; out.paidOutTotal = usd(x.paid);
  }
  return out;
}

// Per funded account: can a payout be asked for now, and if not, why (the dashboard's own checks plus the request-time ones)
function payoutState(cat, a, x, who) {
  if (x.perps && x.perps.quote) return perpsPayoutState(a, x, who);
  const r = R.rulesFor(cat, a); const q = x.quote || { ok: false, reasons: [], checks: [], max: 0 };
  const reasons = q.reasons.slice();
  // checked when the request is made (core.requestPayout and the /payouts route), in the same order
  if (who.paused) reasons.push('Payout requests are paused for a short time. Try again later');
  if (!who.verified) reasons.push('Email not verified yet (use the link in the verification email, or send a new one from Dashboard > Settings)');
  if (who.kyc !== 'verified') reasons.push(who.kyc === 'submitted' ? 'Identity check is in review; payouts open once it is approved' : 'Identity verification needed before the first payout (Dashboard > Settings > Identity)');
  if (who.taxNeeded) reasons.push('Tax form (W-9 or W-8BEN) not on file yet (Dashboard > Settings > Tax Form)');
  if (!who.hasMethod) reasons.push('No payout method added yet (Dashboard > Payouts)');
  return {
    account: a.id, canRequestNow: reasons.length === 0, reasons,
    checks: (q.checks || []).map((c) => ({ label: c.label, met: !!c.ok, have: c.have, need: c.need })),
    availableNow: usd(q.ok ? q.max : 0), maxIfEligible: usd(q.max || 0), minimum: usd(q.payoutMin || r.payoutMin),
    split: R.splitText(r), nextPayoutNumber: q.number || (a.payout_count || 0) + 1, nextPayoutSplitPct: r.split,
    // the 2027 lineup's limit: each payout takes at most this share of the account's profit (null on older accounts: no such limit)
    perPayoutShareOfProfitPct: q.profitPct || null, perPayoutProfitLimit: q.profitMax != null ? usd(q.profitMax) : null, limitedByProfitShare: q.limitBy === 'profit',
    payoutCap: { thisPayout: usd(r.cap || 0), payouts1to3: usd(r.capFirst || r.cap || 0), after: usd(r.capLater || r.cap || 0) },
    // Keep 100%: how many of its 100% payouts are left (paid payouts only)
    ...((k) => (k ? { keep100: { payoutsLeft: k.left, of: k.of, splitAfter: k.then, text: R.keep100Text(k) } } : {}))(R.keep100Of(a, r)),
    pending: x.pendAll && x.pendAll.length ? x.pendAll.map((p) => ({ code: p.code, amount: usd(p.amt), status: payStatus(p.st) })) : []
  };
}
// A FundedSky X payout: the bridge's quote (cap, share, Fee Back) and the account-level checks
function perpsPayoutState(a, x, who) {
  const P = x.perps; const q = P.quote; const reasons = q.blocked.map((b) => b.msg);
  if (who.paused) reasons.push('Payout requests are paused for a short time. Try again later');
  if (!who.verified) reasons.push('Email not verified yet (use the link in the verification email, or send a new one from Dashboard > Settings)');
  if (who.kyc !== 'verified') reasons.push(who.kyc === 'submitted' ? 'Identity check is in review; payouts open once it is approved' : 'Identity verification needed before the first payout (Dashboard > Settings > Identity)');
  if (who.taxNeeded) reasons.push('Tax form (W-9 or W-8BEN) not on file yet (Dashboard > Settings > Tax Form)');
  if (!who.hasMethod) reasons.push('No payout method added yet (Dashboard > Payouts)');
  const ok = reasons.length === 0;
  return {
    account: a.id, tradeAccount: P.tid, canRequestNow: ok, reasons,
    availableNow: usd(ok ? q.requestable : 0), maxIfEligible: usd(q.requestable), yourShareIfEligible: usd(q.trader), feeBackRefund: q.feeRefund ? usd(q.feeRefund) : 'none', totalToYouIfEligible: usd(q.total),
    minimum: usd(P.payout ? P.payout.payoutMin : 0), splitPct: P.payout ? P.payout.split : null, nextPayoutNumber: q.seq,
    cap: usd(q.cap), capText: P.payout ? `${P.payout.capFirstPct}% of the starting balance on payouts 1 to ${P.payout.capFirstN}, then ${P.payout.capLaterPct}%` : null,
    window: { profit: usd(q.profit), profitableDays: q.profitableDays, requiredDays: q.requiredDays, bestDayShareOfProfit: q.bestShare, bestDayLimit: q.bestLimit, newProfitableDayNeeded: q.newDayRequired },
    pending: x.pendAll && x.pendAll.length ? x.pendAll.map((p) => ({ code: p.code, amount: usd(p.amt), status: payStatus(p.st) })) : []
  };
}
const payStatus = (s) => ({ requested: 'in review', approved: 'approved, being sent', paid: 'paid', failed: 'could not be sent', denied: 'denied', cancelled: 'cancelled' }[s] || s);
const KYC = { verified: ['approved', 'Identity verified. Payouts are open as far as identity is concerned'], submitted: ['in review', 'Submitted; the check is in review'], rejected: ['action needed', ''], none: ['not started', 'Not started yet. Needed before the first payout: Dashboard > Settings > Identity'] };
const ORDER_KIND = { evaluation: 'Evaluation', instant: 'Instant', reset: 'Reset', activation: 'Activation fee', mixed: 'Evaluation and Instant', credits: 'Credits' };
const ORDER_ST = { paid: 'paid', refunded: 'refunded', refunding: 'being refunded', pending: 'not paid yet', failed: 'payment failed' };

// The summary for one trader (users row). Read only.
async function summary(u) {
  const trader = require('./trader'); const flows = require('./flows'); const content = require('./content');
  const cat = await core.catalog(); const uid = u.id;
  const [accts, pays, orders, sw, methods, taxNeeded] = await Promise.all([
    db.all("SELECT * FROM accounts WHERE user_id=$1 ORDER BY (phase='breached'), (phase='closed'), created_at DESC", [uid]),
    db.all('SELECT * FROM payouts WHERE user_id=$1 ORDER BY requested_at DESC', [uid]),
    db.all("SELECT * FROM orders WHERE user_id=$1 AND status<>'canceled' ORDER BY created_at DESC", [uid]),
    db.one("SELECT v FROM kv WHERE k='store.risk.switches'"),
    db.one('SELECT count(*)::int n FROM payout_methods WHERE user_id=$1', [uid]),
    flows.taxRequired().catch(() => false)
  ]);
  const ordById = Object.fromEntries(orders.map((o) => [o.id, o]));
  const cbOrders = orders.filter((o) => o.meta && o.meta.chargeback);
  const compsAll = ((await content.all()).competitions || []);
  const today = tradeDate();
  const who = { paused: !!((sw || {}).v || {}).payouts, verified: !!u.verified, kyc: u.kyc_status, taxNeeded: !!taxNeeded && u.tax_status !== 'on_file', hasMethod: !!(methods && methods.n) };
  // open accounts in full; the 10 most recent breached or closed ones as well
  const open = accts.filter((a) => !['breached', 'closed'].includes(a.phase));
  const ended = accts.filter((a) => ['breached', 'closed'].includes(a.phase)).sort((a, b) => new Date(b.breached_at || b.closed_at || b.created_at) - new Date(a.breached_at || a.closed_at || a.created_at));
  const shown = open.concat(ended.slice(0, 10)); await require('./trade/bridge').preload(shown);
  // FundedSky X accounts: the engine's account and positions, so equity, day start and lines match the dashboard (trader.acctView perps overlay)
  const tas = {}; const tpos = {};
  try {
    (await db.all('SELECT * FROM trade_accounts WHERE user_id=$1 AND fs_account IS NOT NULL', [uid])).forEach((t) => { tas[t.fs_account] = t; });
    (await db.all('SELECT p.* FROM trade_positions p JOIN trade_accounts t ON t.id=p.acct_id WHERE t.user_id=$1', [uid])).forEach((p) => { (tpos[p.acct_id] = tpos[p.acct_id] || []).push(p); });
  } catch (e) { console.error('finconn trade accounts', e.message); }
  // engine (PTE) accounts: equity and open positions from the engine (server/pte/live.js); unreadable -> not live, no room shown
  const plive = await require('./pte/live').many(Object.values(tas)).catch(() => ({}));
  const views = shown.map((a) => [a, trader.acctView(cat, a, { tas, tpos, plive, pays, ordById, cbOrders, accts, compsAll, today, dd: [], trs: [] })]);
  const k = (u.kyc || {});
  const kyc = KYC[u.kyc_status] || KYC.none;
  return {
    generatedAt: { iso: new Date().toISOString(), utc: utcWhen(new Date()) },
    notes: 'All FundedSky accounts are simulated trading accounts; balances and payouts are not live market funds. These are this trader\'s own account facts, read live from FundedSky. For what a rule means or how it works, use the Help Center articles. Amounts are USD. Times are UTC. Accounts trade on FundedSky X, open 24 hours a day, 7 days a week; the trading day runs 00:00 to 24:00 UTC and the daily loss limit is measured from the day start equity at 00:00 UTC. Evaluations and funded accounts cannot be reset.',
    accountCounts: { open: open.length, breachedOrClosed: ended.length, breachedOrClosedShown: Math.min(10, ended.length) },
    accounts: views.map(([a, x]) => account(cat, a, x, accts)),
    payouts: {
      byFundedAccount: views.filter(([a]) => a.kind === 'funded' && !['breached', 'closed'].includes(a.phase)).map(([a, x]) => payoutState(cat, a, x, who)),
      recent: pays.slice(0, 10).map((p) => ({ code: p.code, account: p.account_id, number: p.number, amount: usd(p.amount), gross: usd(p.gross), splitPct: p.split, method: p.rail || null, status: payStatus(p.status), requested: when(p.requested_at), approved: when(p.approved_at), paid: when(p.paid_at), denied: when(p.denied_at), cancelled: when(p.cancelled_at) })),
      paidTotal: usd(pays.filter((p) => p.status === 'paid').reduce((s, p) => s + Number(p.amount), 0))
    },
    identity: { status: kyc[0], detail: u.kyc_status === 'rejected' ? String(k.rejectReason || 'We could not verify the identity. Contact support for next steps') : kyc[1] },
    orders: orders.slice(0, 10).map((o) => ({ code: o.code, kind: ORDER_KIND[o.kind] || o.kind, items: (o.lines || []).map((l) => String(l.label || '')).filter(Boolean), subtotal: usd(o.subtotal), discount: usd(o.discount), discountCode: o.promo || null, total: usd(o.total), status: ORDER_ST[o.status] || o.status, created: when(o.created_at), paid: when(o.paid_at), refunded: when(o.refunded_at), accounts: ((o.meta || {}).accounts) || [] }))
  };
}

// ---------- the gate (summary and actions) ----------
// Every answer: no caching, a small JSON body. Every call except a rate-limited one is written to the audit log (user id and
// result code only) and to the panel's "last call". The Authorization header and the answer are never logged.
async function record(code, tid, act) {
  try {
    if (act) await core.audit(null, 'intercom.fin.action', tid || '', Object.assign({ action: act.name, code, result: act.result || null }, act.ref ? { ref: act.ref } : {}));
    else await core.audit(null, 'intercom.fin.call', tid || '', { code });
    // only "last" is changed in place: rewriting the whole value could put back a token rotated at the same moment
    await db.q("UPDATE kv SET v=jsonb_set(v, '{last}', $2::jsonb), updated_at=now() WHERE k=$1", [KV, JSON.stringify(Object.assign({ at: new Date().toISOString(), code }, act ? { action: act.name } : {}))]);
  } catch (e) { console.error('intercom.fin record', e.message); }
}
// Token, calling address and Messenger Security, in that order. Returns true, or answers and returns false.
// rec(code, tid): writes the audit row for this kind of call.
async function authed(req, send, rec) {
  const ip = String(req.ip || '');
  const c = await conf();
  // not set up: nothing to audit (no connector exists), and an unknown caller cannot make the server write anything
  if (!c.hash) { send(503, { error: 'The data connector is not set up.' }); return false; }
  const m = TOKEN_RE.exec(String(req.get('authorization') || ''));
  const ok = !!m && crypto.timingSafeEqual(sha(m[1]), Buffer.from(c.hash, 'hex'));
  if (!ok) {
    if (over('bad', ip, true)) { send(429, { error: 'Too many requests. Wait a minute and try again.' }); return false; }
    if (!over('badAll', '*', true)) await rec(401, '');
    send(401, { error: 'Not authorized.' }); return false;
  }
  if (over('ok', ip, true)) { send(429, { error: 'Too many requests. Wait a minute and try again.' }); return false; }
  if (!(await enforced())) { await rec(503, ''); send(503, { error: 'Messenger Security is not confirmed as enforced, so user IDs cannot be trusted. Turn on Enforce in Intercom, then set Messenger Security Enforced to Yes in Back Office > Settings > Integrations > Intercom.' }); return false; }
  return true;
}
// The trader the call is about (raw: the user_id input, users.tid), with a per-trader limit (bucket). Banned and deleted
// (anonymised) profiles, and staff profiles without trading accounts of their own, are "not found", the same as an unknown id. Returns the users row, or answers and returns null.
async function traderOf(raw, bucket, send, rec) {
  const tid = typeof raw === 'string' && ID_RE.test(raw) ? raw : '';
  if (tid && over(bucket, tid, true)) { send(429, { error: 'Too many requests for this user. Wait a minute and try again.' }); return null; }
  const u = tid ? await db.one('SELECT * FROM users WHERE tid=$1', [tid]) : null;
  // staff profiles are served only when they trade on their own accounts (owner, Dec 2): their own data, nothing staff-only
  const trades = u && u.role !== 'trader' ? !!(await db.one('SELECT 1 FROM accounts WHERE user_id=$1 LIMIT 1', [u.id])) : true;
  if (!u || !trades || !['active', 'suspended'].includes(u.status)) { await rec(404, tid); send(404, { error: 'No trader found for this user.' }); return null; }
  return u;
}

// ---------- the summary endpoint ----------
async function handler(req, res) {
  res.set('Cache-Control', 'no-store');
  const send = (code, body) => res.status(code).json(body);
  if (req.method !== 'GET') { res.set('Allow', 'GET'); return send(405, { error: 'Use GET.' }); }
  const rec = (code, tid) => record(code, tid);
  if (!(await authed(req, send, rec))) return;
  const u = await traderOf(req.query.user_id, 'user', send, rec); if (!u) return;
  const out = await summary(u);
  if (u.status === 'suspended') out.profileNote = 'This trader\'s profile is suspended: new purchases and payout requests are blocked. Hand the conversation to a teammate for anything about the suspension.';
  await record(200, u.tid);
  return send(200, out);
}
const route = (req, res) => handler(req, res).catch((e) => { console.error('intercom.fin', e.message); if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Try again.' }); });

// ---------- actions (Sky actions, phase 1) ----------
// POST /api/intercom/fin/actions/<name> with a JSON body { user_id, ... }: a few low-risk tasks Sky does for the signed-in trader,
// after the trader confirms in the chat. Same token, gate, lookup and audit as the summary. Each action is off until an admin
// switches it on in the Sky Data Connector panel (kv 'intercom.fin.actions'); off answers 403.
// None of them changes an email address, a password, a payout method, money or rules. Emails go only to the address on file
// (through the app's own send paths, so the outbox, the template switches and the suppression list apply), and the address is
// only ever shown masked. Each answer is { ok, result, message } plus a few fields; message is one plain sentence Sky can say.
// Repeats within a cooldown answer "already sent" (counters in rate_counts, like guard.js, so a restart does not reset them).
// The audit row holds the action, the result and, where there is one, the order code, ticket number or setting changed; never
// any text the trader or Sky wrote.
const ACT_KV = 'intercom.fin.actions';
const ACT_PATH = '/api/intercom/fin/actions';
// label and desc: the panel's list. suspended: allowed for a suspended trader.
const ACTIONS = {
  'resend-receipt': { label: 'Resend a Receipt', desc: 'Emails the receipt for one of the trader\'s paid orders again (once per order every 10 minutes).', suspended: true },
  'password-reset': { label: 'Password Reset Email', desc: 'Sends the usual password reset link to the email on file (once every 15 minutes, and within Forgot Password\'s own limit of 3 an hour per address).', suspended: true },
  'resend-verification': { label: 'Resend Email Verification', desc: 'Sends a new email confirmation code if the address is not confirmed yet (once every 15 minutes).', suspended: true },
  'identity-link': { label: 'Identity Verification Link', desc: 'Gives the link to start or continue identity verification, or says it is already approved.', suspended: false },
  'open-ticket': { label: 'Open a Support Ticket', desc: 'Opens a ticket in Support with Sky Bot\'s summary of the chat, marked Sky Bot chat (3 an hour per trader).', suspended: true },
  'two-step-reminder': { label: 'Two-Step Login Reminder', desc: 'Gives the link to turn on two-step login, or says it is already on.', suspended: false },
  'email-notifications': { label: 'Email Notification Switches', desc: 'Lists or switches the trader\'s optional emails (the same switches as Settings > Notifications; 20 changes an hour). Receipts, payout and security emails always stay on.', suspended: false }
};
async function actSwitches() { return ((await db.one('SELECT v FROM kv WHERE k=$1', [ACT_KV])) || {}).v || {}; }
async function actList() { const on = await actSwitches(); return Object.entries(ACTIONS).map(([name, a]) => ({ name, label: a.label, desc: a.desc, on: on[name] === true, suspended: a.suspended })); }
// One switch changed in place, so two admins switching different actions at once never undo each other
async function setAction(actorId, name, on) {
  if (!Object.hasOwn(ACTIONS, name)) bad('Unknown action.');
  await db.q("INSERT INTO kv(k,v,updated_at) VALUES($1, jsonb_build_object($2::text, $3::boolean), now()) ON CONFLICT (k) DO UPDATE SET v = (CASE WHEN jsonb_typeof(kv.v)='object' THEN kv.v ELSE '{}'::jsonb END) || jsonb_build_object($2::text, $3::boolean), updated_at=now()", [ACT_KV, name, !!on]);
  await core.audit(actorId, 'intercom.fin.action.switch', name, { on: !!on });
  return actList();
}

// a***@gmail.com
const mask = (e) => { const [a, d] = String(e || '').split('@'); return a && d ? a.slice(0, 1) + '***@' + d : 'the email on file'; };
const str = (v, n) => (typeof v === 'string' || typeof v === 'number' ? clean(String(v), n) : '');
// Text Sky collected: plain, no angle brackets (they would be markup or links in a Slack alert), at most n characters
const plain = (v, n, oneLine) => { let t = typeof v === 'string' ? clean(v, n * 2).replace(/[<>]/g, '') : ''; if (oneLine) t = t.replace(/\s+/g, ' '); return t.replace(/[ \t]+/g, ' ').trim().slice(0, n).trim(); };
const yes = (v) => (v === true || /^(true|on|yes|1)$/i.test(String(v == null ? '' : v).trim()) ? true : v === false || v === 0 || /^(false|off|no|0)$/i.test(String(v == null ? '' : v).trim()) ? false : null);
const link = (p) => require('./auth').BASE().replace(/\/$/, '') + p;
const later = (secs) => { const m = Math.max(1, Math.ceil(secs / 60)); return m >= 60 ? 'about an hour' : `about ${m} minute${m === 1 ? '' : 's'}`; };
// Cooldown counters (guard.bump). gone: a send that did not happen gives its count back, so a retry is not told "already sent".
const guard = () => require('./guard');
const unbump = (k) => db.q('UPDATE rate_counts SET n = GREATEST(0, n - 1) WHERE k=$1', [k]);
// What happened to a security email (reset link, email code) from mail.sendT's report. These skip test mode and the suppression
// list (mail.SECURE) and are never retried (mail NO_RETRY), so they are sent or not; demo addresses (*.fundedsky.test) are only logged.
// 'unsure': the send failed in a way that Resend may still have taken it (mail report.unsure), so it is neither sent nor not sent.
const mailed = (why) => (why.status === 'sent' ? 'sent' : why.status === 'held' || (why.status === 'failed' && why.retry) ? 'queued' : why.status === 'failed' && why.unsure ? 'unsure' : why.reason === 'demo' || why.status === 'test' || why.testTo ? 'test_mode' : 'not_sent');

// ---------- the answer deadline for actions that wait for an email ----------
// Intercom gives a connector 15 seconds for its whole answer, and the Resend post alone may take 15 (mail.resendPost), so an action
// that waits for a send answers by D.sendWait from the request's arrival (ctx.until). A send still going on then is left to finish
// by itself and Sky is told so (result 'slow', ok false, never "sent"). The same answer comes when a send ended unsure.
// - The cooldown counts stay taken while the email may still arrive. When the late send ends, the action's own handling runs as
//   usual: sent or queued keeps them, a sure "not sent" gives them back (so the trader can ask again), unsure keeps them.
// - '<key>:pending' (rate_counts, same 15 minutes) is set while a send is not settled and kept when it ended unsure, so a second
//   ask inside the cooldown is told the email may still be on its way, not "already sent".
// - A late send's real outcome is audited when it ends (intercom.fin.action.late), so staff can see what happened.
const D = { sendWait: 10000 };
const SLOW = 'slow';
const pendingKey = (k) => k + ':pending';
// a marker that could not be cleared never changes the answer (it only words a second ask more carefully, and ends with the cooldown)
const unpend = (k) => db.q('DELETE FROM rate_counts WHERE k=$1', [pendingKey(k)]).catch((e) => console.error('intercom.fin pending', e.message));
const pending = async (k) => !!(await guard().peek(pendingKey(k)).catch(() => null));
async function inTime(ctx, k, work, slow) {
  const run = (async () => { await guard().bump(pendingKey(k), 900).catch((e) => console.error('intercom.fin pending', e.message)); return work(); })();
  const settled = run.then(async (r) => { if (r[1].result !== SLOW) await unpend(k); return r; }, async (e) => { await unpend(k); throw e; });
  let timer; const late = new Promise((ok) => { timer = setTimeout(() => ok(null), Math.max(0, ctx.until - Date.now())); });
  const r = await Promise.race([settled, late]); clearTimeout(timer);
  if (r) return r;
  const after = (result) => core.audit(null, 'intercom.fin.action.late', ctx.tid || '', { action: ctx.name, result }).catch((e) => console.error('intercom.fin late', e.message));
  settled.then(([, out]) => after(out.result), (e) => { console.error('intercom.fin late send', e && e.message); return after('error'); });
  return [200, slow];
}

// The optional emails a trader may switch, as in the dashboard's Settings > Notifications (and in its /api/settings list).
// Receipts, payout, security and other required emails are not on this list: they always go.
const NOTIF = [
  { type: 'progress', key: 'nEmail', name: 'Progress Emails', about: 'Target updates, reminders and tips', def: true, also: ['progress emails', 'progress'] },
  { type: 'news', key: 'nNews', name: 'News Reminders', about: 'Before restricted news', def: true, also: ['news reminders', 'news'] },
  { type: 'competitions', key: 'nComp', name: 'Competitions', about: 'A notice when a new competition opens, and an email when one you entered ends', def: true, also: ['competition'] },
  { type: 'offers', key: 'nMkt', name: 'Offers and Sales', about: 'Discount codes and new plans', def: false, also: ['offers and sales', 'marketing', 'promotions', 'sales', 'discounts'] }
];
// What the switches really cover (mail.js gate): required emails (receipts and billing, payouts, security) ignore every switch.
// Progress Emails (nEmail) is the switch for every other optional account email that is not news or marketing, so turning it off
// stops more than progress updates; covers lists those emails by name from the templates themselves.
const ALWAYS = 'Receipts and billing emails, payout emails and security emails (password resets, sign-in alerts, two-step login and email codes) always come through and cannot be switched off.';
const PROGRESS_ALSO = 'Progress Emails also covers the other optional account updates: the welcome email, trading progress and inactivity reminders, "you can request a payout", holiday, platform, maintenance and outage notices, affiliate application and commission emails, competition results (these also need Competitions on), "was this solved?" after a ticket, and messages from our team.';
const progressCovers = () => { const E = require('./mail').DEFS.E; return Object.keys(E).filter((k) => !E[k].req && !E[k].mk && !E[k].hide && k !== 'news').map((k) => E[k].n); };
const REQUIRED_RE = /receipt|payout|security|password|login|verif|identity|kyc|billing|invoice|transactional|account notice/i;
const notifOf = (v) => { const q = String(v || '').trim().toLowerCase(); return q ? NOTIF.find((n) => n.type === q || n.key.toLowerCase() === q || n.also.includes(q)) : null; };
const notifState = (u) => NOTIF.map((n) => ({ type: n.type, name: n.name, about: n.about, covers: n.key === 'nEmail' ? progressCovers() : undefined, on: (u.settings || {})[n.key] == null ? n.def : u.settings[n.key] === true }));

const RUN = {
  async 'resend-receipt'(u, b, ctx) {
    const code = str(b.order_code, 40).toUpperCase().replace(/\s+/g, '');
    if (!code) return [400, { ok: false, result: 'missing', message: 'I need the order code, like FS-ORD-12345. It is in Dashboard > Billing.' }];
    const o = /^[A-Z0-9-]{3,40}$/.test(code) ? await db.one('SELECT * FROM orders WHERE code=$1 AND user_id=$2', [code, u.id]) : null;
    // someone else's order is "not found", the same as a code that does not exist
    if (!o) return [404, { ok: false, result: 'not_found', message: 'I could not find that order on your profile. Check the code in Dashboard > Billing.' }];
    const ref = o.code;
    if (o.status === 'refunded') return [200, { ok: false, result: 'refunded', ref, message: 'That order was refunded, so there is no receipt to send again. Its details are in Dashboard > Billing.' }];
    if (o.status !== 'paid' || !o.paid_at) return [200, { ok: false, result: 'not_paid', ref, message: 'That order was not paid, so it has no receipt.' }];
    const rcp = ((await db.one("SELECT v FROM kv WHERE k='store.finance.settings'")) || {}).v || {};
    if (rcp.receipts === false) return [200, { ok: false, result: 'off', ref, message: 'Receipt emails are switched off right now. The receipt can be opened from Dashboard > Billing.' }];
    // 5 receipts an hour per trader in all, and each order once every 10 minutes. Each counter is taken first and checked after
    // (atomic, so calls at the same moment cannot both pass); a call that does not send gives back what it took.
    const ku = 'fin:rcptu:' + u.id; const all = await guard().bump(ku, 3600);
    if (all.n > 5) { await unbump(ku); return [200, { ok: false, result: 'limit', ref, message: `I have sent several receipts in the last hour. I can send more in ${later(all.left)}, or they can be opened from Dashboard > Billing.` }]; }
    const k = 'fin:rcpt:' + o.id; const c = await guard().bump(k, 600);
    if (c.n > 1) {
      await unbump(ku);
      if (await pending(k)) return [200, { ok: false, result: 'still_sending', ref, message: `The receipt for ${o.code} I started sending a few minutes ago may still be on its way to ${mask(u.email)}. Please check your inbox and spam folder; I can send it again in ${later(c.left)}. It can also be opened from Dashboard > Billing.` }];
      return [200, { ok: true, result: 'already_sent', ref, sentTo: mask(u.email), message: `I already sent that receipt to ${mask(u.email)} a few minutes ago. Check the spam folder too; I can send it again in ${later(c.left)}.` }];
    }
    const slow = { ok: false, result: SLOW, ref, message: 'The receipt email is taking longer than usual. Please check your inbox in a few minutes before asking again. It can also be opened from Dashboard > Billing.' };
    return inTime(ctx, k, async () => {
      const why = {}; const id = await require('./payments').receiptMail(o, o.provider, o.pay_method, { copy: true, report: why });
      // held by the email rules (quiet hours): it goes out by itself when they end, so it counts as sent
      if (!id && why.status === 'held') return [200, { ok: true, result: 'queued', ref, sentTo: mask(u.email), message: `The receipt for ${o.code} is queued and will arrive at ${mask(u.email)} shortly.` }];
      // Queued is not the same as sent (why.status is the outbox row's final status, see mail.sendT). Anything that did not go out
      // gives back both counts, so the trader can ask again once it is fixed.
      const back = async () => { await unbump(k); await unbump(ku); };
      // on the suppression list (a bounce; a spam complaint stops marketing only, so it never blocks a receipt)
      if (id && why.status === 'suppressed' && why.reason !== 'demo') { await back(); return [200, { ok: false, result: 'email_blocked', ref, sentTo: mask(u.email), message: `I could not send it: our emails to ${mask(u.email)} bounced or were blocked, so that address can't receive our emails right now. A teammate can check the address with you and turn emails back on; I can pass you to one. Once that is fixed, ask me again. The receipt can also be opened from Dashboard > Billing.` }]; }
      // test mode (no email leaves this server, or it goes to the test address instead), or a demo account
      if (id && (why.status === 'test' || why.testTo || why.reason === 'demo')) { await back(); return [200, { ok: false, result: 'test_mode', ref, message: 'Email is in test mode here, so the receipt was not sent to you. It can be opened from Dashboard > Billing.' }]; }
      // Resend busy or out of reach: the send was kept and goes again by itself in a few minutes, so both counts stay taken
      if (id && why.status === 'failed' && why.retry) return [200, { ok: true, result: 'queued', ref, sentTo: mask(u.email), message: `The receipt for ${o.code} is queued and will arrive at ${mask(u.email)} shortly.` }];
      // Resend may have taken it (timed out or cut off) and it was not kept for a retry: it may still arrive, so both counts stay taken
      if (id && why.status === 'failed' && why.unsure) return [200, slow];
      // nothing went out and nothing will: no email provider ('logged'), or a final failure
      if (!id || id === 'off' || why.status === 'failed' || why.status === 'logged') { await back(); return [200, { ok: false, result: 'not_sent', ref, message: 'I could not send the receipt right now. It can be opened from Dashboard > Billing.' }]; }
      return [200, { ok: true, result: 'sent', ref, sentTo: mask(u.email), message: `Done. I sent the receipt for ${o.code} to ${mask(u.email)}. It can take a few minutes to arrive.` }];
    }, slow);
  },
  async 'password-reset'(u, b, ctx) {
    const A = require('./auth'); const to = mask(u.email);
    const k = 'fin:pwreset:' + u.id; const c = await guard().bump(k, 900);
    // the wait is the longer of Sky's 15 minutes and Forgot Password's hourly cap, so "I can send another in" is when it really can
    if (c.n > 1) {
      const wait = later(Math.max(c.left, await A.resetWait(u.email)));
      if (await pending(k)) return [200, { ok: false, result: 'still_sending', message: `The reset email I started sending a few minutes ago may still be on its way to ${to}. Please check your inbox and spam folder; only the newest link works. I can send another in ${wait}.` }];
      return [200, { ok: true, result: 'already_sent', sentTo: to, message: `I already sent a reset link to ${to} a few minutes ago. Check your inbox and spam folder; only the newest link works. I can send another in ${wait}.` }];
    }
    const slow = { ok: false, result: SLOW, message: 'The reset email is taking longer than usual. Please check your inbox and spam folder in a few minutes before asking again.' };
    return inTime(ctx, k, async () => {
      // the Forgot Password send itself (same link, template, 30-minute expiry and hourly cap), waited for so the answer is what happened
      const why = await A.resetFor(u).catch(async (e) => { await unbump(k).catch(() => {}); throw e; });
      // Forgot Password's cap (3 an hour per address, counting requests from the public form too): nothing was sent. Sky's own count
      // is given back so a later ask is checked again, not told "already sent"; the hourly cap itself is unchanged.
      if (why.status === 'capped') { await unbump(k); return [200, { ok: false, result: 'limit', sentTo: to, message: `Several reset links were already requested for ${to} in the last hour, so I can't send another yet. Check your inbox and spam folder for the newest one (only the newest link works). You can ask for another in ${later(why.left)}.` }]; }
      const st = mailed(why);
      if (st === 'sent') return [200, { ok: true, result: 'sent', sentTo: to, message: `I sent a password reset link to ${to}. It works for 30 minutes.` }];
      if (st === 'queued') return [200, { ok: true, result: 'queued', sentTo: to, message: `The reset link is queued and will arrive at ${to} shortly. It works for 30 minutes.` }];
      // Resend may have taken it: it may still arrive, so the count stays taken
      if (st === 'unsure') return [200, slow];
      await unbump(k);
      if (st === 'test_mode') return [200, { ok: false, result: 'test_mode', message: 'Email is in test mode here, so no reset link was sent to you.' }];
      return [200, { ok: false, result: 'not_sent', message: 'I could not send the reset email right now. Try again in a few minutes, or I can pass you to a teammate.' }];
    }, slow);
  },
  async 'resend-verification'(u, b, ctx) {
    if (u.verified) return [200, { ok: true, result: 'already_verified', message: 'Your email address is already confirmed. Nothing else is needed.' }];
    const k = 'fin:verify:' + u.id; const c = await guard().bump(k, 900);
    if (c.n > 1) {
      if (await pending(k)) return [200, { ok: false, result: 'still_sending', message: `The code email I started sending a few minutes ago may still be on its way to ${mask(u.email)}. Please check your inbox and spam folder; I can send another in ${later(c.left)}.` }];
      return [200, { ok: true, result: 'already_sent', sentTo: mask(u.email), message: `I already sent a new code to ${mask(u.email)} a few minutes ago. Check the spam folder too; I can send another in ${later(c.left)}.` }];
    }
    const slow = { ok: false, result: SLOW, message: 'The email with your new code is taking longer than usual. Please check your inbox and spam folder in a few minutes before asking again.' };
    return inTime(ctx, k, async () => {
      // the dashboard's own Resend Code: a new 6-digit code (older ones stop working), valid for 30 minutes
      const why = {}; await require('./auth').resendVerify({ user: u }, { report: why }).catch(async (e) => { await unbump(k).catch(() => {}); throw e; });
      const st = mailed(why);
      if (st === 'sent') return [200, { ok: true, result: 'sent', sentTo: mask(u.email), message: `I sent a new confirmation code to ${mask(u.email)}. Enter it in your dashboard within 30 minutes.` }];
      if (st === 'queued') return [200, { ok: true, result: 'queued', sentTo: mask(u.email), message: `The new code is queued and will arrive at ${mask(u.email)} shortly. Enter it in your dashboard within 30 minutes.` }];
      // Resend may have taken it: it may still arrive, so the count stays taken
      if (st === 'unsure') return [200, slow];
      // nothing went out: the count is given back, so a retry is not told "already sent"
      await unbump(k);
      if (st === 'test_mode') return [200, { ok: false, result: 'test_mode', message: 'Email is in test mode here, so no code was sent to you.' }];
      return [200, { ok: false, result: 'not_sent', message: 'I could not send the code right now. Try again in a few minutes, or use Resend Code in your dashboard.' }];
    }, slow);
  },
  async 'identity-link'(u) {
    const url = link('/app#settings?tab=identity');
    if (u.kyc_status === 'verified') return [200, { ok: true, result: 'already_verified', message: 'Your identity is already verified. Nothing else is needed for payouts on that side.' }];
    if (u.kyc_status === 'submitted') return [200, { ok: true, result: 'in_review', link: url, message: 'Your identity check is in review; we usually reply within 1 business day. You can see its status in Settings > Identity.' }];
    if (u.kyc_status === 'rejected') return [200, { ok: true, result: 'action_needed', link: url, message: 'We could not verify the details sent last time. Open Settings > Identity to see why and send them again.' }];
    return [200, { ok: true, result: 'link', link: url, message: 'You can start identity verification in Settings > Identity. It takes about 3 minutes with a photo ID and your phone camera.' }];
  },
  async 'open-ticket'(u, b) {
    const subject = plain(b.subject, 120, true); const summary0 = plain(b.summary, 2000);
    if (!subject || !summary0) return [400, { ok: false, result: 'missing', message: 'I need a short subject and a summary of the problem to open a ticket.' }];
    const cat = (await require('./support').topic(typeof b.category === 'string' ? b.category : '')) || 'General';
    const kt = 'fin:ticket:' + u.id; const c = await guard().bump(kt, 3600);
    if (c.n > 3) return [200, { ok: false, result: 'limit', message: `Three tickets were already opened from chat in the last hour. Our team will see them; I can open another in ${later(c.left)}.` }];
    // a ticket that could not be opened gives its count back (the error answer follows), so "three were opened" stays true
    const t = await require('./support').openTicket(u, { subject, body: summary0, category: cat, channel: 'Sky chat', note: 'Opened by Sky Bot (the Intercom Fin AI agent) in a signed-in Messenger chat, after the trader confirmed. The first message is Sky Bot\'s summary of the chat.' }).catch(async (e) => { await unbump(kt).catch(() => {}); throw e; });
    return [200, { ok: true, result: 'created', ref: '#' + t.id, ticket: { code: '#' + t.id, link: link('/app#support?tkt=' + t.id) }, message: `I opened ticket #${t.id} for you. Our team replies there and by email; you can follow it in Dashboard > Support > Tickets.` }];
  },
  async 'two-step-reminder'(u) {
    if (u.mfa_on) return [200, { ok: true, result: 'already_on', message: 'Two-step login is already on for your profile.' }];
    return [200, { ok: true, result: 'link', link: link('/app#settings?tab=security'), message: 'Two-step login is off. You can turn it on in Settings > Security with an authenticator app; it takes about a minute.' }];
  },
  async 'email-notifications'(u, b) {
    const list = () => notifState(u);
    const note = ALWAYS;
    const raw = str(b.type, 60); const on = yes(b.on);
    if (!raw) {
      if (on != null) return [400, { ok: false, result: 'missing', notifications: list(), message: 'Which email should I switch? The choices are ' + NOTIF.map((n) => n.name).join(', ') + '.' }];
      return [200, { ok: true, result: 'listed', notifications: list(), note, message: 'Here are your optional emails: ' + list().map((n) => `${n.name} ${n.on ? 'on' : 'off'}`).join(', ') + '. ' + ALWAYS }];
    }
    const n = notifOf(raw);
    if (!n) {
      if (REQUIRED_RE.test(raw)) return [200, { ok: false, result: 'required', notifications: list(), message: note }];
      return [400, { ok: false, result: 'unknown_type', notifications: list(), message: 'I can switch these emails: ' + NOTIF.map((x) => x.name).join(', ') + '.' }];
    }
    const now = list().find((x) => x.type === n.type);
    // Progress Emails covers more than its name says: Sky says so whenever it is asked about or switched
    const extra = n.key === 'nEmail' ? ' ' + PROGRESS_ALSO : '';
    if (on == null) return [200, { ok: true, result: 'listed', ref: n.key, notifications: [now], message: `${n.name} ${now.on ? 'are on' : 'are off'}.${extra}` }];
    if (now.on === on) return [200, { ok: true, result: 'unchanged', ref: n.key, notifications: [now], message: `${n.name} ${on ? 'are already on' : 'are already off'}.${extra}` }];
    const kn = 'fin:notif:' + u.id; const c = await guard().bump(kn, 3600);
    if (c.n > 20) return [200, { ok: false, result: 'limit', ref: n.key, message: `That is a lot of changes in one hour. I can change it in ${later(c.left)}, or you can in Settings > Notifications.` }];
    // the same update as the dashboard's switch (POST /api/settings); a failed write gives its count back
    await db.q('UPDATE users SET settings = settings || $2 WHERE id=$1', [u.id, JSON.stringify({ [n.key]: on })]).catch(async (e) => { await unbump(kn).catch(() => {}); throw e; });
    return [200, { ok: true, result: on ? 'on' : 'off', ref: n.key, notifications: [Object.assign({}, now, { on })], note: ALWAYS, message: `Done. ${n.name} ${on ? 'are on' : 'are off'} now.${extra} You can change it any time in Settings > Notifications.` }];
  }
};

async function actHandler(req, res) {
  // the answer deadline for actions that wait for an email counts from here (see inTime)
  const until = Date.now() + D.sendWait;
  res.set('Cache-Control', 'no-store');
  const name = String(req.params.name || ''); const known = Object.hasOwn(ACTIONS, name);
  // what the error handler (actRoute) audits if this call throws
  const act = req.finAct = { name: known ? name : 'unknown', tid: '' };
  const send = (code, body) => res.status(code).json(body.error ? { ok: false, message: body.error } : body);
  if (req.method !== 'POST') { res.set('Allow', 'POST'); return send(405, { error: 'Use POST.' }); }
  const rec = (code, tid) => record(code, tid, { name: act.name, result: 'refused' });
  if (!(await authed(req, send, rec))) return;
  if (!known) { await rec(404, ''); return send(404, { error: 'Unknown action.' }); }
  if ((await actSwitches())[name] !== true) { await record(403, '', { name, result: 'off' }); return send(403, { ok: false, result: 'off', message: 'This action is turned off.' }); }
  const b0 = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  // an optional input Sky left empty can arrive as its own Intercom placeholder text ("{{type}}"): treat it as not given
  const b = Object.fromEntries(Object.entries(b0).filter(([, v]) => !(typeof v === 'string' && /^\s*\{\{[^{}]*\}\}\s*$/.test(v))));
  const u = await traderOf(b.user_id != null ? b.user_id : req.query.user_id, 'act', send, rec); if (!u) return; act.tid = u.tid;
  if (u.status === 'suspended' && !ACTIONS[name].suspended) { await record(403, u.tid, { name, result: 'suspended' }); return send(403, { ok: false, result: 'not_available', message: 'I cannot do that for your profile right now. A teammate can help; I can hand the chat over.' }); }
  const [code, out] = await RUN[name](u, b, { until, name, tid: u.tid });
  // answered first, then audited, so the audit writes never push the answer past Intercom's time limit
  const ref = out.ref; delete out.ref;
  send(code, out);
  await record(code, u.tid, { name, result: out.result, ref });
}
const actRoute = (req, res) => actHandler(req, res).catch(async (e) => {
  const st = e && e.status && e.status < 500 ? e.status : 500;
  if (st === 500) console.error('intercom.fin action', e && e.message);
  // the result code only (never the error text, which can hold what was sent); a throw before the gate is not audited
  if (req.finAct) await record(st, req.finAct.tid, { name: req.finAct.name, result: 'error' });
  if (!res.headersSent) res.status(st).json({ ok: false, message: st === 500 ? 'Something went wrong. Try again in a minute.' : String(e.message) });
});

module.exports = { D, PATH, ACT_PATH, ACTIONS, route, actRoute, status, rotate, remove, summary, actList, setAction };

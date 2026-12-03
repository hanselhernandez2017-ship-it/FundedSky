// Sky Data Connector: a read-only summary of one trader's own account data for Intercom's Fin AI agent ("Sky").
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
const { round2, tradeDate, ET } = require('./util');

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
// - user: right token, per trader, 20 a minute
// - bad:  wrong or missing token, per address, 10 a minute: further wrong ones from that address get 429 (right ones still pass)
// - badAll: wrong or missing token, all addresses, 50 in 10 minutes: further wrong ones still get 401 at once, but are no longer
//   written to the audit log, so a flood costs one database read each and nothing more
const LIM = { ok: [600, 60000], user: [20, 60000], bad: [10, 60000], badAll: [50, 600000] };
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
  return { url: base + PATH, set: !!c.hash, tail: c.hash ? c.tail || '' : '', madeAt: c.at || null, madeBy: c.by || null, last: c.last || null, enforced: await enforced() };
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
const etWhen = (d) => (d ? new Date(d).toLocaleString('en-US', { timeZone: ET, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET' : null);
const etDay = (d) => (d ? new Date(d).toLocaleDateString('en-US', { timeZone: ET, month: 'short', day: 'numeric', year: 'numeric' }) : null);
const iso = (d) => (d ? new Date(d).toISOString() : null);
const when = (d) => (d ? { iso: iso(d), et: etWhen(d) } : null);
const pct = (have, need) => (need > 0 ? Math.max(0, Math.min(100, Math.round((have / need) * 100))) : null);

// status: active | passed | in review | paused | paused today | breached | closed, with a plain reason
function statusOf(a, x, accts) {
  if (a.phase === 'breached') return { status: 'breached', reason: x.breach || 'A trading rule was broken', at: when(a.breached_at) };
  if (a.phase === 'closed') {
    const child = accts.find((y) => y.parent_id === a.id);
    return { status: 'closed', reason: x.breach || (child ? `Evaluation finished; it became funded account ${child.id}` : 'Closed'), at: when(a.closed_at) };
  }
  if (a.phase === 'passed') return { status: 'passed', reason: 'Evaluation passed. Next: sign the Funded Trader Agreement on the account page to get the funded account', at: when(a.passed_at) };
  if (a.phase === 'review') return { status: 'in review', reason: 'Under review by our team after reaching the payout review point', at: null };
  if (a.sim && a.sim.pausedFor) return { status: 'paused', reason: 'Paused while a payment dispute on the order is reviewed', at: null };
  if (a.sim && a.sim.paused) return { status: 'paused', reason: 'Paused by our team. Contact support for details', at: null };
  if (a.halted_today) return { status: 'paused today', reason: 'The daily loss limit was reached. Trading opens again at the next session (6:00 PM ET)', at: null };
  return { status: 'active', reason: x.status, at: null };
}
const kindOf = (a) => (a.comp ? 'competition' : a.plan === 'instant' ? 'instant' : a.kind);

function account(cat, a, x, accts) {
  const r = R.rulesFor(cat, a);
  const profit = x.bal - x.start;
  const room = x.bal + (x.held || 0) - x.floor;
  const st = statusOf(a, x, accts);
  const out = {
    code: a.id, plan: x.plan, size: x.sz, sizeText: '$' + x.size, kind: kindOf(a), status: st.status, statusReason: st.reason, statusSince: st.at,
    dashboardLabel: x.status, platform: a.platform, created: { iso: iso(a.created_at), et: etDay(a.created_at) },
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
    split: R.splitText(r), nextPayoutNumber: q.number || (a.payout_count || 0) + 1,
    pending: x.pendAll && x.pendAll.length ? x.pendAll.map((p) => ({ code: p.code, amount: usd(p.amt), status: payStatus(p.st) })) : []
  };
}
const payStatus = (s) => ({ requested: 'in review', approved: 'approved, being sent', paid: 'paid', failed: 'could not be sent', denied: 'denied', cancelled: 'cancelled' }[s] || s);
const KYC = { verified: ['approved', 'Identity verified. Payouts are open as far as identity is concerned'], submitted: ['in review', 'Submitted; the check is in review'], rejected: ['action needed', ''], none: ['not started', 'Not started yet. Needed before the first payout: Dashboard > Settings > Identity'] };
const ORDER_KIND = { evaluation: 'Evaluation', instant: 'Instant', reset: 'Reset', activation: 'Activation fee', mixed: 'Evaluation and Instant', credits: 'Credits' };
const ORDER_ST = { paid: 'paid', refunded: 'refunded', pending: 'not paid yet', failed: 'payment failed' };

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
  const shown = open.concat(ended.slice(0, 10));
  const views = shown.map((a) => [a, trader.acctView(cat, a, { pays, ordById, cbOrders, accts, compsAll, today, dd: [], trs: [] })]);
  const k = (u.kyc || {});
  const kyc = KYC[u.kyc_status] || KYC.none;
  return {
    generatedAt: { iso: new Date().toISOString(), et: etWhen(new Date()) },
    notes: 'All FundedSky accounts are simulated trading accounts; balances and payouts are not live market funds. These are this trader\'s own account facts, read live from FundedSky. For what a rule means or how it works, use the Help Center articles. Amounts are USD. Times are US Eastern (ET); the trading day resets at 6:00 PM ET.',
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

// ---------- the endpoint ----------
// Every answer: no caching, a small JSON body. Every call except a rate-limited one is written to the audit log (user id and
// result code only) and to the panel's "last call". The Authorization header and the answer are never logged.
async function record(code, tid) {
  try {
    await core.audit(null, 'intercom.fin.call', tid || '', { code });
    // only "last" is changed in place: rewriting the whole value could put back a token rotated at the same moment
    await db.q("UPDATE kv SET v=jsonb_set(v, '{last}', $2::jsonb), updated_at=now() WHERE k=$1", [KV, JSON.stringify({ at: new Date().toISOString(), code })]);
  } catch (e) { console.error('intercom.fin record', e.message); }
}
async function handler(req, res) {
  res.set('Cache-Control', 'no-store');
  const send = (code, body) => res.status(code).json(body);
  if (req.method !== 'GET') { res.set('Allow', 'GET'); return send(405, { error: 'Use GET.' }); }
  const ip = String(req.ip || '');
  const c = await conf();
  // not set up: nothing to audit (no connector exists), and an unknown caller cannot make the server write anything
  if (!c.hash) return send(503, { error: 'The data connector is not set up.' });
  const m = TOKEN_RE.exec(String(req.get('authorization') || ''));
  const ok = !!m && crypto.timingSafeEqual(sha(m[1]), Buffer.from(c.hash, 'hex'));
  if (!ok) {
    if (over('bad', ip, true)) return send(429, { error: 'Too many requests. Wait a minute and try again.' });
    if (!over('badAll', '*', true)) await record(401, '');
    return send(401, { error: 'Not authorized.' });
  }
  if (over('ok', ip, true)) return send(429, { error: 'Too many requests. Wait a minute and try again.' });
  if (!(await enforced())) { await record(503, ''); return send(503, { error: 'Messenger Security is not confirmed as enforced, so user IDs cannot be trusted. Turn on Enforce in Intercom, then set Messenger Security Enforced to Yes in Back Office > Settings > Integrations > Intercom.' }); }
  const raw = req.query.user_id;
  const tid = typeof raw === 'string' && ID_RE.test(raw) ? raw : '';
  if (tid && over('user', tid, true)) return send(429, { error: 'Too many requests for this user. Wait a minute and try again.' });
  const u = tid ? await db.one('SELECT * FROM users WHERE tid=$1', [tid]) : null;
  // staff, banned and deleted (anonymised) profiles are "not found", the same as an unknown id
  if (!u || u.role !== 'trader' || !['active', 'suspended'].includes(u.status)) { await record(404, tid); return send(404, { error: 'No trader found for this user.' }); }
  const out = await summary(u);
  if (u.status === 'suspended') out.profileNote = 'This trader\'s profile is suspended: new purchases and payout requests are blocked. Hand the conversation to a teammate for anything about the suspension.';
  await record(200, tid);
  return send(200, out);
}
const route = (req, res) => handler(req, res).catch((e) => { console.error('intercom.fin', e.message); if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Try again.' }); });

module.exports = { PATH, route, status, rotate, remove, summary };

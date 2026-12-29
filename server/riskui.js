// Risk board numbers that come from the database, not from the capped lists in /boot:
//   GET  /risk/detectors    every detection rule [{ id, label, desc, on, retired, th, sev, act }]; futures-only rules are listed as retired
//   GET  /risk/stats        counts by platform, phase and kind, funded exposure, top traders, breach breakdowns, 30-day money
//   POST /risk/simulate     replay the last 90 days of real trades under proposed evaluation rules
//   POST /risk/detect-test  run one detection rule over the last 30 days without saving anything
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const { bad, clean, round2, tradeDate } = require('./util');

const NY = 'America/New_York';
// Midnight New York time, 29 days ago: the start of "the last 30 days" (today included), the same window Finance uses
const D30 = `((date_trunc('day', now() AT TIME ZONE '${NY}') - interval '29 days') AT TIME ZONE '${NY}')`;
const T0 = `((date_trunc('day', now() AT TIME ZONE '${NY}')) AT TIME ZONE '${NY}')`;
const REASON = `CASE WHEN breach_reason ~* 'daily' THEN 'Daily Loss Limit' WHEN breach_reason ~* 'max|floor|drawdown' THEN 'Max Drawdown' WHEN breach_reason ~* 'contract' THEN 'Over Max Contracts' ELSE 'Other' END`;

async function stats(acctRows) {
  const cat = await core.catalog();
  const [plat, phk, brRule3, brRule30, brCountry, brHour, money30, weeks, soldRows, fundedPay, planOrders, openPay, openedToday, markets] = await Promise.all([
    db.all(`SELECT platform, count(*) FILTER (WHERE phase IN ('active','passed','review'))::int open, count(*) FILTER (WHERE created_at > now() - interval '30 days')::int opened30, count(*)::int total FROM accounts GROUP BY platform ORDER BY platform`),
    db.all('SELECT kind, phase, count(*)::int n, COALESCE(sum(size),0)::float size FROM accounts GROUP BY kind, phase ORDER BY kind, phase'),
    db.all(`SELECT ${REASON} rule, count(*)::int n FROM accounts WHERE phase='breached' AND breached_at > now() - interval '3 days' GROUP BY 1 ORDER BY 2 DESC`),
    db.all(`SELECT ${REASON} rule, count(*)::int n FROM accounts WHERE phase='breached' AND breached_at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC`),
    db.all("SELECT u.country, count(*)::int n FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.phase='breached' AND a.breached_at > now() - interval '30 days' AND u.country IS NOT NULL AND u.country <> '' GROUP BY 1 ORDER BY 2 DESC"),
    db.all(`SELECT extract(hour FROM breached_at AT TIME ZONE '${NY}')::int h, count(*)::int n FROM accounts WHERE phase='breached' AND breached_at > now() - interval '30 days' GROUP BY 1`),
    db.one(`SELECT (SELECT COALESCE(sum(total),0)::float FROM orders WHERE status='paid' AND paid_at >= ${D30}) rev30, (SELECT COALESCE(sum(amount),0)::float FROM payouts WHERE status='paid' AND paid_at >= ${D30}) pay30`),
    db.all(`SELECT w, (SELECT COALESCE(sum(total),0)::float FROM orders WHERE status='paid' AND paid_at >= now() - ((w + 1) * interval '7 days') AND paid_at < now() - (w * interval '7 days')) rev,
      (SELECT COALESCE(sum(amount),0)::float FROM payouts WHERE status='paid' AND paid_at >= now() - ((w + 1) * interval '7 days') AND paid_at < now() - (w * interval '7 days')) pay FROM generate_series(3, 0, -1) w`),
    db.all("SELECT id, plan, (passed_at IS NOT NULL OR kind='funded') passed FROM accounts WHERE parent_id IS NULL AND created_at > now() - interval '90 days'"),
    db.all("SELECT id, plan, parent_id, paid_total::float paid FROM accounts WHERE kind='funded' AND payout_count > 0"),
    db.all("SELECT total::float total, items FROM orders WHERE status='paid' AND paid_at > now() - interval '90 days'"),
    db.all("SELECT COALESCE(sum(amount),0)::float amt FROM payouts WHERE status IN ('requested','approved')"),
    db.one(`SELECT count(*)::int n FROM accounts WHERE created_at >= ${T0}`),
    db.all('SELECT instrument, sum(qty)::int qty, sum(pnl)::float pnl, count(DISTINCT account_id)::int accts FROM trades WHERE day = $1 GROUP BY instrument ORDER BY 2 DESC', [tradeDate()])
  ]);
  const funded = await db.all("SELECT a.*, u.email, u.first, u.last, u.tid FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.kind='funded' AND a.phase IN ('active','review','passed')");
  const rows = await acctRows(cat, funded);
  const owedOf = (a) => (a.cycle ? a.cycle.owedAll || 0 : 0);
  const byUser = {};
  rows.forEach((a) => { const o = byUser[a.user] = byUser[a.user] || { uid: a.user, name: a.name, tid: a.tid, accounts: 0, owed: 0, top: null, topOwed: -1 }; o.accounts++; o.owed += owedOf(a); if (owedOf(a) > o.topOwed) { o.topOwed = owedOf(a); o.top = a.id; } });
  const topTraders = Object.values(byUser).filter((x) => x.owed > 0).sort((x, y) => y.owed - x.owed).slice(0, 5);
  const owedTotal = Math.round(rows.reduce((s, a) => s + owedOf(a), 0));
  const live = rows.filter((a) => !['breached', 'closed'].includes(a.phase));
  const withdrawable = live.reduce((s, a) => s + Math.max(0, Number(a.avail) || 0), 0);
  const owedReq = Number(openPay[0].amt) || 0;
  // By plan, last 90 days: same definitions as the table always had, from every row in the database
  const plans = cat.plans.map((pl) => {
    const sold = soldRows.filter((a) => a.plan === pl.id); const ids = new Set(sold.map((a) => a.id));
    const fu = fundedPay.filter((a) => a.plan === pl.id || ids.has(a.parent_id));
    const rev = planOrders.filter((o) => (o.items || []).some((it) => it.plan === pl.id)).reduce((s, o) => s + o.total, 0);
    const out = fu.reduce((s, a) => s + a.paid, 0);
    return { id: pl.id, short: pl.short, sold: sold.length, passed: sold.filter((a) => a.passed).length, reached: fu.length, paidOut: round2(out), revenue: round2(rev) };
  });
  const hours = Array(24).fill(0); brHour.forEach((x) => { hours[x.h] = x.n; });
  return {
    platforms: plat, phases: phk, openedToday: openedToday.n, markets,
    breaches: { rules3: brRule3, rules30: brRule30, countries30: brCountry, hours30: hours },
    // leftOut: funded accounts whose rules could not be worked out (admin.js rulesRow): counted in n and start, but not in the
    // profit at split or the withdrawable total (no split or payout figures), so the board says how many are left out
    funded: { n: rows.length, start: rows.reduce((s, a) => s + a.size, 0), profitAtSplit: owedTotal, leftOut: rows.filter((a) => a.rulesError).map((a) => a.id), top: topTraders, topShare: owedTotal ? Math.round(topTraders.reduce((s, x) => s + x.owed, 0) / owedTotal * 100) : 0 },
    liability: { withdrawable, owed: owedReq, total: withdrawable + owedReq },
    money: { rev30: money30.rev30, pay30: money30.pay30, weeks: weeks.map((w) => [w.rev, w.pay]), window: 'The last 30 days in New York time, today included' },
    plans
  };
}

// ---- Rule simulator ----
// Replays every evaluation of one size that was opened in the last 90 days, trade by trade, through the same rules code the live
// system uses (rules.applyTrade and rules.closeDay), once under today's rules and once under the proposed ones.
const KEYS = ['dll', 'maxLoss', 'target', 'minDays', 'consistency'];
const nowOf = (r) => ({ dll: r.dllOff ? 0 : Number(r.dll) || 0, maxLoss: Number(r.maxLoss) || 0, target: Number(r.target) || 0, minDays: Number(r.minDays) || 0, consistency: r.consOff ? 0 : Number(r.consistency) || 0 });

function replayOne(cat, acc, trades, ovr) {
  const base = { id: acc.id, plan: acc.plan, size: acc.size, kind: 'evaluation', rs: acc.rs, perks: acc.perks, addons: acc.addons || [], ovr, comp: null, payout_count: 0 };
  let a = Object.assign({}, base, R.initialState(cat, base), { phase: 'active', today_pnl: 0, halted_today: false, days_traded: 0, best_day: 0, scalp_profit: 0, cycle_scalp: 0, cycle_best: 0, cycle_win_days: 0, held: 0, free_resets: 0, reset_count: 0 });
  const days = []; trades.forEach((t) => { const l = days[days.length - 1]; if (l && l.day === t.day) l.t.push(t); else days.push({ day: t.day, t: [t] }); });
  for (const d of days) {
    a.today_pnl = 0; a.halted_today = false; let n = 0;
    for (const t of d.t) { if (a.phase !== 'active' || a.halted_today) break; a = R.applyTrade(cat, a, { pnl: t.pnl, qty: t.qty, ts: t.ts, hold_min: t.hold_min }).a; n++; }
    if (a.phase !== 'active') break;
    a = R.closeDay(cat, a, d.day, n).a;
    if (a.phase !== 'active') break;
  }
  return a.phase;
}

// ---- Perps (SkyX) evaluations: target, daily loss from the day's start equity, static max loss. No minimum days and no
// consistency rule on perps. Each evaluation is replayed on its recorded equity points: the cash balance after every fill
// (trade_fills.balance_after) and each UTC day's closing equity (trade_days.end_equity), with that day's starting equity
// (trade_days.start_equity) as the daily loss base.
const PKEYS = ['target', 'dll', 'maxLoss'];
const nowPerps = (r) => ({ target: Number(r.target) || 0, dll: r.dllOff ? 0 : Number(r.dll) || 0, maxLoss: Number(r.maxLoss) || 0 });
// start: starting balance; days: [{ day, start, end }] by day; pts: { day: [equity, ...] } fills in order; r: { target, dll, maxLoss } in dollars
function replayPerps(start, days, pts, r) {
  const maxLine = start - r.maxLoss; const target = r.target > 0 ? start + r.target : null;
  for (const d of days) {
    const seq = (pts[d.day] || []).concat(d.end != null ? [d.end] : []);
    for (const eq of seq) {
      if (eq <= maxLine) return 'breached';
      if (r.dll > 0 && d.start != null && eq <= d.start - r.dll) return 'breached';
      if (target != null && eq >= target) return 'passed';
    }
  }
  return 'active';
}
async function simulatePerps(cat, size, rep, body) {
  const accts = await db.all(`SELECT a.id, a.plan, a.size, a.rs, a.perks, a.addons, a.ovr, a.order_id, a.phase, a.passed_at, a.start_bal, t.id AS ta, t.start_balance
    FROM accounts a JOIN trade_accounts t ON t.fs_account=a.id WHERE a.kind='evaluation' AND a.comp IS NULL AND a.size=$1 AND a.created_at > now() - interval '90 days' ORDER BY a.id`, [size]);
  const plansAt = [...new Set(accts.map((a) => a.plan))];
  const now = nowPerps(R.rulesFor(cat, { plan: rep.id, size, kind: 'evaluation', payout_count: 0 }));
  const want = body.rules && typeof body.rules === 'object' ? body.rules : null;
  const prop = {}; PKEYS.forEach((k) => { const v = want && want[k] != null && want[k] !== '' ? ruleNum(want[k]) : now[k]; if (!Number.isFinite(v) || v < 0) bad('Every rule must be a number, zero or more.'); prop[k] = v; });
  if (!(prop.maxLoss > 0)) bad('Max Loss must be above zero.');
  if (!(prop.target > 0)) bad('The profit target must be above zero.');
  const tas = accts.map((a) => a.ta); const ids = accts.map((a) => a.id);
  const [days, fills] = tas.length ? await Promise.all([
    db.all('SELECT acct_id, day::text AS day, start_equity::float s, end_equity::float e FROM trade_days WHERE acct_id = ANY($1::bigint[]) ORDER BY acct_id, day', [tas]),
    db.all("SELECT acct_id, ((created_at AT TIME ZONE 'UTC')::date)::text AS day, balance_after::float b FROM trade_fills WHERE acct_id = ANY($1::bigint[]) AND balance_after IS NOT NULL ORDER BY acct_id, id", [tas])]) : [[], []];
  const D = {}; days.forEach((d) => { (D[d.acct_id] = D[d.acct_id] || []).push({ day: d.day, start: d.s, end: d.e }); });
  const P = {}; fills.forEach((f) => { const m = P[f.acct_id] = P[f.acct_id] || {}; (m[f.day] = m[f.day] || []).push(f.b); });
  // a day with fills but no trade_days row yet (today) still counts, from the day before's close
  for (const [ta, m] of Object.entries(P)) { const L = D[ta] = D[ta] || []; for (const day of Object.keys(m)) if (!L.some((x) => x.day === day)) L.push({ day, start: null, end: null }); L.sort((x, y) => (x.day < y.day ? -1 : 1)); }
  const chg = {}; PKEYS.forEach((k) => { if (prop[k] !== now[k]) chg[k] = prop[k]; });
  const run = (withChg) => { const pass = new Set(); let breached = 0;
    accts.forEach((a) => { const r = Object.assign(nowPerps(R.rulesFor(cat, Object.assign({}, a, { kind: 'evaluation', payout_count: 0 }))), withChg ? chg : {}); const start = Number(a.start_balance) || Number(a.start_bal) || size;
      const ph = replayPerps(start, D[a.ta] || [], P[a.ta] || {}, r); if (ph === 'passed') pass.add(a.id); else if (ph === 'breached') breached++; });
    return { pass, breached }; };
  const cur = run(false); const nxt = run(true);
  const m = await moneyOf(ids, accts, cur, nxt);
  return Object.assign(m, { perps: true, size, evaluations: accts.length, tradesReplayed: fills.length, plans: plansAt, now, proposed: prop, changedKeys: Object.keys(chg),
    notes: [
      `Replays ${fills.length.toLocaleString('en-US')} real fills from ${accts.length.toLocaleString('en-US')} SkyX ${accts.length === 1 ? 'evaluation' : 'evaluations'} of this size opened in the last 90 days.`,
      'Each account is checked on the balance after every fill and on each UTC day\'s closing equity: Max Loss is static, from the starting balance; the daily loss is counted from the day\'s starting equity (the higher of balance and equity at 00:00 UTC). There are no minimum days and no consistency rule on these evaluations.',
      'Equity swings inside an open position are not recorded, so a breach that happened intraday on unrealized losses can be missed: breaches here are a floor. Leverage classes and the open-interest cap are checked live and are not part of the replay.',
      'Revenue is the real total of paid orders that bought these evaluations, the same in both columns. Payouts are real payouts already paid from funded accounts that came from the evaluations that pass in each column, so the changed column is a floor for payouts, not a forecast.'
    ] });
}
// Revenue and payouts of the replayed evaluations (the same in both rule sets), and both result columns
async function moneyOf(ids, accts, cur, nxt) {
  const orders = ids.length ? await db.one("SELECT COALESCE(sum(total),0)::float rev, count(*)::int n FROM (SELECT DISTINCT o.id, o.total FROM accounts a JOIN orders o ON o.id=a.order_id WHERE a.id = ANY($1::text[]) AND o.status='paid') x", [ids]) : { rev: 0, n: 0 };
  const children = ids.length ? await db.all("SELECT f.parent_id, COALESCE(sum(p.amount),0)::float amt FROM accounts f JOIN payouts p ON p.account_id=f.id AND p.status='paid' WHERE f.parent_id = ANY($1::text[]) GROUP BY f.parent_id", [ids]) : [];
  const paidBy = Object.fromEntries(children.map((c) => [c.parent_id, c.amt]));
  const pays = (set) => round2([...set].reduce((s, id) => s + (paidBy[id] || 0), 0)); const n = accts.length; const rev = round2(orders.rev);
  const col = (r) => { const c = { passRate: n ? round2(r.pass.size / n * 100) : 0, passed: r.pass.size, breaches: r.breached, payouts: pays(r.pass) }; c.ratio = rev ? round2(c.payouts / rev * 100) : null; return c; };
  return { revenue: rev, orders: orders.n, current: col(cur), changed: col(nxt), recorded: { passed: accts.filter((a) => a.passed_at || a.phase === 'passed').length, breached: accts.filter((a) => a.phase === 'breached').length } };
}

// a rule typed in Risk: a number or a number as text (true, a list or an object is not a rule value)
const ruleNum = (v) => (typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN);
async function simulate(body) {
  const size = typeof body.size === 'number' || typeof body.size === 'string' ? Math.round(Number(body.size)) : NaN;
  if (!(size > 0)) bad('Pick an account size.');
  const cat = await core.catalog();
  if (!cat.plans.some((p) => (p.sizes || []).some((z) => Number(z.size) === size))) bad('Pick an account size that is sold.');
  // a perps size (SkyX): its own replay and keys
  { const rp = cat.plans.find((p) => p.active !== false && (p.sizes || []).some((z) => Number(z.size) === size) && R.isPerps(cat, { plan: p.id, size })); if (rp) return simulatePerps(cat, size, rp, body); }
  const accts = await db.all("SELECT id, plan, size, rs, perks, addons, ovr, order_id, phase, passed_at FROM accounts WHERE kind='evaluation' AND comp IS NULL AND size=$1 AND created_at > now() - interval '90 days' ORDER BY id", [size]);
  const plansAt = [...new Set(accts.map((a) => a.plan))];
  const rep = cat.plans.find((p) => plansAt.includes(p.id)) || cat.plans.find((p) => (p.sizes || []).some((z) => z.size === size)) || cat.plans[0];
  const now = nowOf(R.rulesFor(cat, { plan: rep.id, size, kind: 'evaluation', payout_count: 0 }));
  const want = body.rules && typeof body.rules === 'object' ? body.rules : null;
  const prop = {}; KEYS.forEach((k) => { const v = want && want[k] != null && want[k] !== '' ? ruleNum(want[k]) : now[k]; if (!Number.isFinite(v) || v < 0) bad('Every rule must be a number, zero or more.'); prop[k] = v; });
  if (!(prop.maxLoss > 0)) bad('Max drawdown must be above zero.');
  if (prop.consistency >= 100) prop.consistency = 0;
  const ids = accts.map((a) => a.id);
  const trades = ids.length ? await db.all('SELECT account_id, ts, day::text AS day, qty, pnl::float pnl, hold_min FROM trades WHERE account_id = ANY($1::text[]) ORDER BY account_id, ts', [ids]) : [];
  const by = {}; trades.forEach((t) => { (by[t.account_id] = by[t.account_id] || []).push(t); });
  const run = (ovrOf) => { const pass = new Set(); let breached = 0; accts.forEach((a) => { const ph = replayOne(cat, a, by[a.id] || [], ovrOf(a)); if (ph === 'passed') pass.add(a.id); else if (ph === 'breached') breached++; }); return { pass, breached }; };
  const cur = run((a) => a.ovr || null);
  // Only the rules that were changed are replaced, so with no change both columns match exactly (plans of one size can differ)
  const chg = {}; KEYS.forEach((k) => { if (prop[k] !== now[k]) chg[k] = prop[k]; });
  const nxt = run((a) => ({ k: 'evaluation', v: Object.assign({}, a.ovr && a.ovr.k === 'evaluation' ? a.ovr.v : {}, chg) }));
  // Real money, the same in both columns: orders that bought these evaluations, and what was paid out from the funded accounts they led to
  const orders = ids.length ? await db.one("SELECT COALESCE(sum(total),0)::float rev, count(*)::int n FROM (SELECT DISTINCT o.id, o.total FROM accounts a JOIN orders o ON o.id=a.order_id WHERE a.id = ANY($1::text[]) AND o.status='paid') x", [ids]) : { rev: 0, n: 0 };
  const children = ids.length ? await db.all("SELECT f.parent_id, COALESCE(sum(p.amount),0)::float amt FROM accounts f JOIN payouts p ON p.account_id=f.id AND p.status='paid' WHERE f.parent_id = ANY($1::text[]) GROUP BY f.parent_id", [ids]) : [];
  const paidBy = Object.fromEntries(children.map((c) => [c.parent_id, c.amt]));
  const pays = (set) => round2([...set].reduce((s, id) => s + (paidBy[id] || 0), 0));
  const n = accts.length;
  const col = (r) => ({ passRate: n ? round2(r.pass.size / n * 100) : 0, passed: r.pass.size, breaches: r.breached, payouts: pays(r.pass) });
  const c1 = col(cur), c2 = col(nxt);
  const recPass = accts.filter((a) => a.passed_at || a.phase === 'passed').length;
  const recBreach = accts.filter((a) => a.phase === 'breached').length;
  const rev = round2(orders.rev);
  return {
    size, evaluations: n, tradesReplayed: trades.length, plans: plansAt, now, proposed: prop, revenue: rev, orders: orders.n,
    current: Object.assign(c1, { ratio: rev ? round2(c1.payouts / rev * 100) : null }), changed: Object.assign(c2, { ratio: rev ? round2(c2.payouts / rev * 100) : null }),
    recorded: { passed: recPass, breached: recBreach }, changedKeys: Object.keys(chg),
    notes: [
      `Replays ${trades.length.toLocaleString('en-US')} real trades from ${n.toLocaleString('en-US')} ${n === 1 ? 'evaluation' : 'evaluations'} of this size opened in the last 90 days, through the live rules code. Accounts that were reset replay from their latest attempt.`,
      'Pass rate is the share of all those evaluations that pass. Breaches are accounts closed by a loss rule. Both columns are replayed the same way, so the difference is the rule change.',
      'Revenue is the real total of paid orders that bought these evaluations, the same in both columns: buying habits are not estimated. An order with other sizes in it counts in full.',
      'Payouts are real payouts already paid from funded accounts that came from the evaluations that pass in each column. Traders who would newly pass have no funded history yet, so they add nothing: the changed column is a floor for payouts, not a forecast.'
    ]
  };
}

async function detectTest(body) {
  const id = clean(body.id, 30); const { DEF } = require('./riskscan');
  if (!DEF[id]) bad('Unknown detection rule.', 404);
  if (require('./riskscan').RETIRED.includes(id)) bad('This rule is retired: it was for futures and no longer runs.', 400);
  const th = Array.isArray(body.th) ? body.th.slice(0, 4).map(Number) : null;
  // Engine flags have no thresholds: the test counts the trading engine's open flags on our accounts, as the scan raises them
  if (id === 'engine') { const out = await require('./riskscan').scan({ dryRun: true, days: 30, only: id });
    return { id, days: out.days, alerts: out.alerts, windowed: false, note: 'Counts the open risk flags from the trading engine on FundedSky accounts. They are always Alert Only; thresholds do not apply.' }; }
  const out = await require('./riskscan').scan({ dryRun: true, days: 30, only: id, th });
  const windowed = ['hedge', 'copy', 'group', 'hft', 'martingale', 'allin', 'payoutpat', 'lev', 'oi', 'funding', 'latency'].includes(id);
  return { id, days: out.days, alerts: out.alerts, windowed, note: windowed ? 'Limits written as "in 7 days" are applied across the whole 30 days here, so the count can be higher than the live scan shows.' : 'This rule looks at what is stored right now (logins, wallets, identities, orders), not at a 30-day window.' };
}

module.exports = function mount(r, h, { need, acctRows }) {
  r.get('/risk/detectors', h(async (req) => { need(req.user, 'risk', 'finance', 'support'); return require('./riskscan').detectorList(); }));
  r.get('/risk/stats', h(async (req) => { need(req.user, 'risk', 'finance'); return stats(acctRows); }));
  r.get('/risk/simulate', h(async (req) => { need(req.user, 'risk', 'finance', 'support'); return simulate({ size: req.query.size }); }));
  r.post('/risk/simulate', h(async (req) => { need(req.user, 'risk', 'finance', 'support'); return simulate(req.body || {}); }));
  r.post('/risk/detect-test', h(async (req) => { need(req.user, 'risk'); return db.job(() => detectTest(req.body || {})); }));
};
module.exports.simulate = simulate;

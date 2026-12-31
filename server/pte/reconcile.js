'use strict';
// Paper Trading Engine (PTE) reconciliation (plan /tmp/team/pte/plan.md 1.8, lane 18). It reports and alerts, and staff decide;
// the one thing it does itself is have the ingester read the journal for an account whose mirror lags (lagCheck). Money and account status: reviewer sign-off before deploy.
//
// Every 5 minutes (tick(), started from server/automations.js start()), one instance at a time (lease pte.reconcile, kept for its
// interval so two instances do not both run):
//   stuck()      pte_payouts still 'sending' 15 minutes after they were made, or still 'review' 15 minutes after FundedSky decided
//                (approved, denied, cancelled) without the engine hearing it; pte_provision rows still queued/pending 10 minutes after
//                the purchase. Database only. One 'risk' alert per row and status (auto_sent pte.stuck.*).
//   lagCheck()   the ingester's cursor (trade_accounts.ext_seq) against the engine's lastSequence (GET /v1/accounts, paged) for every
//                account the ingester follows. An account still behind the same engine sequence lagGraceMs (2 minutes) later is
//                lagging: one 'risk' alert per account and cursor (auto_sent pte.lag.<ext>.<cursor>), with this instance's
//                ingest.status() for that account and whether any instance holds the ingester's lease (kv pte.ingest).
//                Each lagging account is first caught up from the engine's journal (ingest.repair: nothing is done while another
//                instance holds the lease or the account is being applied), at most repairMax accounts a check and one try per
//                account every repairEveryMs. Accounts the ingester is already retrying after failures are left to it.
//   nightly()    once a UTC day after 03:00 (auto_sent pte.reconcile.<day>), and runNow() from Back Office (Run Check Now); both under
//                the run lease pte.reconcile.run, so two report runs never overlap (a nightly that finds a staff run going gives
//                the day back and runs on the next tick). Per PTE account, FundedSky against the engine:
//                - the dashboard's copy (accounts.balance / floor / days_traded) against the mirror (trade_accounts balance,
//                  rules.lines.max, trade_days with trades): database only, every account
//                - status (trade_accounts.status, ext_status, accounts.phase), balance, and for an account that no longer trades here
//                  no open engine positions and engine equity = the closed balance shown
//                - the rules the engine runs (Account.effectiveConfig: defaults expanded) against ext_cfg as sent plus the documented
//                  defaults, field by field; without effectiveConfig, Account.config (defaults omitted) against ext_cfg
//                - initialBalance / limitBase against rules.pte, and the lines from them: target = initialBalance +
//                  profitTargetRate x limitBase, static max loss = initialBalance - maxDrawdownRate x limitBase (opts.lineTol)
//                - day_start_equity against the engine's newest DAY_ROLLED (events read back, moved by later adjustments and
//                  payouts as ingest does), and day_start_at today (UTC) on an active or paused account
//                - trading days (UTC days with fills), fees, funding and realized P&L (stats.realizedPnl) against
//                  GET /v1/accounts/{id}/stats and /daily?includeInactive=true
//                - the engine's own sums: balanceChange = netPnlWithFunding + balanceAdjustments - payoutDebits (lifetime and each
//                  day), the days adding up to the lifetime figure, and initialBalance + balanceChange = balance
//                - fills count (engine fills up to our cursor vs trade_fills) and payouts (per payoutId: status and amount)
//                Tenant wide: the engine's pending payouts and liabilities totals against ours; engine accounts we do not know;
//                dead webhook deliveries; provisioning rows that are late or failed.
//                The report goes to kv pte.reconcile.report (Back Office), an audit row pte.reconcile, and a 'risk' alert when a
//                money or rule difference is found or a read failed (the same set once a UTC day: auto_sent
//                pte.reconcile.alert.<day>.<hash>). Info differences are reported, never alerted.
//                Engine reads go one at a time at 'bulk' priority in the platform's request bucket (client.js), at most
//                opts.nightlyRps (5) a second: viewers' market data and trading go first, well under the engine's 20 a second.
// Fields that move with every event (status, balance, fills, stats, day base) are compared only when our cursor equals the engine's
// lastSequence and the engine shows no event past it after the stats were read, so a busy account is reported as "behind", not as
// a difference. Our side (cursor and every sum) is read in one statement before the engine's, so the engine can only be ahead.
//
// Report (kv pte.reconcile.report, also returned by nightly() and runNow()):
//   { at ISO, trigger 'nightly'|'manual', by staff user id|null, tookMs, ok (no money/rule difference and no failed read),
//     accounts (our PTE accounts), compared, engineAccounts (null: engine not read), behind: [{ ext, fs, cursor, engine, moved? }],
//     diffCount, severity: { money, rule, info },
//     diffs: [{ ext, fs, field, severity 'money'|'rule'|'info', what (plain words), ours, engine }]  money first, at most keepDiffs,
//     provisioning: [{ ext, fs, status, tries, error, since }], payouts: { ours: {...}, engine: {...}, enginePending },
//     deadDeliveries, errors: [text], notes: [text] }
//   field: provisioning, account, extId, lastSequence, cursor, status, extStatus, phase, balance, equity, positions, config,
//   config.<AccountConfig key>, initialBalance, limitBase, lines.target, lines.max, dayStartEquity, dayStartAt, tradingDays, fees,
//   funding, realized, stats.balanceChange, balanceChange, daily.balanceChange, daily.total, fills, payout, payout.status, payout.amount, payouts.approved, payouts.review, webhooks.dead,
//   dashboard.balance, dashboard.floor, dashboard.tradingDays.
//
// The tick is off (nothing read, nothing written) while there is no engine 'pte' trade account; runNow() then reads nothing from the
// engine and stores a report with accounts 0. Without a configured integration only the database checks run, and the report says
// the engine could not be read.
//
// Contracts: start() / stop() (server/automations.js), tick(), stuck(), lagCheck(), nightly(), runNow({ by }), report() (kv, for
// Back Office), configure(o) for tests.

const crypto = require('crypto');
const db = require('../db');
const ids = require('./ids');

const PLATFORM_AS = { role: 'platform', subject: ids.PLATFORM };
const REPORT_KEY = 'pte.reconcile.report';
const LEASE_KEY = 'pte.reconcile';
const RUN_KEY = 'pte.reconcile.run';
const opts = {
  everyMs: 5 * 60 * 1000, firstMs: 60 * 1000, leaseStaleSec: 280, lagGraceMs: 120 * 1000, payStuckMin: 15, provStuckMin: 10,
  repairMax: 20, repairEveryMs: 4 * 60 * 1000, nightlyHourUtc: 3, closedGraceMin: 10, pageLimit: 500, maxPages: 200, fillPage: 1000, fillPages: 50, dailyLimit: 3660, payQuietMin: 15, keepDiffs: 200,
  ingestStaleSec: 120, tol: 0.005, lineTol: 0.01, nightlyRps: 5, eventPage: 1000, eventPages: 10, runStaleSec: 120, now: () => Date.now()
};
const deps = {
  client: () => require('./client'),
  ingest: () => require('./ingest'),
  alert: (text, data) => require('../integrations').alert('risk', text, data)
};
function configure(o) { for (const [k, v] of Object.entries(o || {})) { if (k in deps) deps[k] = v; else opts[k] = v; } }

// ---------- helpers ----------
const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const usd = (v) => (num(v) === null ? '-' : '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const differ = (a, b) => num(a) === null || num(b) === null || Math.abs(num(a) - num(b)) > opts.tol;
const errText = (e) => String((e && ((e.code ? e.code + ': ' : '') + (e.message || ''))) || e || 'error').slice(0, 300);
const plural = (n, w) => n + ' ' + (n === 1 ? w : w.replace(/y$/, 'ie') + 's');
async function once(key) { return !!(await db.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', [key])); }
function say(text, data) { return Promise.resolve().then(() => deps.alert(text, data)).catch((e) => console.error('[pte reconcile] alert', e.message)); }
async function anyPte() { return !!(await db.one("SELECT 1 FROM trade_accounts WHERE engine='pte' LIMIT 1")); }
async function configured() { try { await deps.client().wsUrl(); return true; } catch (e) { return false; } }
const get = (path, query) => deps.client().call('GET', path, { as: PLATFORM_AS, query, read: true }).then((r) => r.data);

// Every account the engine shows us, by accountId (paged with after=)
async function engineAccounts(read = get) {
  const out = new Map(); let after = '';
  for (let i = 0; i < opts.maxPages; i++) {
    const page = await read('/v1/accounts', { limit: opts.pageLimit, after: after || undefined });
    if (!Array.isArray(page)) throw Object.assign(new Error('The trading engine sent an account list that is not a list.'), { code: 'BAD_RESPONSE' });
    for (const a of page) if (a && typeof a.accountId === 'string') out.set(a.accountId, a);
    if (page.length < opts.pageLimit) return out;
    after = page[page.length - 1].accountId;
  }
  throw Object.assign(new Error('More engine accounts than one check reads.'), { code: 'TOO_MANY' });
}
// Engine fills with sequence <= upto (newest first, paged with beforeSeq). null: more than fillPages pages (not compared).
async function engineFills(ext, upto, read = get) {
  if (!(upto > 0)) return 0;
  let n = 0; let before = upto + 1;
  for (let i = 0; i < opts.fillPages; i++) {
    const page = await read('/v1/accounts/' + ext + '/fills', { beforeSeq: before, limit: opts.fillPage });
    if (!Array.isArray(page)) throw Object.assign(new Error('The trading engine sent a fills list that is not a list.'), { code: 'BAD_RESPONSE' });
    for (const f of page) if (f && Number(f.sequence) <= upto) n++;
    if (page.length < opts.fillPage) return n;
    before = Math.min(...page.map((f) => Number(f.sequence)));
  }
  return null;
}

// ---------- stuck rows (database only) ----------
async function stuck() {
  const pays = await db.all(`SELECT x.id, x.ext_payout_id, x.ext_acct, x.status, x.amount, x.last_error, x.created_at, p.code, p.status AS pstatus
    FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id
    WHERE (x.status='sending' AND x.created_at < now() - make_interval(mins => $1))
       OR (x.status='review' AND p.status <> 'requested' AND GREATEST(p.approved_at, p.denied_at, x.created_at) < now() - make_interval(mins => $1))
    ORDER BY x.id LIMIT 200`, [opts.payStuckMin]);
  const provs = await db.all(`SELECT r.id, r.acct_id, r.ext_id, r.status, r.tries, r.last_error, r.created_at, t.fs_account
    FROM pte_provision r JOIN trade_accounts t ON t.id=r.acct_id
    WHERE r.status IN ('queued','pending') AND r.created_at < now() - make_interval(mins => $1) ORDER BY r.id LIMIT 200`, [opts.provStuckMin]);
  const fresh = [];
  for (const x of pays) {
    if (!(await once('pte.stuck.payout.' + x.id + '.' + x.status))) continue;
    const what = x.status === 'sending' ? 'has not reached the trading engine' : `was ${x.pstatus} here but the trading engine still has it in review`;
    fresh.push(`payout ${x.code} (${x.ext_payout_id} on ${x.ext_acct}, ${usd(x.amount)}) ${what}${x.last_error ? ': ' + String(x.last_error).slice(0, 160) : ''}`);
  }
  for (const r of provs) {
    if (!(await once('pte.stuck.provision.' + r.id + '.' + r.status))) continue;
    fresh.push(`account ${r.ext_id} (${r.fs_account || 'T' + r.acct_id}) is still ${r.status === 'pending' ? 'waiting for the engine to confirm it' : 'not created on the engine'} after ${plural(r.tries, 'try')}${r.last_error ? ': ' + String(r.last_error).slice(0, 160) : ''}`);
  }
  if (fresh.length) {
    await say(`:warning: Trading Engine: ${plural(fresh.length, 'item')} stuck. ${fresh.slice(0, 8).join('; ')}${fresh.length > 8 ? `; and ${fresh.length - 8} more` : ''}. Nothing was changed automatically.`,
      { engine: 'pte', check: 'stuck', payouts: pays.map((x) => x.code), accounts: provs.map((r) => r.ext_id) });
  }
  return { payouts: pays.length, provisioning: provs.length, alerted: fresh.length };
}

// ---------- ingest lag ----------
let stopped = false; let sleeper = null;
function sleep(ms) { return new Promise((resolve) => { const h = setTimeout(() => { sleeper = null; resolve(); }, ms); if (h.unref) h.unref(); sleeper = { h, resolve }; }); }
async function ingestLease() {
  const r = await db.one("SELECT v->>'at' AS at FROM kv WHERE k='pte.ingest'");
  const at = r && r.at ? Date.parse(r.at) : NaN;
  return Number.isFinite(at) && opts.now() - at < opts.ingestStaleSec * 1000;
}
function ingestNote(ext) {
  let st = null; try { st = deps.ingest().status(); } catch (e) { return ''; }
  if (!st || !st.leader) return '';
  const f = (st.failing || []).find((x) => x.id === ext); const h = (st.held || []).find((x) => x.id === ext); const r = (st.refused || []).find((x) => x.id === ext);
  return [f ? `failing ${plural(f.tries, 'time')}: ${String(f.error || '').slice(0, 120)}` : '', h ? `${plural(h.events, 'event')} held for a gap` : '', r ? `subscribe refused (${r.code})` : ''].filter(Boolean).join(', ');
}
const repairedAt = new Map(); // ext -> when a catch-up was last tried
// Read the journal for lagging accounts; sets l.healed on those now up to the engine's sequence
async function repair(lagging) {
  let tried = 0; let failing = new Set();
  try { failing = new Set(((deps.ingest().status() || {}).failing || []).map((x) => x.id)); } catch (e) { /* no status: try them all */ }
  for (const l of lagging) {
    if (stopped || tried >= opts.repairMax) break;
    if (failing.has(l.ext) || opts.now() - (repairedAt.get(l.ext) || -Infinity) < opts.repairEveryMs) continue;
    repairedAt.set(l.ext, opts.now()); tried++;
    try {
      const r = await deps.ingest().repair(l.ext);
      if (r && r.cursor >= l.engine) { l.healed = true; console.log(`[pte reconcile] ${l.ext}: caught up from the journal (${l.cursor} -> ${r.cursor})`); }
    } catch (e) { console.error('[pte reconcile] catch up', l.ext, errText(e)); }
  }
}
async function lagCheck() {
  const followed = await db.all(`SELECT id, ext_id, ext_seq, fs_account FROM trade_accounts WHERE engine='pte' AND ext_id IS NOT NULL
    AND (status <> 'closed' OR closed_at IS NULL OR closed_at > now() - make_interval(mins => $1)) ORDER BY id`, [opts.closedGraceMin]);
  if (!followed.length) return { followed: 0, behind: 0, lagging: 0 };
  if (!(await configured())) return { followed: followed.length, skipped: 'not configured' };
  const eng = await engineAccounts();
  const behind = followed.map((r) => ({ r, target: num((eng.get(r.ext_id) || {}).lastSequence) })).filter((x) => x.target !== null && x.target > Number(x.r.ext_seq));
  const out = { followed: followed.length, behind: behind.length, lagging: 0 };
  if (!behind.length) return out;
  await sleep(opts.lagGraceMs);
  if (stopped) return Object.assign(out, { stopped: true });
  const now = new Map((await db.all('SELECT ext_id, ext_seq FROM trade_accounts WHERE ext_id = ANY($1)', [behind.map((x) => x.r.ext_id)])).map((x) => [x.ext_id, Number(x.ext_seq)]));
  const lagging = behind.filter((x) => (now.get(x.r.ext_id) ?? 0) < x.target).map((x) => ({ ext: x.r.ext_id, fs: x.r.fs_account, cursor: now.get(x.r.ext_id) ?? 0, engine: x.target }));
  out.lagging = lagging.length; out.accounts = lagging;
  // the lease is read before the catch-up, which may hold it for a moment
  const up = lagging.length ? await ingestLease() : false;
  await repair(lagging);
  out.healed = lagging.filter((l) => l.healed).length;
  const fresh = [];
  for (const l of lagging) if (await once('pte.lag.' + l.ext + '.' + l.cursor)) fresh.push(l);
  if (fresh.length) {
    const behindStill = fresh.filter((l) => !l.healed).length;
    const after = behindStill ? `Balances, fills and rule results for ${behindStill === fresh.length ? 'these accounts' : behindStill + ' of them'} are out of date until it catches up.` : 'Read from the engine\'s journal: now up to date.';
    const who = up ? '' : ' No instance holds the ingester lease (pte.ingest): the ingester is not running.';
    await say(`:warning: Trading Engine: the mirror is more than ${Math.round(opts.lagGraceMs / 60000)} minutes behind on ${plural(fresh.length, 'account')}: ${fresh.slice(0, 8).map((l) => { const n = ingestNote(l.ext); return `${l.ext} (${l.fs || '-'}; applied ${l.cursor} of ${l.engine}${n ? '; ' + n : ''}${l.healed ? '; caught up now' : ''})`; }).join('; ')}${fresh.length > 8 ? `; and ${fresh.length - 8} more` : ''}.${who} ${after}`,
      { engine: 'pte', check: 'lag', accounts: fresh.map((l) => l.ext), ingester: up });
  }
  return out;
}

// ---------- nightly report ----------
const ACCT_STATUS = { ACTIVE: ['active', 'paused'], PAYOUT_REVIEW: ['active', 'paused'], PASSED: ['passed'], FAILED: ['breached'], CLOSED: ['closed'] };
const FS_PHASE = { ACTIVE: ['active', 'review'], PAYOUT_REVIEW: ['active', 'review'], PASSED: ['passed'], FAILED: ['breached', 'closed'], CLOSED: ['closed'] };
// a passed evaluation that moved on (a funded or next-phase account has it as parent_id) is closed at FundedSky and stays PASSED on
// the engine: that is a match, not a difference
const PASSED_MOVED_ON = ['closed'];
const PAY_STATUS = { review: ['REQUESTED'], approved: ['APPROVED'], rejected: ['REJECTED', null], failed: [null], sending: [null, 'REQUESTED'] };
// Severity of a difference: 'money' (balances, fees, funding, P&L, payouts), 'rule' (account rules, lines, status, day base, opening),
// 'info' (display only). Staff are alerted on money and rule differences and on failed reads, never on info alone.
const SEV_ORDER = { money: 0, rule: 1, info: 2 };
// Config fields by severity (the rest are 'rule'). The engine records a config with default values omitted (AccountConfigRecord):
// a field that is absent on one side and false, 0, empty or the documented default on the other is the same.
const CFG_MONEY = ['makerFeeRate', 'takerFeeRate', 'feePerContract', 'microFeePerContract', 'payoutsEnabled', 'profitShareRate', 'payoutRules', 'fundedPayout', 'feePolicy', 'fundingMode'];
const CFG_INFO = ['phase'];
const CFG_DEFAULTS = { drawdownType: 'STATIC', dailyLossAction: 'FAIL_ACCOUNT' };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const numLike = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()));
function unset(v, dflt) {
  if (v === undefined || v === null || v === false || v === '' || (numLike(v) && Number(v) === 0)) return true;
  if (dflt !== undefined && String(v) === String(dflt)) return true;
  return isObj(v) && Object.values(v).every((x) => unset(x));
}
function sameCfg(a, b, dflt) {
  if (unset(a, dflt) && unset(b, dflt)) return true;
  if (numLike(a) && numLike(b)) { const x = Number(a); const y = Number(b); return Math.abs(x - y) <= 1e-12 * Math.max(1, Math.abs(x)); }
  if (isObj(a) || isObj(b)) { const A = isObj(a) ? a : {}; const B = isObj(b) ? b : {}; return [...new Set([...Object.keys(A), ...Object.keys(B)])].every((k) => sameCfg(A[k], B[k])); }
  return JSON.stringify(a) === JSON.stringify(b);
}
// Account.effectiveConfig is the rules the engine runs, with every default written out (integration guide, "Default rules"). Expected:
// what we sent, and for a field we did not send, the documented default. EFF_RULES: fields that switch a rule or a charge on, so a value
// there that we never sent is a difference. Fields outside both lists that we did not send (schedule, maxOpenOrders, rulesVersion,
// defaultPolicies, usesOrderPolicy, microContractWeight ...) are the engine's own settings and are not judged.
const EFF_DEFAULTS = { drawdownType: 'STATIC', dailyLossAction: 'FAIL_ACCOUNT', fundingMode: 'VENUE', breachExecution: 'BOOK', marginMode: 'CROSS' };
const EFF_RULES = ['payoutsEnabled', 'profitShareRate', 'payoutRules', 'fundedPayout', 'feePerContract', 'microFeePerContract', 'feePolicy',
  'dailyLossRate', 'dailyLossAmount', 'maxDrawdownRate', 'maxDrawdownAmount', 'profitTargetRate', 'profitTargetAmount', 'trailingLockProfit', 'uncappedTrailing',
  'minTradingDays', 'inactivityDays', 'newsBlackoutSeconds', 'consistencyRate', 'shortHold', 'maxContracts', 'maxContractsBeforePayout', 'maxDepthShare',
  'maxPositionNotional', 'stalePriceGuard', 'advancedTrading', 'tradingProfile', 'orderPolicy', 'programPolicy', 'entryPolicy', 'behaviorPolicy', 'competitionWindow'];
// Blocks where a value added inside them is judged too; in the others only what we sent is compared (the engine fills in the rest)
const EFF_WHOLE = ['schedule', 'payoutRules'];
// sent is held: every field we sent, at any depth. Lists of ids compare in any order, lists of markets by instrumentId.
function covers(sent, held, dflt) {
  if (unset(sent, dflt) && unset(held, dflt)) return true;
  if (Array.isArray(sent)) {
    if (!Array.isArray(held) || held.length !== sent.length) return false;
    if (sent.every((x) => !isObj(x))) return JSON.stringify(sent.map(String).sort()) === JSON.stringify(held.map(String).sort());
    return sent.every((x, i) => covers(x, x && x.instrumentId ? held.find((h) => h && h.instrumentId === x.instrumentId) : held[i]));
  }
  if (isObj(sent)) return isObj(held) && Object.keys(sent).every((k) => covers(sent[k], held[k]));
  return sameCfg(sent, held, dflt);
}
// -> [{ key, sent, held }] where the rules the engine runs differ from what we expect
function effectiveDiffs(sent, eff) {
  const out = [];
  for (const k of [...new Set([...Object.keys(sent), ...EFF_RULES, ...Object.keys(EFF_DEFAULTS)])].sort()) {
    const dflt = EFF_DEFAULTS[k];
    const same = sent[k] === undefined ? unset(eff[k], dflt) : EFF_WHOLE.includes(k) ? sameCfg(sent[k], eff[k], dflt) : covers(sent[k], eff[k], dflt);
    if (!same) out.push({ key: k, sent: sent[k], held: eff[k] });
  }
  return out;
}
// lifetime (stats) or one day (daily): what the balance moved by, from its parts; null when the engine does not send them all
function balanceParts(x) {
  const [n, a, p, c] = ['netPnlWithFunding', 'balanceAdjustments', 'payoutDebits', 'balanceChange'].map((k) => num(x && x[k]));
  return [n, a, p, c].includes(null) ? null : { want: r8(n + a - p), got: c };
}
const show = (v) => (v === undefined || v === null ? null : isObj(v) || Array.isArray(v) ? JSON.stringify(v).slice(0, 200) : v);
const r2 = (v) => Math.round(Number(v) * 100) / 100;
const r8 = (v) => Math.round(Number(v) * 1e8) / 1e8;
const utcStart = (ms) => Date.parse(new Date(ms).toISOString().slice(0, 10) + 'T00:00:00Z');
const iso = (v) => (v ? new Date(v).toISOString() : null);

// The day base our ingester should hold, worked out from the engine's journal in the way server/pte/ingest.js applies it:
// max(startOfDayBalance, startOfDayEquity) at the newest DAY_ROLLED (or initialBalance at ACCOUNT_CREATED when the account never
// rolled), moved by every balance adjustment and payout approved after it (shiftDay). evs: ascending, from that event to lastSequence.
function dayBaseFrom(evs) {
  let base = null; let bal = null; let shift = 0; let at = null;
  for (const ev of evs) {
    const d = isObj(ev.data) ? ev.data : {};
    switch (ev.type) {
      case 'DAY_ROLLED': {
        const eq = num(d.startOfDayEquity); const b = num(d.startOfDayBalance); if (eq === null && b === null) break;
        base = Math.max(eq !== null ? eq : b, b !== null ? b : eq); bal = b !== null ? b : eq; shift = 0; at = num(ev.tsUs) !== null ? new Date(Math.floor(num(ev.tsUs) / 1000)) : null;
        break;
      }
      case 'ACCOUNT_CREATED': if (base === null && num(d.initialBalance) !== null) { base = num(d.initialBalance); bal = base; at = num(ev.tsUs) !== null ? new Date(Math.floor(num(ev.tsUs) / 1000)) : null; } break;
      case 'FILLED': if (bal !== null) bal = num(d.balanceAfter) !== null ? num(d.balanceAfter) : bal + (num(d.realizedPnl) || 0) - (num(d.fee) || 0); break;
      case 'FUNDING_APPLIED': if (bal !== null && num(d.amount) !== null) bal += num(d.amount); break;
      case 'BALANCE_ADJUSTED': { const a = num(d.amount); if (a === null) break; shift += a; if (bal !== null) bal = num(d.balanceAfter) !== null ? num(d.balanceAfter) : bal + a; break; }
      case 'PAYOUT_APPROVED': if (bal !== null && num(d.balanceAfter) !== null) { shift += num(d.balanceAfter) - bal; bal = num(d.balanceAfter); } break;
      case 'PHASE_PASSED': if (num(d.balance) !== null) bal = num(d.balance); break;
      default: break;
    }
  }
  return base === null ? null : { value: r8(base + shift), at };
}

// Nightly engine reads share the platform's request bucket with market data a viewer waits for, so they go at 'bulk' priority and
// at most opts.nightlyRps a second (well inside the engine's 20 a second per subject). A local "waited too long for a slot" is retried.
let paceNext = 0;
async function pace() {
  const gap = 1000 / Math.max(0.1, opts.nightlyRps); const now = Date.now(); const wait = paceNext - now;
  paceNext = Math.max(now, paceNext) + gap;
  if (wait > 0) await new Promise((r) => { const h = setTimeout(r, wait); if (h.unref) h.unref(); });
}
async function nget(path, query) {
  for (let i = 0; ; i++) {
    await pace();
    try { return (await deps.client().call('GET', path, { as: PLATFORM_AS, query, read: true, prio: 'bulk' })).data; } catch (e) {
      if (!(e && e.code === 'RATE_LIMITED') || i >= 2) throw e;
      await new Promise((r) => { const h = setTimeout(r, 1000); if (h.unref) h.unref(); });
    }
  }
}
// The newest DAY_ROLLED at or before `last` and every event after it, read back from `last` a page at a time (at most eventPages).
// moved: the engine has events after `last` (the account traded during the check, so figures read now are not at our cursor).
async function sinceRoll(ext, last) {
  const P = opts.eventPage; let evs = []; let moved = false; let hi = last;
  for (let i = 0; i < opts.eventPages && hi > 0; i++) {
    // the first page reaches one past `last`, so it also tells whether the account moved
    const after = i === 0 ? Math.max(0, last - P + 1) : Math.max(0, hi - P);
    const page = await nget('/v1/accounts/' + ext + '/events', { afterSeq: after, limit: P });
    if (!Array.isArray(page)) throw Object.assign(new Error('The trading engine sent an events list that is not a list.'), { code: 'BAD_RESPONSE' });
    if (page.some((e) => e && Number(e.sequence) > last)) moved = true;
    const win = page.filter((e) => e && Number(e.sequence) > after && Number(e.sequence) <= hi);
    evs = win.concat(evs);
    const k = evs.map((e) => e.type).lastIndexOf('DAY_ROLLED');
    if (k >= 0) return { evs: evs.slice(k), moved, complete: true };
    if (after === 0) return { evs, moved, complete: true };
    hi = after;
  }
  return { evs: null, moved, complete: false };
}

// Every per-account figure compared, for Back Office and lane C (report shape in the file header)
async function compare(L, meta) {
  const t0 = opts.now();
  const rep = { at: new Date(t0).toISOString(), trigger: meta.trigger, by: meta.by || null, accounts: 0, compared: 0, engineAccounts: null, behind: [], diffs: [], provisioning: [], payouts: {}, deadDeliveries: null, errors: [], notes: [] };
  const diff = (base, field, severity, what, ours, engine) => { rep.diffs.push({ ext: base.ext || null, fs: base.fs || null, field, severity, what, ours: ours === undefined ? null : ours, engine: engine === undefined ? null : engine }); };
  const G = { ext: null, fs: null };
  // our side first (the engine can then only be ahead of it); the mirror's sums are read in the same statement as the cursor
  const ours = await db.all(`SELECT t.id, t.ext_id, t.fs_account, t.status, t.balance, t.start_balance, t.ext_seq, t.ext_status, t.closed_at, t.ext_cfg, t.rules,
      t.day_start_equity, t.day_start_at, a.phase, a.balance AS fs_balance, a.floor AS fs_floor, a.days_traded AS fs_days,
      (SELECT count(*)::int FROM trade_fills f WHERE f.acct_id=t.id AND f.ext_seq IS NOT NULL) AS fills,
      (SELECT COALESCE(sum(f.fee),0) FROM trade_fills f WHERE f.acct_id=t.id AND f.ext_seq IS NOT NULL) AS fees,
      (SELECT COALESCE(sum(f.realized),0) FROM trade_fills f WHERE f.acct_id=t.id AND f.ext_seq IS NOT NULL) AS realized,
      (SELECT COALESCE(sum(d.funding),0) FROM trade_days d WHERE d.acct_id=t.id) AS funding,
      (SELECT count(*)::int FROM trade_days d WHERE d.acct_id=t.id AND d.trades > 0) AS days,
      (SELECT array_agg(DISTINCT to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')) FROM trade_fills f WHERE f.acct_id=t.id AND f.ext_seq IS NOT NULL) AS fill_dates,
      EXISTS (SELECT 1 FROM accounts k WHERE k.parent_id=a.id) AS kid
    FROM trade_accounts t LEFT JOIN accounts a ON a.id=t.fs_account WHERE t.engine='pte' ORDER BY t.id`);
  const pays = await db.all(`SELECT x.id, x.acct_id, x.ext_acct, x.ext_payout_id, x.status, x.amount, x.created_at, x.updated_at, p.code, p.status AS pstatus
    FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id ORDER BY x.id`);
  rep.provisioning = (await db.all(`SELECT r.ext_id, r.status, r.tries, r.last_error, r.created_at, t.fs_account FROM pte_provision r JOIN trade_accounts t ON t.id=r.acct_id
    WHERE r.status='failed' OR (r.status IN ('queued','pending') AND r.created_at < now() - make_interval(mins => $1)) ORDER BY r.id LIMIT 200`, [opts.provStuckMin]))
    .map((r) => ({ ext: r.ext_id, fs: r.fs_account, status: r.status, tries: r.tries, error: r.last_error ? String(r.last_error).slice(0, 200) : null, since: r.created_at }));
  for (const p of rep.provisioning) diff(p, 'provisioning', 'rule', p.status === 'failed' ? 'provisioning failed' : 'provisioning late', p.status, null);
  rep.accounts = ours.length;
  const quiet = (x) => opts.now() - new Date(x.updated_at).getTime() > opts.payQuietMin * 60000;
  rep.payouts.ours = {
    review: pays.filter((x) => x.status === 'review').length,
    approved: pays.filter((x) => x.status === 'approved').length,
    approvedAmount: Math.round(pays.filter((x) => x.status === 'approved').reduce((s, x) => s + Number(x.amount), 0) * 100) / 100,
    approvedUnpaid: pays.filter((x) => x.status === 'approved' && ['approved', 'failed'].includes(x.pstatus)).length
  };

  // the dashboard's copy (accounts, written by bridge.mirror in the ingest transaction) against the mirror (trade_accounts):
  // database only, so it runs for every account, behind or not, engine readable or not
  for (const r of ours) {
    if (!r.fs_account || r.fs_balance == null) continue;
    const base = { ext: r.ext_id, fs: r.fs_account };
    if (r2(r.fs_balance) !== r2(r.balance)) diff(base, 'dashboard.balance', 'money', 'dashboard balance differs from the mirror', r2(r.fs_balance), r2(r.balance));
    const line = isObj(r.rules) && isObj(r.rules.lines) ? num(r.rules.lines.max) : null;
    if (line !== null && r2(r.fs_floor) !== r2(line)) diff(base, 'dashboard.floor', 'rule', 'dashboard max loss line differs from the mirror', r2(r.fs_floor), r2(line));
    if (Number(r.fs_days) !== Number(r.days)) diff(base, 'dashboard.tradingDays', minDays(r) ? 'rule' : 'info', 'dashboard trading days differ from the mirror', Number(r.fs_days), Number(r.days));
  }
  if (!ours.length) { rep.notes.push('No engine accounts at FundedSky, so the engine was not read.'); return finish(rep, t0); }

  if (!(await configured())) { rep.errors.push('The trading engine is not configured (Settings > Integrations), so only FundedSky\'s side was read.'); return finish(rep, t0); }
  let eng;
  try { eng = await engineAccounts(nget); } catch (e) { rep.errors.push('Engine accounts: ' + errText(e)); return finish(rep, t0); }
  rep.engineAccounts = eng.size;
  const known = new Set(ours.map((r) => r.ext_id).filter(Boolean));
  for (const id of eng.keys()) if (!known.has(id)) diff({ ext: id }, 'account', 'rule', 'on the engine but not at FundedSky', null, eng.get(id).status);

  const byAcct = new Map(); for (const x of pays) { if (!byAcct.has(String(x.acct_id))) byAcct.set(String(x.acct_id), []); byAcct.get(String(x.acct_id)).push(x); }
  const today0 = utcStart(opts.now());
  for (const r of ours) {
    if (stopped || (L && L.lost)) { rep.errors.push('The check stopped before every account was compared (server stopping or the run lease was lost).'); break; }
    const base = { ext: r.ext_id, fs: r.fs_account };
    if (!r.ext_id) { diff(base, 'extId', 'rule', 'no engine account id', r.status, null); continue; }
    const e = eng.get(r.ext_id);
    if (!e) { if (r.status !== 'provisioning') diff(base, 'account', 'rule', 'missing on the engine', r.status, null); continue; }
    const cursor = Number(r.ext_seq) || 0; const last = num(e.lastSequence);
    if (last === null) { diff(base, 'lastSequence', 'rule', 'engine sent no lastSequence', cursor, null); continue; }
    if (cursor > last) { diff(base, 'cursor', 'rule', 'our cursor is ahead of the engine', cursor, last); continue; }
    if (cursor < last) {
      const closedLong = r.status === 'closed' && r.closed_at && opts.now() - new Date(r.closed_at).getTime() > opts.closedGraceMin * 60000;
      if (closedLong) diff(base, 'cursor', 'money', 'closed here with engine events not applied (no longer followed)', cursor, last);
      else rep.behind.push({ ext: r.ext_id, fs: r.fs_account, cursor, engine: last });
      continue;
    }
    // per-account figures read now (stats, events) are compared only when the account did not move during the check
    let stats = null; let daily = null; let roll = null;
    try { stats = await nget('/v1/accounts/' + r.ext_id + '/stats'); if (!isObj(stats)) { stats = null; rep.errors.push(`Stats on ${r.ext_id}: not an object.`); } } catch (err) { rep.errors.push(`Stats on ${r.ext_id}: ${errText(err)}`); }
    try { daily = await nget('/v1/accounts/' + r.ext_id + '/daily', { includeInactive: true, limit: opts.dailyLimit }); if (!Array.isArray(daily)) { daily = null; rep.errors.push(`Daily results on ${r.ext_id}: not a list.`); } } catch (err) { rep.errors.push(`Daily results on ${r.ext_id}: ${errText(err)}`); }
    try { roll = await sinceRoll(r.ext_id, last); } catch (err) { rep.errors.push(`Events on ${r.ext_id}: ${errText(err)}`); }
    if (roll && roll.moved) { rep.behind.push({ ext: r.ext_id, fs: r.fs_account, cursor, engine: last, moved: true }); continue; }
    rep.compared++;
    const movedOn = e.status === 'PASSED' && !!r.kid;
    const trading = ['active', 'paused'].includes(r.status);
    if (!(ACCT_STATUS[e.status] || []).includes(r.status) && !(movedOn && PASSED_MOVED_ON.includes(r.status))) diff(base, 'status', 'rule', 'status', r.status, e.status);
    if (r.ext_status !== e.status) diff(base, 'extStatus', 'rule', 'engine status we recorded', r.ext_status, e.status);
    if (r.fs_account && r.phase && !(FS_PHASE[e.status] || []).includes(r.phase) && !(movedOn && PASSED_MOVED_ON.includes(r.phase))) diff(base, 'phase', 'rule', 'account phase', r.phase, e.status);
    if (differ(r.balance, e.balance)) diff(base, 'balance', 'money', 'balance', num(r.balance), num(e.balance));
    // equity: ours is the engine's live figure while the account trades (pte/live.js); once it does not, the closed balance is shown
    // as equity, so the engine must hold no positions and its equity must be that balance
    if (!trading) {
      const open = (Array.isArray(e.positions) ? e.positions : []).filter((p) => p && num(p.qty)).length;
      if (open) diff(base, 'positions', 'money', `open positions on the engine on an account that is ${r.status} here`, 0, open);
      else if (num(e.equity) !== null && differ(r.balance, e.equity)) diff(base, 'equity', 'money', `engine equity differs from the closed balance shown (account ${r.status} here)`, num(r.balance), num(e.equity));
    }

    // the rules the engine runs against the config we sent (ext_cfg): effectiveConfig when the engine gives it, else the stored config
    const eff = isObj(e.effectiveConfig) ? e.effectiveConfig : null;
    const held = eff || (isObj(e.config) ? e.config : null); const sent = isObj(r.ext_cfg) ? r.ext_cfg : null;
    if (e.effectiveConfig === null) diff(base, 'config', 'rule', 'engine cannot read this account\'s rules (effectiveConfig is empty)', sent ? 'sent' : null, null);
    else if (!sent) diff(base, 'config', 'info', 'no engine config recorded here (ext_cfg)', null, held ? 'held' : null);
    else if (!held) diff(base, 'config', 'rule', 'engine sent no config', 'sent', null);
    else {
      const found = eff ? effectiveDiffs(sent, eff) : [...new Set([...Object.keys(sent), ...Object.keys(held)])].sort()
        .filter((k) => !sameCfg(sent[k], held[k], CFG_DEFAULTS[k])).map((k) => ({ key: k, sent: sent[k], held: held[k] }));
      for (const x of found) diff(base, 'config.' + x.key, CFG_MONEY.includes(x.key) ? 'money' : CFG_INFO.includes(x.key) ? 'info' : 'rule', `engine config ${x.key}${x.sent === undefined ? ' (not sent by FundedSky)' : ''}`, show(x.sent), show(x.held));
    }
    // the bases our lines are worked out from (ingest rules.pte) and the lines themselves, from the config the engine holds
    const S = isObj(r.rules) ? r.rules : {}; const P = isObj(S.pte) ? S.pte : {};
    const ib = num(e.initialBalance); const lb = num(e.limitBase); const c = held || sent || {};
    const ourIb = num(P.initial) !== null ? num(P.initial) : num(r.start_balance); const ourLb = num(P.limitBase) !== null ? num(P.limitBase) : num(r.start_balance);
    if (ib !== null && differ(ourIb, ib)) diff(base, 'initialBalance', 'rule', 'initial balance (profit baseline)', ourIb, ib);
    if (lb !== null && differ(ourLb, lb)) diff(base, 'limitBase', 'rule', 'limit base (rule rates apply to it)', ourLb, lb);
    const lines = isObj(S.lines) ? S.lines : {};
    if (num(c.profitTargetRate) !== null && ib !== null && lb !== null && num(lines.target) !== null) {
      const want = r8(ib + num(c.profitTargetRate) * lb);
      if (Math.abs(num(lines.target) - want) > opts.lineTol) diff(base, 'lines.target', 'rule', 'profit target line', num(lines.target), want);
    }
    if (num(c.maxDrawdownRate) !== null && (c.drawdownType || 'STATIC') === 'STATIC' && ib !== null && lb !== null && num(lines.max) !== null) {
      const want = r8(ib - num(c.maxDrawdownRate) * lb);
      if (Math.abs(num(lines.max) - want) > opts.lineTol) diff(base, 'lines.max', 'rule', 'max loss line (static)', num(lines.max), want);
    }
    // the day base (Daily Loss Left) against the engine's newest day roll, and that it moved today
    if (roll && !roll.complete) rep.errors.push(`Day start on ${r.ext_id}: more than ${opts.eventPages * opts.eventPage} events since the last day roll, not checked.`);
    else if (roll) {
      const want = dayBaseFrom(roll.evs);
      if (want && differ(r.day_start_equity, want.value)) diff(base, 'dayStartEquity', 'rule', 'day start equity (daily loss base)', num(r.day_start_equity), want.value);
      if (trading && (!r.day_start_at || new Date(r.day_start_at).getTime() < today0)) diff(base, 'dayStartAt', 'rule', 'day start not moved today (Daily Loss Left uses an old base)', iso(r.day_start_at), want && want.at ? iso(want.at) : null);
    }
    // trading days, fees, funding and realized P&L against the engine's statistics and daily results. A trading day is a UTC day
    // with a fill; funding, adjustment and payout days without one do not count. The daily results are compared date by date with
    // the UTC dates of our fills, the statistics' count with the days the rules count here (trade_days).
    const filled = daily ? daily.filter((d) => d && num(d.fills) > 0).map((d) => String(d.date)) : null;
    const ourDates = r.fill_dates || [];
    const dates = filled === null ? [] : filled.filter((d) => !ourDates.includes(d)).concat(ourDates.filter((d) => !filled.includes(d))).sort();
    const byStats = stats ? num(stats.tradingDays) : null; const offStats = byStats !== null && byStats !== Number(r.days);
    if (dates.length || offStats) {
      diff(base, 'tradingDays', minDays(r) ? 'rule' : 'info', `trading days${dates.length ? ` (differ on ${dates.slice(0, 5).join(', ')}${dates.length > 5 ? ' and more' : ''})` : ''}`,
        offStats ? Number(r.days) : ourDates.length, offStats ? byStats : filled.length);
    }
    if (stats) {
      if (num(stats.fees) !== null && differ(r.fees, stats.fees)) diff(base, 'fees', 'money', 'fees (all time)', r8(r.fees), num(stats.fees));
      if (num(stats.funding) !== null && differ(r.funding, stats.funding)) diff(base, 'funding', 'money', 'funding (all time)', r8(r.funding), num(stats.funding));
      // realized P&L before fees; an engine that does not send it: grossProfit - grossLoss (grossLoss read as a size, either sign)
      const real = num(stats.realizedPnl) !== null ? r8(stats.realizedPnl) : num(stats.grossProfit) !== null && num(stats.grossLoss) !== null ? r8(num(stats.grossProfit) - Math.abs(num(stats.grossLoss))) : null;
      if (real !== null && differ(r.realized, real)) diff(base, 'realized', 'money', 'realized P&L (all time, before fees)', r8(r.realized), real);
    }
    // the engine's own sums
    const total = stats ? balanceParts(stats) : null;
    if (total) {
      if (differ(total.got, total.want)) diff(base, 'stats.balanceChange', 'money', 'engine balance change does not add up (net with funding + adjustments - payouts)', total.want, total.got);
      if (ib !== null && num(e.balance) !== null && differ(ib + total.got, e.balance)) diff(base, 'balanceChange', 'money', 'engine balance is not its initial balance plus its balance change', r8(ib + total.got), num(e.balance));
    }
    if (daily) {
      const parts = daily.map((d) => ({ date: d && d.date, p: balanceParts(d) }));
      const off = parts.filter((x) => x.p && differ(x.p.got, x.p.want));
      if (off.length) diff(base, 'daily.balanceChange', 'money', `engine daily balance change does not add up on ${off.slice(0, 5).map((x) => x.date).join(', ')}${off.length > 5 ? ' and more' : ''}`, off[0].p.want, off[0].p.got);
      if (total && daily.length < opts.dailyLimit && parts.every((x) => x.p)) {
        const summed = r8(parts.reduce((s, x) => s + x.p.got, 0));
        if (differ(summed, total.got)) diff(base, 'daily.total', 'money', 'engine days do not add up to its lifetime balance change', summed, total.got);
      }
    }
    try {
      const n = await engineFills(r.ext_id, cursor, nget);
      if (n === null) rep.errors.push(`Fills on ${r.ext_id}: too many to count in one check.`);
      else if (n !== r.fills) diff(base, 'fills', 'money', 'fills count', r.fills, n);
    } catch (err) { rep.errors.push(`Fills on ${r.ext_id}: ${errText(err)}`); }
    // payouts on this account, by payoutId
    const mine = byAcct.get(String(r.id)) || [];
    if (!mine.length && e.status !== 'PAYOUT_REVIEW') continue;
    let list;
    try { list = await nget('/v1/accounts/' + r.ext_id + '/payouts'); } catch (err) { rep.errors.push(`Payouts on ${r.ext_id}: ${errText(err)}`); continue; }
    const theirs = new Map((Array.isArray(list) ? list : []).filter((p) => p && typeof p.payoutId === 'string').map((p) => [p.payoutId, p]));
    for (const x of mine) {
      const p = theirs.get(x.ext_payout_id) || null; theirs.delete(x.ext_payout_id);
      if (!quiet(x)) continue;
      if (!(PAY_STATUS[x.status] || []).includes(p ? p.status : null)) diff(base, 'payout.status', 'money', `payout ${x.code} status`, x.status + ' (' + x.pstatus + ')', p ? p.status : 'none');
      else if (p && differ(x.amount, p.profit)) diff(base, 'payout.amount', 'money', `payout ${x.code} amount`, num(x.amount), num(p.profit));
    }
    for (const p of theirs.values()) diff(base, 'payout', 'money', `payout ${p.payoutId} on the engine but not at FundedSky`, null, p.status);
  }

  // tenant-wide: the review queue, liabilities, dead webhook deliveries
  try {
    const pending = await nget('/v1/payouts/pending', { limit: 1000 });
    const mineIds = new Set(pays.map((x) => x.ext_payout_id));
    rep.payouts.enginePending = Array.isArray(pending) ? pending.length : null;
    for (const p of Array.isArray(pending) ? pending : []) if (!mineIds.has(p.payoutId)) diff({ ext: p.accountId }, 'payout', 'money', `pending payout ${p.payoutId} not requested by FundedSky`, null, 'REQUESTED');
  } catch (e) { rep.errors.push('Pending payouts: ' + errText(e)); }
  try {
    const Lb = await nget('/v1/reports/liabilities');
    const a = (Lb && Lb.approved) || {}; const q = (Lb && Lb.requested) || {};
    rep.payouts.engine = { requested: num(q.count), approved: num(a.count), approvedAmount: num(a.profit) };
    if (num(a.count) !== rep.payouts.ours.approved || differ(a.profit, rep.payouts.ours.approvedAmount)) diff(G, 'payouts.approved', 'money', 'approved payouts (all time, count and amount)', `${rep.payouts.ours.approved} / ${usd(rep.payouts.ours.approvedAmount)}`, `${num(a.count)} / ${usd(a.profit)}`);
    if (num(q.count) !== rep.payouts.ours.review) diff(G, 'payouts.review', 'money', 'payouts in engine review', rep.payouts.ours.review, num(q.count));
  } catch (e) { rep.errors.push('Liabilities: ' + errText(e)); }
  try {
    const dead = await nget('/v1/webhook/deliveries', { status: 'dead', limit: 500 });
    rep.deadDeliveries = Array.isArray(dead) ? dead.length : null;
    if (rep.deadDeliveries) diff(G, 'webhooks.dead', 'rule', 'dead webhook deliveries (Trading Engine page: Redrive)', null, rep.deadDeliveries);
  } catch (e) { rep.errors.push('Webhook deliveries: ' + errText(e)); }
  return finish(rep, t0);
}
// a minimum number of trading days is a rule on this account (configFor sends none for perps plans: display only)
function minDays(r) { const c = isObj(r.ext_cfg) ? r.ext_cfg : {}; return num(c.minTradingDays) > 0 || num((isObj(r.rules) ? r.rules : {}).minDays) > 0; }

async function finish(rep, t0) {
  rep.tookMs = opts.now() - t0;
  rep.diffCount = rep.diffs.length;
  rep.severity = { money: 0, rule: 0, info: 0 };
  for (const d of rep.diffs) rep.severity[d.severity] = (rep.severity[d.severity] || 0) + 1;
  // money first, then rule, then info (stable), so the kept list and the alert lead with what matters
  rep.diffs = rep.diffs.map((d, i) => [d, i]).sort((x, y) => (SEV_ORDER[x[0].severity] - SEV_ORDER[y[0].severity]) || x[1] - y[1]).map((x) => x[0]);
  if (rep.diffs.length > opts.keepDiffs) rep.diffs = rep.diffs.slice(0, opts.keepDiffs);
  const loud = rep.severity.money + rep.severity.rule;
  rep.ok = !loud && !rep.errors.length;
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now()', [REPORT_KEY, JSON.stringify(rep)]);
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES($1,'pte.reconcile','pte',$2)", [rep.by, JSON.stringify({ engine: 'pte', trigger: rep.trigger, accounts: rep.accounts, compared: rep.compared, behind: rep.behind.length, diffs: rep.diffCount, money: rep.severity.money, rule: rep.severity.rule, info: rep.severity.info, errors: rep.errors.length })]);
  if (!rep.ok) {
    // the same differences and failed reads are alerted once a UTC day (a staff Run Check Now pressed again does not repeat it)
    const sig = crypto.createHash('sha256').update(JSON.stringify([rep.diffs.filter((d) => d.severity !== 'info').map((d) => [d.ext, d.field, d.what, d.ours, d.engine]), rep.errors])).digest('hex').slice(0, 24);
    if (await once('pte.reconcile.alert.' + utcDay(opts.now()) + '.' + sig)) {
      const first = rep.diffs.filter((d) => d.severity !== 'info').slice(0, 6).map((d) => `${d.ext || 'engine'}: ${d.what} [${d.severity}] (ours ${d.ours == null ? 'none' : d.ours}, engine ${d.engine == null ? 'none' : d.engine})`);
      const who = rep.trigger === 'manual' ? 'check (Run Check Now)' : 'nightly check';
      await say(`:mag: Trading Engine ${who}: ${plural(loud, 'difference')}${rep.errors.length ? ` and ${plural(rep.errors.length, 'read')} that failed (${rep.errors.slice(0, 2).join('; ')})` : ''}${first.length ? '. ' + first.join('; ') : ''}${loud > 6 ? `; and ${loud - 6} more` : ''}. Full report: Back Office > Trading Engine. Nothing was changed automatically.`,
        { engine: 'pte', check: rep.trigger, diffs: loud, money: rep.severity.money, rule: rep.severity.rule, errors: rep.errors.length });
    }
  }
  return rep;
}
async function report() { const r = await db.one('SELECT v FROM kv WHERE k=$1', [REPORT_KEY]); return r ? r.v : null; }

// One report run at a time across instances (lease pte.reconcile.run, heartbeat while it works, given back at the end), whether the
// nightly tick or a staff Run Check Now started it. -> the report, or null when another run holds the lease.
async function guarded(meta) {
  const L = await require('../lease').acquire(RUN_KEY, { staleSec: opts.runStaleSec, maxSec: 3 * 3600 });
  if (!L) return null;
  try { return await compare(L, meta); } finally { await L.release(); }
}
// The nightly report -> report, or { skipped: 'running elsewhere' }
async function nightly() { return (await guarded({ trigger: 'nightly' })) || { skipped: 'running elsewhere' }; }
// Run Check Now (Back Office): the same run under the same lease, at once.
//   -> { ran: true, report }                        report as stored in kv pte.reconcile.report
//   -> { ran: false, busy: true, report: <last> }   another run is going (the last stored report, or null)
// With no engine account it reads nothing from the engine (a few database reads, then a report with accounts 0).
async function runNow(o = {}) {
  const by = Number.isInteger(o.by) && o.by > 0 ? o.by : null;
  const rep = await guarded({ trigger: 'manual', by });
  return rep ? { ran: true, report: rep } : { ran: false, busy: true, report: await report() };
}

// ---------- schedule ----------
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
let current = null; let timers = [];
async function tick() {
  if (stopped) return { skipped: 'stopped' };
  if (!(await anyPte())) return { skipped: 'no engine accounts' };
  const L = await require('../lease').acquire(LEASE_KEY, { staleSec: opts.leaseStaleSec, maxSec: 3 * 3600 });
  if (!L) return { skipped: 'running elsewhere' };
  const out = {};
  try {
    try { out.stuck = await stuck(); } catch (e) { console.error('[pte reconcile] stuck', errText(e)); }
    try { out.lag = await lagCheck(); } catch (e) { console.error('[pte reconcile] lag', errText(e)); out.lag = { error: errText(e) }; }
    const now = opts.now();
    const dayKey = 'pte.reconcile.' + utcDay(now);
    if (!stopped && new Date(now).getUTCHours() >= opts.nightlyHourUtc && await once(dayKey)) {
      try {
        out.nightly = await nightly();
        // a staff Run Check Now holds the run lease: give the day back so the next tick runs the nightly
        if (out.nightly && out.nightly.skipped) await db.q('DELETE FROM auto_sent WHERE key=$1', [dayKey]);
      } catch (e) { console.error('[pte reconcile] nightly', errText(e)); await say(`:warning: Trading Engine nightly check could not finish: ${errText(e)}.`, { engine: 'pte', check: 'nightly' }); }
    }
  } finally { await L.release({ keep: true }); }
  return out;
}
function run() { if (current || stopped) return current; current = db.job(tick).catch((e) => console.error('[pte reconcile]', errText(e))).finally(() => { current = null; }); return current; }
function start() {
  if (timers.length) return;
  stopped = false;
  // The interval starts with the first run, not at boot: two runs closer than leaseStaleSec would have the second one refused.
  const keep = (h) => { if (h.unref) h.unref(); timers.push(h); };
  keep(setTimeout(() => { keep(setInterval(run, opts.everyMs)); run(); }, opts.firstMs));
}
function stop() {
  stopped = true; timers.forEach((h) => clearTimeout(h)); timers = [];
  if (sleeper) { clearTimeout(sleeper.h); const s = sleeper; sleeper = null; s.resolve(); }
  return (current || Promise.resolve()).catch(() => {});
}
function _reset() { stopped = false; }

module.exports = { start, stop, tick, run, stuck, lagCheck, nightly, runNow, report, configure, opts, REPORT_KEY, LEASE_KEY, RUN_KEY, _reset, _dayBaseFrom: dayBaseFrom, _sameCfg: sameCfg, effectiveDiffs };

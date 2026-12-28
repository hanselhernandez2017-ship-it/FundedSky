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
//   nightly()    once a UTC day after 03:00 (auto_sent pte.reconcile.<day>): per PTE account, our mirror vs the engine:
//                status (trade_accounts.status, ext_status, accounts.phase), balance, cursor, fills count (engine fills up to our
//                cursor vs our mirrored trade_fills) and payouts (per payoutId: status and amount); the engine's pending payouts and
//                liabilities totals against ours; engine accounts we do not know; dead webhook deliveries; provisioning rows that
//                are late or failed. The report goes to kv pte.reconcile.report (Back Office), an audit row pte.reconcile, and a
//                'risk' alert when anything differs or a read failed.
// Fields that move with every event (status, balance, fills) are compared only when our cursor equals the engine's lastSequence, so
// a busy account is reported as "behind", not as a difference. Our side is read before the engine's, so the engine can only be ahead.
//
// Off (nothing read, nothing written) while there is no engine 'pte' trade account. Without a configured integration only the
// database checks run, and the nightly report says the engine could not be read.
//
// Contracts: start() / stop() (server/automations.js), tick(), stuck(), lagCheck(), nightly(), report() (kv, for Back Office),
// configure(o) for tests.

const db = require('../db');
const ids = require('./ids');

const PLATFORM_AS = { role: 'platform', subject: ids.PLATFORM };
const REPORT_KEY = 'pte.reconcile.report';
const LEASE_KEY = 'pte.reconcile';
const opts = {
  everyMs: 5 * 60 * 1000, firstMs: 60 * 1000, leaseStaleSec: 280, lagGraceMs: 120 * 1000, payStuckMin: 15, provStuckMin: 10,
  repairMax: 20, repairEveryMs: 4 * 60 * 1000, nightlyHourUtc: 3, closedGraceMin: 10, pageLimit: 500, maxPages: 200, fillPage: 1000, fillPages: 50, payQuietMin: 15, keepDiffs: 200,
  ingestStaleSec: 120, tol: 0.005, now: () => Date.now()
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
async function engineAccounts() {
  const out = new Map(); let after = '';
  for (let i = 0; i < opts.maxPages; i++) {
    const page = await get('/v1/accounts', { limit: opts.pageLimit, after: after || undefined });
    if (!Array.isArray(page)) throw Object.assign(new Error('The trading engine sent an account list that is not a list.'), { code: 'BAD_RESPONSE' });
    for (const a of page) if (a && typeof a.accountId === 'string') out.set(a.accountId, a);
    if (page.length < opts.pageLimit) return out;
    after = page[page.length - 1].accountId;
  }
  throw Object.assign(new Error('More engine accounts than one check reads.'), { code: 'TOO_MANY' });
}
// Engine fills with sequence <= upto (newest first, paged with beforeSeq). null: more than fillPages pages (not compared).
async function engineFills(ext, upto) {
  if (!(upto > 0)) return 0;
  let n = 0; let before = upto + 1;
  for (let i = 0; i < opts.fillPages; i++) {
    const page = await get('/v1/accounts/' + ext + '/fills', { beforeSeq: before, limit: opts.fillPage });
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

async function nightly() {
  const t0 = opts.now();
  const rep = { at: new Date(t0).toISOString(), accounts: 0, compared: 0, engineAccounts: null, behind: [], diffs: [], provisioning: [], payouts: {}, deadDeliveries: null, errors: [] };
  const diff = (o) => { rep.diffs.push(o); };
  // our side first (the engine can then only be ahead of it)
  const ours = await db.all(`SELECT t.id, t.ext_id, t.fs_account, t.status, t.balance, t.ext_seq, t.ext_status, t.closed_at, a.phase,
      (SELECT count(*)::int FROM trade_fills f WHERE f.acct_id=t.id AND f.ext_seq IS NOT NULL) AS fills,
      EXISTS (SELECT 1 FROM accounts k WHERE k.parent_id=a.id) AS kid
    FROM trade_accounts t LEFT JOIN accounts a ON a.id=t.fs_account WHERE t.engine='pte' ORDER BY t.id`);
  const pays = await db.all(`SELECT x.id, x.acct_id, x.ext_acct, x.ext_payout_id, x.status, x.amount, x.created_at, x.updated_at, p.code, p.status AS pstatus
    FROM pte_payouts x JOIN payouts p ON p.id=x.payout_id ORDER BY x.id`);
  rep.provisioning = (await db.all(`SELECT r.ext_id, r.status, r.tries, r.last_error, r.created_at, t.fs_account FROM pte_provision r JOIN trade_accounts t ON t.id=r.acct_id
    WHERE r.status='failed' OR (r.status IN ('queued','pending') AND r.created_at < now() - make_interval(mins => $1)) ORDER BY r.id LIMIT 200`, [opts.provStuckMin]))
    .map((r) => ({ ext: r.ext_id, fs: r.fs_account, status: r.status, tries: r.tries, error: r.last_error ? String(r.last_error).slice(0, 200) : null, since: r.created_at }));
  for (const p of rep.provisioning) diff({ ext: p.ext, fs: p.fs, what: p.status === 'failed' ? 'provisioning failed' : 'provisioning late', ours: p.status, engine: null });
  rep.accounts = ours.length;
  const quiet = (x) => opts.now() - new Date(x.updated_at).getTime() > opts.payQuietMin * 60000;
  rep.payouts.ours = {
    review: pays.filter((x) => x.status === 'review').length,
    approved: pays.filter((x) => x.status === 'approved').length,
    approvedAmount: Math.round(pays.filter((x) => x.status === 'approved').reduce((s, x) => s + Number(x.amount), 0) * 100) / 100,
    approvedUnpaid: pays.filter((x) => x.status === 'approved' && ['approved', 'failed'].includes(x.pstatus)).length
  };

  if (!(await configured())) { rep.errors.push('The trading engine is not configured (Settings > Integrations), so only FundedSky\'s side was read.'); return finish(rep, t0); }
  let eng;
  try { eng = await engineAccounts(); } catch (e) { rep.errors.push('Engine accounts: ' + errText(e)); return finish(rep, t0); }
  rep.engineAccounts = eng.size;
  const known = new Set(ours.map((r) => r.ext_id).filter(Boolean));
  for (const id of eng.keys()) if (!known.has(id)) diff({ ext: id, fs: null, what: 'on the engine but not at FundedSky', ours: null, engine: eng.get(id).status });

  const byAcct = new Map(); for (const x of pays) { if (!byAcct.has(String(x.acct_id))) byAcct.set(String(x.acct_id), []); byAcct.get(String(x.acct_id)).push(x); }
  for (const r of ours) {
    const base = { ext: r.ext_id, fs: r.fs_account };
    if (!r.ext_id) { diff(Object.assign(base, { what: 'no engine account id', ours: r.status, engine: null })); continue; }
    const e = eng.get(r.ext_id);
    if (!e) { if (r.status !== 'provisioning') diff(Object.assign(base, { what: 'missing on the engine', ours: r.status, engine: null })); continue; }
    const cursor = Number(r.ext_seq) || 0; const last = num(e.lastSequence);
    if (last === null) { diff(Object.assign(base, { what: 'engine sent no lastSequence', ours: cursor, engine: null })); continue; }
    if (cursor > last) { diff(Object.assign(base, { what: 'our cursor is ahead of the engine', ours: cursor, engine: last })); continue; }
    if (cursor < last) {
      const closedLong = r.status === 'closed' && r.closed_at && opts.now() - new Date(r.closed_at).getTime() > opts.closedGraceMin * 60000;
      if (closedLong) diff(Object.assign(base, { what: 'closed here with engine events not applied (no longer followed)', ours: cursor, engine: last }));
      else rep.behind.push({ ext: r.ext_id, fs: r.fs_account, cursor, engine: last });
      continue;
    }
    rep.compared++;
    const movedOn = e.status === 'PASSED' && !!r.kid;
    if (!(ACCT_STATUS[e.status] || []).includes(r.status) && !(movedOn && PASSED_MOVED_ON.includes(r.status))) diff(Object.assign({}, base, { what: 'status', ours: r.status, engine: e.status }));
    if (r.ext_status !== e.status) diff(Object.assign({}, base, { what: 'engine status we recorded', ours: r.ext_status, engine: e.status }));
    if (r.fs_account && r.phase && !(FS_PHASE[e.status] || []).includes(r.phase) && !(movedOn && PASSED_MOVED_ON.includes(r.phase))) diff(Object.assign({}, base, { what: 'account phase', ours: r.phase, engine: e.status }));
    if (differ(r.balance, e.balance)) diff(Object.assign({}, base, { what: 'balance', ours: num(r.balance), engine: num(e.balance) }));
    try {
      const n = await engineFills(r.ext_id, cursor);
      if (n === null) rep.errors.push(`Fills on ${r.ext_id}: too many to count in one check.`);
      else if (n !== r.fills) diff(Object.assign({}, base, { what: 'fills count', ours: r.fills, engine: n }));
    } catch (err) { rep.errors.push(`Fills on ${r.ext_id}: ${errText(err)}`); }
    // payouts on this account, by payoutId
    const mine = byAcct.get(String(r.id)) || [];
    if (!mine.length && e.status !== 'PAYOUT_REVIEW') continue;
    let list;
    try { list = await get('/v1/accounts/' + r.ext_id + '/payouts'); } catch (err) { rep.errors.push(`Payouts on ${r.ext_id}: ${errText(err)}`); continue; }
    const theirs = new Map((Array.isArray(list) ? list : []).filter((p) => p && typeof p.payoutId === 'string').map((p) => [p.payoutId, p]));
    for (const x of mine) {
      const p = theirs.get(x.ext_payout_id) || null; theirs.delete(x.ext_payout_id);
      if (!quiet(x)) continue;
      if (!(PAY_STATUS[x.status] || []).includes(p ? p.status : null)) diff(Object.assign({}, base, { what: `payout ${x.code} status`, ours: x.status + ' (' + x.pstatus + ')', engine: p ? p.status : 'none' }));
      else if (p && differ(x.amount, p.profit)) diff(Object.assign({}, base, { what: `payout ${x.code} amount`, ours: num(x.amount), engine: num(p.profit) }));
    }
    for (const p of theirs.values()) diff(Object.assign({}, base, { what: `payout ${p.payoutId} on the engine but not at FundedSky`, ours: null, engine: p.status }));
  }

  // tenant-wide: the review queue, liabilities, dead webhook deliveries
  try {
    const pending = await get('/v1/payouts/pending', { limit: 1000 });
    const mineIds = new Set(pays.map((x) => x.ext_payout_id));
    rep.payouts.enginePending = Array.isArray(pending) ? pending.length : null;
    for (const p of Array.isArray(pending) ? pending : []) if (!mineIds.has(p.payoutId)) diff({ ext: p.accountId, fs: null, what: `pending payout ${p.payoutId} not requested by FundedSky`, ours: null, engine: 'REQUESTED' });
  } catch (e) { rep.errors.push('Pending payouts: ' + errText(e)); }
  try {
    const L = await get('/v1/reports/liabilities');
    const a = (L && L.approved) || {}; const q = (L && L.requested) || {};
    rep.payouts.engine = { requested: num(q.count), approved: num(a.count), approvedAmount: num(a.profit) };
    if (num(a.count) !== rep.payouts.ours.approved || differ(a.profit, rep.payouts.ours.approvedAmount)) diff({ ext: null, fs: null, what: 'approved payouts (all time, count and amount)', ours: `${rep.payouts.ours.approved} / ${usd(rep.payouts.ours.approvedAmount)}`, engine: `${num(a.count)} / ${usd(a.profit)}` });
    if (num(q.count) !== rep.payouts.ours.review) diff({ ext: null, fs: null, what: 'payouts in engine review', ours: rep.payouts.ours.review, engine: num(q.count) });
  } catch (e) { rep.errors.push('Liabilities: ' + errText(e)); }
  try {
    const dead = await get('/v1/webhook/deliveries', { status: 'dead', limit: 500 });
    rep.deadDeliveries = Array.isArray(dead) ? dead.length : null;
    if (rep.deadDeliveries) diff({ ext: null, fs: null, what: 'dead webhook deliveries (Trading Engine page: Redrive)', ours: null, engine: rep.deadDeliveries });
  } catch (e) { rep.errors.push('Webhook deliveries: ' + errText(e)); }
  return finish(rep, t0);
}
async function finish(rep, t0) {
  rep.tookMs = opts.now() - t0;
  rep.diffCount = rep.diffs.length;
  if (rep.diffs.length > opts.keepDiffs) rep.diffs = rep.diffs.slice(0, opts.keepDiffs);
  rep.ok = !rep.diffCount && !rep.errors.length;
  await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now()', [REPORT_KEY, JSON.stringify(rep)]);
  await db.q("INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,'pte.reconcile','pte',$1)", [JSON.stringify({ engine: 'pte', accounts: rep.accounts, compared: rep.compared, behind: rep.behind.length, diffs: rep.diffCount, errors: rep.errors.length })]);
  if (!rep.ok) {
    const first = rep.diffs.slice(0, 6).map((d) => `${d.ext || 'engine'}: ${d.what} (ours ${d.ours == null ? 'none' : d.ours}, engine ${d.engine == null ? 'none' : d.engine})`);
    await say(`:mag: Trading Engine nightly check: ${plural(rep.diffCount, 'difference')}${rep.errors.length ? ` and ${plural(rep.errors.length, 'read')} that failed (${rep.errors.slice(0, 2).join('; ')})` : ''}${first.length ? '. ' + first.join('; ') : ''}${rep.diffCount > 6 ? `; and ${rep.diffCount - 6} more` : ''}. Full report: Back Office > Trading Engine. Nothing was changed automatically.`,
      { engine: 'pte', check: 'nightly', diffs: rep.diffCount, errors: rep.errors.length });
  }
  return rep;
}
async function report() { const r = await db.one('SELECT v FROM kv WHERE k=$1', [REPORT_KEY]); return r ? r.v : null; }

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
    if (!stopped && new Date(now).getUTCHours() >= opts.nightlyHourUtc && await once('pte.reconcile.' + utcDay(now))) {
      try { out.nightly = await nightly(); } catch (e) { console.error('[pte reconcile] nightly', errText(e)); await say(`:warning: Trading Engine nightly check could not finish: ${errText(e)}.`, { engine: 'pte', check: 'nightly' }); }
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

module.exports = { start, stop, tick, run, stuck, lagCheck, nightly, report, configure, opts, REPORT_KEY, LEASE_KEY, _reset };

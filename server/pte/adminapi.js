// Paper Trading Engine (PTE): back-office routes for the Trading Engine page and the per-account tools (plan section 1.7).
// Mounted inside the /api/admin router (server/admin.js):   require('./pte/adminapi')(r, h, { need, needBoard });
// So admin.<base> only (hosts.adminApiOnly), auth.needStaff, the CSRF origin check and the admin write limit already apply.
// API keys (req.user.id 0) are refused here. Every answer is Cache-Control: no-store.
//
// Who (admins always):
//   reads      status, deliveries, usage, mode: the Trading Platforms board (boroles 'platforms': risk, finance)
//              flags: risk          diagnostics: admins only
//   changes    test-webhook, redrive: risk          flags review: risk
//              register-webhook, mode, account trading, account close, stream capacity: admins only (capacity read: the board)
//              account rules (Change Rules: terms, preview, apply; server/pte/rulesedit.js) and rule history: risk
//   lane C     reconcile (report), provision (failed or late openings): the board's readers (risk, finance)
//              reconcile/run (Run Check Now), provision/:tradeId/requeue: risk (and admins). Support does not open this board.
// Every change needs confirm: true; mode, trading and close also need a reason (3+ characters). Each change, and each change the
// engine refused or may not have done, writes one audit row (pte.*) with the staff member, the reason and the engine's code.
//
// The engine is never written to twice: an answer that is uncertain (timeout, 5xx on a change) is returned as 502 with
// uncertain: true and is never retried here. Account state is not written here either: the engine's journal (ACCOUNT_CLOSED,
// TRADING_MODE_SET) reaches trade_accounts through server/pte/ingest.js, which sends the usual emails and outbox events.
//
// The webhook signing secret: PUT /v1/webhook returns it once (only when the engine has none). It is saved straight into the
// integration with integrations.setServerSecret('pte', 'webhookSecret', v) and never returned, logged or audited (only
// 'set' / 'replaced'). When the engine already has a secret we do not hold (or rotate: true), POST /v1/webhook/rotate-secret
// with overlapHours 0 makes a new one. A lease keeps two registrations from racing (one would save the other's old secret).
// The PUT also sends dayRolled: true (v1: per-account DAY_ROLLED by webhook, off until asked); the setting is read back from GET
// /v1/webhook, audited (meta.dayRolled) and shown in Engine › Webhook as Daily Resets.
//
// The reason sent to the engine is neutral ("FundedSky staff action (staff:<id>)"): staff reasons can name traders and the vendor
// only ever gets opaque ids. The full reason stays in our audit log.
//
// kv pte.mode = { mode: 'off' | 'staff' | 'all', reason, by, at } (server/pte/switch.js reads it; a bare string is read too).
'use strict';
const { isDeepStrictEqual } = require('util');

const db = require('../db');
const core = require('../core');
const I = require('../integrations');
const H = require('../hooks');
const ids = require('./ids');
const { bad, clean } = require('../util');

const MODES = ['off', 'staff', 'all'];
const MODE_KEY = 'pte.mode';
const TRADING = ['OPEN', 'CLOSE_ONLY', 'FLATTEN'];
const DELIVERY = ['pending', 'delivered', 'dead'];
const FLAG_STATUS = ['open', 'dismissed', 'confirmed', 'all'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const client = () => require('./client');
const CTL = () => require('./control');
const RECON = () => require('./reconcile');
const OPEN = () => require('./opening');
// Run Check Now. Lane B (engine-reconcile-plus) adds reconcile.runNow(), which takes the reconcile lease itself: when it is merged,
// the staff run (reconcile.runNow takes its own lease 'pte.reconcile.run'; a nightly run holding it answers busy)
const runCheck = (by) => RECON().runNow({ by });
const RUN_LEASE = 'pte.reconcile.request';
const RUN_STALE_SEC = 120;
// a check is going: asked for here (RUN_LEASE, taken before the run starts) or running under the run's own lease (the nightly too)
async function checkRunning() {
  const R = RECON();
  const rows = await db.all("SELECT k, v->>'at' AS at FROM kv WHERE k = ANY($1)", [[RUN_LEASE, R.RUN_KEY]]);
  return rows.some((x) => x.at && Date.now() - Date.parse(x.at) < (x.k === RUN_LEASE ? RUN_STALE_SEC : R.opts.runStaleSec) * 1000);
}
// How much a nightly difference matters, for the Reconciliation table. A severity the report already carries wins (lane B may add it).
// high: money, status or an account that exists on one side only; medium: counts and records that should follow; low: the rest.
const SEV_HIGH = /^(status|account phase|balance|payout|pending payout|approved payouts|missing on the engine|on the engine but not|provisioning failed|our cursor is ahead|closed here with engine events)/;
const SEV_MED = /^(fills count|engine status we recorded|provisioning late|dead webhook|payouts in engine review|engine sent no lastSequence|no engine account id)/;
function severityOf(d) {
  if (d && ['high', 'medium', 'low'].includes(d.severity)) return d.severity;
  const w = String((d && d.what) || '');
  return SEV_HIGH.test(w) ? 'high' : SEV_MED.test(w) ? 'medium' : 'low';
}
// An error from server/pte/client.js (the engine refused, timed out or is not connected), not one of ours (bad())
const isEng = (e) => !!e && e instanceof client().HttpError;
const PLATFORM = { role: 'platform', subject: ids.PLATFORM };
const isProd = () => require('../prodcheck').isProd();

const reasonOf = (b) => { const r = clean(b && b.reason, 300); if (r.length < 3) bad('Add a reason (at least 3 characters). It is saved in the audit log with your name.'); return r; };
const confirmed = (b) => { if (!b || b.confirm !== true) bad('Confirm the change first.'); };
const posId = (v) => { const s = String(v == null ? '' : v).trim(); return /^[1-9][0-9]{0,15}$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null; };
const engineReason = (u) => 'FundedSky staff action (' + ids.staff(u.id) + ')';
// What the trader is told (bell, email, closed_reason) when staff change an account here: the words our own engine's staff tools use
// (server/admin.js perpsAct). The reason staff typed stays in the audit log only (meta.reason); server/pte/ingest.js reads meta.public.
const PUBLIC = { close: 'Closed by FundedSky after a risk review', OPEN: 'Resumed by FundedSky', CLOSE_ONLY: 'Paused by FundedSky', FLATTEN: 'Paused by FundedSky' };

// The address the engine delivers to: the public site's /api/hooks/pte (server/index.js). Built here, never taken from a request.
function hookUrl() {
  const hs = require('../hosts');
  const base = hs.BASE() ? hs.urlFor('root', '') : require('../auth').BASE();
  return String(base).replace(/\/+$/, '') + '/api/hooks/pte';
}

async function readMode(c) {
  const row = await (c || db).one('SELECT v FROM kv WHERE k=$1', [MODE_KEY]);
  const v = row ? row.v : null;
  const m = typeof v === 'string' ? v : v && typeof v === 'object' ? v.mode : null;
  return Object.assign({}, v && typeof v === 'object' ? v : {}, { mode: MODES.includes(m) ? m : 'off' });
}

// What the integration has saved, without any secret value
async function saved() {
  const s = (await H.stored('pte')) || {};
  const on = await I.on('pte');
  return { connected: on, environment: s.environment || 'sandbox', tenantSet: !!String(s.tenantId || '').trim(), secretSaved: !!s.webhookSecret, gateway: on || !!s.gatewayUrl };
}

// An engine error as a JSON answer: { error (a plain sentence), code, uncertain }. Never the engine's body or a header.
function engineFail(res, e) {
  if (!isEng(e)) throw e;
  const st = e.code === 'NOT_CONFIGURED' ? 503 : e.uncertain ? 502 : [400, 404, 409, 422, 429].includes(e.status) ? e.status : 502;
  res.status(st).json({ error: e.message, code: e.code, uncertain: e.uncertain || undefined });
}
const engineMeta = (e) => ({ code: e && e.code, status: e && e.status, uncertain: !!(e && e.uncertain), detail: e && e.detail ? String(e.detail).slice(0, 200) : undefined });

// The account's status and trading mode from our mirror (ingest keeps it current; no engine call). Engine-wide restrictions are on
// the Status page, not here.
// why an account cannot trade any more (it ended), or '' (Back Office Account Controls)
function endedWhy(ta) {
  const st = ta.ext_status === 'CLOSED' ? 'closed' : ta.ext_status === 'FAILED' ? 'breached' : ta.ext_status === 'PASSED' ? 'passed' : ta.status;
  return { breached: 'This account broke a rule and can no longer trade.', liquidated: 'This account was liquidated and can no longer trade.', passed: 'This evaluation has passed, so the account can no longer trade.', closed: 'This account is closed.' }[st] || '';
}
function accountState(ta) {
  const ended = ['closed', 'breached', 'liquidated', 'passed'].includes(ta.status) || ['CLOSED', 'FAILED', 'PASSED'].includes(ta.ext_status);
  const payout = !ended && (!!ta.pay_lock || (ta.status === 'active' && /^payout\b/i.test(ta.closed_reason || '')));
  const mode = ended ? 'CLOSED' : ta.status === 'provisioning' ? 'NOT_OPEN_YET' : ta.status === 'paused' || payout ? 'CLOSE_ONLY' : 'OPEN';
  return { account: ta.fs_account, ext: ta.ext_id, status: ta.status, mode, payoutWaiting: payout, ended: endedWhy(ta) || null };
}

// The FundedSky account id, or the engine's id for it (fs-...), -> its PTE trade account (404 when it is not on the engine)
async function pteAccount(raw) {
  const id = clean(raw, 64);
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) bad('That account id is not valid.', 404);
  const ta = await db.one("SELECT id, user_id, fs_account, status, pay_lock, closed_reason, ext_id, ext_status FROM trade_accounts WHERE (fs_account=$1 OR ext_id=$1) AND engine='pte' ORDER BY (fs_account=$1) DESC NULLS LAST, id DESC LIMIT 1", [id]);
  if (!ta || !ta.ext_id || !ids.valid(ta.ext_id)) bad('This account is not on the trading engine.', 404);
  return ta;
}

// One account's rule changes from the engine's journal (GET /v1/accounts/{id}/rules/history, oldest first, paged by sequence), as
// the page shows them: newest first, with the terms that changed. A field the engine leaves out of its records is at its default.
const HISTORY_PAGE = 500; const HISTORY_PAGES = 4;
// Objects are compared by value, whatever their key order. The loss limits and the target read as dollars on the account's base (the
// engine's limitBase), whether the engine holds them as a rate or an amount, with the percent of that base beside them.
const stable = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}') : JSON.stringify(v));
function termChanges(from, to, base) {
  if (!from || !to || typeof from !== 'object' || typeof to !== 'object') return [];
  const word = (v) => (v === undefined || v === null ? null : (typeof v === 'object' ? stable(v) : String(v)).slice(0, 200));
  const out = []; const done = new Set();
  if (base > 0) {
    const RE = require('./rulesedit'); const a = RE.termsOf(from, base); const b = RE.termsOf(to, base);
    const pct = (v) => (v === null ? null : Number((v / base * 100).toFixed(2)) + '%');
    for (const t of RE.TERMS.filter((x) => !x.int)) {
      done.add(t.rate); done.add(t.amt);
      if (a[t.k] !== b[t.k]) out.push({ field: t.rate, name: t.n, from: RE.termText(t, a[t.k]), to: RE.termText(t, b[t.k]), fromPct: pct(a[t.k]), toPct: pct(b[t.k]) });
    }
  }
  const rest = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort().filter((k) => !done.has(k) && !isDeepStrictEqual(from[k], to[k]));
  return out.concat(rest.map((k) => ({ field: k, from: word(from[k]), to: word(to[k]) })));
}
// Who made each change: our rule-edit row (by requestId) gives the staff member, the ground and the note; a change staff made another
// way carries only the neutral reason "FundedSky staff action (staff:<id>)". Either way the page shows the name, not the engine's words.
async function nameStaff(acctId, rows) {
  const RE = require('./rulesedit');
  const reqs = [...new Set(rows.map((x) => x.requestId).filter(Boolean))];
  const ours = reqs.length ? await db.all('SELECT request_id, staff_id, reason, category FROM pte_rule_edits WHERE acct_id=$1 AND request_id = ANY($2::text[])', [acctId, reqs]) : [];
  const edit = new Map(ours.map((x) => [x.request_id, x]));
  const staffIn = (x) => { const m = /^FundedSky staff action \((staff:\d+)\)$/.exec(x.reason || ''); return m ? ids.parseStaff(m[1]) : null; };
  const names = await RE.staffNames(ours.map((x) => x.staff_id).concat(rows.map(staffIn)));
  return rows.map((x) => {
    const { requestId, ...row } = x; const e = edit.get(requestId); const uid = e ? e.staff_id : staffIn(x);
    if (!uid) return row;
    const g = e && RE.GROUNDS[e.category];
    return Object.assign(row, { by: names[uid] || 'Staff #' + uid, reason: null, actor: null, category: g ? g.n : null, note: e ? e.reason : null });
  });
}
async function ruleHistory(ta) {
  const ext = ta.ext_id; const base = require('./rulesedit').baseOfTa(ta);
  const events = []; let after = 0; let more = false;
  for (let i = 0; i < HISTORY_PAGES; i++) {
    const page = (await client().call('GET', '/v1/accounts/' + ext + '/rules/history', { as: PLATFORM, query: { afterSeq: after, limit: HISTORY_PAGE }, read: true })).data;
    if (!Array.isArray(page)) bad('The trading engine sent a history that could not be read.', 502);
    events.push(...page.filter((e) => e && typeof e === 'object'));
    more = page.length >= HISTORY_PAGE;
    if (!more) break;
    after = Number(page[page.length - 1].sequence);
  }
  const rows = events.map((e) => {
    const d = e.data && typeof e.data === 'object' ? e.data : {};
    return { requestId: d.requestId || null, sequence: e.sequence, at: e.tsUs ? Math.floor(e.tsUs / 1000) : null, type: String(e.type || ''), action: d.action || null, actor: d.byOperator ? 'Engine Operator' : d.actor || null, automatic: !!d.automatic,
      reason: d.reason ? String(d.reason).slice(0, 1000) : null, code: d.code || d.outcome || null, detail: d.detail ? String(d.detail).slice(0, 300) : null, version: d.rulesVersion || null,
      effectiveAt: d.effectiveUs ? Math.floor(d.effectiveUs / 1000) : null, changes: termChanges(d.previousConfig, d.config, base) };
  });
  return { rows: await nameStaff(ta.id, rows.reverse()), more };
}

// Engine account ids -> our accounts and traders, for lists the page links from
async function mapAccounts(extIds) {
  const list = [...new Set(extIds.filter((x) => typeof x === 'string' && x))].slice(0, 500);
  if (!list.length) return {};
  const rows = await db.all("SELECT ext_id, fs_account, user_id FROM trade_accounts WHERE engine='pte' AND ext_id = ANY($1::text[])", [list]);
  return Object.fromEntries(rows.map((r) => [r.ext_id, { account: r.fs_account, userId: r.user_id }]));
}
const linkOf = (map, ext) => map[ext] || { account: ids.parseAccount(ext), userId: null };

// Settled pieces of the status board: one engine call failing never hides the rest
// GET /health and /ready (no body in the spec): 2xx up; 404 / 405 / 501 the gateway does not offer it (shown as Not Offered, not as a
// failure: production's gateway answers /health with 404); 503 and anything else is a failed check with a plain reason.
const PROBE_DOWN = { '/health': 'The engine says its event or price processing has stopped.', '/ready': 'The engine gateway says it is not ready.' };
const probePart = (P, path) => P.probe(path).then(({ status }) => {
  if (status >= 200 && status < 300) return { ok: true, data: { status, offered: true } };
  if ([404, 405, 501].includes(status)) return { ok: true, data: { status, offered: false } };
  return { ok: false, error: (status === 503 ? PROBE_DOWN[path] : 'The engine answered this check with HTTP ' + status + '.'), status, code: 'CHECK_FAILED' };
}, (e) => ({ ok: false, error: isEng(e) ? e.message : 'Could not read this.', code: e && e.code, status: e && e.status }));
const part = (p) => p.then((x) => ({ ok: true, data: x }), (e) => ({ ok: false, error: isEng(e) ? e.message : 'Could not read this.', code: e && e.code, status: e && e.status }));

module.exports = function mount(r, h, deps = {}) {
  const need = deps.need; const needBoard = deps.needBoard;
  if (typeof need !== 'function' || typeof needBoard !== 'function') throw new Error('pte/adminapi needs { need, needBoard }');
  const needRead = (u) => needBoard(u, 'platforms');

  r.use('/pte', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user || req.user.id === 0) return res.status(403).json({ error: 'API keys cannot use this.' });
    next();
  });

  // ---------- reads ----------
  // GET /pte/status: everything the Trading Engine page shows at the top, in one call
  r.get('/pte/status', h(async (req) => {
    needRead(req.user);
    const s = await saved();
    const P = client();
    const [mode, accounts, provision, inbox, flags] = await Promise.all([
      readMode(),
      db.all("SELECT status, count(*)::int n FROM trade_accounts WHERE engine='pte' GROUP BY status"),
      db.all('SELECT status, count(*)::int n, min(created_at) oldest FROM pte_provision GROUP BY status'),
      db.one('SELECT count(*) FILTER (WHERE done_at IS NULL)::int open, count(*) FILTER (WHERE done_at IS NULL AND tries > 0)::int retrying, min(received_at) FILTER (WHERE done_at IS NULL) oldest, max(received_at) last FROM pte_inbox'),
      db.one("SELECT count(*)::int n FROM pte_flags WHERE status='open'")
    ]);
    let engine = null;
    if (s.connected) {
      const [health, ready, webhook, restrictions] = await Promise.all([
        probePart(P, '/health'),
        probePart(P, '/ready'),
        part(P.call('GET', '/v1/webhook', { as: PLATFORM }).then((x) => x.data)),
        part(P.call('GET', '/v1/trading', { as: PLATFORM }).then((x) => x.data))
      ]);
      engine = { health, ready, webhook, restrictions };
    }
    const by = (rows) => Object.fromEntries(rows.map((x) => [x.status, x.n]));
    return {
      connected: s.connected, environment: s.environment, tenantSet: s.tenantSet, secretSaved: s.secretSaved,
      hookUrl: hookUrl(), mode, engine,
      local: { accounts: by(accounts), provision: by(provision), provisionOldest: (provision.find((x) => ['queued', 'pending'].includes(x.status)) || {}).oldest || null, inbox, flagsOpen: flags.n }
    };
  }));

  // GET /pte/rate: engine requests in the last 60 s by priority, the engine's 429s, calls we shed while waiting for a slot, our own
  // 429s on /api/trade/*, and whether the ticker stream is live. Memory only: no engine call, so the page can poll it.
  r.get('/pte/rate', h(async (req) => {
    needRead(req.user);
    const P = client(); const M = require('./market');
    let stream = null; try { stream = M.streamStats(); } catch (e) { stream = null; }
    return { at: Date.now(), engine: P.rateStats ? P.rateStats() : null, ours: require('../trade/refusals').last60(), stream };
  }));

  // GET /pte/capacity: the platform subject's stream limits (Back Office, env or default), the account room they give, what this
  // instance's stream uses now and the last level kept in kv (server/pte/capacity.js). Memory and kv only: no engine call.
  // POST /pte/capacity (admins) { connections?, accounts?, reserve?, warnPct?, reset?, reason, confirm: true }: audited pte.ws.limits.
  r.get('/pte/capacity', h(async (req) => { needRead(req.user); return require('./capacity').status(); }));
  r.post('/pte/capacity', h(async (req) => { need(req.user); return require('./capacity').save(req.user, req.body); }));

  // GET /pte/diagnostics (admins): what the engine lists, what became a market of ours and why each other instrument did not, and
  // one raw read of ticker, book, trades and candles for BTC and three other markets with the exact params Trade sends. Read only:
  // no audit row. Never a key, token or header; the engine's own error text (detail) is shown to the admin only.
  let diagRun = null;
  r.get('/pte/diagnostics', h(async (req) => {
    need(req.user);
    const s = await saved();
    if (!s.connected) return { connected: false };
    if (!diagRun) {
      diagRun = (async () => {
        const M = require('./market'); const t0 = Date.now();
        const inv = await M.inventory();
        const ids2 = inv.mapped.map((x) => x.id);
        const pick = ['BTC-PERP'].concat(ids2.filter((x) => x !== 'BTC-PERP').slice(0, 3));
        const probes = [];
        for (const id of pick) probes.push(await M.probe(id, '1h').catch((e) => ({ id, error: isEng(e) ? e.code + ': ' + e.message : 'Could not probe this market.' })));
        return Object.assign({ connected: true, ranAt: Date.now(), ms: 0 }, inv, { probes, ms: Date.now() - t0 });
      })().finally(() => { diagRun = null; });
    }
    return diagRun;
  }));

  // GET /pte/deliveries?status=dead&beforeId=&limit=: the engine's webhook delivery log, newest first
  r.get('/pte/deliveries', h(async (req, res) => {
    needRead(req.user);
    const q = req.query || {}; const status = DELIVERY.includes(q.status) ? q.status : undefined;
    const limit = Math.max(1, Math.min(200, parseInt(q.limit, 10) || 50));
    try {
      const { data } = await client().call('GET', '/v1/webhook/deliveries', { as: PLATFORM, query: { status, beforeId: posId(q.beforeId) || undefined, limit } });
      const list = Array.isArray(data) ? data : [];
      const map = await mapAccounts(list.map((d) => d && d.accountId));
      return { rows: list.map((d) => ({ id: d.id, eventId: d.eventId, type: d.type, accountId: d.accountId, status: d.status, attempts: d.attempts, lastError: d.lastError, nextAttemptAtMs: d.nextAttemptAtMs, deliveredAtMs: d.deliveredAtMs, fs: d.accountId ? linkOf(map, d.accountId) : null })), next: list.length === limit ? list[list.length - 1].id : null };
    } catch (e) { return engineFail(res, e); }
  }));

  // GET /pte/flags?status=open&beforeId=&limit=: the engine's behaviour flags (an extra signal; riskscan stays the primary review)
  r.get('/pte/flags', h(async (req, res) => {
    need(req.user, 'risk');
    // 'all' is sent as is: it is in the engine's enum, and leaving status out means open there (OpenAPI GET /v1/risk/flags)
    const q = req.query || {}; const status = FLAG_STATUS.includes(q.status) ? q.status : 'open';
    const limit = Math.max(1, Math.min(200, parseInt(q.limit, 10) || 50));
    try {
      const { data } = await client().call('GET', '/v1/risk/flags', { as: PLATFORM, query: { status, beforeId: posId(q.beforeId) || undefined, limit } });
      const list = Array.isArray(data) ? data : [];
      const map = await mapAccounts([].concat(...list.map((f) => (Array.isArray(f.accounts) ? f.accounts : []))));
      return { rows: list.map((f) => Object.assign({}, f, { fs: (Array.isArray(f.accounts) ? f.accounts : []).map((x) => Object.assign({ ext: x }, linkOf(map, x))) })), next: list.length === limit ? list[list.length - 1].id : null };
    } catch (e) { return engineFail(res, e); }
  }));

  // GET /pte/usage?from=YYYY-MM-DD&to=YYYY-MM-DD: billable usage (default: the engine's own range)
  r.get('/pte/usage', h(async (req, res) => {
    needRead(req.user);
    const q = req.query || {}; const from = DATE_RE.test(q.from || '') ? q.from : undefined; const to = DATE_RE.test(q.to || '') ? q.to : undefined;
    if (from && to && from > to) bad('The start date is after the end date.');
    if (from && to && (Date.parse(to) - Date.parse(from)) / 86400000 > 366) bad('Pick a range of one year or less.');
    try { return (await client().call('GET', '/v1/usage', { as: PLATFORM, query: { from, to } })).data; } catch (e) { return engineFail(res, e); }
  }));

  // GET /pte/mode: which new prop accounts open on the engine
  r.get('/pte/mode', h(async (req) => { needRead(req.user); return readMode(); }));

  // ---------- reconciliation (server/pte/reconcile.js) ----------
  // GET /pte/reconcile: the last report (kv pte.reconcile.report) with a severity on each difference, and whether a check is running
  r.get('/pte/reconcile', h(async (req) => {
    needRead(req.user);
    const [rep, running] = await Promise.all([RECON().report(), checkRunning()]);
    return { report: rep ? Object.assign({}, rep, { diffs: (Array.isArray(rep.diffs) ? rep.diffs : []).map((d) => Object.assign({}, d, { severity: severityOf(d) })) }) : null, running };
  }));

  // POST /pte/reconcile/run { confirm: true }: run the full check now, in the background (it reads every engine account). One at a
  // time across instances (lease). Reads only: it changes no account. Audited pte.reconcile.run; the check writes pte.reconcile.
  r.post('/pte/reconcile/run', h(async (req, res) => {
    need(req.user, 'risk'); confirmed(req.body);
    const L = (await checkRunning()) ? null : await require('../lease').acquire(RUN_LEASE, { staleSec: RUN_STALE_SEC, maxSec: 900 });
    if (!L) bad('A check is already running. Its report shows here when it finishes.', 409);
    await core.audit(req.user.id, 'pte.reconcile.run', 'pte', { by: req.user.id });
    const go = async () => { const out = await runCheck(req.user.id); if (out && out.busy) await core.audit(req.user.id, 'pte.reconcile.run.busy', 'pte', {}).catch(() => {}); };
    Promise.resolve().then(() => (db.job ? db.job(go) : go()))
      .catch(async (e) => { console.error('[pte] reconcile run', e && e.message); await core.audit(req.user.id, 'pte.reconcile.run.failed', 'pte', { error: String((e && e.message) || e).slice(0, 200) }).catch(() => {}); })
      .finally(() => L.release());
    res.status(202);
    return { ok: true, started: true, at: new Date().toISOString() };
  }));

  // ---------- account opening (server/pte/opening.js) ----------
  // GET /pte/provision: openings that failed, or are still not open 10 minutes after the purchase; and the read-back of opened
  // accounts (checks: Engine Rules Verified / Mismatch / Unread, server/pte/provision.js lane A)
  r.get('/pte/provision', h(async (req) => { needRead(req.user); const [rows, checks] = await Promise.all([OPEN().list(), OPEN().checks()]); return { lateMin: OPEN().LATE_MIN, rows, checks }; }));

  // POST /pte/provision/:tradeId/requeue { reason, confirm: true }: send the same opening request again (never a second account).
  // No refund here: a refund stays a staff action on the order (owner Q1).
  r.post('/pte/provision/:tradeId/requeue', h(async (req) => {
    need(req.user, 'risk'); const b = req.body || {}; confirmed(b);
    const reason = reasonOf(b);
    const id = posId(req.params.tradeId); if (!id) bad('That account opening was not found.', 404);
    return OPEN().requeue(id, req.user, reason);
  }));

  // ---------- webhook ----------
  // POST /pte/register-webhook { confirm: true, rotate?: true }: points the engine at our /api/hooks/pte and saves the signing secret
  r.post('/pte/register-webhook', h(async (req, res) => {
    need(req.user); const b = req.body || {}; confirmed(b);
    const url = hookUrl();
    if (isProd() && !/^https:\/\//.test(url)) bad('The webhook address must be https in production. Check PUBLIC_URL and BASE_DOMAIN.');
    const L = await require('../lease').acquire('pte.webhook.register', { staleSec: 60, maxSec: 120 });
    if (!L) bad('Another webhook registration is running. Try again in a minute.', 409);
    const P = client(); const meta = { url, rotate: b.rotate === true };
    try {
      const had = (await saved()).secretSaved;
      // dayRolled: true opts in to one DAY_ROLLED per account per day by webhook (v1; off until asked), so an idle account with
      // no stream subscription still gets its new day. The engine keeps it on a later PUT that omits it; we always send it.
      const put = await P.call('PUT', '/v1/webhook', { as: PLATFORM, body: { url, dayRolled: true }, read: true });
      let secret = put.data && typeof put.data.secret === 'string' ? put.data.secret : '';
      meta.newSecret = !!secret;
      if (!secret && (!had || b.rotate === true)) {
        const rot = await P.call('POST', '/v1/webhook/rotate-secret', { as: PLATFORM, body: { overlapHours: 0 } });
        secret = rot.data && typeof rot.data.secret === 'string' ? rot.data.secret : '';
        meta.rotated = true;
        if (!secret) { await core.audit(req.user.id, 'pte.webhook.register.failed', 'pte', Object.assign(meta, { code: 'NO_SECRET' })); bad('The engine saved the address but sent no signing secret. Try again.', 502); }
      }
      if (secret) Object.assign(meta, await I.setServerSecret('pte', 'webhookSecret', secret));
      secret = '';
      // read the settings back (no secret in this answer): did the engine take the daily resets opt-in? Best effort.
      try { const g = await P.call('GET', '/v1/webhook', { as: PLATFORM }); meta.dayRolled = g.data && typeof g.data.dayRolled === 'boolean' ? g.data.dayRolled : null; } catch (e) { meta.dayRolled = null; }
      await core.audit(req.user.id, 'pte.webhook.register', 'pte', meta);
      const s = await saved();
      return { ok: true, url, secretSaved: s.secretSaved, rotated: !!meta.rotated, kept: !meta.newSecret && !meta.rotated, dayRolled: meta.dayRolled };
    } catch (e) {
      if (isEng(e)) { await core.audit(req.user.id, 'pte.webhook.register.failed', 'pte', Object.assign(meta, engineMeta(e))); return engineFail(res, e); }
      throw e;
    } finally { await L.release(); }
  }));

  // POST /pte/test-webhook { confirm: true }: the engine queues a signed PING to our webhook
  r.post('/pte/test-webhook', h(async (req, res) => {
    need(req.user, 'risk'); confirmed(req.body);
    try {
      const { data } = await client().call('POST', '/v1/webhook/test', { as: PLATFORM, body: {} });
      const eventId = data && typeof data.eventId === 'string' ? data.eventId : '';
      await core.audit(req.user.id, 'pte.webhook.test', 'pte', { eventId });
      return { ok: true, eventId };
    } catch (e) { if (isEng(e)) await core.audit(req.user.id, 'pte.webhook.test.failed', 'pte', engineMeta(e)); return engineFail(res, e); }
  }));

  // POST /pte/redrive { id, confirm: true }: requeue ONE dead delivery. Never the engine's bodyless "all".
  r.post('/pte/redrive', h(async (req, res) => {
    need(req.user, 'risk'); const b = req.body || {}; confirmed(b);
    const id = posId(b.id); if (!id) bad('Pick one delivery to send again.');
    try {
      const { data } = await client().call('POST', '/v1/webhook/deliveries/redrive', { as: PLATFORM, body: { id } });
      const requeued = data && Number.isInteger(data.requeued) ? data.requeued : 0;
      await core.audit(req.user.id, 'pte.webhook.redrive', 'delivery ' + id, { id, requeued });
      if (!requeued) bad('That delivery is not waiting as failed (dead), so nothing was sent again.', 409);
      return { ok: true, id, requeued };
    } catch (e) { if (isEng(e)) { await core.audit(req.user.id, 'pte.webhook.redrive.failed', 'delivery ' + id, Object.assign({ id }, engineMeta(e))); return engineFail(res, e); } throw e; }
  }));

  // ---------- one account ----------
  // GET /pte/account/:id (admins): status and trading mode, for the confirm drawer
  r.get('/pte/account/:id', h(async (req) => { need(req.user); return accountState(await pteAccount(req.params.id)); }));

  // GET /pte/account/:id/rules: the account's rule change history on the engine. Read only. Risk too (it changes rules here).
  r.get('/pte/account/:id/rules', h(async (req, res) => {
    need(req.user, 'risk'); const ta = await pteAccount(req.params.id);
    const terms = await db.one('SELECT rules, start_balance FROM trade_accounts WHERE id=$1', [ta.id]);
    try { return Object.assign({ account: ta.fs_account, ext: ta.ext_id }, await ruleHistory(Object.assign({}, ta, terms))); } catch (e) { return engineFail(res, e); }
  }));

  // POST /pte/account/:id/trading { mode: OPEN | CLOSE_ONLY | FLATTEN, reason, confirm: true }   (:id = FundedSky account id)
  r.post('/pte/account/:id/trading', h(async (req, res) => {
    need(req.user); const b = req.body || {}; confirmed(b);
    const mode = String(b.mode || '').toUpperCase(); if (!TRADING.includes(mode)) bad('Pick Open, Close Only or Flatten.');
    const reason = reasonOf(b); const ta = await pteAccount(req.params.id);
    // an account that has ended (breached, passed, closed) cannot trade whatever its mode: changing the mode would only look like it did
    { const why = endedWhy(ta); if (why) bad(why + ' Its trading mode cannot be changed.', 409); }
    if (mode === 'OPEN' && ta.pay_lock) bad('A payout on this account is waiting to be paid, so it stays Close Only until the payout is paid, denied or cancelled.', 409);
    const meta = { mode, reason, public: PUBLIC[mode], ext: ta.ext_id, user: ta.user_id, status: ta.status };
    try {
      // staff decide now: a queued system pause or unpause (server/pte/control.js) must not be sent after this, and one in flight finishes first
      const out = await CTL().serial(ta.id, async () => { const sup = await CTL().supersede(ta.id, 'staff', 'staff ' + mode); if (sup.length) meta.superseded = sup.map((x) => x.key);
        return client().call('PUT', '/v1/accounts/' + ta.ext_id + '/trading', { as: PLATFORM, body: { mode, reason: engineReason(req.user) } }); });
      await core.audit(req.user.id, 'pte.account.trading', ta.fs_account, Object.assign(meta, out.pending ? { pending: true, commandId: out.commandId } : {}));
      return { ok: true, account: ta.fs_account, mode, pending: !!out.pending, commandId: out.pending ? out.commandId : undefined };
    } catch (e) { if (isEng(e)) { await core.audit(req.user.id, 'pte.account.trading.failed', ta.fs_account, Object.assign(meta, engineMeta(e))); return engineFail(res, e); } throw e; }
  }));

  // POST /pte/account/:id/close { reason, confirm: true }: closes the engine account for good (the engine refuses a pending payout)
  r.post('/pte/account/:id/close', h(async (req, res) => {
    need(req.user); const b = req.body || {}; confirmed(b);
    const reason = reasonOf(b); const ta = await pteAccount(req.params.id);
    if (ta.status === 'closed' || ta.ext_status === 'CLOSED') bad('This account is already closed.', 409);
    const meta = { reason, public: PUBLIC.close, ext: ta.ext_id, user: ta.user_id, status: ta.status };
    try {
      const out = await CTL().serial(ta.id, async () => { const sup = await CTL().supersede(ta.id, 'close', 'staff close'); if (sup.length) meta.superseded = sup.map((x) => x.key);
        return client().call('POST', '/v1/accounts/' + ta.ext_id + '/close', { as: PLATFORM, body: { reason: engineReason(req.user) } }); });
      await core.audit(req.user.id, 'pte.account.close', ta.fs_account, Object.assign(meta, out.pending ? { pending: true, commandId: out.commandId } : {}));
      return { ok: true, account: ta.fs_account, pending: !!out.pending, commandId: out.pending ? out.commandId : undefined };
    } catch (e) { if (isEng(e)) { await core.audit(req.user.id, 'pte.account.close.failed', ta.fs_account, Object.assign(meta, engineMeta(e))); return engineFail(res, e); } throw e; }
  }));

  // ---------- flags ----------
  // POST /pte/flags/:id/review { decision: 'dismiss' | 'confirm', note?, confirm: true }: sent with a reviewer token staff:<id>
  r.post('/pte/flags/:id/review', h(async (req, res) => {
    need(req.user, 'risk'); const b = req.body || {}; confirmed(b);
    const id = posId(req.params.id); if (!id) bad('That flag was not found.', 404);
    const d = String(b.decision || '').toLowerCase(); const decision = d === 'dismiss' || d === 'dismissed' ? 'DISMISSED' : d === 'confirm' || d === 'confirmed' ? 'CONFIRMED' : '';
    if (!decision) bad('Pick Dismiss or Confirm.');
    const note = clean(b.note, 500);
    const meta = { id, decision, note: note || undefined };
    try {
      const body = { decision }; if (note) body.note = note;
      const { data } = await client().call('POST', '/v1/risk/flags/' + id + '/review', { as: { role: 'reviewer', subject: ids.staff(req.user.id) }, body });
      const st = data && data.status === 'CONFIRMED' ? 'confirmed' : 'dismissed';
      await db.q('UPDATE pte_flags SET status=$2, reviewed_by=$3, reviewed_at=now(), note=$4 WHERE flag_id=$1', [String(id), st, req.user.id, note || null]);
      await core.audit(req.user.id, 'pte.flag.review', 'flag ' + id, meta);
      return { ok: true, id, status: data && data.status };
    } catch (e) { if (isEng(e)) { await core.audit(req.user.id, 'pte.flag.review.failed', 'flag ' + id, Object.assign(meta, engineMeta(e))); return engineFail(res, e); } throw e; }
  }));

  // ---------- engine switch ----------
  // POST /pte/mode { mode: off | staff | all, reason, confirm: true }. Turning it on needs the engine connected, a tenant id and a
  // saved webhook secret. Off stops new engine accounts only: accounts already on the engine stay there.
  r.post('/pte/mode', h(async (req) => {
    need(req.user); const b = req.body || {}; confirmed(b);
    const mode = String(b.mode || '').toLowerCase(); if (!MODES.includes(mode)) bad('Pick Off, Staff or All.');
    const reason = reasonOf(b);
    if (mode !== 'off') {
      const s = await saved();
      if (!s.connected) bad('Connect the trading engine in Settings, Integrations first (and turn it on).');
      if (!s.tenantSet) bad('Add the Tenant ID in Settings, Integrations first, so engine webhooks can be checked.');
      if (!s.secretSaved) bad('Register the webhook first, so the engine can tell us about fills and breaches.');
      // engine accounts trade only on Trade 2 (server/trade/version.js serves it for them whatever its switch): it must be built,
      // and 'all' also needs it switched on for everyone (staff already get Trade 2)
      if (!require('fs').existsSync(require('path').join(__dirname, '..', '..', 'web', 'dist', 'trade2.html'))) bad('The new trading platform (Trade 2) is not built on this server, so engine accounts would have nowhere to trade. Keep the engine Off.');
      if (mode === 'all') { const V = require('../trade/version'); V.clear(); const t2 = await V.read(); if (t2.mode !== 'all') bad('Engine accounts trade only on the new trading platform. Set Platforms, New Trading Platform to Everyone first, then turn the engine on for All.'); }
    }
    return db.tx(async (c) => {
      await c.q("INSERT INTO kv(k, v) VALUES($1, '{\"mode\":\"off\"}'::jsonb) ON CONFLICT (k) DO NOTHING", [MODE_KEY]);
      await c.one('SELECT k FROM kv WHERE k=$1 FOR UPDATE', [MODE_KEY]);
      const before = await readMode(c);
      if (before.mode === mode) return { ok: true, mode: before, unchanged: true };
      const v = { mode, reason, by: req.user.id, byName: `${req.user.first || ''} ${req.user.last || ''}`.trim(), at: new Date().toISOString() };
      await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [MODE_KEY, JSON.stringify(v)]);
      await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [req.user.id, 'pte.mode', MODE_KEY, { from: before.mode, to: mode, reason }]);
      return { ok: true, mode: v };
    });
  }));

  // ---------- staff rule changes on one account (server/pte/rulesedit.js): admins and Risk ----------
  require('./rulesedit').mount(r, h, { need, pteAccount, endedWhy, engineFail, isEng });
};

module.exports.hookUrl = hookUrl;
module.exports.readMode = readMode;

// Paper Trading Engine (PTE): staff rule changes on an engine account (gap report row H; Platform API v1 POST /v1/accounts/{id}/rules).
// Back Office › Trading Engine › Account Controls › Change Rules. Admins and Risk only (need(u, 'risk')); Finance opens the board and
// sees a note; Support does not open it.
//
// Always preview first. Each preview is one row in pte_rule_edits (server/pte/schema.sql) holding the exact /rules body: requestId
// fs-rules-<row id>, expectedVersion = the account's rulesVersion read just before, the full currentConfig with the one edit, and the
// engine's neutral reason ("FundedSky staff action (staff:<id>)"; the trader can read journal reasons, so the staff member's own words
// stay in our audit log). Apply sends that row's body and nothing else, so a retry after an uncertain answer repeats the same
// requestId and body: the engine replays it (RULES_REPLAYED), never applies it twice. A new preview is a new requestId.
//
//   op       what it sends                                                     engine action
//   change   dll / maxLoss / target / minDays edited in the full currentConfig  APPLY_NOW or NEXT_DAY (when: 'now' | 'next_day')
//   cancel   the pending change's scheduledRequestId                            CANCEL_CHANGE (an operator's change cannot be cancelled)
//   pause    nothing (positions stay open, orders cancelled but mandatory stops)  PAUSE_TRADING
//   resume   nothing (lifts our pause only; payout Close Only and operator pauses stay)  RESUME_TRADING
//   halt     orderPolicy.markets[instrumentId].halted = true, the rest unchanged APPLY_NOW or NEXT_DAY (allowed with positions and orders)
//   unhalt   that halted flag removed                                           APPLY_NOW or NEXT_DAY
// The outcome staff see before Apply: 'now' (applies now), 'next_day' (scheduled for 00:00 UTC), 'rejected' (with the engine's code and
// reason: version conflict, a change already pending, open positions or orders, payout review, a limit already reached ...).
//
// Statuses (pte_rule_edits.status) only move forward: previewed -> sending -> uncertain | scheduled | applied | rejected;
// scheduled -> applied | rejected (automatic, at the day boundary) | cancelled. A preview is good for PREVIEW_TTL_MS, then 'expired'.
//
// onEvent(t, ta, ev) is called by server/pte/ingest.js for every RULES_* journal event of an engine account, inside the ingest
// transaction (t; ta = the trade_accounts row being updated):
//   - RULES_APPLIED with a config: trade_accounts.ext_cfg becomes that config (the nightly reconciliation compares the engine's
//     effectiveConfig with ext_cfg, so it would report every staff change as a difference otherwise). The trade rules snapshot
//     (dll, maxLoss, target, minDays, lines.target) is updated by ingest's trackLine through termsFix() below, so ingest stays the one
//     writer of trade_accounts.rules.
//   - our row (by requestId) moves on and one audit row 'pte.rules.result' records the engine's decision with the staff member, their
//     reason and the before -> after words (an automatic NEXT_DAY decision is only seen here).
//   - the trader gets one bell when a change takes effect (never the staff reason).
// Every staff action writes one audit row: pte.rules.preview (also when the engine says no), pte.rules.apply, pte.rules.apply.failed.
'use strict';

const db = require('../db');
const core = require('../core');
const ids = require('./ids');
const { bad, clean } = require('../util');

const client = () => require('./client');
const PV = () => require('./provision');
const CFG = () => require('./config');
const PLATFORM = { role: 'platform', subject: ids.PLATFORM };
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const OPS = ['change', 'cancel', 'pause', 'resume', 'halt', 'unhalt'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (x) => (x === undefined || x === null ? x : JSON.parse(JSON.stringify(x)));
const numOr = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;
const usd = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// The rules staff can change here, in our words, with the engine keys (a rate of limitBase, or an amount)
const TERMS = [
  { k: 'dll', n: 'Daily Loss Limit', rate: 'dailyLossRate', amt: 'dailyLossAmount', off: true },
  { k: 'maxLoss', n: 'Max Loss', rate: 'maxDrawdownRate', amt: 'maxDrawdownAmount' },
  { k: 'target', n: 'Profit Target', rate: 'profitTargetRate', amt: 'profitTargetAmount', evalOnly: true },
  { k: 'minDays', n: 'Minimum Trading Days', int: 'minTradingDays', evalOnly: true }
];
const termText = (t, v) => (t.int ? String(v || 0) : v === null || v === undefined ? (t.off ? 'No Limit' : '—') : usd(v));
// A config's values in our units: dollars (rate x base, or the amount) and whole days. null = not set (no daily limit, no target)
function termsOf(c, base) {
  const out = {}; c = isObj(c) ? c : {};
  for (const t of TERMS) {
    if (t.int) { out[t.k] = Math.max(0, Math.floor(numOr(c[t.int]) || 0)); continue; }
    const a = numOr(c[t.amt]); const r = numOr(c[t.rate]);
    out[t.k] = a !== null && a > 0 ? r2(a) : r !== null && r > 0 && base > 0 ? r2(r * base) : null;
  }
  return out;
}
// The words of each rule that differs between two configs: [{ k, n, from, to }]
function termChanges(from, to, base) {
  const a = termsOf(from, base); const b = termsOf(to, base);
  return TERMS.filter((t) => a[t.k] !== b[t.k]).map((t) => ({ k: t.k, n: t.n, from: termText(t, a[t.k]), to: termText(t, b[t.k]) }));
}
// The markets halted on the account (orderPolicy.markets[].halted), as engine instrument ids
const haltedOf = (c) => (isObj(c) && isObj(c.orderPolicy) && Array.isArray(c.orderPolicy.markets) ? c.orderPolicy.markets.filter((m) => isObj(m) && m.halted === true).map((m) => String(m.instrumentId)) : []);
const marketName = (pid) => { try { return require('./market').ourId(pid) || pid; } catch (e) { try { return require('./instruments').fromPte(pid) || pid; } catch (e2) { return pid; } } };

// For server/pte/ingest.js trackLine on RULES_APPLIED: the trade snapshot fields the new terms set, so the dashboard, the proxy's own
// rule check (rules.perpsCheck) and every board read the engine's numbers. -> { fields, lineTarget } or null (not a perps snapshot,
// no config). base: the engine's limitBase (rates are fractions of it); initial: its initialBalance (the target line's start).
function termsFix(S, cfg, base, initial) {
  if (!isObj(S) || S.mode !== 'perps' || !isObj(cfg)) return null;
  const b = numOr(base) > 0 ? numOr(base) : numOr(S.start); const v = termsOf(cfg, b); const fields = { dll: v.dll, maxLoss: v.maxLoss !== null ? v.maxLoss : S.maxLoss };
  const out = { fields, lineTarget: undefined };
  if (S.kind === 'eval') {
    fields.target = v.target; fields.minDays = v.minDays;
    const ib = numOr(initial) !== null ? numOr(initial) : numOr(S.start);
    out.lineTarget = v.target !== null && ib !== null ? r2(ib + v.target) : null;
  }
  return out;
}

// ---------- our record ----------
const RANK = { previewed: 0, refused: 0, expired: 0, sending: 1, uncertain: 2, scheduled: 3, applied: 4, rejected: 4, cancelled: 5 };
const FINAL = ['applied', 'rejected', 'cancelled', 'refused', 'expired'];
const canMove = (from, to) => (from === 'sending' && to === 'previewed') || (!FINAL.includes(from) && RANK[to] > RANK[from]);
async function moveRow(c, row, to, f = {}) {
  if (!row || !canMove(row.status, to)) return false;
  const result = Object.assign({}, row.result || {}, f.result || {});
  await c.q(`UPDATE pte_rule_edits SET status=$2, result=$3, rules_version=COALESCE($4, rules_version), effective_at=COALESCE($5, effective_at),
    sent_at=CASE WHEN $2='previewed' THEN NULL ELSE sent_at END, decided_at=CASE WHEN $2 IN ('applied','rejected','cancelled') THEN now() ELSE decided_at END, updated_at=now() WHERE id=$1`,
  [row.id, to, JSON.stringify(result), f.version || null, f.effectiveAt || null]);
  row.status = to; row.result = result; if (f.version) row.rules_version = f.version; if (f.effectiveAt) row.effective_at = f.effectiveAt; return true;
}
const STATUS_OF = { RULES_APPLIED: 'applied', RULES_SCHEDULED: 'scheduled', RULES_CANCELLED: 'applied', RULES_REJECTED: 'rejected' };
const usIso = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? new Date(Math.floor(n / 1000)).toISOString() : null; };

// Staff words for an engine refusal of a rule command
function codeText(code, detail) {
  const d = detail ? ' (' + String(detail).slice(0, 300) + ')' : '';
  switch (code) {
    case 'RULES_VERSION_CONFLICT': return 'The rules on this account changed since this was prepared (another change, or a scheduled one that took effect). Preview it again.';
    case 'RULES_PENDING': return 'A change is already scheduled for this account. Cancel it first, or wait until it takes effect.';
    case 'RULES_NOT_FOUND': return 'There is no scheduled change to cancel any more. Refresh the account.';
    case 'RULES_REQUEST_CONFLICT': return 'This request was already used for a different change. Preview it again.';
    case 'RULES_NOT_APPLICABLE': return 'The engine cannot make this change on the account as it is now' + d + '. With open positions only the loss limits, the target and the minimum days can change, and other changes need no open orders; a limit the account has already reached is refused.';
    case 'INVALID_CONFIG': return 'The engine refused these settings' + d + '.';
    default: return 'The engine would not make this change' + (code ? ' (' + code + ')' : '') + d + '.';
  }
}
const OUT_TEXT = { now: 'The engine will make this change now.', next_day: 'The engine will make this change at the next UTC day (00:00 UTC). It checks it again then.' };

// ---------- reads ----------
async function engineAccount(ext) { return (await client().call('GET', '/v1/accounts/' + ext, { as: PLATFORM, read: true })).data || {}; }
async function engineMarkets(ext) {
  try { const d = (await client().call('GET', '/v1/accounts/' + ext + '/trading-terms', { as: PLATFORM, read: true })).data; return Array.isArray(d && d.terms) ? d.terms.map((x) => ({ id: String(x.instrumentId), market: marketName(String(x.instrumentId)), halted: !!x.accountHalted })) : null; } catch (e) { return null; }
}
const baseOf = (acct, ta) => (numOr(acct.limitBase) > 0 ? numOr(acct.limitBase) : numOr(ta.start_balance));
// the engine's limitBase as ingest keeps it (rules.pte), else the starting balance
const baseOfTa = (ta) => { const P = isObj(ta.rules) && isObj(ta.rules.pte) ? ta.rules.pte : {}; return numOr(P.limitBase) > 0 ? numOr(P.limitBase) : numOr(ta.start_balance); };
const kindOf = (ta) => (ta.kind === 'eval' ? 'eval' : 'funded');
async function staffNames(list) {
  const idsIn = [...new Set(list.filter(Boolean))]; if (!idsIn.length) return {};
  const rows = await db.all('SELECT id, first, last FROM users WHERE id = ANY($1::int[])', [idsIn]);
  return Object.fromEntries(rows.map((u) => [u.id, `${u.first || ''} ${u.last || ''}`.trim() || 'Staff #' + u.id]));
}
const rowOut = (r, names) => ({ edit: Number(r.id), requestId: r.request_id, op: r.op, status: r.status, changes: r.changes || [], reason: r.reason, by: names[r.staff_id] || null, byId: r.staff_id,
  when: r.body && r.body.action === 'NEXT_DAY' ? 'next_day' : 'now', at: r.created_at, effectiveAt: r.effective_at, version: r.rules_version, code: (r.result || {}).code || null, detail: (r.result || {}).detail || null, automatic: !!(r.result || {}).automatic });

// The Change Rules panel: the engine's terms now, what is scheduled, pauses, halted markets, and our latest changes sent to the engine
// (previews that were never sent are in the audit log, pte.rules.preview)
async function view(ta) {
  const [acct, markets, recent] = await Promise.all([engineAccount(ta.ext_id), engineMarkets(ta.ext_id), db.all("SELECT * FROM pte_rule_edits WHERE acct_id=$1 AND status NOT IN ('previewed', 'refused', 'expired') ORDER BY id DESC LIMIT 10", [ta.id])]);
  const cur = isObj(acct.currentConfig) ? acct.currentConfig : isObj(acct.config) ? acct.config : {}; const base = baseOf(acct, ta); const v = termsOf(cur, base); const kind = kindOf(ta);
  const s = isObj(acct.scheduledRules) ? acct.scheduledRules : null; const ours = s ? await db.one('SELECT * FROM pte_rule_edits WHERE request_id=$1 AND acct_id=$2', [s.requestId, ta.id]) : null;
  const names = await staffNames(recent.map((r) => r.staff_id).concat(ours ? [ours.staff_id] : []));
  return {
    account: ta.fs_account, ext: ta.ext_id, kind, engineStatus: acct.status || null, rulesVersion: Number.isInteger(acct.rulesVersion) ? acct.rulesVersion : null,
    platformPaused: !!acct.platformPaused, operatorPaused: !!acct.operatorPaused, positions: Array.isArray(acct.positions) ? acct.positions.length : null, limitBase: base, start: numOr(ta.start_balance),
    terms: TERMS.filter((t) => kind === 'eval' || !t.evalOnly).map((t) => ({ k: t.k, n: t.n, value: v[t.k], text: termText(t, v[t.k]), key: t.int || (numOr(cur[t.amt]) > 0 ? t.amt : t.rate), off: !!t.off })),
    scheduled: s ? { requestId: s.requestId, action: s.action, effectiveAt: usIso(s.effectiveUs), byOperator: !!s.byOperator, ours: !!ours, by: ours ? names[ours.staff_id] || null : null, reason: ours ? ours.reason : null,
      changes: ours ? ours.changes || [] : termChanges(s.previousConfig || cur, s.config, base).concat(haltWords(s.previousConfig || cur, s.config)) } : null,
    halted: haltedOf(cur).map((id) => ({ id, market: marketName(id) })), markets,
    recent: recent.map((r) => rowOut(r, names))
  };
}
function haltWords(from, to) {
  const a = new Set(haltedOf(from)); const b = new Set(haltedOf(to)); const out = [];
  for (const id of b) if (!a.has(id)) out.push({ k: 'halt', n: 'Market ' + marketName(id), from: 'Open', to: 'Halted' });
  for (const id of a) if (!b.has(id)) out.push({ k: 'halt', n: 'Market ' + marketName(id), from: 'Halted', to: 'Open' });
  return out;
}

// ---------- building the command ----------
// the full currentConfig with the edited rules; staff type dollars and whole days (bounds as Per-Account Rules, server/admin.js)
function editTerms(cur, set, base, size, kind) {
  if (!isObj(set)) bad('Enter the rules to change.');
  const c = clone(cur); const now = termsOf(cur, base); let n0 = 0;
  for (const k of Object.keys(set)) { const t = TERMS.find((x) => x.k === k); if (!t || (t.evalOnly && kind !== 'eval')) bad(`${t ? t.n : 'That rule'} does not apply to this account.`); }
  for (const t of TERMS) {
    if (!(t.k in set) || set[t.k] === '' || set[t.k] === null || set[t.k] === undefined) continue;
    if (t.evalOnly && kind !== 'eval') continue;
    const n = Number(set[t.k]); const whole = !!t.int;
    if (!Number.isFinite(n) || n < 0 || (whole && !Number.isInteger(n)) || Math.round(n * 100) !== n * 100) bad(`Enter ${whole ? 'a whole number' : 'an amount in dollars and cents'} for ${t.n}.`);
    const lim = { dll: [0, size], maxLoss: [1, size / 2], target: [1, size], minDays: [0, 60] }[t.k];
    if (n < lim[0] || n > lim[1]) bad(`${t.n} must be from ${whole ? lim[0] : usd(lim[0])} to ${whole ? lim[1] : usd(lim[1])}${t.off ? ' (0 means no daily limit)' : ''}.`);
    const want = whole ? n : n === 0 ? null : r2(n);
    if (want === now[t.k] || (whole && want === 0 && !now[t.k])) continue;
    n0++;
    if (whole) { if (want > 0) c[t.int] = want; else delete c[t.int]; continue; }
    if (want === null) { delete c[t.rate]; delete c[t.amt]; if (t.k === 'dll') delete c.dailyLossAction; continue; }
    // keep the account's own style: an amount stays an amount; a rate stays a rate while it is exact, else it becomes an amount
    const r = CFG().ratio(want, base);
    if (numOr(cur[t.amt]) > 0 || !r || !r.exact || !(Number(r.s) > 0 && Number(r.s) < 1)) { c[t.amt] = CFG().dec(want); delete c[t.rate]; } else { c[t.rate] = r.s; delete c[t.amt]; }
    if (t.k === 'dll' && !c.dailyLossAction) c.dailyLossAction = 'FAIL_ACCOUNT';
  }
  if (!n0) bad('Those are already this account\'s rules. Change at least one.');
  return c;
}
function editHalt(cur, pid, halted) {
  const c = clone(cur); const op = isObj(c.orderPolicy) ? c.orderPolicy : (c.orderPolicy = {}); const list = Array.isArray(op.markets) ? op.markets : (op.markets = []);
  const i = list.findIndex((m) => isObj(m) && m.instrumentId === pid);
  if (halted) { if (i < 0) list.push({ instrumentId: pid, halted: true }); else list[i] = Object.assign({}, list[i], { halted: true }); return c; }
  if (i >= 0) { const m = Object.assign({}, list[i]); delete m.halted; if (Object.keys(m).some((k) => k !== 'instrumentId')) list[i] = m; else list.splice(i, 1); }
  if (!list.length) delete op.markets;
  if (!Object.keys(op).length) delete c.orderPolicy;
  return c;
}
const engineReason = (u) => 'FundedSky staff action (' + ids.staff(u.id) + ')';

// POST .../rules/preview -> { edit, outcome: 'now' | 'next_day' | 'rejected', text, code, detail, effectiveAt, changes, rulesVersion }
async function preview(user, ta, input) {
  const b = isObj(input) ? input : {};
  const op = String(b.op || '').toLowerCase(); if (!OPS.includes(op)) bad('Pick what to change.');
  const reason = clean(b.reason, 300); if (reason.length < 3) bad('Add a reason (at least 3 characters). It is saved in the audit log with your name.');
  const when = String(b.when || 'now').toLowerCase(); if (!['now', 'next_day'].includes(when)) bad('Pick Now or Next UTC Day.');
  const acct = await engineAccount(ta.ext_id);
  const cur = isObj(acct.currentConfig) ? acct.currentConfig : null; if (!cur) bad('The trading engine did not send this account\'s current rules. Try again in a moment.', 502);
  if (!Number.isInteger(acct.rulesVersion) || acct.rulesVersion < 1) bad('The trading engine did not send this account\'s rules version. Try again in a moment.', 502);
  const base = baseOf(acct, ta); const size = numOr(ta.start_balance) || base; const kind = kindOf(ta);
  const body = { requestId: '', expectedVersion: acct.rulesVersion, action: '', reason: engineReason(user) }; let changes = [];
  switch (op) {
    case 'change': body.config = editTerms(cur, b.set, base, size, kind); body.action = when === 'next_day' ? 'NEXT_DAY' : 'APPLY_NOW'; changes = termChanges(cur, body.config, base); break;
    case 'halt': case 'unhalt': {
      const pid = clean(b.market, 64); if (!ids.valid(pid)) bad('Pick a market.');
      const markets = await engineMarkets(ta.ext_id); if (markets && !markets.some((m) => m.id === pid)) bad('That market is not offered on this account.');
      const on = haltedOf(cur).includes(pid);
      if (op === 'halt' && on) bad(marketName(pid) + ' is already halted on this account.');
      if (op === 'unhalt' && !on) bad(marketName(pid) + ' is not halted on this account.');
      body.config = editHalt(cur, pid, op === 'halt'); body.action = when === 'next_day' ? 'NEXT_DAY' : 'APPLY_NOW'; changes = haltWords(cur, body.config); break;
    }
    case 'cancel': {
      const s = isObj(acct.scheduledRules) ? acct.scheduledRules : null; if (!s || !s.requestId) bad('There is no scheduled change on this account.', 409);
      if (s.byOperator) bad('The engine operator scheduled this change; only they can cancel it.', 409);
      body.action = 'CANCEL_CHANGE'; body.scheduledRequestId = String(s.requestId);
      const mine = await db.one('SELECT changes FROM pte_rule_edits WHERE request_id=$1 AND acct_id=$2', [s.requestId, ta.id]);
      changes = [{ k: 'scheduled', n: 'Scheduled Change', from: ((mine && mine.changes) || termChanges(s.previousConfig || cur, s.config, base)).map((x) => `${x.n} ${x.from} → ${x.to}`).join(', ') || 'A rule change', to: 'Cancelled' }];
      break;
    }
    case 'pause': if (acct.platformPaused) bad('Trading is already paused by FundedSky on this account.', 409); body.action = 'PAUSE_TRADING'; changes = [{ k: 'trading', n: 'Trading', from: 'Open', to: 'Paused by FundedSky' }]; break;
    default: if (!acct.platformPaused) bad('Trading is not paused by FundedSky on this account.', 409); body.action = 'RESUME_TRADING'; changes = [{ k: 'trading', n: 'Trading', from: 'Paused by FundedSky', to: 'Open' }]; break;
  }
  if (!['change', 'halt', 'unhalt'].includes(op) && when === 'next_day') bad('Only rule changes and market halts can wait for the next UTC day.');
  const id = Number((await db.one("SELECT nextval(pg_get_serial_sequence('pte_rule_edits','id')) AS id")).id);
  body.requestId = ids.rules(id);
  const p = await PV().previewRules(ta.ext_id, body);
  if (!p.ok && p.why === 'invalid') { await core.audit(user.id, 'pte.rules.preview', ta.fs_account, { trade: 'T' + ta.id, op, when, reason, changes, outcome: 'invalid', problems: p.problems.slice(0, 10) }); bad('This change cannot be sent: ' + p.problems.slice(0, 3).join('; ') + '.'); }
  if (!p.ok && p.why === 'error') bad(p.retry ? 'The trading engine did not answer the preview. Nothing was changed. Try again.' : 'The trading engine refused the preview (' + (p.code || p.status) + '). Nothing was changed.', 502);
  const outcome = p.ok ? (p.outcome === 'RULES_SCHEDULED' ? 'next_day' : 'now') : 'rejected';
  const effectiveAt = p.ok && p.effectiveUs ? usIso(p.effectiveUs) : null;
  await db.q('INSERT INTO pte_rule_edits(id, acct_id, request_id, op, body, before, changes, reason, staff_id, preview, status, rules_version, effective_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
    [id, ta.id, body.requestId, op, JSON.stringify(body), JSON.stringify(cur), JSON.stringify(changes), reason, user.id, JSON.stringify(p), p.ok ? 'previewed' : 'refused', acct.rulesVersion, effectiveAt]);
  await core.audit(user.id, 'pte.rules.preview', ta.fs_account, { trade: 'T' + ta.id, ext: ta.ext_id, edit: id, requestId: body.requestId, op, action: body.action, when, reason, changes, outcome, code: p.code || undefined, detail: p.detail || undefined, rulesVersion: acct.rulesVersion });
  return { edit: id, outcome, text: p.ok ? OUT_TEXT[outcome] : codeText(p.code, p.detail), code: p.code || null, detail: p.detail || null, effectiveAt, changes, rulesVersion: acct.rulesVersion, action: body.action };
}

// POST .../rules/apply { edit } -> { edit, status, text, effectiveAt, code, detail, version }
async function apply(user, ta, editId) {
  const id = Number(editId); if (!Number.isSafeInteger(id) || id < 1) bad('That change was not found. Preview it again.', 404);
  const row = await db.tx(async (c) => {
    const r = await c.one('SELECT * FROM pte_rule_edits WHERE id=$1 AND acct_id=$2 FOR UPDATE', [id, ta.id]); if (!r) bad('That change was not found. Preview it again.', 404);
    if (r.staff_id !== user.id) bad('Only the person who previewed a change can apply it. Preview it yourself first.', 403);
    if (r.status === 'refused') bad('The engine said it would not make this change. Fix it and preview again.', 409);
    if (r.status === 'previewed' && Date.now() - new Date(r.created_at).getTime() > PREVIEW_TTL_MS) { await c.q("UPDATE pte_rule_edits SET status='expired', updated_at=now() WHERE id=$1", [id]); return null; }
    if (!['previewed', 'uncertain'].includes(r.status)) bad(r.status === 'sending' ? 'This change is being sent right now.' : 'This change was already sent (' + r.status + ').', 409);
    await c.q("UPDATE pte_rule_edits SET status='sending', sent_at=now(), updated_at=now() WHERE id=$1", [id]);
    return Object.assign(r, { prior: r.status, status: 'sending' });
  });
  // (after the commit, so the row stays marked expired)
  if (!row) bad('This preview is more than 15 minutes old. Preview it again.', 409);
  const meta = { trade: 'T' + ta.id, ext: ta.ext_id, edit: id, requestId: row.request_id, op: row.op, action: row.body.action, reason: row.reason, changes: row.changes, retry: row.prior === 'uncertain' || undefined, rulesVersionBefore: row.body.expectedVersion };
  let res; let err = null;
  try { res = await client().call('POST', '/v1/accounts/' + ta.ext_id + '/rules', { as: PLATFORM, body: row.body }); } catch (e) { if (!(e instanceof client().HttpError)) throw e; err = e; }
  let to; const f = { result: {} }; let text;
  if (err) {
    // 429 and not configured: refused before the engine saw it, so it can be applied again as it is
    if (err.status === 429 || err.code === 'NOT_CONFIGURED') { to = 'previewed'; text = 'The trading engine is busy. Nothing was changed. Apply again in a moment.'; }
    else if (err.uncertain) { to = 'uncertain'; text = 'The trading engine did not answer clearly, so it may or may not have made this change. Apply again repeats the same request (the engine never makes it twice), or wait: it shows here when the engine reports it.'; }
    else { to = 'rejected'; f.result = { code: err.code || null, detail: err.detail ? String(err.detail).slice(0, 300) : null }; text = codeText(err.code, err.detail); }
    if (!err.uncertain && err.status !== 429) f.result.status = err.status;
  } else if (res.pending) { to = 'uncertain'; f.result = { commandId: res.commandId || null }; text = 'Sent. The engine has not confirmed it yet; it shows here when the engine reports it.'; }
  else {
    const ev = res.data && res.data.event; const d = ev && isObj(ev.data) ? ev.data : {};
    const type = ev && ev.type === 'RULES_REPLAYED' ? String(d.outcome || '') : ev ? String(ev.type || '') : '';
    to = STATUS_OF[type] || 'uncertain';
    f.version = Number.isInteger(d.rulesVersion) ? d.rulesVersion : null; f.effectiveAt = usIso(d.effectiveUs);
    f.result = { code: d.code || null, detail: d.detail ? String(d.detail).slice(0, 300) : null, seq: ev && ev.sequence ? ev.sequence : null, replayed: ev && ev.type === 'RULES_REPLAYED' ? true : undefined };
    text = to === 'applied' ? (row.op === 'cancel' ? 'The scheduled change is cancelled.' : 'Done. The engine made this change.') : to === 'scheduled' ? 'Scheduled. The engine makes this change at the next UTC day and checks it again then.' : to === 'rejected' ? codeText(d.code, d.detail) : 'Sent. The engine has not confirmed it yet.';
  }
  const out = await db.tx(async (c) => {
    const r = await c.one('SELECT * FROM pte_rule_edits WHERE id=$1 FOR UPDATE', [id]);
    await moveRow(c, r, to, f);
    // a cancel that went through: the change it cancelled (the engine also says so with RULES_CANCELLED; onEvent does the same)
    if (row.op === 'cancel' && r.status === 'applied') { const s = await c.one('SELECT * FROM pte_rule_edits WHERE request_id=$1 AND acct_id=$2 FOR UPDATE', [row.body.scheduledRequestId, ta.id]); await moveRow(c, s, 'cancelled', { result: { cancelledBy: row.request_id } }); }
    return r;
  });
  await core.audit(user.id, err && to !== 'uncertain' ? 'pte.rules.apply.failed' : 'pte.rules.apply', ta.fs_account, Object.assign(meta, { status: out.status, code: f.result.code || (err && err.code) || undefined, detail: f.result.detail || undefined, uncertain: to === 'uncertain' || undefined, rulesVersion: out.rules_version, effectiveAt: out.effective_at || undefined }));
  return { edit: id, status: out.status, text, effectiveAt: out.effective_at || null, code: f.result.code || (err ? err.code : null) || null, detail: f.result.detail || null, version: out.rules_version || null };
}

// ---------- engine events (server/pte/ingest.js hands every journal RULES_* event here) ----------
// The trader's bell when a change takes effect: what changed, never who or why
function bellFor(ta, row, d, base) {
  const acct = ta.fs_account; if (!acct || !ta.user_id) return null;
  if (d.action === 'PAUSE_TRADING') return [`Trading paused on ${acct}`, 'FundedSky paused trading on this account for now. Open orders were cancelled; open positions stay open. We will let you know when it reopens.'];
  if (d.action === 'RESUME_TRADING') return [`Trading open again on ${acct}`, 'FundedSky reopened trading on this account.'];
  if (!isObj(d.config)) return null;
  const ch = termChanges(d.previousConfig || (row && row.before), d.config, base); const hw = haltWords(d.previousConfig || (row && row.before), d.config);
  const parts = [];
  if (ch.length) parts.push(`FundedSky changed this account's rules: ${ch.map((x) => `${x.n} ${x.from} → ${x.to}`).join(', ')}.`);
  for (const h of hw) parts.push(h.to === 'Halted' ? `Trading in ${h.n.replace(/^Market /, '')} is stopped on this account for now; its open orders were cancelled.` : `Trading in ${h.n.replace(/^Market /, '')} is open again on this account.`);
  if (!parts.length) return null;
  return [`Rules updated on ${acct}`, parts.join(' ') + (ch.length ? ' See Rules for This Account for the full list.' : '')];
}
async function onEvent(t, ta, ev) {
  const d = isObj(ev && ev.data) ? ev.data : {}; const type = String(ev && ev.type || '');
  if (!STATUS_OF[type] && type !== 'RULES_REPLAYED') return;
  if (type === 'RULES_APPLIED' && isObj(d.config)) { await t.q('UPDATE trade_accounts SET ext_cfg=$2, updated_at=now() WHERE id=$1', [ta.id, JSON.stringify(d.config)]); ta.ext_cfg = d.config; }
  if (type === 'RULES_REPLAYED') return;
  const rid = typeof d.requestId === 'string' && ids.valid(d.requestId) ? d.requestId : null;
  const row = rid ? await t.one('SELECT * FROM pte_rule_edits WHERE request_id=$1 AND acct_id=$2 FOR UPDATE', [rid, ta.id]) : null;
  const f = { version: Number.isInteger(d.rulesVersion) ? d.rulesVersion : null, effectiveAt: usIso(d.effectiveUs), result: { code: d.code || null, detail: d.detail ? String(d.detail).slice(0, 300) : null, automatic: !!d.automatic, seq: ev.sequence } };
  const moved = row ? await moveRow(t, row, STATUS_OF[type], f) : false;
  let target = null;
  if (type === 'RULES_CANCELLED' && typeof d.scheduledRequestId === 'string') { target = await t.one('SELECT * FROM pte_rule_edits WHERE request_id=$1 AND acct_id=$2 FOR UPDATE', [d.scheduledRequestId, ta.id]); await moveRow(t, target, 'cancelled', { result: { cancelledBy: rid, seq: ev.sequence } }); }
  if (moved) {
    await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES(NULL,$1,$2,$3)', ['pte.rules.result', ta.fs_account || 'T' + ta.id, JSON.stringify({ trade: 'T' + ta.id, ext: ev.accountId, edit: Number(row.id), requestId: rid, op: row.op, action: d.action || null, staff: row.staff_id, reason: row.reason,
      changes: row.changes, status: row.status, type, automatic: !!d.automatic, code: d.code || undefined, detail: f.result.detail || undefined, rulesVersion: f.version, effectiveAt: f.effectiveAt || undefined, seq: ev.sequence, cancelled: target ? target.request_id : undefined })]);
  }
  if (type === 'RULES_APPLIED') {
    const bell = bellFor(ta, row, d, baseOfTa(ta));
    if (bell) await core.notify(t, ta.user_id, bell[0], bell[1], 'account?acct=' + ta.fs_account);
  }
}

// ---------- routes (mounted by server/pte/adminapi.js inside /api/admin/pte; that file's API-key refusal and no-store apply) ----------
function mount(r, h, deps) {
  const { need, pteAccount, endedWhy, engineFail, isEng } = deps;
  const can = (u) => need(u, 'risk');
  // adminapi's pteAccount reads a few columns; the rules need the whole row (kind, start_balance, rules)
  const full = async (raw) => { const t = await pteAccount(raw); return db.one('SELECT * FROM trade_accounts WHERE id=$1', [t.id]); };
  const open = async (raw) => { const ta = await full(raw); const why = endedWhy(ta); if (why) bad(why + ' Its rules cannot be changed.', 409); if (ta.status === 'provisioning') bad('This account is not open on the engine yet.', 409); return ta; };
  const wrap = (fn) => h(async (req, res) => { can(req.user); try { return await fn(req, res); } catch (e) { if (isEng(e)) return engineFail(res, e); throw e; } });
  // GET /pte/account/:id/terms: the engine's terms now, the scheduled change, pauses, halted markets, our latest changes
  r.get('/pte/account/:id/terms', wrap(async (req) => view(await full(req.params.id))));
  // POST /pte/account/:id/rules/preview { op, when?, set?, market?, reason }: nothing changes; returns the outcome and an edit id
  r.post('/pte/account/:id/rules/preview', wrap(async (req) => preview(req.user, await open(req.params.id), req.body || {})));
  // POST /pte/account/:id/rules/apply { edit, confirm: true }: sends exactly the previewed command
  r.post('/pte/account/:id/rules/apply', wrap(async (req) => { const b = req.body || {}; if (b.confirm !== true) bad('Confirm the change first.'); return apply(req.user, await full(req.params.id), b.edit); }));
}

module.exports = { mount, onEvent, termsFix, termsOf, termChanges, editTerms, editHalt, preview, apply, view, codeText, TERMS, PREVIEW_TTL_MS };

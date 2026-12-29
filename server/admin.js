// Back office API. All routes require a staff role (admin, support, risk, finance).
const express = require('express');
const db = require('./db');
const core = require('./core');
const R = require('./rules');
const sim = require('./sim');
const pay = require('./payments');
const content = require('./content');
const I = require('./integrations');
const PW = require('./perpsw');
const catalogMod = require('./catalog');
const { bad, clean, shortDate, ago, round2, tradeDate } = require('./util');

const can = (u, ...roles) => u.role === 'admin' || roles.includes(u.role);
// Money in trader notifications: $1,234.50 and +$500.00 / -$500.00
const usd2 = (v) => '$' + Math.abs(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sgnUsd = (v) => (Number(v) < 0 ? '-' : '+') + usd2(v);
const need = (u, ...roles) => { if (!can(u, ...roles)) bad('Your role cannot do this.', 403); };
// Reads behind a board: the roles that open any of these boards (server/boroles.js BOARDS; admins always)
const BR = require('./boroles');
const needBoard = (u, ...boards) => { if (!BR.rolesFor(...boards).concat('admin').includes(u.role)) bad('This is not available for your role.', 403); };

// Reinstate a breached account at its balance from the start of the breach day, whenever the reinstate happens.
// The breach day's loss comes from its trades, so a dispute decided days later still gets the loss back and keeps its floor.
// A losing breach day is undone, so its trades stop counting: they move to trades_void (reason 'reinstate') and that day's closed
// row in days (if the day was already rolled over) goes with them. The balance, days, the Journal and the back office then agree.
// The inactivity clock restarts at the reinstatement (reinstated_at, read by automations.js). Both reinstate paths (the account
// tool and a closure review) come through here. actor: the staff member who made it happen (for the audit entry).
// The floor and high-water mark as a trading day opened: the snapshot sim.ingestTrade saves on the day's first trade; for days
// traded before it was saved, the previous closed day's floor and highest close (or the starting floor on the first day)
const dayOpen = async (c, cat, a, day) => {
  const s = (a.sim || {}).dayOpen; if (s && s.day === day) return { floor: Number(s.floor), peak: Number(s.peak), from: 'snapshot' };
  const prev = await c.one('SELECT floor::float f, (SELECT max(eod_balance)::float FROM days WHERE account_id=$1 AND day < $2) pk FROM days WHERE account_id=$1 AND day < $2 ORDER BY day DESC LIMIT 1', [a.id, day]);
  if (prev) return { floor: Number(prev.f), peak: Math.max(Number(a.start_bal), Number(prev.pk)), from: 'days' };
  return { floor: round2(Number(a.start_bal) - R.rulesFor(cat, a).maxLoss), peak: Number(a.start_bal), from: 'start' };
};
const voidTxt = (n) => (n ? ` The ${n === 1 ? 'trade' : n + ' trades'} from that day no longer ${n === 1 ? 'counts' : 'count'} toward your balance or stats.` : '');
// SkyX (perps) accounts are reinstated by the engine instead (it refuses when the account would break a rule again at
// once; staff adjust the balance first), never by writing the balance here.
// A perps account without its trading account is refused (PW.needTrade), never reinstated by the futures writer.
const reinstate = async (id, actor) => (await PW.tradeOf(id) ? PW.reinstate(id, { actor, reason: 'Reinstated after review' }).then((r) => ({ voided: 0, day: null, restored: 0, status: r.status, perps: true }))
  : (await PW.isPerps(await db.one('SELECT * FROM accounts WHERE id=$1', [id]))) ? PW.needTrade(id, null, 'it cannot be reinstated') : reinstateFutures(id, actor));
const reinstateFutures = (id, actor) => db.tx(async (c) => {
  const a = await c.one("SELECT *, today_date::text td, ((breached_at AT TIME ZONE 'America/New_York')::date)::text bdt, (SELECT max(day)::text FROM trades WHERE account_id=accounts.id) bd FROM accounts WHERE id=$1 FOR UPDATE", [id]);
  if (!a || a.phase !== 'breached') bad('Only a closed (breached) account can be reinstated.');
  // Loss rules break on the last trading day: its trades say what was lost. Closures for other reasons (inactivity, staff) lost nothing.
  const lossRule = /^(Max loss|Daily loss limit)/i.test(a.breach_reason || '');
  const tr = lossRule && a.bd ? await c.one('SELECT count(*)::int n, COALESCE(sum(pnl),0)::float s FROM trades WHERE account_id=$1 AND day=$2', [id, a.bd]) : { n: 0, s: 0 };
  const lost = !lossRule ? 0 : tr.n ? Number(tr.s) : a.td && a.td === a.bdt ? Number(a.today_pnl) : 0;
  const bal = round2(Number(a.balance) - Math.min(0, lost));
  // Only a day that lost money is given back; a day that ended up (intraday trailing) keeps its trades and its balance
  const undo = tr.n > 0 && lost < 0;
  let gone = null;
  if (undo) {
    await c.q(`INSERT INTO trades_void(trade_id,account_id,ts,day,instrument,side,qty,pnl,hold_min,tag,note,over_limit,reason,phase,voided_by)
      SELECT id,account_id,ts,day,instrument,side,qty,pnl,hold_min,tag,note,over_limit,'reinstate','breached',$3 FROM trades WHERE account_id=$1 AND day=$2 ORDER BY id`, [id, a.bd, actor || null]);
    await c.q('DELETE FROM trades WHERE account_id=$1 AND day=$2', [id, a.bd]);
    gone = await c.one('DELETE FROM days WHERE account_id=$1 AND day=$2 RETURNING n_trades', [id, a.bd]);
  }
  // Intraday trailing: the floor and high-water mark go back to where they stood when the breach day opened, so that day's intraday
  // high (undone trades, or a day that ended up) no longer holds the floor up. A balance kept from a day that ended up counts as a close.
  let fl = null, pk = null, op = null;
  const cat = await core.catalog();
  if (lossRule && a.bd && R.rulesFor(cat, a).ddType === 'intraday') {
    op = await dayOpen(c, cat, a, a.bd);
    const held = (await c.one('SELECT COALESCE(sum(gross),0)::float n FROM payouts WHERE account_id=$1 AND status = ANY($2)', [id, core.OPEN_PAY])).n;
    pk = round2(Math.max(op.peak, bal + held)); fl = R.trailFloor(cat, Object.assign({}, a, { floor: op.floor }), pk);
  }
  // today_pnl is the sum of the live trades of today_date: less the undone trades when they were today's; a loss with no trades on
  // record (the old fallback) is cleared as before; any other closure keeps the day's trades, so it keeps their P&L
  const tp = undo ? (a.td === a.bd ? round2(Number(a.today_pnl) - Number(tr.s)) : Number(a.today_pnl)) : lossRule && !tr.n && a.td && a.td === a.bdt ? 0 : Number(a.today_pnl);
  // Otherwise the floor stays where it was before the breach; only if the restored balance would still sit on or under it is it moved
  // below. A breach day already closed counted as a trading day; it no longer does.
  const row = await c.one(`UPDATE accounts SET phase='active', breach_reason=NULL, balance=$2, floor=LEAST(COALESCE($5::numeric, floor), $2::numeric - 1), peak_eod=COALESCE($6::numeric, peak_eod), today_pnl=$3,
    days_traded=GREATEST(0, days_traded - $4::int), halted_today=false, breached_at=NULL, reinstated_at=now(), sim = COALESCE(sim, '{}'::jsonb) - 'staffClosed' WHERE id=$1 RETURNING floor::float, peak_eod::float`, [id, bal, tp, gone && gone.n_trades > 0 ? 1 : 0, fl, pk]);
  const floorMeta = Number(row.floor) !== Number(a.floor) ? { from: Number(a.floor), to: Number(row.floor), peak: { from: Number(a.peak_eod), to: Number(row.peak_eod) }, dayOpen: op ? op.from : undefined } : undefined;
  if (undo || floorMeta) await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, undo ? 'account.trades_voided' : 'account.reinstate_floor', id, { reason: 'reinstate', day: a.bd, trades: undo ? tr.n : 0, pnl: undo ? round2(tr.s) : 0, balance: { from: Number(a.balance), to: bal }, dayRowRemoved: !!gone, floor: floorMeta }]);
  return { voided: undo ? tr.n : 0, day: undo ? a.bd : null, restored: round2(bal - Number(a.balance)) };
});

// Settings that make the site less safe, shown at the top of the Health board (and logged at start-up)
function healthWarnings() { const out = []; const kw = I.keyWarning(); if (kw) out.push(kw);
  // production server settings: PUBLIC_URL and BASE_DOMAIN missing, test or QA switches left on (prodcheck.envWarnings)
  out.push(...require('./prodcheck').envWarnings());
  if (!pay.enabled() && !pay.testAllowed()) out.push('No payment processor is connected and test payments are off, so checkout refuses every payment. Connect Stripe, TailoredPay or Confirmo in Settings > Integrations.');
  return out; }
// Which staff roles may save each back-office setting (admins can save all of them)
const STORE_ROLES = [
  [/^catalog\.draft$/, ['risk']], [/^support\.(agents|reviews)$/, []], [/^support\./, ['support']], [/^finance\.refunds$/, ['finance', 'support']], [/^finance\./, ['finance']],
  // Disputes > Settings decides refunds, account pauses and card blocks after a chargeback: Finance. Support logs early warnings.
  [/^affiliate\.payments$/, ['finance']], [/^(risk|fraud|compliance)\./, ['risk']], [/^disputes\.settings$/, ['finance']], [/^disputes\./, ['finance', 'support']],
  // Users > KYC Setup > Accepted Documents and Users > Settings (privacy, login lock) are policy: Risk, which also sets the blocked
  // countries (LIST_ROLES.countries); RESTRAINTS lets Risk only make users.settings stricter. Records saved by KYC decisions, tags,
  // linked-account marks and change requests: Support and Risk. Any other users.* key (users.datareq is kept by the server): admins.
  [/^users\.(docs|settings)$/, ['risk']], [/^users\.(kycmeta|linkok|tags|changes)$/, ['support', 'risk']],
  // emails.rules holds test mode and its test address, which can send every email somewhere else: admins only
  // Email templates (emails.tpl, the custom emails and on/off state in emails.state, the footer in emails.brand) and referral rewards
  // (rewards.settings: Refer a Friend switch, friend offer and credits) and certificate templates (rewards.templates): admins only.
  // Support still keeps the suppression list, held-campaign notes and certificate revokes (emails.supp, emails.campheld, rewards.revoked).
  [/^emails\.(rules|tpl|state|brand)$/, []], [/^rewards\.(settings|templates)$/, []], [/^(emails|rewards|competitions)\./, ['support']], [/^analytics\./, ['support', 'risk', 'finance']], [/^health\./, ['support', 'risk', 'finance']]
];
// Settings-type keys: a save records which fields changed, from and to (non-secret values only), for the Audit Log
const SETTING_KEY = /\.(settings|security|rules|amlrules|holds)$/;
const SECRET_FIELD = /key|secret|token|passw|hash|dsn|signature|webhook|url|emailTo|address/i;
const auditVal = (v) => { if (v === undefined || v === null) return null; if (typeof v === 'object') { const t = JSON.stringify(v); return t.length > 120 ? t.slice(0, 117) + '...' : t; } return typeof v === 'string' ? v.slice(0, 120) : v; };
function settingChanges(was, now) { const a = was && typeof was === 'object' ? was : {}; const b = now && typeof now === 'object' ? now : {}; const out = {}; let more = 0;
  for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) { if (JSON.stringify(a[f]) === JSON.stringify(b[f])) continue; if (SECRET_FIELD.test(f)) { out[f] = { from: '(hidden)', to: '(hidden)' }; continue; } if (Object.keys(out).length >= 12) { more++; continue; } out[f] = { from: auditVal(a[f]), to: auditVal(b[f]) }; }
  return Object.keys(out).length ? Object.assign({ changes: out }, more ? { more } : {}) : {}; }
const storeRoles = (k) => { const m = STORE_ROLES.find(([re]) => re.test(k)); return m ? m[1] : []; };
// Settings that hold a role back: two-person approval limits and daily caps. Risk and Finance save their own settings, so they
// may make these stricter, but only an admin may loosen them (raise a limit, turn a cap or a second approval off).
// Each entry: the field, what loosening it means, and its effective strictness (a higher number is looser; a value the server
// would not read as a number counts as loosest, since the checks then never trigger).
const loose = (n) => (Number.isFinite(n) ? n : Infinity);
const RESTRAINTS = {
  'risk.settings': [['payoutTwo', 'raise the payout amount that needs two approvers', (v) => loose(Number(v || 5000))], ['dailyCap', 'raise or switch off the daily payout approval cap', (v) => { const n = Number(v == null ? 50000 : v); return n > 0 ? loose(n) : Infinity; }],
    ['twoClose', 'switch off the second person for closing accounts', (v) => (v === false ? 1 : 0)], ['twoReinstate', 'switch off the second person for reinstating accounts', (v) => (v === false ? 1 : 0)]],
  // Finance's daily sending limit: not set is $50,000 and 0 is no limit (core.sendCheck), the same reading as Risk's approval cap
  'finance.settings': [['twoAbove', 'raise the batch amount that needs a second person', (v) => loose(Number(v || 5000))], ['dailyCap', 'raise or switch off the daily sending limit', (v) => { const n = Number(v == null || v === '' ? 50000 : v); return n > 0 ? loose(n) : Infinity; }],
    ['hold48', 'switch off the 48-hour wait after a payout method changes', (v) => (v === false ? 1 : 0)]],
  // Users > Settings: personal details stay hidden and need a reason unless an admin says otherwise; the login lock (auth.lockAfter) only an admin raises
  'users.settings': [['mask', 'show personal details without asking', (v) => (v === false ? 1 : 0)], ['reason', 'show personal details or documents without a reason', (v) => (v === false ? 1 : 0)],
    ['lockAfter', 'allow more wrong passwords before the login lock', (v) => require('./auth').lockAfterOf(v)]],
  // Competitions > Leaderboard Settings (server/comps.js reads both as on unless set to false): full names in public and prizes without KYC
  'competitions.settings': [['hideName', 'show full last names on the leaderboard', (v) => (v === false ? 1 : 0)], ['kycWin', 'give prizes to winners who have not passed KYC', (v) => (v === false ? 1 : 0)]]
};
const loosened = (k, before, after) => { for (const [f, what, eff] of RESTRAINTS[k] || []) if (eff((after || {})[f]) > eff((before || {})[f])) return what; return ''; };
// Settings whose changes are kept in the audit log with the old and new values
const AUDIT_FULL = ['emails.rules', 'risk.settings', 'finance.settings', 'compliance.holds', 'compliance.amlrules', 'disputes.settings', 'users.settings', 'competitions.settings'];
// Users > Settings > Privacy, as the server applies it: both on unless an admin turned them off
// What a trader is told when their identity check is rejected by staff (email, notice and Settings, Identity)
const KYC_NO_LINE = require('./flows').KYC_NO_LINE;
const privacyOf = async () => { const v = ((await db.one("SELECT v FROM kv WHERE k='store.users.settings'")) || {}).v || {}; return { mask: v.mask !== false, reason: v.reason !== false }; };
// What every staff role gets about a trader's identity check: the legal name, birth year and age, never the full date of birth or
// the ID number ending (those come from POST /users/:id/reveal, with a reason, logged). idk lets boards spot the same name and date
// of birth on two accounts without holding either date (the same key as the Fraud board's). It is keyed with the server secret
// (integrations.mac), so a name and birth year cannot be tried against every date of the year to recover the hidden date.
const kycAge = (dob) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob || ''); if (!m) return null; const t = require('./util').bizDate().split('-').map(Number); return t[0] - +m[1] - (t[1] * 100 + t[2] < +m[2] * 100 + +m[3] ? 1 : 0); };
// the same legal name (normalised: accents, case, punctuation and word order ignored; identity.normName) and date of birth
const kycKey = (k) => (k && k.name && k.dob ? I.mac('doc|' + require('./identity').normName(k.name) + '|' + k.dob) : null);
const kycPub = (k) => (k && (k.name || k.provider) ? { name: k.name, dobYear: /^\d{4}/.test(k.dob || '') ? k.dob.slice(0, 4) : undefined, age: kycAge(k.dob), hasDob: !!k.dob, hasId: !!k.idLast4, idk: kycKey(k), country: k.country, idType: k.idType, at: k.at, provider: k.provider || undefined, rejectNote: k.rejectNote || undefined, dup: k.dup && Array.isArray(k.dup.with) ? { with: k.dup.with.slice(0, 5), why: k.dup.why || [], at: k.dup.at } : undefined } : null);
const LIST_ROLES = { announcements: ['support'], macros: ['support'], blocklist: ['risk', 'support'], countries: ['risk'], incidents: ['support', 'risk', 'finance'], affiliates: [], docs: ['support'], complaints: ['support', 'risk'] };
// Spreadsheet apps run cells that start with = + - @ as formulas
const cellSafe = (v) => (/^[=+\-@\t\r]/.test(v) ? "'" + v : v);

// ---- Two-person approvals (Team > Approval Rules). The first person's request waits; a different person completes it
// from Team > Approvals or by doing the same action. Each rule can be switched off in Team, except the ones in ALWAYS_TWO.
const APK = 'approvals.pending';
const soloStaff = async () => (await db.one("SELECT count(*)::int n FROM users WHERE role<>'trader' AND status='active'")).n < 2;
// The owner's rule: Advance Phase and Per-Account Rules (and Clear Overrides) always need a second person, whatever the Team switch
// or solo-staff mode says. With only one active staff member such a request waits until someone else joins.
const ALWAYS_TWO = ['advance', 'rules'];
async function ruleOn(kind) { if (ALWAYS_TWO.includes(kind)) return true; if (await soloStaff()) return false; const r = ((await db.one("SELECT v FROM kv WHERE k='store.team.rules'")) || {}).v || {}; if (r[kind] === false) return false;
  if (kind === 'close' || kind === 'reinstate') { const rs = ((await db.one("SELECT v FROM kv WHERE k='store.risk.settings'")) || {}).v || {}; if ((kind === 'close' ? rs.twoClose : rs.twoReinstate) === false) return false; }
  return true; }
async function pendingAll() { return ((await db.one('SELECT v FROM kv WHERE k=$1', [APK])) || {}).v || {}; }
async function pendingSave(v) { await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [APK, JSON.stringify(v)]); }
// Who may be the second person for each kind of request (admins can be for all of them). Matches who may do the action itself.
const APPROVERS = { riseresolve: ['finance'], ban: ['support', 'risk'], unban: ['support', 'risk'], kyc: ['risk', 'support'], kycok: ['risk', 'support'], close: ['risk'], reinstate: ['risk'], email: ['support'], adjust: ['risk'], advance: ['risk'], rules: ['risk'] };
const canApprove = (u, p) => !!(u && p && p.by !== u.id && can(u, ...(APPROVERS[p.kind] || [])));
// Returns null when the action should go ahead now; otherwise the waiting request. A request is only completed by a different
// person whose role may approve it, and it leaves the queue the moment it is completed.
// force: a second person even when the rule is switched off in Team (a duplicate identity); still not with a single staff member
async function secondPerson(req, kind, target, payload, desc, force) {
  if (force ? await soloStaff() : !(await ruleOn(kind))) return null; const key = kind + ':' + target; const all = await pendingAll(); const p = all[key];
  if (!p) { all[key] = { key, kind, target, payload, desc, by: req.user.id, byName: `${req.user.first} ${req.user.last || ''}`.trim(), at: new Date().toISOString() }; await pendingSave(all); await core.audit(req.user.id, 'approval.request', key, { desc }); return { second: true, msg: 'Sent for a second approval. Another person can approve it in Team > Approvals.' }; }
  if (p.by === req.user.id) bad(`You already asked for this (${p.desc || key}). It is waiting for another person to approve it in Team, Approvals.`, 409);
  if (!canApprove(req.user, p)) bad('Your role cannot approve this.', 403);
  delete all[key]; await pendingSave(all); await core.audit(req.user.id, 'approval.approve', key, { desc: p.desc, first: p.byName, firstId: p.by }); req.approvedFrom = p; return null;
}
// A waiting request that can no longer be applied (the account changed while it waited) leaves the queue, logged as declined with why
async function dropStale(req, key, why) { const all = await pendingAll(); const p = all[key]; if (!p) return; delete all[key]; await pendingSave(all); await core.audit(req.user.id, 'approval.reject', key, { desc: p.desc, first: p.byName, reason: why, auto: true }); }

// ---- Catalog price and rule approvals. Publishing a catalog whose prices or rules differ from the live one needs approval
// from an active staff member whose role has "Approve Price Changes" (catalog Permissions; admins always can) and who did not
// edit the draft. The approval is bound to a signature of the exact prices and rules being published.
const stable = (v) => (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}' : JSON.stringify(v === undefined ? null : v));
function catSig(c) {
  c = c || {}; const body = { plans: (c.plans || []).map((p) => ({ id: p.id, kind: p.kind || null, active: !!p.active, addons: p.addons || [], bundleOff: p.bundleOff || {},
    sizes: (p.sizes || []).map((z) => ({ size: Number(z.size), price: Number(z.price), activation: Number(z.activation || 0), reset: z.reset == null ? null : Number(z.reset), floor: Number(z.floor || 0), sched: z.sched && z.sched.price ? { price: Number(z.sched.price), at: z.sched.at || null } : null })) })),
    addons: c.addons || {}, planRules: c.planRules || {}, evalRules: c.evalRules || {}, instantRules: c.instantRules || {}, evalCommon: c.evalCommon || {}, fundedCommon: c.fundedCommon || {}, fundedCaps: c.fundedCaps || {},
    instantCommon: c.instantCommon || {}, instantCaps: c.instantCaps || {}, promos: c.promos || [], autos: c.autos || [], bundles: c.bundles || [], bundleRules: c.bundleRules || [], bundleSamePlan: !!c.bundleSamePlan, bundleMode: c.bundleMode || 'ladder', bundleLadder: c.bundleLadder || null, maxDiscountPct: c.maxDiscountPct == null ? 50 : Number(c.maxDiscountPct),
    resetPct: c.resetPct == null ? null : Number(c.resetPct), maxPromoPct: Number(c.maxPromoPct || 30), roles: ((c.x || {}).roles || {}).grid || null };
  return require('crypto').createHash('sha256').update(stable(body)).digest('hex').slice(0, 40);
}
const CAT_ROLE = { finance: 'Finance', risk: 'Risk', support: 'Support' };
function canApprovePrice(u, cat) {
  if (!u || !u.id || u.role === 'trader' || (u.status && u.status !== 'active')) return false; if (u.role === 'admin') return true;
  // only a role that opens the Catalog board can approve there (server/boroles.js): Finance is not named as an approver it cannot be
  const name = CAT_ROLE[u.role]; if (!name || !require('./boroles').opens(u, 'catalog')) return false; const R = ((cat && cat.x) || {}).roles;
  if (!R || !R.grid || !Array.isArray(R.caps)) return name === 'Finance' || name === 'Risk'; // the grid's defaults
  const i = R.caps.findIndex((c) => /^approve price/i.test(String(c))); return i >= 0 && !!(R.grid[name] || [])[i];
}
async function priceApprovers(cat) { return (await db.all("SELECT id, role, status, first, last FROM users WHERE role<>'trader' AND status='active'")).filter((u) => canApprovePrice(u, cat)); }
// On when the Team rule is on and at least two people could approve (with fewer nobody else could ever approve)
async function priceRuleOn(cat) { if (!(await ruleOn('price'))) return false; return (await priceApprovers(cat)).length > 1; }
// An order's paid total split over plans ({ planId: dollars }, summing to the total). Positive lines are weighed by amount: plan lines by
// their item (or the account an activation fee or reset is for), add-on lines with the plan line before them; discounts and coupons
// fall pro rata. Orders with no plan (credit packs) go under "credits".
function planShares(o, accPlan) {
  const total = Math.round((Number(o.tot) || 0) * 100); if (!total) return {};
  const items = Array.isArray(o.items) ? o.items : []; const w = {}; let j = 0; let last = null;
  const own = (items[0] && items[0].plan) || (o.acct && accPlan.get(o.acct)) || null;
  (Array.isArray(o.lines) ? o.lines : []).forEach((l) => { const amt = Number(l.amount) || 0;
    if (l.kind === 'plan') { const it = ['evaluation', 'instant', 'mixed'].includes(o.kind) ? items[j++] : null; last = (it && it.plan) || own || (o.kind === 'credits' ? 'credits' : 'other'); }
    if ((l.kind === 'plan' || l.kind === 'addon') && amt > 0) { const k = last || own || 'other'; w[k] = (w[k] || 0) + amt; } });
  const keys = Object.keys(w); const sum = keys.reduce((a, k) => a + w[k], 0); if (!keys.length || !sum) return { [own || (o.kind === 'credits' ? 'credits' : 'other')]: total / 100 };
  const out = {}; let left = total; keys.sort((a, b) => w[b] - w[a]).forEach((k, i) => { const c = i === keys.length - 1 ? left : Math.round(total * w[k] / sum); out[k] = c / 100; left -= c; });
  return out;
}
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v || null;
async function priceApproval(user, cat) {
  const live = await core.catalog(true); const liveSig = catSig(live); const d = await kvGet('store.catalog.draft'); const cur = !!d && d.base === (live.version || 1);
  const sig = cat ? catSig(cat) : cur ? d.sig || null : liveSig; const on = await priceRuleOn(live); const ap = await kvGet('catalog.approvals');
  const authors = (cur && d.authors) || []; const appr = await priceApprovers(live);
  const ok = ap && ap.sig && ap.sig === sig && !authors.includes(ap.by) && appr.some((u) => u.id === ap.by) ? ap : null;
  return { needs: !!(on && sig !== liveSig), on, matches: cur && !!d.sig && d.sig === sig, approved: ok ? { by: ok.by, name: ok.name, at: ok.at } : null, authors,
    canApprove: canApprovePrice(user, live) && !authors.includes(user.id), approvers: (() => { const names = [...new Set(appr.filter((u) => !authors.includes(u.id)).map((u) => `${u.first} ${u.last || ''}`.trim()))]; return names; })() };
}
// The draft is shared by all staff. Each save carries the revision it started from (prevRev, or the rev inside a draft that was read and changed);
// if someone else saved since, the save is refused (409) so a tab that is behind cannot overwrite newer edits. Drafts saved before revisions existed are not checked.
async function draftRevOk(body) {
  const prev = await kvGet('store.catalog.draft'); if (!prev || !prev.rev) return;
  const sent = body && body.prevRev !== undefined ? body.prevRev : body && body.value && typeof body.value === 'object' ? body.value.rev : undefined;
  if (sent !== prev.rev) bad('Someone else saved the catalog draft after this page loaded. Reload to see their changes before editing.', 409);
}
// Saving the Back Office draft: the server records who made each change and whose saves changed prices or rules (authors)
async function stampDraft(user, v) {
  if (!v || typeof v !== 'object') return v;
  v.rev = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); delete v.prevRev;
  const live = await core.catalog(true); const prev = await kvGet('store.catalog.draft'); const same = !!prev && prev.base === v.base;
  const prevSig = same ? prev.sig : catSig(live); const sig = v.cat ? catSig(v.cat) : same ? prev.sig || null : null; delete v.cat;
  const pc = new Map((((prev && prev.s) || {}).changes || []).map((c) => [c.id, c])); const name = `${user.first || ''} ${user.last || ''}`.trim() || 'Staff';
  const authors = new Set(same && Array.isArray(prev.authors) ? prev.authors : []); let mine = false;
  ((v.s && v.s.changes) || []).forEach((c) => { const o = pc.get(c.id); if (o && o.whoId) { c.whoId = o.whoId; c.who = o.who; if (!same && c.approve) authors.add(o.whoId); } else { c.whoId = user.id; c.who = name; if (c.approve) mine = true; } });
  if (mine || (prevSig && sig && sig !== prevSig) || (!same && sig && sig !== catSig(live))) authors.add(user.id);
  Object.assign(v, { sig, authors: [...authors] });
  const ap = await kvGet('catalog.approvals'); const ok = ap && ap.sig === sig && !authors.has(ap.by);
  ((v.s && v.s.changes) || []).forEach((c) => { if (c.approve) { c.approved = !!ok; c.by2 = ok ? ap.name : undefined; } });
  return v;
}

// The Support board's tickets with their messages: loaded with the back office, and again by the board every few seconds
// when something changed (GET /api/admin/tickets/live), so new chats and replies show without a page refresh
async function ticketData() {
  const [rows, msgs] = await Promise.all([
    db.all('SELECT t.*, COALESCE(u.email, t.guest_email, \'\') AS email, COALESCE(u.first, t.guest_name, \'Visitor\') AS first, CASE WHEN u.id IS NULL THEN \'\' ELSE u.last END AS last, u.tid FROM tickets t LEFT JOIN users u ON u.id=t.user_id ORDER BY t.updated_at DESC LIMIT 1000'),
      db.all('SELECT m.*, u.first AS afirst, u.last AS alast FROM ticket_msgs m LEFT JOIN users u ON u.id=m.author_id WHERE m.ticket_id IN (SELECT id FROM tickets ORDER BY updated_at DESC LIMIT 1000) ORDER BY m.created_at')
  ]);
  const TF = await require('./files').forTickets(rows.map((t) => t.id)); // attachment details per message (never the file bytes)
  const by = {}; msgs.forEach((m) => { (by[m.ticket_id] = by[m.ticket_id] || []).push(m); });
  const out = rows.map((t) => ({ id: t.id, user: t.user_id, tid: t.tid, name: `${t.first} ${t.last}`, email: t.email, subject: t.subject, category: t.category, channel: t.channel, status: t.status, priority: t.priority, created: t.created_at, updated: t.updated_at, assignee: t.assignee, review: t.review, rating: t.rating, rated: t.rated_at,
    msgs: (by[t.id] || []).map((m) => ({ staff: m.staff, internal: m.internal, auto: !!(m.staff && !m.internal && m.author_id == null && !m.ext_by) || undefined, by: (m.afirst ? `${m.afirst} ${m.alast || ''}`.trim() : '') || m.ext_by, body: m.body, at: m.created_at, files: TF[m.id] || undefined })) }));
  return { rows, out };
}

// One account as the back-office boards show it: balances, rules and payout status (the boot lists and the paged lists use the same rows)
// The purchase orders of passed evaluations, so their activation fee is read as the Fund drawer and the trader see it (core.feesOf with the order)
const passedOrds = async (rows) => { const ids = [...new Set(rows.filter((a) => a.phase === 'passed' && a.order_id).map((a) => a.order_id))]; if (!ids.length) return {};
  return Object.fromEntries((await db.all('SELECT id, items FROM orders WHERE id = ANY($1::int[])', [ids])).map((o) => [o.id, o])); };
// Two-step view of a row: plan display name with its route, the stage word and the linked ids (root = Phase 1). kin: { <root id>: { p1, p2, fd } }
const stageWord = (cat, a) => { if (!R.isTwoStep(cat, a)) return ''; return a.kind === 'funded' ? 'Funded' : R.stageOf(a) === 2 ? 'Phase 2' : 'Phase 1'; };
const rootOf = (cat, a) => (!R.isTwoStep(cat, a) ? null : a.kind === 'funded' || R.stageOf(a) === 2 ? ((a.steps || {}).root || null) : a.id);
const acctRow = (cat, a, openBy, cbBy, ordBy, kin) => {
    const two = R.isTwoStep(cat, a); const rt = two ? rootOf(cat, a) : null; const k = (rt && kin && kin[rt]) || {};
    const stop = R.payoutStop(a, R.cbFor(a, cbBy[a.user_id])); const q = a.kind === 'funded' ? R.payoutQuote(cat, a, Object.assign({ stop }, openBy[a.id] || {})) : null; const rr = R.rulesFor(cat, a); const daily = (a.addons || []).includes('daily');
    const cyc = q ? { profit: q.cycleProfit, best: R.cycleBest(a), win: a.cycle_win_days, needWin: daily ? 1 : rr.winDays, cons: rr.consOff || daily ? null : rr.consistency, checks: q.checks, owed: q.max, owedAll: Math.max(0, Math.floor(Math.min(q.withdrawable * q.split / 100, q.lifetimeLeft))), withdrawable: q.withdrawable } : null;
    return { id: a.id, comp: a.comp || null, parent: a.parent_id || null, user: a.user_id, tid: a.tid, name: `${a.first} ${a.last}`, email: a.email, plan: a.plan, size: a.size, platform: a.platform, planName: catalogMod.displayName(a.plan, { cat }), ...(two ? { twoStep: true, stage: stageWord(cat, a), chain: { root: rt, p1: k.p1 || (rt === a.id ? a.id : null), p2: k.p2 || null, fd: k.fd || null } } : {}), kind: a.kind, phase: a.phase, start: Number(a.start_bal), bal: Number(a.balance), floor: Number(a.floor), peak: Number(a.peak_eod), today: a.today_date === tradeDate() ? Number(a.today_pnl) : 0, halted: a.halted_today, days: a.days_traded, best: Number(a.best_day), payouts: a.payout_count, paid: Number(a.paid_total), resets: a.reset_count, freeResets: a.free_resets, addons: a.addons, breach: a.breach_reason, created: a.created_at, passed: (a.steps && a.steps.passed && two && !a.passed_at) ? a.steps.passed : a.passed_at, funded: a.funded_at, breached: a.breached_at, closed: a.closed_at, parent: a.parent_id, maxLoss: rr.maxLoss, minDays: rr.kind === 'evaluation' ? (rr.minDays || 0) : 0, dll: rr.dll, newsWin: rr.news ? rr.news.win : 0, target: rr.target || rr.goal || 0, ...(rr.ovr ? { ovr: rr.ovr } : {}), ...(a.kind === 'funded' ? { split: rr.split } : {}), ...((k) => (k ? { keep: Object.assign(k, { txt: R.keep100Text(k) }) } : {}))(R.keep100Of(a, rr)), avail: q ? q.max : 0, ready: q ? q.ok : false, winDays: a.cycle_win_days, stop, cycle: cyc, sim: a.sim, steps: a.steps || {}, ...(a.phase === 'passed' ? { actFee: core.feesOf(cat, a, (ordBy || {})[a.order_id] || null).activation } : {}), demo: /@demo\.fundedsky\.test$/.test(a.email) };
  };
// Accounts for a paged back-office list, with the open payouts and chargebacks their rows need
async function acctRows(cat, rows) {
  if (!rows.length) return [];
  const ids = rows.map((a) => a.id); const us = [...new Set(rows.map((a) => a.user_id))];
  const pays = await db.all('SELECT account_id, gross, status FROM payouts WHERE account_id = ANY($1::text[]) AND status = ANY($2::text[])', [ids, core.OPEN_PAY]);
  const openBy = {}; pays.forEach((p) => { const o = openBy[p.account_id] = openBy[p.account_id] || { held: 0, pending: false, failed: false }; o.held += Number(p.gross); if (p.status === 'failed') o.failed = true; else o.pending = true; });
  const cbs = await db.all("SELECT * FROM orders WHERE user_id = ANY($1::int[]) AND meta ? 'chargeback'", [us]);
  const cbBy = {}; cbs.forEach((o) => { (cbBy[o.user_id] = cbBy[o.user_id] || []).push(o); });
  const ordBy = await passedOrds(rows); await require('./trade/bridge').preload(rows);
  const roots = [...new Set(rows.map((a) => rootOf(cat, a)).filter(Boolean))]; const kin = {};
  if (roots.length) (await db.all("SELECT id, kind, stage, steps FROM accounts WHERE id = ANY($1::text[]) OR steps->>'root' = ANY($1::text[])", [roots])).forEach((x) => { const rt = roots.includes(x.id) && !(x.steps || {}).root ? x.id : (x.steps || {}).root; if (!rt) return; const o = kin[rt] = kin[rt] || {}; if (x.kind === 'funded') o.fd = x.id; else if (Number(x.stage) === 2) o.p2 = x.id; else o.p1 = x.id; });
  // an account whose rules can't be worked out (a plan size the catalogue doesn't list, e.g. classic 30000) comes back as a basic row
  // (rulesRow: rulesError true, every rule figure null) with a log line (at most once an hour per account), so one bad row never fails
  // a whole board and the account is never hidden from a list or a total
  const out = [];
  for (const a of rows) {
    try { out.push(acctRow(cat, a, openBy, cbBy, ordBy, kin)); } catch (e) {
      const at = BAD_ROW.get(a.id) || 0; if (Date.now() - at > 3600e3) { BAD_ROW.set(a.id, Date.now()); console.error(`[admin] account ${a.id}: its rules could not be worked out (plan ${a.plan}, size ${a.size}), shown without them: ${e && e.message}`); }
      out.push(rulesRow(cat, a));
    }
  }
  return out;
}
const BAD_ROW = new Map();
// The basic row of an account whose rules can't be worked out: who, what, where it stands and its balances, as stored; the rule
// figures (maxLoss, dll, target, minDays, split, payout figures) null, nothing available to pay. Boards show "Rules Unavailable".
function rulesRow(cat, a) {
  let planName = a.plan; try { planName = catalogMod.displayName(a.plan, { cat }); } catch (e) { planName = a.plan; }
  const n = (v) => (v == null ? null : Number(v));
  return { id: a.id, comp: a.comp || null, parent: a.parent_id || null, user: a.user_id, tid: a.tid, name: `${a.first} ${a.last}`, email: a.email, plan: a.plan, size: a.size, platform: a.platform, planName,
    kind: a.kind, phase: a.phase, start: n(a.start_bal), bal: n(a.balance), floor: n(a.floor), peak: n(a.peak_eod), today: a.today_date === tradeDate() ? Number(a.today_pnl) : 0, halted: a.halted_today, days: a.days_traded,
    best: n(a.best_day), payouts: a.payout_count, paid: n(a.paid_total), resets: a.reset_count, freeResets: a.free_resets, addons: a.addons, breach: a.breach_reason, created: a.created_at,
    passed: a.passed_at, funded: a.funded_at, breached: a.breached_at, closed: a.closed_at, rulesError: true, maxLoss: null, minDays: null, dll: null, newsWin: null, target: null, split: null,
    avail: 0, ready: false, winDays: a.cycle_win_days, stop: null, cycle: null, sim: a.sim, steps: a.steps || {}, demo: /@demo\.fundedsky\.test$/.test(a.email || '') };
}
function router(h) {
  const r = express.Router();
  // Run one of this router's own routes for a stored approval, as the approving staff member
  const fetchSelf = (path, base) => new Promise((resolve, reject) => {
    const req2 = { method: base.method || 'POST', url: path, originalUrl: '/api/admin' + path, path, headers: {}, body: base.body, user: base.user, query: {}, params: {}, get: () => '', ip: '' };
    const res2 = { statusCode: 200, headersSent: false, status(c) { this.statusCode = c; return this; }, json(o) { this.headersSent = true; if (this.statusCode >= 400) reject(Object.assign(new Error((o && o.error) || 'Failed'), { status: this.statusCode })); else resolve(o); }, setHeader() {}, end() { resolve({ ok: true }); }, send() { resolve({ ok: true }); } };
    r.handle(req2, res2, (e) => reject(e || new Error('Not found')));
  }).catch((e) => { const { HttpError } = require('./util'); if (HttpError && e.status && e.status < 500) throw new HttpError(e.status, e.message); throw e; });

  // Everything the back office boards read, in one call. Cheap enough at early-stage volumes.
  // Paged lists for boards with more rows than the boot data holds. Each answers { rows, total, page, per } with search and filters done
  // in SQL, so every row in the database can be reached. per is at most 100.
  const pageOf = (req) => { const per = Math.max(10, Math.min(100, parseInt(req.query.per, 10) || 50)); const page = Math.max(0, Math.min(100000, parseInt(req.query.page, 10) || 0)); return { per, page, off: page * per }; };
  const likeP = (q) => '%' + String(q || '').trim().slice(0, 80).replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  r.get('/accounts/page', h(async (req) => { needBoard(req.user, 'risk', 'platforms'); const { per, page, off } = pageOf(req); const w = []; const p = [];
    const ph = { live: "a.phase IN ('active','review','passed')", active: "a.phase='active'", breached: "a.phase='breached'", closed: "a.phase='closed'", passed: "a.phase='passed'", review: "a.phase='review'" }[req.query.phase]; if (ph) w.push(ph);
    if (req.query.kind === 'evaluation' || req.query.kind === 'funded') { p.push(req.query.kind); w.push(`a.kind=$${p.length}`); }
    if (req.query.plat) { p.push(clean(req.query.plat, 40)); w.push(`a.platform=$${p.length}`); }
    // stage=p1|p2: Phase 1 or Phase 2 of a 2-Step plan (accounts.stage 2 is Phase 2; Phase 1 is an evaluation at stage 1 of a two-step plan)
    if (req.query.stage === 'p1' || req.query.stage === 'p2') { const c2 = await core.catalog(); const two = (c2.plans || []).filter((x) => x && catalogMod.stepsOf(x.id, c2) === 2).map((x) => x.id);
      if (req.query.stage === 'p2') w.push("a.kind='evaluation' AND a.stage=2"); else { p.push(two); w.push(`a.kind='evaluation' AND COALESCE(a.stage,1)=1 AND a.plan = ANY($${p.length}::text[])`); } }
    if (req.query.comp === 'no') w.push('a.comp IS NULL');
    // era=futures (Trading Platforms > Futures Platforms, Read Only): accounts sold before SkyX only, with no trade account
    // and another platform; era=trade: the SkyX ones
    const TA = `EXISTS (SELECT 1 FROM trade_accounts t WHERE t.fs_account=a.id)`;
    if (req.query.era === 'futures') { p.push(require('./trade/bridge').PLATFORM); w.push(`NOT ${TA} AND a.platform IS DISTINCT FROM $${p.length}`); }
    else if (req.query.era === 'trade') { p.push(require('./trade/bridge').PLATFORM); w.push(`(${TA} OR a.platform = $${p.length})`); }
    if (req.query.q) { p.push(likeP(req.query.q)); w.push(`(a.id ILIKE $${p.length} OR u.tid ILIKE $${p.length} OR u.email ILIKE $${p.length} OR (u.first || ' ' || u.last) ILIKE $${p.length})`); }
    // limit use from the rules each account was sold with (rs): drawdown used = 1 - room / max loss, daily used = loss today / daily limit
    const RK = (k) => `NULLIF(COALESCE(a.rs->'o'->(CASE WHEN a.kind='evaluation' THEN 'eval' ELSE 'funded' END)->>'${k}', a.rs->'e'->>'${k}')::numeric, 0)`;
    const DD = `(1 - (a.balance - a.floor) / ${RK('maxLoss')})`; const DL = `(GREATEST(0, -a.today_pnl) / ${RK('dll')})`;
    const ord = { new: 'a.created_at DESC', breached: 'a.breached_at DESC NULLS LAST', bal: 'a.balance DESC', room: '(a.balance - a.floor) ASC', today: 'a.today_pnl ASC', loss: 'a.today_pnl ASC',
      dd: `${DD} DESC NULLS LAST`, daily: `${DL} DESC NULLS LAST`, risk: `GREATEST(COALESCE(${DD}, 0), COALESCE(${DL}, 0)) DESC` }[req.query.sort] || 'a.created_at DESC';
    p.push(per, off);
    const rows = await db.all(`SELECT a.*, u.email, u.first, u.last, u.tid, count(*) OVER() AS _total FROM accounts a JOIN users u ON u.id=a.user_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${ord}, a.id LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    const cat = await core.catalog();
    return { rows: await acctRows(cat, rows), total: rows.length ? Number(rows[0]._total) : 0, page, per }; }));
  // Finance > Ledger: every money movement (sales, resets, activations, refunds, payouts, chargebacks and their fees, affiliate
  // commission), newest first, a page at a time. The same rows the board built from the boot lists, but over the whole database.
  r.get('/ledger/page', h(async (req) => { need(req.user, 'finance'); const { per, page, off } = pageOf(req);
    const kv = await db.all("SELECT k, v FROM kv WHERE k LIKE 'dispute.%' OR k = 'store.affiliate.payments'");
    const disputes = kv.filter((x) => x.k.startsWith('dispute.')).map((x) => x.v).filter(Boolean); const affPay = ((kv.find((x) => x.k === 'store.affiliate.payments') || {}).v) || [];
    const extra = [].concat(
      disputes.filter((d) => ['lost', 'accepted'].includes(d.status) && d.closed && !d.afterRefund).map((d) => ({ id: 'TX-CB' + String(d.id).replace(/^CB-/, ''), ty: 'Chargeback', amt: -Number(d.amount || 0), who: '', ref: d.order || '', at: d.closed, uid: Number.isInteger(+d.user) ? +d.user : null })),
      disputes.filter((d) => d.opened).map((d) => ({ id: 'TX-DF' + String(d.id).replace(/^CB-/, ''), ty: 'Chargeback', amt: -15, who: '', ref: (d.order || '') + ' · Dispute Fee', at: d.opened, uid: Number.isInteger(+d.user) ? +d.user : null })),
      (Array.isArray(affPay) ? affPay : []).filter((x) => require('./affiliates').sentRec(x)).map((x, i) => ({ id: 'TX-C' + (x.id ? String(x.id).replace(/^AC-/, '') : i + 1), ty: 'Commission', amt: -Number(x.amount || 0), who: 'Affiliate ' + (x.code || x.name || ''), ref: (x.ref || 'Commission') + (x.method ? ' · ' + x.method : ''), at: x.sentAt || x.at, uid: Number.isInteger(+x.user) ? +x.user : null })))
      .filter((x) => x.at && !isNaN(new Date(x.at)));
    const ty = { Sale: 1, Reset: 1, Activation: 1, Renewal: 1, Payout: 1, Refund: 1, Chargeback: 1, Commission: 1 }[req.query.type] ? req.query.type : '';
    const p = [JSON.stringify(extra)]; const w = [];
    if (ty) { p.push(ty); w.push(`tx.ty = $${p.length}`); }
    if (req.query.q) { p.push(likeP(req.query.q)); w.push(`(tx.id ILIKE $${p.length} OR tx.ref ILIKE $${p.length} OR tx.who ILIKE $${p.length})`); }
    p.push(per, off);
    const rows = await db.all(`WITH tx AS (
        SELECT 'TX-S' || regexp_replace(o.code, '^FS-ORD-', '') id, CASE o.kind WHEN 'reset' THEN 'Reset' WHEN 'activation' THEN 'Activation' WHEN 'renewal' THEN 'Renewal' ELSE 'Sale' END ty, o.total::float amt, u.first || ' ' || u.last who, o.code ref, o.paid_at at, o.user_id uid FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status IN ('paid','refunding','refunded') AND o.paid_at IS NOT NULL
        UNION ALL SELECT 'TX-R' || regexp_replace(o.code, '^FS-ORD-', ''), 'Refund', -COALESCE((o.meta->>'refundAmount')::numeric, GREATEST(0, o.total - COALESCE((o.meta->'processorRefunded'->>'amount')::numeric, 0)))::float, u.first || ' ' || u.last, o.code, o.refunded_at, o.user_id FROM orders o JOIN users u ON u.id=o.user_id WHERE o.refunded_at IS NOT NULL AND o.total > 0
        UNION ALL SELECT 'TX-R' || regexp_replace(o.code, '^FS-ORD-', '') || '-P', 'Refund', -(o.meta->'processorRefunded'->>'amount')::numeric::float, u.first || ' ' || u.last, o.code || ' · At Processor', (o.meta->'processorRefunded'->>'at')::timestamptz, o.user_id FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status IN ('paid','refunding','refunded') AND o.total > 0 AND COALESCE((o.meta->'processorRefunded'->>'amount')::numeric, 0) > 0
        UNION ALL SELECT 'TX-P' || regexp_replace(p.code, '^PO-', ''), 'Payout', -(p.amount + COALESCE(p.fee_refund, 0))::float, u.first || ' ' || u.last, p.code || COALESCE(' · ' || p.batch, ''), p.paid_at, p.user_id FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.status='paid' AND p.paid_at IS NOT NULL
        UNION ALL SELECT x.id, x.ty, x.amt, COALESCE(NULLIF(x.who, ''), (SELECT u.first || ' ' || u.last FROM orders o JOIN users u ON u.id=o.user_id WHERE o.code = split_part(x.ref, ' · ', 1) LIMIT 1), ''), x.ref, x.at, x.uid FROM jsonb_to_recordset($1::jsonb) AS x(id text, ty text, amt float, who text, ref text, at timestamptz, uid int))
      SELECT tx.*, count(*) OVER() AS _total FROM tx ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY tx.at DESC, tx.id LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    return { rows: rows.map((x) => ({ id: x.id, ty: x.ty, amt: Number(x.amt), who: x.who, ref: x.ref, at: x.at, st: 'Settled', uid: x.uid })), total: rows.length ? Number(rows[0]._total) : 0, page, per }; }));
  // The boot data is large (every list a board reads): at most BOOT_MAX builds run at once, the rest wait their turn, so a burst of
  // page loads cannot hold every list in memory at the same time (the Dec 22 audit's out-of-memory under 12 parallel loads)
  const BOOT_MAX = Math.max(1, parseInt(process.env.BO_BOOT_MAX, 10) || 2); let bootRunning = 0; const bootWait = [];
  const bootSlot = () => (bootRunning < BOOT_MAX ? (bootRunning++, Promise.resolve()) : new Promise((ok) => bootWait.push(ok)));
  const bootFree = () => { const nx = bootWait.shift(); if (nx) nx(); else bootRunning--; };
  // a build that takes longer than BO_BOOT_MS frees its slot for the next one (the slow build still finishes for its caller)
  r.get('/boot', h(async (req) => { await bootSlot(); let freed = false; const free = () => { if (!freed) { freed = true; bootFree(); } }; const t = setTimeout(free, parseInt(process.env.BO_BOOT_MS, 10) || 30000); try { return await bootBuild(req); } finally { clearTimeout(t); free(); } }));
  async function bootBuild(req) {
    const cat = await core.catalog();
    await require('./comps').syncSoon().catch((e) => console.error('comps sync', e.message));
    // The lists hold the newest rows of each kind, plus every row that still needs a person and anything asked for by id
    // (a deep link or a search result: wu = users, wa = accounts, wp = payouts, wo = orders). Load More raises a size (lu, la, lo, lp).
    const capN = (k, env, def, max) => Math.max(1, Math.min(max, parseInt(req.query[k], 10) || parseInt(process.env[env], 10) || def));
    // b: the board asking (its page sends it). Pages built from the board list ship the built-in content themselves, and only
    // Catalog reads the catalog's version history; a call without b (a reload, older pages) gets everything as before.
    const board = /^[a-z0-9]{2,30}$/.test(String(req.query.b || '')) ? String(req.query.b) : '';
    const CAP = { users: capN('lu', 'BO_CAP_USERS', 1500, 20000), accounts: capN('la', 'BO_CAP_ACCOUNTS', 2500, 50000), orders: capN('lo', 'BO_CAP_ORDERS', 2000, 30000), payouts: capN('lp', 'BO_CAP_PAYOUTS', 3000, 20000) };
    const wl = (k) => String(req.query[k] || '').split(',').map((x) => clean(x, 40)).filter(Boolean).slice(0, 25);
    const wuRaw = wl('wu'); const wantA = wl('wa'); const wantP = wl('wp'); const wantO = wl('wo');
    const wantU = wuRaw.length ? (await db.all('SELECT id FROM users WHERE id = ANY($1::int[]) OR upper(tid) = ANY($2::text[])', [wuRaw.filter((x) => /^\d{1,9}$/.test(x)).map(Number), wuRaw.map((x) => x.toUpperCase())])).map((x) => x.id) : [];
    const [accounts, orders, payouts, TD, outbox, auditRows, daily, notes] = await Promise.all([
      db.all(`SELECT a.*, u.email, u.first, u.last, u.tid FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id IN (SELECT id FROM accounts ORDER BY created_at DESC LIMIT $1) OR a.phase IN ('passed','review') OR a.id = ANY($2::text[]) OR a.user_id = ANY($3::int[])
        OR a.id IN (SELECT account_id FROM payouts WHERE status = ANY($4::text[]) OR code = ANY($5::text[])) ORDER BY a.created_at DESC`, [CAP.accounts, wantA, wantU, core.OPEN_PAY, wantP]),
      db.all(`SELECT o.*, u.email, u.first, u.last, u.tid FROM orders o JOIN users u ON u.id=o.user_id WHERE o.id IN (SELECT id FROM orders ORDER BY created_at DESC LIMIT $1) OR o.code = ANY($2::text[]) OR o.user_id = ANY($3::int[]) OR o.meta ? 'chargeback' OR (o.status='pending' AND o.meta ? 'payReview') ORDER BY o.created_at DESC`, [CAP.orders, wantO, wantU]),
      db.all(`SELECT p.*, u.email, u.first, u.last, u.tid, u.kyc_status, u.tax_status, u.rise_status, u.country FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.id IN (SELECT id FROM payouts ORDER BY requested_at DESC LIMIT $1) OR p.status = ANY($2::text[]) OR p.code = ANY($3::text[]) OR p.user_id = ANY($4::int[]) ORDER BY p.requested_at DESC`, [CAP.payouts, core.OPEN_PAY, wantP, wantU]),
      ticketData(),
      db.all('SELECT id,to_email,subject,template,status,created_at FROM outbox ORDER BY created_at DESC LIMIT 300'),
      // sign-in rows (auth.*) and a trader's own settings (trader.*) are on that trader's profile log, so they never push staff actions out of these 300
      db.all(`SELECT a.*, u.first, u.last, u.email, t.tid AS t_tid, t.first AS t_first, t.last AS t_last FROM (SELECT * FROM audit WHERE action NOT LIKE 'auth.%' AND action NOT LIKE 'trader.%' ORDER BY created_at DESC LIMIT ${req.user.role === 'admin' ? 300 : 1500}) a LEFT JOIN users u ON u.id=a.actor_id LEFT JOIN users t ON a.action LIKE 'user.%' AND t.id = CASE WHEN a.target ~ '^[0-9]{1,9}$' THEN a.target::int END ORDER BY a.created_at DESC`),
      db.all("SELECT day, sum(pnl)::float pnl, sum(n_trades)::int n, count(*)::int accts FROM days WHERE day > (now() - interval '90 days')::date GROUP BY day ORDER BY day"),
      db.all("SELECT k, v FROM kv WHERE k LIKE 'content.%'")
    ]);
    const tickets = TD.rows;
    // engine (PTE) payouts ready to send or failed: where the engine has them (Finance hides Mark Sent / Mark Failed / Retry until it confirmed)
    const engBy = await require('./pte/payouts').gateStates(payouts.filter((p) => p.status === 'approved' || p.status === 'failed').map((p) => p.id)).catch((e) => { console.error('[admin] engine payout states', e.message); return {}; });
    const engStuck = await require('./pte/payouts').stuckRejections().catch((e) => { console.error('[admin] engine stuck rejections', e.message); return []; });
    // Open payouts hold money out of the balance; chargebacks and pauses stop payouts
    const openBy = {}; payouts.filter((p) => core.OPEN_PAY.includes(p.status)).forEach((p) => { const o = openBy[p.account_id] = openBy[p.account_id] || { held: 0, pending: false, failed: false }; o.held += Number(p.gross); if (p.status === 'failed') o.failed = true; else o.pending = true; });
    const cbBy = {}; orders.filter((o) => o.meta && o.meta.chargeback).forEach((o) => { (cbBy[o.user_id] = cbBy[o.user_id] || []).push(o); });
    const ordBy = await passedOrds(accounts); await require('./trade/bridge').preload(accounts);
    const acctOut = await acctRows(cat, accounts);
    const affB = await require('./affiliates').board().catch((e) => { console.error('affiliate board', e.message); return { sum: {}, ord: {}, self: [], owed: [] }; });
    const kvs = await db.all("SELECT k, v FROM kv WHERE k LIKE 'settings.%' OR k LIKE 'dispute.%' OR k LIKE 'list.%' OR k LIKE 'store.%' OR k LIKE 'refclicks.%'");
    if (board && board !== 'catalog') kvs.splice(0, kvs.length, ...kvs.filter((x) => x.k !== 'store.catalog.versions'));
    const settings = {}; const disputes = [];
    const lists = {}; const storeV = {}; const clicks = {}; kvs.forEach((r) => { if (r.k.startsWith('settings.')) settings[r.k.slice(9)] = r.v; else if (r.k.startsWith('list.')) lists[r.k.slice(5)] = r.v; else if (r.k.startsWith('store.')) { if (r.k === 'store.webhooks.out' && req.user.role !== 'admin') return; storeV[r.k.slice(6)] = r.k === 'store.apikeys' ? (r.v || []).map((x) => ({ ...x, hash: undefined })) : r.v; } else if (r.k.startsWith('refclicks.')) clicks[r.k.slice(10)] = r.v; else disputes.push(r.v); });
    // People: the newest users, all staff, everyone waiting for an identity review, and the owner of every row loaded above, so no board shows a row without its person
    const own = new Set(wantU); [accounts, orders, payouts, tickets].forEach((l) => l.forEach((x) => own.add(x.user_id))); (lists.affiliates || []).forEach((x) => { if (Number.isInteger(+x.user)) own.add(+x.user); }); disputes.forEach((d) => { if (d && Number.isInteger(+d.user)) own.add(+d.user); });
    // settings go without the trader's journal (day notes and reviews): it is private, no board uses it, and it can be large.
    // Contact and sign-in identifiers stay on the server too: the phone (and its country, and the one in an affiliate application)
    // and the Google account id. Staff who need the phone ask for it with POST /users/:id/reveal.
    const users = await db.all(`SELECT id,tid,email,first,last,country,(COALESCE(NULLIF(phone, ''), settings->'affApp'->>'phone') IS NOT NULL) AS "hasPhone",role,verified,mfa_on,status,kyc_status,kyc,tax_status,rise_status,points,ref_code,referred_by,settings - 'notes' - 'reviews' - 'phoneIso' - 'googleSub' AS settings,agreements,created_at,last_login FROM users
      WHERE id IN (SELECT id FROM users ORDER BY created_at DESC LIMIT $1) OR role<>'trader' OR kyc_status='submitted' OR (settings->>'affApplied') = 'true' OR id = ANY($2::int[]) ORDER BY created_at DESC`, [CAP.users, [...own]]);
    const methods = await db.all('SELECT * FROM payout_methods WHERE id IN (SELECT id FROM payout_methods ORDER BY created_at DESC LIMIT 2000) OR user_id = ANY($1::int[]) ORDER BY created_at DESC', [[...new Set(wantU.concat(payouts.filter((p) => core.OPEN_PAY.includes(p.status)).map((p) => p.user_id)))]]);
    const integrations = (await I.list()).map((x) => ({ id: x.id, name: x.name, cat: x.cat, enabled: x.enabled, status: x.status, lastError: x.lastError, lastCheck: x.lastCheck, note: x.note || undefined }));
    // Outgoing webhook addresses and delivery details are for admins only; other staff see that a delivery happened and whether it worked
    const hooks = (await db.all("SELECT provider, event, ok, created_at, CASE WHEN provider LIKE 'out:%' OR provider='pte' THEN detail ELSE '' END detail FROM webhook_log ORDER BY id DESC LIMIT 200")).map((x) => (req.user.role === 'admin' ? x : Object.assign({}, x, { provider: /^out:/.test(x.provider) ? 'out' : x.provider, detail: '' })));
    const live = await db.one(`SELECT
      (SELECT count(DISTINCT s.user_id) FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.role='trader' AND s.seen_at > now() - interval '5 minutes')::int online,
      (SELECT count(*) FROM orders WHERE status='pending' AND created_at > now() - interval '30 minutes')::int checkout,
      (SELECT count(*) FROM trades WHERE ts > now() - interval '24 hours')::int trades24,
      (SELECT count(*) FROM trades WHERE ts > now() - interval '60 minutes')::int trades60`);
    const pulseRows = await db.all(`SELECT floor(extract(epoch FROM now() - t)/60)::int m, count(*)::int n FROM (
      SELECT ts t FROM trades WHERE ts > now() - interval '60 minutes' UNION ALL SELECT created_at FROM orders WHERE created_at > now() - interval '60 minutes'
      UNION ALL SELECT created_at FROM users WHERE created_at > now() - interval '60 minutes' UNION ALL SELECT created_at FROM audit WHERE created_at > now() - interval '60 minutes') x GROUP BY 1`);
    const T0 = "(date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York')";
    live.geo = await db.all(`SELECT c country, sum(o)::int orders, sum(su)::int signups, sum(po)::int payouts, sum(li)::int logins, sum(tr)::int trades FROM (
      SELECT u.country c, 1 o, 0 su, 0 po, 0 li, 0 tr FROM orders x JOIN users u ON u.id=x.user_id WHERE x.status='paid' AND x.paid_at >= ${T0}
      UNION ALL SELECT country, 0, 1, 0, 0, 0 FROM users WHERE role='trader' AND created_at >= ${T0}
      UNION ALL SELECT u.country, 0, 0, 1, 0, 0 FROM payouts x JOIN users u ON u.id=x.user_id WHERE x.requested_at >= ${T0}
      UNION ALL SELECT u.country, 0, 0, 0, 1, 0 FROM (SELECT DISTINCT user_id FROM sessions WHERE seen_at >= ${T0}) s JOIN users u ON u.id=s.user_id WHERE u.role='trader'
      UNION ALL SELECT u.country, 0, 0, 0, 0, count(*) FROM trades t JOIN accounts a ON a.id=t.account_id JOIN users u ON u.id=a.user_id WHERE t.ts >= ${T0} GROUP BY u.country
    ) z WHERE c IS NOT NULL AND c <> '' GROUP BY c ORDER BY 1`);
    live.pulse = Array.from({ length: 60 }, (_, i) => { const r = pulseRows.find((x) => x.m === 59 - i); return r ? r.n : 0; });
    // Totals from SQL: the lists above are capped, so boards show these counts instead of counting rows
    const counts = await db.one(`SELECT (SELECT count(*) FROM users WHERE role='trader')::int traders, (SELECT count(*) FROM users)::int users, (SELECT count(*) FROM users WHERE role<>'trader')::int staff, (SELECT count(*) FROM outbox)::int emails,
      (SELECT count(DISTINCT referred_by) FROM users WHERE referred_by IS NOT NULL)::int referrers, (SELECT count(*) FROM users WHERE role='trader' AND points > 0)::int "withCredits",
      (SELECT count(*) FROM orders)::int orders, (SELECT count(*) FROM accounts)::int accounts, (SELECT count(*) FROM payouts)::int payouts, (SELECT count(*) FROM tickets)::int tickets,
      (SELECT count(*) FROM orders WHERE status='paid' AND paid_at >= ${T0})::int "paidToday", (SELECT COALESCE(sum(total),0)::float FROM orders WHERE status='paid' AND paid_at >= ${T0}) "revToday",
      (SELECT COALESCE(sum(total),0)::float FROM orders WHERE status='paid' AND paid_at >= ${T0} - interval '29 days') "rev30", (SELECT count(*) FROM orders WHERE status='paid' AND paid_at >= ${T0} - interval '29 days')::int "paid30", (SELECT COALESCE(sum(total),0)::float FROM orders WHERE status='paid' AND paid_at >= ${T0} - interval '59 days' AND paid_at < ${T0} - interval '29 days') "revPrev30",
      (SELECT COALESCE(sum(total),0)::float FROM orders WHERE status='paid' AND paid_at >= ${T0} - interval '89 days') "rev90", (SELECT COALESCE(sum(total),0)::float FROM orders WHERE status='paid' AND paid_at >= ${T0} - interval '364 days') "rev365",
      (SELECT count(*) FROM accounts WHERE kind='funded' AND phase IN ('active','review'))::int "fundedLive", (SELECT count(*) FROM accounts WHERE kind='funded' AND phase IN ('active','review') AND balance > start_bal)::int "fundedProfit",
      (SELECT count(*) FROM accounts WHERE kind='evaluation' AND phase='active')::int "evalLive",
      (SELECT count(*) FROM accounts WHERE phase='breached' AND breached_at >= ${T0})::int "breachedToday",
      (SELECT count(*) FROM users WHERE role='trader' AND kyc_status='verified')::int "verifiedUsers", (SELECT count(*) FROM users WHERE role='trader' AND status IN ('suspended','banned'))::int "lockedUsers",
      (SELECT count(*) FROM (SELECT balance, floor, today_pnl, COALESCE(CASE WHEN ovr->>'k'=kind THEN ovr->'v'->>'maxLoss' END, rs->'o'->(CASE WHEN kind='evaluation' THEN 'eval' ELSE 'funded' END)->>'maxLoss', rs->'e'->>'maxLoss')::numeric ml, CASE WHEN ovr->>'k'=kind AND ovr->'v' ? 'dll' THEN NULLIF((ovr->'v'->>'dll')::numeric, 0) ELSE COALESCE(rs->'o'->(CASE WHEN kind='evaluation' THEN 'eval' ELSE 'funded' END)->>'dll', rs->'e'->>'dll')::numeric END dll FROM accounts WHERE phase='active') x WHERE (balance - floor) <= 0.3 * ml OR -today_pnl >= 0.7 * dll)::int "nearLimit", (SELECT count(*) FROM accounts WHERE phase='passed')::int "passedWaiting",
      (SELECT count(*) FROM users WHERE kyc_status='submitted')::int "kycQueue", (SELECT count(*) FROM tickets WHERE status <> 'solved')::int "openTickets", (SELECT count(*) FROM outbox WHERE status='failed' AND created_at > now() - interval '24 hours')::int "mailFailed24", (SELECT count(*) FROM outbox WHERE status IN ('sent','delivered','opened','clicked','bounced','complaint') AND created_at > now() - interval '24 hours')::int "mailSent24",
      (SELECT count(*) FROM payouts WHERE status='requested')::int "toReview", (SELECT count(*) FROM payouts WHERE status='approved')::int "toSend"`);
    counts.loaded = { users: users.length, orders: orders.length, accounts: accounts.length, payouts: payouts.length }; counts.cap = CAP;
    counts.capped = { users: counts.users > users.length, orders: counts.orders > orders.length, accounts: counts.accounts > accounts.length, payouts: counts.payouts > payouts.length, emails: counts.emails > outbox.length };
    // Each staff role gets only what its boards use (server/boroles.js); admins get it all
    return require('./boroles').bootFor(req.user, {
      settings, disputes, lists, store: Object.assign(storeV, { 'emails.supp': await require('./mail').suppList() }), clicks, integrations, hooks, live, counts, approvals: Object.values(((await db.one("SELECT v FROM kv WHERE k='approvals.pending'")) || { v: {} }).v).map((p) => ({ ...p, canApprove: canApprove(req.user, p) })), payFirst: ((await db.one("SELECT v FROM kv WHERE k='payout.firstok'")) || { v: {} }).v, staffMfa: await db.all("SELECT id, mfa_on FROM users WHERE role<>'trader'"), staffSessions: (await db.all("SELECT s.user_id, s.ua, s.ip, s.created_at, s.seen_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.role<>'trader' ORDER BY s.seen_at DESC LIMIT 100")).map((x) => (['admin', 'risk'].includes(req.user.role) ? x : { ...x, ip: 'Risk only' })), taxOn: await I.on('track1099'), taxReq: await require('./flows').taxRequired(), contentDefault: board ? undefined : require('./content-seed.json'), newsWeek: content.newsWeek((await content.all()).news), newsRule: require('./ruletable').summary(cat).news,
      me: { id: req.user.id, first: req.user.first, last: req.user.last, email: req.user.email, role: req.user.role },
      // Which roles may save each setting (the same list the PUT /store/:key check uses), so boards show read-only what a role cannot save
      storeRoles: STORE_ROLES.map(([re, roles]) => [re.source, roles]),
      site: (() => { const hs = require('./hosts'); if (hs.BASE()) return hs.urlFor('root', ''); return (req.protocol || 'https') + '://' + String(req.get('host') || '').replace(/^admin\./, ''); })(),
      now: new Date().toISOString(), today: tradeDate(), payments: pay.mode(), catalog: cat,
      users: users.map((u) => { const st = u.settings; if (st && st.affApp && st.affApp.phone) st.affApp = Object.assign({}, st.affApp, { phone: undefined, phoneGiven: true }); return { ...u, demo: /@demo\.fundedsky\.test$/.test(u.email), kyc: kycPub(u.kyc) }; }), privacy: await privacyOf(),
      accounts: acctOut,
      orders: orders.map((o) => ({ id: o.id, code: o.code, user: o.user_id, tid: o.tid, name: `${o.first} ${o.last}`, email: o.email, kind: o.kind, lines: o.lines, items: o.items, subtotal: Number(o.subtotal), discount: Number(o.discount), total: Number(o.total), refundAmt: o.status === 'refunded' && o.meta && o.meta.refundAmount != null ? Number(o.meta.refundAmount) : undefined, refundPart: (o.meta && o.meta.refundCredits && o.meta.refundCredits.note) || undefined, procRefunded: o.meta && o.meta.processorRefunded && Number(o.meta.processorRefunded.amount) > 0 ? { amount: Number(o.meta.processorRefunded.amount), at: o.meta.processorRefunded.at } : undefined, promo: o.promo, status: o.status, method: o.pay_method, provider: o.provider, created: o.created_at, paid: o.paid_at, refunded: o.refunded_at, accounts: (o.meta && o.meta.accounts) || [], account: o.meta && o.meta.account, chargeback: (o.meta && o.meta.chargeback) || null, payReview: (o.status === 'pending' && o.meta && o.meta.payReview) || null, dispute: (o.meta && o.meta.dispute) || null, refundNote: (o.meta && o.meta.refundNote) || '', refundReason: (o.meta && o.meta.refundReason) || '', refundTook: (o.meta && o.meta.refundTook) || '', aff: (affB.ord[o.code] || {}).aff || null, com: (affB.ord[o.code] || {}).com || 0 })),
      aff: { sum: affB.sum, self: affB.self, owed: affB.owed },
      engStuck,
      payouts: payouts.map((p) => ({ code: p.code, account: p.account_id, user: p.user_id, tid: p.tid, name: `${p.first} ${p.last}`, email: p.email, country: p.country, kyc: p.kyc_status, tax: p.tax_status, rise: p.rise_status, tx: p.tx_hash, ref: p.provider_ref, sendState: p.send_state || null, sendNote: p.send_note || null, sendAt: p.send_at || null, hasDest: !!p.dest, tries: p.tries || 0, failedAt: p.failed_at, approvers: (p.approvers || []).map((x) => ({ id: x.id, name: x.name, note: x.note })), eng: engBy[p.id] || undefined, number: p.number, gross: Number(p.gross), split: p.split, amount: Number(p.amount), feeRefund: Number(p.fee_refund) || 0, payTotal: round2(Number(p.amount) + (Number(p.fee_refund) || 0)), cards: (p.quote && Array.isArray(p.quote.cards) && p.quote.cards.length) ? p.quote.cards : undefined, priorityDue: p.priority_due || undefined, method: p.method, rail: p.rail, status: p.status, batch: p.batch, note: p.note, reviewer: p.reviewed_by, requested: p.requested_at, approved: p.approved_at, paid: p.paid_at, denied: p.denied_at, cancelled: p.cancelled_at })),
      tickets: TD.out,
      outbox, audit: auditRows.map((a) => ({ at: a.created_at, by: a.first ? `${a.first} ${a.last}` : (a.meta && a.meta.actor) || 'System', action: a.action, target: a.target, meta: a.meta,
        // user.* rows that name the trader by numeric id (user.view): their name and T-id for the Detail column
        targetName: a.t_tid ? `${`${a.t_first || ''} ${a.t_last || ''}`.trim()} (${a.t_tid})` : undefined })),
      methods: methods.map((m) => ({ user: m.user_id, rail: m.rail, label: m.label, def: m.is_default, unlock: m.unlock_at, created: m.created_at })),
      // stored content as saved; stored lessons show the built-in course as traders get it (server/edu.js withSeed)
      daily, content: Object.fromEntries(notes.map((n) => [n.k.slice(8), n.k === 'content.lessons' ? content.withSeedLessons(n.v) : n.v]))
    }, storeRoles);
  }

  r.post('/users/:id', h(async (req) => {
    const u = await db.one('SELECT * FROM users WHERE id=$1', [+req.params.id]); if (!u) bad('User not found', 404);
    const b = req.body; const sets = []; const vals = [u.id];
    if (u.role !== 'trader' && (b.status !== undefined || b.kyc_status !== undefined || b.points !== undefined)) { need(req.user); if (u.id === req.user.id && b.status !== undefined) bad('You cannot change your own status.'); }
    // Staff credit adjustments: a whole number, a reason, and never below a zero balance
    if (b.points !== undefined) { need(req.user, 'support'); const d = Number(b.points); if (typeof b.points === 'boolean' || String(b.points).trim() === '' || !Number.isInteger(d) || d === 0) bad('Enter a whole number of credits, like 500 or -200.'); if (!clean(b.reason, 80)) bad('Add a reason for the adjustment.'); if (Number(u.points) + d < 0) bad(`That takes the balance below zero. This trader has ${Number(u.points).toLocaleString('en-US')} credits.`); }
    if (b.role !== undefined) { need(req.user); if (!['trader', 'admin', 'support', 'risk', 'finance'].includes(b.role)) bad('Unknown role'); if (u.id === req.user.id) bad('You cannot change your own role.'); vals.push(b.role); sets.push('role=$' + vals.length); }
    if (b.status === 'banned' && u.status !== 'banned') { need(req.user, 'support', 'risk'); const w = await secondPerson(req, 'ban', String(u.id), { status: 'banned', reason: clean(b.reason, 200) }, `Ban ${u.first} ${u.last} (${u.tid})`); if (w) return w; if (req.approvedFrom && !b.reason) b.reason = req.approvedFrom.payload.reason; }
    if (b.status === 'active' && u.status === 'banned') { need(req.user, 'support', 'risk'); const w = await secondPerson(req, 'unban', String(u.id), { status: 'active' }, `Lift the ban on ${u.first} ${u.last} (${u.tid})`); if (w) return w; }
    // An identity that matches another sign-up (identity.matchesFor: the same legal name and date of birth, or the same document)
    // always needs a second person, also with the rule switched off in Team; the request and the answer name the match
    if (b.kyc_status === 'verified' && u.kyc_status !== 'verified') { need(req.user, 'risk', 'support'); const dup = await require('./identity').matchesFor(u.id, u.kyc || {});
      const dupTxt = dup.length ? ` Same identity as ${dup.slice(0, 5).map((m) => `${m.tid} (${m.why.join('; ').toLowerCase()})`).join(', ')}.` : '';
      const w = await secondPerson(req, 'kycok', String(u.id), { kyc_status: 'verified' }, `Approve the identity check for ${u.first} ${u.last} (${u.tid}) by hand.${dupTxt}`, dup.length > 0);
      if (dup.length) await core.audit(req.user.id, 'kyc.duplicate', u.tid, { with: dup.map((m) => m.tid), why: [...new Set(dup.flatMap((m) => m.why))], step: w ? 'sent for a second approval' : req.approvedFrom ? 'approved by a second person' : 'approved (only one staff member)' });
      if (w) return Object.assign({}, w, dup.length ? { dup: dup.map((m) => ({ id: m.id, tid: m.tid, name: `${m.first} ${m.last}`, status: m.kyc_status, why: m.why })), msg: `This identity matches ${dup.map((m) => m.tid).join(', ')}. ${w.msg}` } : {}); }
    // A second person repeating a waiting rejection may leave the reason out: the first person's stored reason is used (as for close and reinstate).
    // A rejection is never saved without a reason, also when no second person is needed (one staff member, or the rule switched off).
    if (b.kyc_status === 'rejected' && u.kyc_status !== 'rejected') { need(req.user, 'risk', 'support'); const kycWait = (await pendingAll())['kyc:' + u.id]; if (!clean(b.reason, 200) && !(kycWait && kycWait.payload && kycWait.payload.reason)) bad('Write the reason for rejecting. It stays in the audit log; the trader gets a neutral message.'); const w = await secondPerson(req, 'kyc', String(u.id), { kyc_status: 'rejected', reason: clean(b.reason, 200) }, `Reject identity check for ${u.first} ${u.last} (${u.tid})`); if (w) return w; if (!clean(b.reason, 200)) b.reason = (req.approvedFrom && req.approvedFrom.payload && req.approvedFrom.payload.reason) || (kycWait && kycWait.payload && kycWait.payload.reason) || ''; if (!clean(b.reason, 200)) bad('Write the reason for rejecting. It stays in the audit log; the trader gets a neutral message.'); }
    if (b.status !== undefined) { need(req.user, 'support', 'risk'); if (!['active', 'suspended', 'banned'].includes(b.status)) bad('Unknown status'); vals.push(b.status); sets.push('status=$' + vals.length); if (b.status === 'banned' || b.status === 'suspended') await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]); }
    if (b.kyc_status !== undefined) { need(req.user, 'risk', 'support'); if (!['none', 'submitted', 'verified', 'rejected'].includes(b.kyc_status)) bad('Unknown status'); vals.push(b.kyc_status); sets.push('kyc_status=$' + vals.length); }
    if (b.points !== undefined) { need(req.user, 'support'); const d = Number(b.points); const why = clean(b.reason, 80); if (Math.abs(d) > 100000 && req.user.role !== 'admin') bad('Changes over 100,000 credits need an admin.', 403);
      await db.tx(async (c) => { const cur = await c.one('SELECT points FROM users WHERE id=$1 FOR UPDATE', [u.id]); if (Number(cur.points) + d < 0) bad('That takes the balance below zero.');
        // the same daily limit as pack grants: staff other than admins can add up to 100,000 credits of value to one trader in 24 hours,
        // counting these adjustments and pack grants together (the trader's row is locked, so two adjustments at once count both)
        if (d > 0 && req.user.role !== 'admin') { const day = (await c.one("SELECT COALESCE(sum((meta->>'value')::numeric),0)::float n FROM audit WHERE actor_id=$1 AND action IN ('packs.grant','user.points') AND target=$2 AND created_at > now() - interval '24 hours' AND (meta->>'value') ~ '^[0-9]+$'", [req.user.id, String(u.id)])).n;
          if (day + d > 100000) bad(`You have already given this trader ${day.toLocaleString('en-US')} credits of value today. With this change (${d.toLocaleString('en-US')}) it would pass 100,000, which needs an admin.`, 403); }
        await core.points(c, u.id, d, 'Adjusted by staff: ' + why, 'staff');
        await c.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [req.user.id, 'user.points', String(u.id), { value: String(Math.max(0, d)), delta: d, reason: why }]); });
      await core.notify(null, u.id, d > 0 ? `${d.toLocaleString('en-US')} credits added` : `${Math.abs(d).toLocaleString('en-US')} credits removed`, `Our team adjusted your credits: ${why}`, 'rewards'); }
    if (sets.length) await db.q(`UPDATE users SET ${sets.join(',')} WHERE id=$1`, vals);
    if (b.role !== undefined && b.role !== u.role) await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    const kycNew = b.kyc_status !== undefined && b.kyc_status !== u.kyc_status; const why = clean(b.reason, 200);
    // The staff reason is kept for staff (rejectNote, the audit log); the trader is told a neutral line, never a cause we did not check
    if (b.kyc_status === 'rejected' && kycNew) await db.q("UPDATE users SET kyc = COALESCE(kyc,'{}'::jsonb) || jsonb_build_object('rejectReason', $2::text, 'rejectNote', $3::text, 'rejectedAt', now()::text) WHERE id=$1", [u.id, KYC_NO_LINE, why]);
    if (b.kyc_status === 'verified' && kycNew) require('./mail').t('kycok', u.id, { url: require('./auth').BASE() + '/app#payouts' });
    if (b.kyc_status === 'rejected' && kycNew) require('./mail').t('kycno', u.id, { reason: KYC_NO_LINE, url: require('./auth').BASE() + '/app#settings?tab=identity' });
    if (b.kyc_status === 'verified' && kycNew) await core.notify(null, u.id, 'Identity verified', 'You can now receive payouts.', 'settings?tab=identity');
    if (b.status === 'suspended' && u.status !== 'suspended') require('./mail').t('suspended', u.id, { account: 'Your FundedSky account' });
    // The lock email promised to tell the trader when the review is done
    if (b.status === 'active' && u.status === 'suspended') { await core.notify(null, u.id, 'Your account is unlocked', 'Our review is done. You can log in, buy accounts, ask for payouts and redeem credits again.', 'dashboard'); require('./mail').t('unlocked', u.id, { url: require('./auth').BASE() + '/app' }); }
    // A ban closes every open trading account and tells the trader, as the Ban drawer says. Open payout requests are denied first and
    // their held profit released (core.closeTrader, as a refund does); the trader is told a neutral line, never the staff reason.
    if (b.status === 'banned' && u.status !== 'banned') { const shut = (await core.closeTrader(req.user.id, u.id, 'Banned' + (clean(b.reason, 200) ? ': ' + clean(b.reason, 200) : ''), 'Not paid: your account was closed by FundedSky. Contact support with any questions.')).closed; require('./mail').t('banned', u.id, { accounts: shut.length ? shut.join(', ') : 'None open' }); }
    // The staff note for a lock or ban is written when it actually happens (after any second approval), never while it waits
    const staffNote = async (body) => db.q("INSERT INTO kv(k,v) VALUES($1, jsonb_build_array($2::jsonb)) ON CONFLICT (k) DO UPDATE SET v = kv.v || $2::jsonb", ['note.user.' + u.id, JSON.stringify({ by: req.user.first + ' ' + req.user.last, at: new Date().toISOString(), body })]);
    if (b.status === 'banned' && u.status !== 'banned') await staffNote('Banned: ' + (clean(b.reason, 200) || 'No reason given') + (req.approvedFrom ? ` (asked by ${req.approvedFrom.byName}, approved by ${req.user.first} ${req.user.last})` : ''));
    if (b.status === 'active' && u.status === 'banned') await staffNote('Ban lifted' + (clean(b.reason, 200) ? ': ' + clean(b.reason, 200) : '') + (req.approvedFrom ? ` (asked by ${req.approvedFrom.byName}, approved by ${req.user.first} ${req.user.last})` : ''));
    if (b.status === 'active' && u.status === 'suspended') await staffNote('Unlocked' + (clean(b.reason, 200) ? ': ' + clean(b.reason, 200) : ''));
    if (b.status === 'suspended' && u.status !== 'suspended') await staffNote('Locked: ' + (clean(b.reason, 200) || 'No reason given'));
    if (b.kyc_status === 'rejected' && kycNew) await core.notify(null, u.id, 'We could not verify your identity', KYC_NO_LINE, 'settings?tab=identity');
    await core.audit(req.user.id, 'user.update', u.tid, Object.assign({}, b, { was: { status: u.status, kyc_status: u.kyc_status } }));
  }));

  // ---- Trading Account view (Users > profile > Trading Accounts > an account; /admin/users#acct?id=..). Every staff role can read it.
  // The numbers come from trader.acctView, the function that builds the trader's own dashboard, so staff see what the trader sees.
  // Trades are paged from /accounts/:id/trades; the account's tools reuse the POST routes below.
  r.get('/accounts/:id/full', h(async (req) => { need(req.user, 'support', 'risk', 'finance');
    const id = clean(req.params.id, 40); const a = await db.one('SELECT a.*, u.email, u.first, u.last, u.tid, u.status AS ustatus FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id=$1', [id]); if (!a) bad('Account not found', 404);
    // Opening an account is a look at its owner's data: the same user.view entry as the profile (one per person and trader every 30 minutes)
    if (!(await db.one("SELECT 1 FROM audit WHERE actor_id=$1 AND action='user.view' AND target=$2 AND created_at > now() - interval '30 minutes' LIMIT 1", [req.user.id, String(a.user_id)]))) await core.audit(req.user.id, 'user.view', String(a.user_id), {});
    const cat = await core.catalog(); const today = tradeDate();
    // an account whose rules can't be worked out (a plan size the catalogue doesn't list): a plain answer instead of a server error;
    // the lists still show it (rulesRow)
    try { R.rulesFor(cat, a); } catch (e) { bad(`The rules of ${a.id} can't be worked out (plan ${a.plan}, size ${Number(a.size).toLocaleString('en-US')} isn't in the catalogue), so its full view can't open. Its balance and status show in the lists. Ask engineering to fix the plan size.`, 409); }
    const [pays, orders, parent, days, trs, nToday, oldDays, oldTr, told, comps, platLive] = await Promise.all([
      db.all('SELECT * FROM payouts WHERE account_id=$1 ORDER BY requested_at DESC', [id]),
      db.all('SELECT * FROM orders WHERE user_id=$1 AND status<>$2 ORDER BY created_at DESC', [a.user_id, 'canceled']),
      a.parent_id ? db.one('SELECT * FROM accounts WHERE id=$1', [a.parent_id]) : null,
      db.all('SELECT * FROM days WHERE account_id=$1 ORDER BY day', [id]),
      // the trader's dashboard reads the last two years of trades for the largest position and position-rule breaks
      db.all("SELECT qty, over_limit FROM trades WHERE account_id=$1 AND day > (now() - interval '730 days')::date", [id]),
      db.one('SELECT count(*)::int n FROM trades WHERE account_id=$1 AND day=$2', [id, today]),
      db.all('SELECT attempt, day, pnl, n_trades, eod_balance, floor FROM days_reset WHERE account_id=$1 ORDER BY attempt, day', [id]),
      db.all('SELECT attempt, count(*)::int n, COALESCE(sum(pnl),0)::float pnl, min(day)::text first, max(day)::text last FROM trades_reset WHERE account_id=$1 GROUP BY attempt', [id]),
      db.all('SELECT title, body, created_at FROM notifications WHERE user_id=$1 AND go=$2 ORDER BY id DESC LIMIT 100', [a.user_id, 'account?acct=' + id]),
      content.all().then((c) => c.competitions || []),
      require('./fills').platLive(a.platform)
    ]);
    // Trades that do not count (undone by a reinstatement, or arrived after the account stopped trading): kept for audit only
    const voided = await db.all('SELECT reason, phase, count(*)::int n, COALESCE(sum(pnl),0)::float pnl, min(day)::text first, max(day)::text last FROM trades_void WHERE account_id=$1 GROUP BY reason, phase ORDER BY reason, phase', [id]);
    const ordById = Object.fromEntries(orders.map((o) => [o.id, o])); await require('./trade/bridge').preload(a);
    // SkyX: the trade account, our engine's positions and an engine (PTE) account's live equity, so the perps overlay gives
    // staff the same equity, loss used today and room as the trader's dashboard
    const tas = {}; const tpos = {}; const ta0 = await db.one('SELECT * FROM trade_accounts WHERE fs_account=$1', [id]);
    if (ta0) { tas[id] = ta0; tpos[ta0.id] = await db.all('SELECT * FROM trade_positions WHERE acct_id=$1', [ta0.id]); }
    const plive = ta0 ? await require('./pte/live').many([ta0]).catch(() => ({})) : {};
    const view = require('./trader').acctView(cat, a, { tas, tpos, plive, pays, ordById, cbOrders: orders.filter((o) => o.meta && o.meta.chargeback), accts: [a, parent].filter(Boolean), compsAll: comps, today, dd: days, trs });
    const row = (await acctRows(cat, [a]))[0];
    // Staff actions on this account and its payouts, approvals asked for it, and automatic rule events (rule.position)
    const log = await db.all(`SELECT l.created_at at, l.action, l.target, l.meta, s.first, s.last, s.role FROM audit l LEFT JOIN users s ON s.id=l.actor_id
      WHERE l.target=$1 OR (l.action LIKE 'approval.%' AND l.target LIKE '%:' || $1) OR l.target = ANY($2::text[]) ORDER BY l.id DESC LIMIT 300`, [id, pays.map((p) => p.code)]);
    const waiting = Object.values(await pendingAll()).filter((p) => p.target === id && ['close', 'reinstate', 'adjust', 'advance', 'rules'].includes(p.kind))
      .map((p) => ({ key: p.key, kind: p.kind, desc: p.desc, by: p.byName, at: p.at, amount: p.payload && p.payload.amount, reason: p.payload && p.payload.reason, mine: p.by === req.user.id, canApprove: canApprove(req.user, p) }));
    const two = { close: await ruleOn('close'), reinstate: await ruleOn('reinstate'), adjust: await ruleOn('adjust'), advance: await ruleOn('advance'), rules: await ruleOn('rules') };
    // Per-Account Rules: each rule's plan value, its value now, which are overridden, and the inactivity limit (for Extend)
    const rNow = R.rulesFor(cat, a); const rPlan = R.rulesFor(cat, Object.assign({}, a, { ovr: null }));
    const rules = { keys: ruleKeys(rPlan), plan: ruleVals(rPlan), now: ruleVals(rNow), ovr: (rNow.ovr && a.ovr && a.ovr.v) || null, dllMode: rNow.dllMode, ddType: rNow.ddType, scaling: !!rNow.scaling, idle: rNow.inactivity || 0, idlePlan: R.rulesFor(cat, Object.assign({}, a, { perks: {}, ovr: null })).inactivity || 0, ext: { used: staffExt(a), cap: EXT_CAP, left: Math.max(0, EXT_CAP - staffExt(a)) } };
    const att = {}; oldDays.forEach((d) => { (att[d.attempt] = att[d.attempt] || { attempt: d.attempt, days: [] }).days.push({ day: d.day, pnl: d.pnl, n: d.n_trades, eod: d.eod_balance, floor: d.floor }); });
    oldTr.forEach((t) => { Object.assign(att[t.attempt] = att[t.attempt] || { attempt: t.attempt, days: [] }, { trades: t.n, tradePnl: t.pnl, first: t.first, last: t.last }); });
    // SkyX (perps): the trade account as the engine holds it (null for a futures account)
    const engine = await PW.engineView(id);
    // its trades are fills on the trade account (UTC days), not trades rows: trades today, days with a trade (Days Traded) and the
    // trades of each day for the Days list
    let tradesToday = nToday.n;
    if (engine) {
      const ft = await db.one(`SELECT count(*) FILTER (WHERE (f.created_at AT TIME ZONE 'UTC')::date = $2::date)::int today, count(DISTINCT (f.created_at AT TIME ZONE 'UTC')::date)::int days
        FROM trade_fills f JOIN trade_accounts ta ON ta.id=f.acct_id WHERE ta.id=$1 AND f.epoch=ta.epoch`, [engine.id, R.utcDay()]);
      tradesToday = ft.today; engine.tradesToday = ft.today; engine.daysTraded = ft.days; view.days = ft.days;
    }
    return { engine, view, row, today, tradesToday, platLive, two, waiting, rules,
      owner: { id: a.user_id, tid: a.tid, name: `${a.first} ${a.last || ''}`.trim(), email: a.email, status: a.ustatus },
      flags: { paused: !!(a.sim && a.sim.paused), disputePause: (a.sim && a.sim.pausedFor) || '', staffClosed: !!(a.sim && a.sim.staffClosed), halted: !!a.halted_today },
      at: { created: a.created_at, passed: a.passed_at, funded: a.funded_at, breached: a.breached_at, closed: a.closed_at, reset: a.reset_at, reinstated: a.reinstated_at, lastTrade: a.last_trade_at, lastPayout: a.last_payout_at },
      days: days.map((d) => ({ day: d.day, pnl: Number(d.pnl), n: d.n_trades, eod: Number(d.eod_balance), floor: Number(d.floor) })),
      attempt: (a.reset_count || 0) + 1, attempts: Object.values(att).sort((x, y) => y.attempt - x.attempt), voided,
      payouts: pays.map((p) => ({ code: p.code, number: p.number, gross: Number(p.gross), split: p.split, amount: Number(p.amount), feeRefund: Number(p.fee_refund) || 0, payTotal: round2(Number(p.amount) + (Number(p.fee_refund) || 0)), status: p.status, rail: p.rail, method: p.method, note: p.note, requested: p.requested_at, approved: p.approved_at, paid: p.paid_at, denied: p.denied_at, cancelled: p.cancelled_at })),
      told: told.map((n) => ({ title: n.title, body: n.body, at: n.created_at })),
      log: log.map((l) => ({ at: l.at, action: l.action, target: l.target, meta: l.meta || {}, by: l.first ? `${l.first} ${l.last || ''}`.trim() : (l.meta && l.meta.actor) || 'System', role: l.role || '' })) };
  }));
  // The account's trades, newest first, a page at a time (per at most 100). attempt: an attempt before a reset (trades_reset).
  // from / to: trade dates (YYYY-MM-DD, Eastern), sym: one market.
  r.get('/accounts/:id/trades', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const { per, page, off } = pageOf(req);
    const id = clean(req.params.id, 40); const a = await db.one('SELECT reset_count FROM accounts WHERE id=$1', [id]); if (!a) bad('Account not found', 404);
    // SkyX (perps): its fills from trade_fills, in the same row shape (day and from/to are UTC dates; P&L is the fill's
    // realized P&L less its fee; hold and tag do not apply)
    { const ta = await PW.tradeOf(id); if (ta) return perpsFills(ta, req, per, page, off); }
    const cur = (a.reset_count || 0) + 1; const want = parseInt(req.query.attempt, 10); const old = Number.isInteger(want) && want >= 1 && want < cur; const T = old ? 'trades_reset' : 'trades';
    const p = [id]; const w = ['account_id=$1']; if (old) { p.push(want); w.push('attempt=$' + p.length); }
    const syms = (await db.all(`SELECT instrument FROM ${T} WHERE ${w.join(' AND ')} GROUP BY 1 ORDER BY count(*) DESC LIMIT 40`, p.slice())).map((x) => x.instrument);
    const dt = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
    if (dt(req.query.from)) { p.push(dt(req.query.from)); w.push('day >= $' + p.length); }
    if (dt(req.query.to)) { p.push(dt(req.query.to)); w.push('day <= $' + p.length); }
    const sym = clean(req.query.sym, 16); if (sym) { p.push(sym); w.push('instrument=$' + p.length); }
    p.push(per, off);
    const rows = await db.all(`SELECT id, ts, day::text AS day, instrument, side, qty, pnl::float AS pnl, hold_min, tag, ${old ? 'NULL::int' : 'over_limit'} AS over_limit, count(*) OVER() AS _total, sum(pnl) OVER()::float AS _sum
      FROM ${T} WHERE ${w.join(' AND ')} ORDER BY ts DESC, id DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    return { rows: rows.map((x) => ({ id: x.id, ts: x.ts, day: x.day, instrument: x.instrument, side: x.side, qty: x.qty, pnl: x.pnl, hold: x.hold_min, tag: x.tag, over: x.over_limit })), total: rows.length ? Number(rows[0]._total) : 0, sum: rows.length ? round2(rows[0]._sum) : 0, page, per, symbols: syms, attempt: old ? want : cur };
  }));

  async function perpsFills(ta, req, per, page, off) {
    const p = [ta.id]; const w = ['acct_id=$1'];
    const syms = (await db.all('SELECT market FROM trade_fills WHERE acct_id=$1 GROUP BY 1 ORDER BY count(*) DESC LIMIT 40', [ta.id])).map((x) => x.market);
    const dt = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
    if (dt(req.query.from)) { p.push(dt(req.query.from)); w.push(`(created_at AT TIME ZONE 'UTC')::date >= $${p.length}::date`); }
    if (dt(req.query.to)) { p.push(dt(req.query.to)); w.push(`(created_at AT TIME ZONE 'UTC')::date <= $${p.length}::date`); }
    const sym = clean(req.query.sym, 40); if (sym) { p.push(sym); w.push('market=$' + p.length); }
    p.push(per, off);
    const rows = await db.all(`SELECT id, created_at ts, ((created_at AT TIME ZONE 'UTC')::date)::text AS day, market, side, sz::float sz, px::float px, fee::float fee, kind, liquidity, (realized - fee)::float pnl, count(*) OVER() AS _total, sum(realized - fee) OVER()::float AS _sum
      FROM trade_fills WHERE ${w.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
    return { perps: true, tz: 'UTC', rows: rows.map((x) => ({ id: x.id, ts: x.ts, day: x.day, instrument: x.market, side: x.side, qty: x.sz, px: x.px, fee: x.fee, kind: x.kind, liquidity: x.liquidity, pnl: round2(x.pnl), hold: null, tag: null, over: null })),
      total: rows.length ? Number(rows[0]._total) : 0, sum: rows.length ? round2(rows[0]._sum) : 0, page, per, symbols: syms, attempt: 1 };
  }
  // Balance Adjustments (Risk): one person asks, a different risk reviewer or admin applies it. Registered before /accounts/:id/:action.
  r.post('/accounts/:id/adjust', h(async (req) => { need(req.user, 'risk'); const id = clean(req.params.id, 40); const acc = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); if (!acc) bad('Account not found', 404);
    const amt = round2(Number(req.body.amount)); if (!amt || !Number.isFinite(amt) || Math.abs(amt) > 100000) bad('Enter an amount up to $100,000.'); const why = clean(req.body.reason, 200); if (!why) bad('Add a reason.');
    const p = (await pendingAll())['adjust:' + id]; if (p && p.by !== req.user.id && Number(p.payload.amount) !== amt) bad(`Another adjustment of $${p.payload.amount} is waiting for this account. Approve or decline it first.`);
    const w = await secondPerson(req, 'adjust', id, { amount: amt, reason: why }, `Adjust ${id} by ${amt < 0 ? '-' : ''}$${Math.abs(amt).toLocaleString('en-US')}: ${why}`); if (w) return w;
    const by = req.approvedFrom ? req.approvedFrom.payload : { reason: why };
    // SkyX (perps): through the engine, once per request (key), and the day's starting equity moves with it, so a staff
    // correction is not counted as a day's trading gain or loss. Futures accounts: as before.
    let nb, eng = null;
    // Paper Trading Engine account: a balance adjustment on the engine (server/pte/adjust.js, id fs-adj-<audit id>, sent once,
    // looked up and never resent when the answer is unclear). The trader's bell comes from the engine's BALANCE_ADJUSTED (bridge).
    const pta = await PW.tradeOf(id);
    if (pta && pta.engine === 'pte') {
      const key = 'staff.adjust:' + id + ':' + (req.approvedFrom ? req.approvedFrom.at : require('crypto').randomUUID());
      const r0 = await require('./pte/adjust').staff(id, { amount: amt, key, reason: 'Staff adjustment', actor: req.user.id });
      if (r0.repeat && r0.state === 'applied') bad('This adjustment was already applied.', 409);
      if (r0.state === 'refused') bad(`The trading engine refused this adjustment: ${r0.message}`, 409);
      if (r0.state === 'conflict') bad(`The trading engine could not confirm adjustment ${r0.id}: ${r0.message}. The team has been alerted.`, 409);
      await core.audit(req.user.id, 'account.adjust', id, { amount: amt, reason: by.reason || why, asked: req.approvedFrom ? req.approvedFrom.byName : undefined, engine: 'pte', trade: 'T' + pta.id, adjustmentId: r0.id, state: r0.state, balance: r0.balanceAfter != null ? r0.balanceAfter : undefined });
      return r0.state === 'applied' ? { ok: true, applied: true, adjustmentId: r0.id } : { ok: true, applied: false, pending: true, adjustmentId: r0.id, msg: `Sent to the trading engine as ${r0.id}. The balance updates once the engine confirms it; it is never sent twice.` };
    }
    if (await PW.isPerps(acc)) { const key = 'staff.adjust:' + id + ':' + (req.approvedFrom ? req.approvedFrom.at : require('crypto').randomUUID()); const r0 = await PW.adjust(id, { amount: amt, key, reason: 'Staff adjustment', actor: req.user.id, shiftDay: true }); if (r0.dup) bad('This adjustment was already applied.', 409); nb = { user_id: acc.user_id, balance: r0.balance }; eng = { trade: 'T' + r0.tradeId, key, breach: r0.breach ? r0.breach.msg : undefined }; }
    else nb = await db.one('UPDATE accounts SET balance=balance+$2 WHERE id=$1 RETURNING user_id, balance', [id, amt]);
    await core.audit(req.user.id, 'account.adjust', id, Object.assign({ amount: amt, reason: by.reason || why, asked: req.approvedFrom ? req.approvedFrom.byName : undefined }, eng || {}));
    // The trader is told in their dashboard bell once the change is made (never while it waits for approval); the staff reason stays internal
    await core.notify(null, nb.user_id, `Balance adjusted on ${id}: ${sgnUsd(amt)}`, `FundedSky ${amt > 0 ? 'added' : 'removed'} ${usd2(Math.abs(amt))} ${amt > 0 ? 'to' : 'from'} this account. The balance is now ${Number(nb.balance) < 0 ? '-' : ''}${usd2(nb.balance)}.`, 'account?acct=' + id);
    return { ok: true, applied: true }; }));
  // ---- More account tools (Trading Account view > Tools). Each needs a reason, is checked again inside a locked transaction,
  // and is saved in the audit log, which the account's History reads. Registered before /accounts/:id/:action.

  // Advance Phase (Risk; a second person when the Team rule is on): an active evaluation passes now, through the same code as a pass
  // at the end of a trading day (sim.afterPass: the trader's notification, 500 credits, the Passed and Agreement-ready EMAILS, the team
  // alert; the Passed certificate follows from passed_at). The funded account then comes from the agreement and any activation fee,
  // as after every pass. Funded, competition, passed and closed accounts are refused, and so are paused ones (by staff or for a dispute).
  const advanceWhy = (a, cat) => (a.comp ? 'Competition accounts are ranked on their leaderboard and never pass, so they cannot be advanced.'
    : a.kind !== 'evaluation' ? 'Funded accounts have no next phase.'
    : cat && core.isPhase1(cat, a) && (a.phase === 'passed' || (a.steps && a.steps.passed)) ? 'This Phase 1 has already passed' + (a.steps && a.steps.phase2 && typeof a.steps.phase2 === 'string' ? ' and Phase 2 is ' + a.steps.phase2 : '') + '. Phase 2 opens on its own; there is nothing to advance.'
    : a.phase === 'passed' ? 'This evaluation has already passed. The funded account is created when the trader signs the agreement (and pays the activation fee, if the plan has one).'
    : a.phase === 'breached' ? 'This account is breached. Reinstate it first if the breach was a mistake.'
    : a.phase !== 'active' ? 'This account is closed and cannot be advanced.'
    : a.sim && a.sim.paused ? 'Resume the account before advancing it.'
    : a.sim && a.sim.pausedFor ? 'A payment dispute on this trader\'s order is open. Wait for it to close before advancing the account.' : '');
  const OPEN_PHASES = ['active', 'review', 'passed'];
  // Extend: the most days Support may add to one account in total (staff extensions only; see the route below)
  const EXT_CAP = 90;
  const staffExt = (a) => Math.max(0, Number((a.perks || {}).staffIdleDays) || 0);
  r.post('/accounts/:id/advance', h(async (req) => { need(req.user, 'risk'); const id = clean(req.params.id, 40); const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); if (!a) bad('Account not found', 404);
    const why = clean(req.body.reason, 200); if (!why) bad('Add a reason.');
    const cat = await core.catalog(); const no = advanceWhy(a, cat); if (no) { await dropStale(req, 'advance:' + id, no); bad(no); }
    if (((await PW.tradeOf(id)) || {}).engine === 'pte') { await dropStale(req, 'advance:' + id, PTE_NO.advance); bad(PTE_NO.advance, 409); }
    const w = await secondPerson(req, 'advance', id, { reason: why }, `Advance ${id} to Passed: ${why}`); if (w) return w;
    // SkyX (perps): the pass is made in the engine's transaction (perpsw.advance: trade account passed, outbox 'passed',
    // phase by the bridge's mirror); the outbox runs the after-pass steps once. Never a direct phase write here.
    { const ta = await PW.tradeOf(id); if (!ta && await PW.isPerps(a, cat)) await PW.needTrade(id, null, 'it cannot be advanced');
      if (ta) { const out = await PW.advance(id, { reason: 'Passed by FundedSky', actor: req.user.id });
        await core.audit(req.user.id, 'account.advance', id, { reason: why, from: 'active', to: 'passed', asked: req.approvedFrom ? req.approvedFrom.byName : undefined, trade: 'T' + ta.id, event: out.key, already: out.already || undefined });
        return { ok: true, phase: 'passed' }; } }
    await db.tx(async (c) => { const b = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [id]); const no2 = advanceWhy(b, cat); if (no2) bad(no2);
      const steps = Object.assign({}, b.steps || {}, { passed: new Date().toISOString() });
      const na = await c.one("UPDATE accounts SET phase='passed', passed_at=now(), steps=$2 WHERE id=$1 RETURNING *", [id, JSON.stringify(steps)]);
      await sim.afterPass(c, cat, b, na); });
    await core.audit(req.user.id, 'account.advance', id, { reason: why, from: 'active', to: 'passed', asked: req.approvedFrom ? req.approvedFrom.byName : undefined });
    return { ok: true, phase: 'passed' }; }));

  // Extend (Support or Risk; no second person: no money moves). Accounts have no end date. The one time limit is the inactivity rule
  // (closed after N days without a trade, server/automations.js), so this raises that limit for this account by a number of days,
  // the same way an extra-time card does (accounts.perks.idleDays, read by rules.perked). Only for active accounts that have the rule.
  // Support may add at most EXT_CAP days in total over the account's life; beyond that only Risk or an admin can extend. The cards and
  // staff share perks.idleDays (the days rules.perked adds to the limit), so staff days are also counted on their own in
  // perks.staffIdleDays, which only this route writes (every staff extension counts, whoever made it; a card's days never do).
  r.post('/accounts/:id/extend', h(async (req) => { need(req.user, 'support', 'risk'); const id = clean(req.params.id, 40); if (!(await db.one('SELECT 1 FROM accounts WHERE id=$1', [id]))) bad('Account not found', 404);
    const raw = String(req.body.days == null ? '' : req.body.days).trim(); const days = /^\d{1,3}$/.test(raw) ? +raw : 0; if (!(days >= 1 && days <= 90)) bad('Enter a whole number of days from 1 to 90.');
    const why = clean(req.body.reason, 200); if (!why) bad('Add a reason.');
    const cat = await core.catalog();
    const out = await db.tx(async (c) => { const a = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [id]);
      if (a.phase !== 'active') bad('Only an active account can be given more time.');
      const r0 = R.rulesFor(cat, a); if (!(r0.inactivity > 0)) bad('This account has no time limit: it has no inactivity rule and evaluations do not expire.');
      const used = staffExt(a); const left = Math.max(0, EXT_CAP - used);
      if (!can(req.user, 'risk') && used + days > EXT_CAP) bad(left ? `Support can extend an account by ${EXT_CAP} days in total, and ${used} are used: you can add up to ${left} more. Ask Risk or an admin for more.` : `Support can extend an account by ${EXT_CAP} days in total, and all ${EXT_CAP} are used. Ask Risk or an admin to extend it further.`, 403);
      const p0 = a.perks || {}; const perks = Object.assign({}, p0, { idleDays: (Number(p0.idleDays) || 0) + days, staffIdleDays: used + days });
      await c.q('UPDATE accounts SET perks=$2 WHERE id=$1', [id, JSON.stringify(perks)]);
      return { user: a.user_id, before: r0.inactivity, after: R.rulesFor(cat, Object.assign({}, a, { perks })).inactivity, staffTotal: used + days }; });
    await core.audit(req.user.id, 'account.extend', id, { days, reason: why, before: out.before, after: out.after, staffTotal: out.staffTotal });
    // The trader is told in their dashboard bell, without the staff reason
    await core.notify(null, out.user, `${id}: ${days} more inactivity ${days === 1 ? 'day' : 'days'}`, `FundedSky gave this account more time. It now closes only after ${out.after} days without a trade.`, 'account?acct=' + id);
    return { ok: true, before: out.before, after: out.after, staffTotal: out.staffTotal, staffLeft: Math.max(0, EXT_CAP - out.staffTotal) }; }));

  // Per-Account Rules (Risk; a second person when the Team rule is on): this one account's limits, without touching its plan.
  // Saved in accounts.ovr and applied by rules.rulesFor, so the rules engine, the trader's dashboard and every board read the same
  // numbers. A rule set back to the plan's value stops being an override; { clear: true } removes them all. A new max loss moves
  // the floor by the same amount the rules would (rules.floorShift); a change that would leave the account at or past a limit now
  // is refused, so it never closes an account by itself.
  const RULE_N = { dll: 'Daily Loss Limit', maxLoss: 'Max Loss', target: 'Profit Target', goal: 'Profit Goal Before First Payout', contracts: 'Max Contracts', minDays: 'Minimum Trading Days', consistency: 'Consistency (Best Day %)' };
  const ruleKeys = (r) => ['dll', 'maxLoss'].concat(r.kind === 'evaluation' ? ['target', 'minDays'] : r.instant ? ['goal'] : [], ['contracts', 'consistency']);
  // The value each rule has now, in the numbers staff type (0 = no daily limit, 0 = no consistency rule)
  const ruleVals = (r) => ({ dll: r.dllOff ? 0 : r.dll, maxLoss: r.maxLoss, target: r.target, goal: r.goal || 0, contracts: r.contracts, minDays: r.minDays || 0, consistency: r.consOff ? 0 : r.consistency });
  const ruleTxt = (k, v) => (k === 'dll' ? (v ? usd2(v) : 'No Limit') : k === 'consistency' ? (v ? v + '%' : 'Off') : ['contracts', 'minDays'].includes(k) ? String(v) : usd2(v));
  function rulesPlan(cat, a, b) {
    const plain = R.rulesFor(cat, Object.assign({}, a, { ovr: null })); const keys = ruleKeys(plain); const pv = ruleVals(plain);
    if (b.clear === true || b.clear === 'true') return { plain, keys, next: null };
    const set = b.set && typeof b.set === 'object' ? b.set : bad('Enter the rules to change.'); const size = Number(a.size); const v = {};
    Object.keys(set).forEach((k) => { if (!keys.includes(k)) bad(`${RULE_N[k] || 'That rule'} does not apply to this account.`); });
    for (const k of keys) { if (set[k] == null || set[k] === '') continue; const n = Number(set[k]); const whole = ['contracts', 'minDays'].includes(k);
      if (!Number.isFinite(n) || n < 0 || (whole && !Number.isInteger(n)) || Math.round(n * 100) !== Math.round(n * 1e6) / 1e4) bad(`Enter ${whole ? 'a whole number' : 'an amount'} for ${RULE_N[k]}.`);
      const lim = { dll: [0, size], maxLoss: [1, size / 2], target: [1, size], goal: [0, size], contracts: [1, 200], minDays: [0, 60], consistency: [0, 100] }[k];
      if (n < lim[0] || n > lim[1]) bad(`${RULE_N[k]} must be from ${k === 'consistency' || whole ? lim[0] : usd2(lim[0])} to ${k === 'consistency' ? '100' : whole ? lim[1] : usd2(lim[1])}.`);
      const val = k === 'consistency' && n >= 100 ? 0 : n; if (val !== pv[k]) v[k] = val; }
    return { plain, keys, next: Object.keys(v).length ? { k: plain.kind, v } : null };
  }
  // (key order does not count: the saved copy comes back from jsonb in its own order)
  const ovrSame = (x, y) => stable((x && x.v) || null) === stable((y && y.v) || null);
  // What the change does in words, for the approval queue and the audit log
  const rulesDesc = (id, a, next, pv) => { if (!next) return `Clear the rule overrides on ${id} (back to the plan's rules)`; const was = (a.ovr && a.ovr.v) || {};
    const ch = Object.keys(Object.assign({}, was, next.v)).map((k) => [k, was[k] != null ? was[k] : pv[k], next.v[k] != null ? next.v[k] : pv[k]]).filter((x) => x[1] !== x[2]).map(([k, f, t]) => `${RULE_N[k]} ${ruleTxt(k, f)} → ${ruleTxt(k, t)}`); return `Change rules on ${id}: ${ch.join(', ')}`; };
  // Each rule that changes, in the words the trader sees on their dashboard (was: the old overrides, nv: the new ones, pv: the plan's values)
  const ruleCh = (was, nv, pv) => Object.keys(Object.assign({}, was, nv)).map((k) => [k, was[k] != null ? was[k] : pv[k], nv[k] != null ? nv[k] : pv[k]]).filter((x) => x[1] !== x[2] && RULE_N[x[0]]).map(([k, f, t]) => `${RULE_N[k]} ${ruleTxt(k, f)} → ${ruleTxt(k, t)}`);
  // Why a change cannot be made on the account as it is now, or ''
  async function rulesStop(c, cat, a, next, clear) {
    if (!['active', 'review'].includes(a.phase)) return a.phase === 'passed' ? 'This evaluation has passed: its rules no longer apply.' : 'This account is closed. Reinstate it first.';
    if (ovrSame(a.ovr, next)) return clear ? 'This account has no rule overrides to clear.' : 'Those are already this account\'s rules. Change at least one.';
    const held = (await c.one('SELECT COALESCE(sum(gross),0)::float n FROM payouts WHERE account_id=$1 AND status = ANY($2)', [a.id, core.OPEN_PAY])).n;
    const shift = R.floorShift(cat, a, next); const floor = round2(Number(a.floor) + shift); const eq = round2(Number(a.balance) + held);
    if (shift > 0 && floor >= eq) return `That max loss puts the floor at ${usd2(floor)}, at or above the account's ${usd2(eq)}: it would close on its next trade. Use a larger max loss, or close the account instead.`;
    const nr = R.rulesFor(cat, Object.assign({}, a, { ovr: next })); const lost = a.today_date === tradeDate() ? -Number(a.today_pnl) : 0;
    if (!nr.dllOff && nr.dll > 0 && lost >= nr.dll && !a.halted_today) return `Today's loss of ${usd2(lost)} is already over a ${usd2(nr.dll)} daily limit: the account would ${nr.dllMode === 'breach' ? 'fail' : 'pause'} on its next trade. Pick a higher limit.`;
    return { shift, floor };
  }
  r.post('/accounts/:id/rules', h(async (req) => { need(req.user, 'risk'); const id = clean(req.params.id, 40); const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); if (!a) bad('Account not found', 404);
    const why = clean(req.body.reason, 200); if (!why) bad('Add a reason.');
    const cat = await core.catalog();
    // SkyX (perps): the engine judges its own rules snapshot (trade_accounts.rules), which accounts.ovr never reaches, so a
    // change saved here would show the trader rules the engine does not apply. Refused until the board edits the snapshot (engine.setRules).
    if (await PW.isPerps(a, cat)) { const m = 'Per-Account Rules are not available for SkyX accounts yet: their rules are applied by the trading engine. Adjust the balance or close the account instead.'; await dropStale(req, 'rules:' + id, m); bad(m, 409); }
    const pl = rulesPlan(cat, a, req.body || {}); const pv = ruleVals(pl.plain);
    const clear = !pl.next && (req.body.clear === true || req.body.clear === 'true');
    const p = (await pendingAll())['rules:' + id];
    // A change that cannot be made now is refused; the waiting request leaves the queue only when it is this same change (it went stale)
    { const st = await rulesStop(db, cat, a, pl.next, clear); if (typeof st === 'string') { if (p && ovrSame(p.payload.next, pl.next)) await dropStale(req, 'rules:' + id, st); bad(st); } }
    if (p && p.by !== req.user.id && !ovrSame(p.payload.next, pl.next)) bad('A different rules change is waiting for this account. Approve or decline it first.');
    const payload = pl.next ? { set: pl.next.v, reason: why, next: pl.next } : { clear: true, reason: why, next: null };
    const w = await secondPerson(req, 'rules', id, payload, rulesDesc(id, a, pl.next, pv)); if (w) return w;
    const out = await db.tx(async (c) => { const b = await c.one('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [id]); const st = await rulesStop(c, cat, b, pl.next, clear); if (typeof st === 'string') bad(st);
      await c.q('UPDATE accounts SET ovr=$2, floor=$3 WHERE id=$1', [id, pl.next ? JSON.stringify(pl.next) : null, st.floor]);
      return { user: b.user_id, was: b.ovr ? b.ovr.v : null, floor: st.shift ? { from: Number(b.floor), to: st.floor } : undefined, desc: rulesDesc(id, b, pl.next, pv), ch: ruleCh((b.ovr && b.ovr.v) || {}, pl.next ? pl.next.v : {}, pv) }; });
    await core.audit(req.user.id, pl.next ? 'account.rules' : 'account.rules_clear', id, { reason: why, set: pl.next ? pl.next.v : null, was: out.was, change: out.desc, floor: out.floor, asked: req.approvedFrom ? req.approvedFrom.byName : undefined });
    // The trader is told in their dashboard bell once the change is made (never while it waits for approval), without the staff reason
    await core.notify(null, out.user, `Rules updated on ${id}`, `${pl.next ? 'FundedSky changed this account\'s rules' : 'This account is back on its plan\'s rules'}${out.ch.length ? ': ' + out.ch.join(', ') : ''}.${out.floor ? ` The floor is now ${usd2(out.floor.to)}.` : ''} See Rules for This Account for the full list.`, 'account?acct=' + id);
    return { ok: true, ovr: pl.next ? pl.next.v : null, floor: out.floor ? out.floor.to : undefined }; }));
  // What Fund will do on a passed evaluation (the Fund drawer): agreement signed or not, the activation fee it was sold with, paid or not
  r.get('/accounts/:id/fund', h(async (req) => { need(req.user, 'risk'); const a = await db.one('SELECT * FROM accounts WHERE id=$1', [clean(req.params.id, 40)]); if (!a) bad('Account not found', 404);
    if (core.isPhase1(await core.catalog(), a)) return { refused: 'This is Phase 1 of a 2-Step evaluation. It cannot be funded: passing it opens Phase 2 automatically, and the funded account comes after Phase 2 passes.', account: a.id };
    const st = await core.fundState(db, a); return { account: st.account, phase: st.phase, fee: st.fee, signed: st.signed, paid: st.paid, need: st.need, opens: st.opens }; }));
  // SkyX (perps) accounts: Close, Reinstate, Pause and Resume go through the engine (server/perpsw.js), which writes the
  // trade_events outbox; the bridge mirrors the status into accounts and tells the trader (email and bell) from there, once.
  // Paper Trading Engine accounts (trade_accounts.engine 'pte'): Close, Pause and Resume go to the engine through PW (server/pte/control.js);
  // Reinstate, End Review and Advance Phase have no engine command, so they are refused here before any approval is queued
  const PTE_NO = { reinstate: 'Reinstate is not available for accounts on the Trading Engine: a closed engine account cannot be reopened.', endreview: 'End Review is not available for accounts on the Trading Engine. Use Trading Engine › Account Controls to set it to Open.', advance: 'Advance Phase is not available for accounts on the Trading Engine: the engine passes the phase when the target is reached.' };
  async function perpsAct(req, a, ta, act) {
    const id = a.id; const why = clean(req.body.reason, 200); let out = null;
    if (ta.engine === 'pte' && PTE_NO[act]) { need(req.user, 'risk'); await dropStale(req, act + ':' + id, PTE_NO[act]); bad(PTE_NO[act], 409); }
    const fromApproval = () => { if (req.approvedFrom && req.approvedFrom.payload && req.approvedFrom.payload.reason && !req.body.reason) req.body.reason = req.approvedFrom.payload.reason; };
    if (act === 'fastforward') bad('Fast Forward only works on simulated futures accounts. SkyX accounts trade on live prices.');
    if (act === 'breach') { need(req.user, 'risk'); if (['breached', 'closed'].includes(ta.status)) { await dropStale(req, 'close:' + id, 'The account was already closed.'); bad('This account is already closed.'); }
      const w = await secondPerson(req, 'close', id, { reason: why }, `Close ${id}`); if (w) return w; fromApproval();
      // the trader is told the engine's reason (bell and acctclosed email from the outbox): never the staff reason, which stays in the audit log
      out = await PW.close(id, { reason: 'Closed by FundedSky after a risk review', actor: req.user.id }); }
    else if (act === 'reinstate') { need(req.user, 'risk'); if (!['breached', 'closed'].includes(ta.status)) { await dropStale(req, 'reinstate:' + id, 'The account is no longer closed (breached).'); bad('Only a closed or breached account can be reinstated.'); }
      const w = await secondPerson(req, 'reinstate', id, { reason: why }, `Reinstate ${id}`); if (w) return w; fromApproval();
      out = await PW.reinstate(id, { reason: 'Reinstated by FundedSky', actor: req.user.id }); }
    else if (act === 'pause') { need(req.user, 'risk');
      // Paused by the risk scan: staff pausing it makes the pause theirs (as on futures), so deciding the alert no longer resumes it
      if (ta.status === 'paused' && a.sim && a.sim.paused && a.sim.riskPause) { await db.q("UPDATE accounts SET sim = sim - 'riskPause' WHERE id=$1", [id]); await core.audit(req.user.id, 'account.pause', id, { tookOver: 'risk scan pause', alertKey: a.sim.riskPause, trade: 'T' + ta.id }); return { ok: true, status: ta.status }; }
      if (ta.status === 'paused') bad('New trades on this account are already paused.'); if (ta.status !== 'active') bad('Only an open account can be paused.');
      out = await PW.pause(id, { reason: 'Paused by FundedSky', actor: req.user.id }); await db.q("UPDATE accounts SET sim = COALESCE(sim, '{}'::jsonb) || '{\"paused\":true}' WHERE id=$1", [id]); }
    else if (act === 'resume') { need(req.user, 'risk'); if (ta.status !== 'paused') bad('This account is not paused.');
      out = await PW.unpause(id, { reason: 'Resumed by FundedSky', actor: req.user.id }); await db.q("UPDATE accounts SET sim = COALESCE(sim, '{}'::jsonb) - 'paused' - 'riskPause' WHERE id=$1", [id]); }
    // End Review: accounts.phase back to active in the engine's transaction (perpsw.endReview); no outbox event, so the bell is sent here
    else if (act === 'endreview') { need(req.user, 'risk'); if (!why) bad('Add a reason.');
      out = await PW.endReview(id);
      await core.notify(null, a.user_id, out.status === 'paused' ? `Review finished on ${id}` : `Trading is open again on ${id}`, out.status === 'paused' ? 'Our review is done. New trades on this account stay paused for now: support will contact you.' : 'Our review is done. You can trade on this account again. Payouts follow the usual payout rules.', 'account?acct=' + id);
      await core.audit(req.user.id, 'account.endreview', id, { reason: why, from: 'review', to: 'active', trade: 'T' + ta.id, tradeStatus: out.status }); return { ok: true, phase: 'active', status: out.status }; }
    await core.audit(req.user.id, 'account.' + act, id, Object.assign({}, req.body, { trade: 'T' + ta.id, status: out && out.status }, out && out.queued ? { queued: true, error: out.error } : {}));
    // Trading Engine accounts: the engine did not confirm yet (down, timeout, refused for now); server/pte/control.js keeps retrying
    if (out && out.queued) return { ok: true, status: out.status, queued: true, msg: 'Queued: the engine hasn\'t confirmed yet; we keep retrying.' };
    return { ok: true, status: out && out.status };
  }
  r.post('/accounts/:id/:action', h(async (req) => {
    const id = clean(req.params.id, 40); const a = await db.one('SELECT * FROM accounts WHERE id=$1', [id]); if (!a) bad('Account not found', 404);
    const act = req.params.action;
    // Discord roles follow whatever this changes (close, reinstate, fund...): checked a few seconds later; nothing is sent when nothing changed
    require('./discord').syncSoon(a.user_id);
    { const ta = ['breach', 'reinstate', 'pause', 'resume', 'fastforward', 'endreview'].includes(act) ? await PW.tradeOf(id) : null; if (ta) return perpsAct(req, a, ta, act);
      // a perps account whose trading account is missing is never closed, reinstated or opened again by a direct write here
      if (['breach', 'reinstate', 'endreview'].includes(act) && await PW.isPerps(a)) await PW.needTrade(id, null, 'it cannot be closed, reinstated or opened again here'); }
    // Closing an account that is already closed would move its breach date and reason, so it is refused (before any approval is asked for).
    // The trader's bell and email (acctclosed) never show the staff reason: it can hold internal notes or Risk alert ids. It stays on the account and in the audit log.
    if (act === 'breach') { need(req.user, 'risk'); if (['breached', 'closed'].includes(a.phase)) { await dropStale(req, 'close:' + id, 'The account was already closed.'); bad('This account is already closed.'); } { const w = await secondPerson(req, 'close', id, { reason: clean(req.body.reason, 200) }, `Close ${id}`); if (w) return w; if (req.approvedFrom && req.approvedFrom.payload && req.approvedFrom.payload.reason && !req.body.reason) req.body.reason = req.approvedFrom.payload.reason; } await db.q(`UPDATE accounts SET phase='breached', breached_at=now(), breach_reason=$2, sim = COALESCE(sim, '{}'::jsonb) || '{"staffClosed":true}' WHERE id=$1`, [id, clean(req.body.reason, 200) || 'Closed by risk review']); await core.notify(null, a.user_id, `${id} was closed`, 'Our risk team reviewed this account and closed it. Contact support with questions.', 'account?acct=' + id); require('./mail').t('acctclosed', a.user_id, { account: id, url: require('./auth').BASE() + '/app#account?acct=' + id }); }
    else if (act === 'reinstate') { need(req.user, 'risk'); if (a.phase !== 'breached') { await dropStale(req, 'reinstate:' + id, 'The account is no longer closed (breached).'); bad('Only a closed (breached) account can be reinstated.'); } { const w = await secondPerson(req, 'reinstate', id, { reason: clean(req.body.reason, 200) }, `Reinstate ${id}`); if (w) return w; if (req.approvedFrom && req.approvedFrom.payload && req.approvedFrom.payload.reason && !req.body.reason) req.body.reason = req.approvedFrom.payload.reason; } const ri = await reinstate(id, req.user.id); await core.notify(null, a.user_id, `${id} was reinstated`, 'Your account is active again at its balance from the start of the day it closed.' + voidTxt(ri.voided), 'account?acct=' + id); require('./mail').t('reinstated', a.user_id, { account: id, voided: voidTxt(ri.voided).trim(), url: require('./auth').BASE() + '/app#account?acct=' + id }); }
    // Pause and resume tell the trader in their dashboard bell (no email, no reason). A repeat (double click, a second tab) changes nothing and tells no one.
    // Only open accounts (active, in review, or passed and waiting for the agreement) can be paused or resumed. Payouts are only
    // mentioned to the trader on funded accounts: evaluations have none.
    else if (act === 'pause') { need(req.user, 'risk'); if (!OPEN_PHASES.includes(a.phase)) bad('Only an open account can be paused.');
      // Paused by the risk scan: staff pausing it makes the pause theirs, so deciding the alert no longer resumes it (the trader was already told)
      if (a.sim && a.sim.paused && a.sim.riskPause) { await db.q("UPDATE accounts SET sim = sim - 'riskPause' WHERE id=$1", [id]); await core.audit(req.user.id, 'account.pause', id, { tookOver: 'risk scan pause', alertKey: a.sim.riskPause }); return { ok: true }; }
      if (a.sim && a.sim.paused) bad('New trades on this account are already paused.'); await db.q("UPDATE accounts SET sim = sim || '{\"paused\":true}' WHERE id=$1", [id]); await core.notify(null, a.user_id, `New trades paused on ${id}`, a.kind === 'evaluation' ? 'You cannot open new trades on this account until FundedSky resumes it. Contact support with any questions.' : 'You cannot open new trades on this account, and payouts on it are paused, until FundedSky resumes it. Contact support with any questions.', 'account?acct=' + id); }
    else if (act === 'resume') { need(req.user, 'risk'); if (!OPEN_PHASES.includes(a.phase)) bad('Only an open account can be resumed.'); if (!(a.sim && a.sim.paused)) bad('This account is not paused.'); await db.q("UPDATE accounts SET sim = sim - 'paused' - 'riskPause' WHERE id=$1", [id]); await core.notify(null, a.user_id, `Trading resumed on ${id}`, a.kind === 'evaluation' ? 'You can open new trades on this account again.' : a.sim.pausedFor ? 'You can open new trades on this account again. Payouts on it stay paused while a payment dispute on your order is reviewed.' : 'You can open new trades and ask for payouts on this account again.', 'account?acct=' + id); }
    // End Review (Risk): a funded account goes into review after its reviewAfter-th payout is sent (core.reviewPayout 'pay') and
    // takes no trades while there (rules.TRADING_PHASES). This puts it back to active. No money moves, so no second person (as
    // Pause and Resume). The inactivity clock restarts at reinstated_at (automations.js), so the paused days never count.
    else if (act === 'endreview') { need(req.user, 'risk'); const why = clean(req.body.reason, 200); if (!why) bad('Add a reason.');
      await db.tx(async (c) => { const b = await c.one('SELECT phase FROM accounts WHERE id=$1 FOR UPDATE', [id]); if (!b || b.phase !== 'review') bad(b && b.phase === 'active' ? 'This account is not in review: it is already active.' : 'Only an account in review can have its review ended.');
        await c.q("UPDATE accounts SET phase='active', reinstated_at=now(), halted_today=false WHERE id=$1", [id]); });
      await core.notify(null, a.user_id, `Trading is open again on ${id}`, 'Our review is done. You can trade on this account again. Payouts follow the usual payout rules.', 'account?acct=' + id);
      await core.audit(req.user.id, 'account.endreview', id, { reason: why, from: 'review', to: 'active' }); return { ok: true, phase: 'active' }; }
    // Fast Forward is a test tool: in production it only runs on a mock trader's account (never writes made-up days on a real one)
    else if (act === 'fastforward') { need(req.user); if (require('./prodcheck').isProd() && !(await require('./affiliates').isMockUser(a.user_id))) { await core.audit(req.user.id, 'account.fastforward.refused', id, { reason: 'production, not a mock account' }); bad('Fast Forward is a test tool. In production it only works on mock accounts.', 403); } const days = Math.max(1, Math.min(30, parseInt(req.body.days, 10) || 5)); const out = await sim.fastForward(id, days);
      // it writes simulated trading history, so the audit log says who did it and what it changed
      const af = (await db.one('SELECT balance, phase FROM accounts WHERE id=$1', [id])) || {}; await core.audit(req.user.id, 'account.fastforward', id, { days, balance: { from: Number(a.balance), to: Number(af.balance) }, phase: a.phase !== af.phase ? { from: a.phase, to: af.phase } : undefined }); return out; }
    // Same rule as the page's Reset Account tool, with its plain messages; core.resetAccount checks again inside the transaction
    else if (act === 'reset') { need(req.user, 'support'); await PW.refuseReset(a); if (a.kind !== 'evaluation') bad('Only evaluations can be reset. Funded accounts cannot be reset.'); if (a.comp) bad('Competition accounts cannot be reset.'); if (a.sim && a.sim.staffClosed) bad('Closed by FundedSky: it cannot be reset. Reinstate it if the closure was a mistake.'); if (a.phase === 'passed') bad('A passed evaluation cannot be reset.'); if (!['active', 'breached'].includes(a.phase)) bad('A closed account cannot be reset.'); await db.tx((c) => core.resetAccount(c, id, a.user_id)); }
    // Fund (Risk): never opens a funded account past an unsigned agreement or an unpaid activation fee (core.staffFund). It opens it
    // only when both are done; otherwise the trader is asked again for what is missing. Needs a reason; audited there.
    else if (act === 'fund') { need(req.user, 'risk'); const why = clean(req.body.reason, 200); if (!why) bad('Add a reason.'); return core.staffFund(req.user.id, id, why); }
    else bad('Unknown action');
    // a reset done here is free and issued by staff (a trader's own reset is a paid order); the audit entry says so
    await core.audit(req.user.id, 'account.' + act, id, Object.assign({}, req.body, act === 'reset' ? { staffIssued: true, charge: 0 } : {}));
  }));

  r.post('/payouts/:code/rise', h(async (req) => { need(req.user, 'finance'); return require('./flows').riseSend(req.user.id, req.params.code); }));
  // Record what Rise did with a send that was claimed or came back unknown (core.riseResolve): outcome 'sent' (with Rise's payment
  // reference) or 'not_sent'. Finance only, never on one's own payout. Over Risk's payoutTwo (amount plus Fee Back) a second person
  // in Finance confirms the same outcome (Team > Approvals, kind riseresolve); a different outcome from the second person is refused.
  r.post('/payouts/:code/rise-resolve', h(async (req) => { need(req.user, 'finance'); const code = clean(req.params.code, 30);
    const po = await db.one('SELECT * FROM payouts WHERE code=$1', [code]); if (!po) bad('Payout not found', 404); core.selfCheck(req.user.id, po);
    const outcome = String(req.body.outcome || ''); if (!['sent', 'not_sent'].includes(outcome)) bad('Pick Sent or Not Sent.');
    if (!['approved', 'failed'].includes(po.status) || !core.riseHeld(po)) bad('There is no Rise send waiting for a check on this payout.', 409);
    const ref = clean(req.body.ref, 120).trim(); const note = clean(req.body.note, 300).trim();
    if (!note) bad('Add a note: what you saw in Rise.');
    if (outcome === 'sent' && ref.length < 4 && !(po.provider_ref && !/^\{/.test(po.provider_ref))) bad('Add the Rise payment reference from the Rise dashboard.');
    const rs = ((await db.one("SELECT v FROM kv WHERE k='store.risk.settings'")) || {}).v || {}; const two = Number(rs.payoutTwo || 5000);
    let second = null;
    if (Number(po.amount) + (Number(po.fee_refund) || 0) > two && (await ruleOn('payout'))) {
      const w0 = (await pendingAll())['riseresolve:' + code];
      if (w0 && w0.by !== req.user.id && w0.payload && w0.payload.outcome !== outcome) bad(`${w0.byName} recorded ${w0.payload.outcome === 'sent' ? 'Sent' : 'Not Sent'} for this payout. If Rise shows otherwise, decline their request in Team > Approvals and talk to them first.`);
      const w = await secondPerson(req, 'riseresolve', code, { outcome, ref, note }, `Rise result for ${code}: ${outcome === 'sent' ? 'Sent' : 'Not Sent'}`); if (w) return w;
      second = req.approvedFrom ? { id: req.approvedFrom.by, name: req.approvedFrom.byName } : null;
    }
    return core.riseResolve(req.user.id, code, outcome, ref, note, second); }));
  r.post('/payouts/:code/back', h(async (req) => { need(req.user, 'finance', 'risk'); const code = clean(req.params.code, 30); const was = await db.tx(async (c) => { const r0 = await c.one("SELECT v FROM kv WHERE k='payout.firstok' FOR UPDATE"); const w = ((r0 && r0.v) || {})[code]; if (w) await c.q("UPDATE kv SET v = v - $1::text, updated_at=now() WHERE k='payout.firstok'", [code]); return w; }); await core.audit(req.user.id, 'payout.back', code, was ? { cleared: 'first approval', by: was.name, byId: was.id } : {}); }));
  // Finance only: the full destination for a wallet payout, to send it by hand. Every look is logged.
  r.get('/payouts/:code/address', h(async (req) => { need(req.user, 'finance'); const code = clean(req.params.code, 30); const p = await db.one('SELECT p.code, p.dest, p.rail, p.method, p.user_id FROM payouts p WHERE p.code=$1', [code]); if (!p) bad('Payout not found', 404);
    const dest = p.dest ? I.dec(p.dest) : ''; if (!dest) bad('The full address was not saved for this payout. Ask the trader to add the wallet again.');
    await core.audit(req.user.id, 'payout.address', code, {}); return { code, address: dest }; }));
  // ---- Risk hold on one payout (Risk > Payouts > Hold / Release Hold). A held payout cannot be approved or cancelled by the trader.
  // Hold: the reason is kept for staff only (audit and the Risk queue); the trader gets ONE Payout On Hold email naming the payout,
  // and ONE bell. A second Hold on the same payout changes nothing and sends nothing. A payout the risk scan held becomes a staff hold.
  // The payout review's evidence panel: linked sign-ups and hedge, copy, group, latency and duplicate matches (riskscan.evidence)
  r.get('/payouts/:code/evidence', h(async (req) => { need(req.user, 'risk', 'finance'); return require('./riskscan').evidence(clean(req.params.code, 30), parseInt(req.query.days, 10) || 30); }));
  r.post('/payouts/:code/hold', h(async (req) => { need(req.user, 'risk'); const code = clean(req.params.code, 30); const why = clean(req.body.reason, 300).trim();
    const p = await db.one('SELECT code, user_id, account_id, amount, status FROM payouts WHERE code=$1', [code]); if (!p) bad('Payout not found', 404);
    if (p.status !== 'requested') bad(p.status === 'cancelled' ? 'The trader cancelled this payout request.' : 'Only a payout waiting for review can be held.');
    const by = `${req.user.first} ${req.user.last || ''}`.trim(); const entry = { by, byId: req.user.id, note: why || 'Held for review', at: new Date().toISOString() };
    await db.q("INSERT INTO kv(k,v) VALUES('store.risk.payhold','{}'::jsonb) ON CONFLICT (k) DO NOTHING");
    // taken atomically: only one of two clicks (or a click and the scan) can put it on hold; a scan hold is taken over as a staff hold
    const took = await db.one("WITH cur AS (SELECT v->$1 was FROM kv WHERE k='store.risk.payhold' FOR UPDATE) UPDATE kv SET v = kv.v || jsonb_build_object($1::text, $2::jsonb), updated_at=now() FROM cur WHERE kv.k='store.risk.payhold' AND (cur.was IS NULL OR cur.was ? 'auto') RETURNING cur.was", [code, JSON.stringify(entry)]);
    if (!took) bad('This payout is already on hold.');
    const fromScan = !!(took.was && took.was.auto);
    await core.audit(req.user.id, 'payout.hold', code, Object.assign({ reason: entry.note, account: p.account_id, user: p.user_id }, fromScan ? { tookOver: 'risk scan hold', alert: took.was.alert } : {}));
    require('./mail').t('payhold', p.user_id, { payout: code, amount: '$' + Number(p.amount).toLocaleString('en-US'), account: p.account_id, url: require('./auth').BASE() + '/app#payouts' });
    await core.notify(null, p.user_id, `Payout ${code} is on hold`, 'Our team is checking this payout before it is approved. You do not need to do anything. Support will contact you if we need more.', 'payouts');
    return { ok: true, hold: entry }; }));
  // Release: lifts the hold (staff's or the scan's) so the payout can be approved; one audit entry and one bell, no email
  r.post('/payouts/:code/release', h(async (req) => { need(req.user, 'risk'); const code = clean(req.params.code, 30); const why = clean(req.body.reason, 300).trim();
    const p = await db.one('SELECT code, user_id, status FROM payouts WHERE code=$1', [code]); if (!p) bad('Payout not found', 404);
    core.selfCheck(req.user.id, p);
    const gone = await db.one("UPDATE kv SET v = v - $1::text, updated_at=now() WHERE k='store.risk.payhold' AND v ? $1 RETURNING 1", [code]);
    const scan = await require('./riskscan').blockFor(p.user_id, code);
    if (!gone && !scan) bad('This payout is not on hold.');
    if (scan) await require('./riskscan').staffReleased(p.user_id, code);
    await core.audit(req.user.id, 'payout.release', code, { reason: why || undefined, alert: scan ? scan.ids[scan.ids.length - 1] : undefined });
    if (p.status === 'requested') await core.notify(null, p.user_id, `Payout ${code} is back in review`, 'Our check is done. Your payout continues through the usual review.', 'payouts');
    return { ok: true }; }));
  r.post('/payouts/:code/:action', h(async (req) => {
    const action = req.params.action; const code = clean(req.params.code, 30);
    const kvv = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v;
    const po = await db.one('SELECT * FROM payouts WHERE code=$1', [code]); if (!po) bad('Payout not found', 404);
    // Approval decisions are made in Risk; Finance sends, marks failed, retries, and can stop a payout (deny returns the money)
    if (action === 'approve') need(req.user, 'risk'); else if (action === 'deny') need(req.user, 'risk', 'finance'); else need(req.user, 'finance');
    // never on one's own payout: approve (first or second), Mark Sent, mark failed, retry (core.selfCheck; deny only returns the money)
    if (action !== 'deny') core.selfCheck(req.user.id, po);
    // a compliance hold refuses approving here; Mark Sent checks it in core.sendCheck, where a Record Hand-Sent Payout may pass it (and alerts Compliance)
    if (action === 'approve' && ((await kvv('store.compliance.holds')) || []).includes(po.user_id)) bad('Payouts for this trader are held by Compliance.');
    let first = null;
    if (action === 'approve') {
      if (po.status !== 'requested') bad(po.status === 'cancelled' ? 'The trader cancelled this payout request.' : 'Only requested payouts can be approved.');
      // the monthly limit per person (this login and its linked sign-ups), before a first approval is saved too (core.monthStop;
      // core.reviewPayout checks it again under the locks)
      { const ms = await core.monthStop(db, po); if (ms) bad(ms.plain); }
      const hold = ((await kvv('store.risk.payhold')) || {})[code];
      if (hold && !req.body.release) bad(`This payout is on hold in Risk${hold.note ? ' (' + hold.note + ')' : ''}. Release the hold to approve it.`);
      // A risk alert whose rule holds payouts is open on this trader: approvals wait until staff decide it or release this payout
      { const blk = hold && req.body.release ? null : await require('./riskscan').blockFor(po.user_id, code); if (blk) bad(`Risk alert ${blk.ids[blk.ids.length - 1]} is open on this trader, so their payouts are held. Decide the alert in Risk, Alerts, or release this payout's hold first.`); }
      const rs = (await kvv('store.risk.settings')) || {};
      const cap = Number(rs.dailyCap == null ? 50000 : rs.dailyCap);
      if (cap > 0) { const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); const done = (await db.one("SELECT COALESCE(sum(amount + COALESCE(fee_refund, 0)),0)::float n FROM payouts WHERE approved_at IS NOT NULL AND status IN ('approved','paid','failed') AND (approved_at AT TIME ZONE 'America/New_York')::date = $1::date", [day])).n;
        if (done + Number(po.amount) + (Number(po.fee_refund) || 0) > cap) bad(`Approving this goes over the daily payout cap of $${cap.toLocaleString('en-US')} ($${done.toLocaleString('en-US')} approved today). Approve it tomorrow or raise the cap in Risk Settings.`); }
      const two = Number(rs.payoutTwo || 5000); const firsts = (await kvv('payout.firstok')) || {}; const f = firsts[code];
      // a first approval the trader gave on their own payout (saved before the self check) never counts toward the two
      if (f && Number(f.id) === Number(po.user_id)) bad(core.SELF_PAY, 403);
      // A second approval keeps the first person's tax decision; it cannot add its own
      const skipTax = f ? !!f.skipTax : !!req.body.skipTax;
      if (await require('./flows').taxRequired()) { const u = await db.one('SELECT tax_status FROM users WHERE id=$1', [po.user_id]); if (u && u.tax_status !== 'on_file' && !skipTax) bad('No tax form on file for this trader yet.'); }
      // what leaves FundedSky: the trader's share plus any Fee Back refund paid with it (the same total the daily cap counts)
      if (Number(po.amount) + (Number(po.fee_refund) || 0) > two && (await ruleOn('payout'))) {
        // saved under the payout's row lock, so it cannot land on a request the trader cancelled a moment before (core.cancelPayout)
        // The list is read again under its row lock (made first if missing, so there is a row to lock), so two first approvals
        // on different payouts at the same moment both stay
        if (!f) { await db.tx(async (c) => { const cur = await c.one('SELECT status FROM payouts WHERE code=$1 FOR UPDATE', [code]); if (!cur || cur.status !== 'requested') bad(cur && cur.status === 'cancelled' ? 'The trader cancelled this payout request.' : 'Only requested payouts can be approved.');
          await c.q("INSERT INTO kv(k,v) VALUES('payout.firstok','{}'::jsonb) ON CONFLICT (k) DO NOTHING"); const live = ((await c.one("SELECT v FROM kv WHERE k='payout.firstok' FOR UPDATE")) || {}).v || {};
          if (live[code]) bad('Someone gave the first approval a moment ago. Reload to give the second.');
          live[code] = { id: req.user.id, name: req.user.first, note: clean(req.body.note, 300), skipTax, at: new Date().toISOString() }; await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='payout.firstok'", [JSON.stringify(live)]); }); await core.audit(req.user.id, 'payout.approve1', code, { skipTax }); return { second: true, by: req.user.first, msg: 'First approval saved. A different person in Risk must give the second approval.' }; }
        if (f.id === req.user.id) bad('A different person must give the second approval.');
        first = { id: f.id, name: f.name, note: f.note || '', at: f.at || null };
      }
      const out = await core.reviewPayout(req.user.id, code, 'approve', clean(req.body.note, 300), null, { first });
      // removed in place (jsonb minus the key), so first approvals saved on other payouts meanwhile are kept
      if (f) await db.q("UPDATE kv SET v = v - $1::text, updated_at=now() WHERE k='payout.firstok'", [code]);
      if (hold) { await db.q("UPDATE kv SET v = v - $1::text, updated_at=now() WHERE k='store.risk.payhold'", [code]); await core.audit(req.user.id, 'payout.release', code, { note: hold.note, approved: true }); }
      return out;
    }
    let tx = null;
    if (action === 'pay') { tx = clean(req.body.tx, 120); if (po.status !== 'approved') bad(po.status === 'paid' ? 'This payout was already sent.' : 'Approve the payout first.');
      if (/usdc/i.test(po.rail) && !/^0x[a-fA-F0-9]{64}$/.test(tx)) bad('Paste the transaction hash from the wallet (0x and 64 characters).');
      // one on-chain transaction pays one payout (the unique index payouts_tx_hash_one also stops two at the same moment)
      if (/^0x[a-fA-F0-9]{64}$/.test(tx)) { const dup = await db.one('SELECT code FROM payouts WHERE lower(tx_hash)=lower($1) AND code<>$2 LIMIT 1', [tx, code]); if (dup) bad(`This transaction hash is already recorded on payout ${dup.code}. Check the wallet and paste the hash of this payout's own transaction.`, 409); }
      if (/rise/i.test(po.rail) && tx.length < 4) bad('Add the Rise payment reference.'); }
    // A denied payout always carries a reason: it is kept on record and shown to the trader
    if (action === 'deny' && !clean(req.body.note, 300).trim()) bad('Add a note that says why this payout is denied.');
    // Mark Sent (closedOk): Finance can record an approved payout as sent even when the trader was suspended, banned or deleted since,
    // because a hand-sent payout may already have left (core.payStop). Record Hand-Sent Payout: sentAlready (exactly true) and a reason
    // of at least 10 characters also pass a breach, a closure, a dispute or chargeback, Pause Payouts, a compliance hold or the
    // balance check (core.sendCheck, HAND_OK); without both the refusal stays. Finance or admin only (need above), never the trader.
    const handSent = action === 'pay' && req.body.sentAlready === true ? { reason: clean(req.body.reason, 500) } : null;
    const done = await core.reviewPayout(req.user.id, code, action, clean(req.body.note, 300), null, { tx: tx || null, closedOk: action === 'pay', handSent })
      .catch((e) => { if (e && e.code === '23505' && /tx_hash/.test(String(e.constraint || e.message))) bad('This transaction hash was just recorded on another payout. Check the wallet and paste the hash of this payout\'s own transaction.', 409); throw e; });
    // A denied payout leaves the hold list quietly: payout.deny is its audit entry
    if (action === 'deny') await db.q("UPDATE kv SET v = v - $1::text, updated_at=now() WHERE k='store.risk.payhold' AND v ? $1", [code]);
    return done;
  }));
  // ---- Payout batches: approved payouts sent together. Over the limit, a second person must approve. ----
  const store = async (k) => { const r2 = await db.one('SELECT v FROM kv WHERE k=$1', ['store.' + k]); return r2 ? r2.v : null; };
  const putStore = (k, v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', ['store.' + k, JSON.stringify(v)]);
  async function sendBatch(actorId, bt) {
    const rise = await I.on('rise'); const res = { sent: [], failed: [], held: [] };
    for (const code of bt.codes) {
      const p = await db.one('SELECT * FROM payouts WHERE code=$1', [code]); if (!p || p.status !== 'approved') continue;
      // Nothing is marked sent unless money actually moved: wallet payouts are sent by hand, and Rise needs its connection
      // the person who made the batch and the person sending it never send their own payout (core.selfCheck)
      try { core.selfCheck(bt.by, p); await core.canSend(code, actorId); } catch (e) { res.held.push({ code, why: e.message }); continue; }
      if (!/rise/i.test(p.rail)) { res.held.push({ code, why: 'Send by hand, then use Mark Sent with the transaction hash' }); continue; }
      if (!rise) { res.held.push({ code, why: 'Rise is not connected' }); continue; }
      try {
        await require('./flows').riseSend(actorId, code, bt.id); res.sent.push(code);
      } catch (e) {
        // a send claimed elsewhere or with an unknown result (flows.riseSend, e.keep) is never marked failed: Finance checks Rise first
        if (e && e.keep) { res.held.push({ code, why: String(e.message || e).slice(0, 300) }); continue; }
        await core.reviewPayout(actorId, code, 'fail', String(e.message || e).slice(0, 200)).catch(() => {}); res.failed.push(code); }
    }
    return res;
  }
  // Batches are decided under a lock on the batch list (kv store.batches, SELECT ... FOR UPDATE): which payouts are already in an
  // open batch, the batch id, and today's total sent without a second person are read and the new batch is saved in one
  // transaction, so two batches made at once cannot both pass under the daily limit or take the same payout. The money is sent
  // after that (Rise calls are not made while holding the lock), then the batch's result is saved under the lock again.
  const BKEY = 'store.batches';
  const lockBatches = async (c) => { await c.q("INSERT INTO kv(k,v) VALUES($1,'[]'::jsonb) ON CONFLICT (k) DO NOTHING", [BKEY]); const r2 = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [BKEY]); return (r2 && Array.isArray(r2.v)) ? r2.v : []; };
  const saveBatches = (c, list) => c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [BKEY, JSON.stringify(list)]);
  // next free id, from the highest one used (ids stay unique even if an old batch is ever taken out of the list)
  const nextBatchId = (list) => 'PB-' + String(Math.max(100, ...list.map((x) => parseInt(String(x.id || '').replace(/^PB-/, ''), 10)).filter((n) => Number.isFinite(n))) + 1);
  const batchDone = (bt, r3) => { bt.status = !r3.sent.length && !r3.failed.length ? 'manual' : r3.failed.length || r3.held.length ? 'partial' : 'sent'; bt.sentAt = new Date().toISOString(); bt.fail = r3.failed.length; bt.sentN = r3.sent.length; bt.manual = r3.held; };
  const saveBatchResult = (bt) => db.tx(async (c) => { const list = await lockBatches(c); const i2 = list.findIndex((x) => x.id === bt.id); if (i2 >= 0) list[i2] = bt; else list.unshift(bt); await saveBatches(c, list); });
  r.post('/batches', h(async (req) => { need(req.user, 'finance'); const codes = (Array.isArray(req.body.codes) ? req.body.codes : []).map((c2) => clean(c2, 30));
    if (((await store('risk.switches')) || {}).payouts) bad('Payouts are paused in Risk, Platform Health. Turn Pause Payouts off to send.');
    const ps0 = await db.all("SELECT p.code, (p.amount + COALESCE(p.fee_refund, 0))::float amount, u.tax_status FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.code = ANY($1) AND p.status='approved'", [codes]); if (!ps0.length) bad('Pick payouts that are ready to send.');
    const taxOn = await require('./flows').taxRequired(); const fs2 = (await store('finance.settings')) || {}; const limit = Number(fs2.twoAbove || 5000); const twoOn = await ruleOn('batch');
    const bt = await db.tx(async (c) => {
      const list = await lockBatches(c);
      // A payout belongs to one open batch at a time
      const inOpen = new Set(list.filter((x) => x.status !== 'sent').flatMap((x) => x.codes || [])); const ps = ps0.filter((p) => !inOpen.has(p.code));
      if (!ps.length) bad(ps0.length === 1 ? `${ps0[0].code} is already in an open batch.` : 'Every selected payout is already in an open batch.');
      const ok = ps.filter((p) => !taxOn || p.tax_status === 'on_file');
      if (!ok.length) bad('Every selected payout is missing a tax form.');
      const amount = ok.reduce((s2, p) => s2 + Number(p.amount), 0);
      // The limit counts every batch sent today without a second person (Eastern days), so splitting a batch does not get around it
      const etDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); const today = etDay(Date.now());
      const soloToday = list.filter((x) => x.at && etDay(x.at) === today && x.status !== 'waiting' && !x.approver).reduce((s2, x) => s2 + Number(x.amount || 0), 0);
      const b2 = { id: nextBatchId(list), codes: ok.map((p) => p.code), n: ok.length, amount, by: req.user.id, byName: req.user.first + ' ' + req.user.last, at: new Date().toISOString(), status: amount + soloToday > limit && twoOn ? 'waiting' : 'sending', held: ps.length - ok.length, dayTotal: amount + soloToday, skipped: ps0.length - ps.length };
      list.unshift(b2); await saveBatches(c, list); return b2;
    });
    await core.audit(req.user.id, 'payout.batch', bt.id, { amount: bt.amount, n: bt.n, status: bt.status });
    if (bt.status === 'sending') { batchDone(bt, await sendBatch(req.user.id, bt)); await saveBatchResult(bt); }
    return bt; }));
  r.post('/batches/:id/approve', h(async (req) => { need(req.user, 'finance');
    if (((await store('risk.switches')) || {}).payouts) bad('Payouts are paused in Risk, Platform Health. Turn Pause Payouts off to send.');
    const solo = await soloStaff();
    // waiting -> sending under the lock, so two people approving at once send it once
    const bt = await db.tx(async (c) => { const list = await lockBatches(c); const b2 = list.find((x) => x.id === req.params.id); if (!b2) bad('Batch not found', 404); if (b2.status !== 'waiting') bad('This batch is not waiting for approval.');
      if (b2.by === req.user.id && !solo) bad('A second person must approve this batch.'); b2.approver = req.user.first + ' ' + req.user.last; b2.status = 'sending'; await saveBatches(c, list); return b2; });
    batchDone(bt, await sendBatch(req.user.id, bt)); await saveBatchResult(bt); await core.audit(req.user.id, 'payout.batch.approve', bt.id, {}); return bt; }));
  r.post('/apikeys', h(async (req) => { need(req.user); const raw = 'fsk_' + require('crypto').randomBytes(24).toString('hex'); const row = await db.one("SELECT v FROM kv WHERE k='store.apikeys'"); const keys = (row && row.v) || [];
    keys.push({ id: 'key_' + require('crypto').randomBytes(6).toString('hex'), name: clean(req.body.name, 60) || 'API key', hash: require('crypto').createHash('sha256').update(raw).digest('hex'), tail: raw.slice(-4), access: 'Read exports', by: req.user.first + ' ' + req.user.last, at: new Date().toISOString(), last: null }); await putStore('apikeys', keys); await core.audit(req.user.id, 'apikey.create', clean(req.body.name, 60), {}); return { key: raw }; }));
  // Keys are found by id. Older keys have none: then the list position must still match the key's last 4 and creation time.
  const keyFind = (keys, ref, body) => { const i = /^key_/.test(ref) ? keys.findIndex((x) => x.id === ref) : /^\d+$/.test(ref) && keys[+ref] && !keys[+ref].id && keys[+ref].tail === String((body || {}).tail || '') && keys[+ref].at === String((body || {}).at || '') ? +ref : -1; if (i < 0) bad('Key not found. Reload the page and try again.', 404); return i; };
  r.post('/apikeys/:i/revoke', h(async (req) => { need(req.user); const row = await db.one("SELECT v FROM kv WHERE k='store.apikeys'"); const keys = (row && row.v) || []; const k = keys[keyFind(keys, req.params.i, req.body)]; if (k.revoked) bad('This key is already revoked.'); k.revoked = new Date().toISOString(); await putStore('apikeys', keys); await core.audit(req.user.id, 'apikey.revoke', k.name, {}); }));
  r.post('/apikeys/:i/delete', h(async (req) => { need(req.user); const row = await db.one("SELECT v FROM kv WHERE k='store.apikeys'"); const keys = (row && row.v) || []; const i = keyFind(keys, req.params.i, req.body); if (!keys[i].revoked) bad('Revoke the key before you delete it.'); const [k] = keys.splice(i, 1); await putStore('apikeys', keys); await core.audit(req.user.id, 'apikey.delete', k.name, {}); }));
  // ---- Outgoing webhooks: the list lives in store.webhooks.out, the signing secrets in secret.webhooks (never sent to the browser) ----
  const HOOK_EVTS = Object.values(I.EVN);
  const hookList = async () => (((await db.one("SELECT v FROM kv WHERE k='store.webhooks.out'")) || {}).v || []).map((x) => Object.assign({}, x, { id: I.hookId(x) }));
  const hookSave = async (list) => { await db.q("INSERT INTO kv(k,v) VALUES('store.webhooks.out',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(list)]); };
  const hookSecret = async (id) => { const raw = 'whsec_' + require('crypto').randomBytes(24).toString('hex'); const all = await I.hookSecrets(); all[id] = I.enc(raw); await db.q("INSERT INTO kv(k,v) VALUES('secret.webhooks',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(all)]); return raw; };
  const hookFind = async (id) => { const list = await hookList(); const i = list.findIndex((x) => x.id === id); if (i < 0) bad('Endpoint not found', 404); return { list, i }; };
  // Endpoints with ids, and how each one has done (by endpoint, not by host): last 7 days of deliveries
  r.get('/webhooks', h(async (req) => { need(req.user); const list = await hookList(); const raw = (((await db.one("SELECT v FROM kv WHERE k='store.webhooks.out'")) || {}).v || []); if (raw.some((x) => !x.id)) await hookSave(list);
    const rows = await db.all("SELECT ok, detail, created_at FROM webhook_log WHERE provider LIKE 'out:%' AND created_at > now() - interval '7 days' ORDER BY id DESC LIMIT 3000"); const secrets = await I.hookSecrets();
    return { events: HOOK_EVTS, list: list.map((x) => { const mine = rows.filter((r2) => { let d = {}; try { d = JSON.parse(r2.detail || '{}'); } catch (e) { d = {}; } return d.hook ? d.hook === x.id : d.url === x.url; }); const ok = mine.filter((r2) => r2.ok).length;
      return { id: x.id, url: x.url, events: x.events || [], on: x.on !== false, at: x.at, by: x.by || '', signed: !!secrets[x.id], n: mine.length, ok, rate: mine.length ? ok / mine.length * 100 : null, last: mine[0] ? { ok: mine[0].ok, at: mine[0].created_at } : null }; }) }; }));
  r.put('/store/webhooks.out', (req, res) => res.status(400).json({ error: 'Change endpoints from Settings > Webhooks.' }));
  r.post('/webhooks', h(async (req) => { need(req.user); const url = clean(req.body.url, 300); let pu = null; try { pu = new URL(url); } catch (e) { pu = null; } if (!pu || pu.protocol !== 'https:' || !pu.hostname || /\s/.test(url) || pu.username || pu.password) bad('Use a full https address.');
    await require('./netguard').checkHook(url).catch((e) => bad(e.code === 'FS_REFUSED' ? e.message : 'We could not check this address. Try again.'));
    const events = [].concat(req.body.events || []).map((x) => clean(x, 40)).filter((x) => HOOK_EVTS.includes(x)); if (!events.length) bad('Pick at least one event.');
    const list = await hookList(); if (list.some((x) => x.url === url)) bad('This address is already on the list.'); const hk = { id: 'wh_' + require('crypto').randomBytes(6).toString('hex'), url, events: [...new Set(events)], on: true, at: new Date().toISOString(), by: req.user.first + ' ' + req.user.last };
    const secret = await hookSecret(hk.id); hk.signed = true; list.push(hk); await hookSave(list); await core.audit(req.user.id, 'webhook.create', url, { events: hk.events }); return { id: hk.id, secret }; }));
  r.post('/webhooks/:id/toggle', h(async (req) => { need(req.user); const { list, i } = await hookFind(req.params.id); list[i].on = list[i].on === false; await hookSave(list); await core.audit(req.user.id, 'webhook.' + (list[i].on ? 'on' : 'off'), list[i].url, {}); return { on: list[i].on }; }));
  r.post('/webhooks/:id/remove', h(async (req) => { need(req.user); const { list, i } = await hookFind(req.params.id); const [gone] = list.splice(i, 1); await hookSave(list); const all = await I.hookSecrets(); delete all[gone.id]; await db.q("INSERT INTO kv(k,v) VALUES('secret.webhooks',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(all)]); await core.audit(req.user.id, 'webhook.remove', gone.url, {}); }));
  r.post('/webhooks/:id/secret', h(async (req) => { need(req.user); const { list, i } = await hookFind(req.params.id); const secret = await hookSecret(list[i].id); list[i].signed = true; await hookSave(list); await core.audit(req.user.id, 'webhook.secret', list[i].url, {}); return { secret }; }));
  // Test: one endpoint (id) or every endpoint that takes the event (kind). Says plainly when nothing was sent.
  r.post('/webhooks/test', h(async (req) => { need(req.user); const id = clean(req.body.id, 40); const list = await hookList(); const h0 = id ? list.find((x) => x.id === id) : null; if (id && !h0) bad('Endpoint not found', 404);
    const kind = clean(req.body.kind, 30) || 'order'; const ev = h0 ? (h0.events || [])[0] : I.EVN[kind] || kind; const k2 = Object.keys(I.EVN).find((k) => I.EVN[k] === ev) || kind;
    const out = await I.outHooks(k2, 'Test event from the FundedSky back office', { test: true, note: 'This is a test event. No order, payout or account changed.' }, h0 ? h0.id : null);
    if (!out.length) bad(h0 ? 'This endpoint is turned off or takes no events.' : 'No endpoint is turned on for this event, so nothing was sent.');
    return { sent: out.length, ok: out.filter((x) => x.ok).length, code: out[0].code, ms: out[0].ms, err: out[0].err || '' }; }));
  require('./riskui')(r, h, { need, acctRows });
  // Trading Engine (PTE) page and per-account engine tools: /api/admin/pte/* (roles and audit in server/pte/adminapi.js)
  require('./pte/adminapi')(r, h, { need, needBoard });
  r.post('/risk/scan', h(async (req) => { need(req.user, 'risk'); const out = await db.job(() => require('./riskscan').scan()); await core.audit(req.user.id, 'risk.scan', '', {}); return out; }));
  // Risk Trade Search / Today's Trades. SkyX fills (trade_fills, UTC days) for perps accounts, plus futures `trades` rows only for
  // accounts without a trade account. Filters: days (default 1 = since 00:00 UTC today), from/to (UTC dates), account, user, instrument (BTC, TSLA or the
  // full id), size (account size), minQty/maxQty. Paginated: limit (default and max 3000), offset. Newest first.
  r.get('/risk/trades', h(async (req) => { needBoard(req.user, 'risk'); const Q = req.query; const num = (x) => (x === undefined || x === '' || !Number.isFinite(+x) ? null : +x); const dre = /^\d{4}-\d{2}-\d{2}$/;
    const lim = Math.min(3000, Math.max(1, Math.floor(num(Q.limit) || 3000))); const off = Math.min(30000, Math.max(0, Math.floor(num(Q.offset) || 0)));
    const days = Math.min(30, Math.max(1, Math.floor(num(Q.days) || 1)));
    const U = require('./util'); const from = dre.test(String(Q.from || '')) ? String(Q.from) : null; const to = dre.test(String(Q.to || '')) ? String(Q.to) : null;
    const today = U.tradeDate(); const floor = new Date(Date.parse(today + 'T00:00:00Z') - 89 * 86400000).toISOString().slice(0, 10);
    let start = from || new Date(Date.parse(today + 'T00:00:00Z') - (days - 1) * 86400000).toISOString().slice(0, 10); if (start < floor) start = floor;
    const sym = Q.instrument ? clean(Q.instrument, 40).toUpperCase().replace(/-PERP$/, '').replace(/^XYZ-/, '') : null;
    const mk = (col, ts, v, q) => { v.push(start); q.push(`${ts} >= $${v.length}::date`); if (to) { v.push(to); q.push(`${ts} < ($${v.length}::date + 1)`); }
      if (Q.account) { v.push(clean(Q.account, 40)); q.push(`${col}=$${v.length}`); } if (num(Q.user) !== null) { v.push(num(Q.user)); q.push(`a.user_id=$${v.length}`); }
      if (num(Q.size) !== null) { v.push(num(Q.size)); q.push(`a.size=$${v.length}`); } };
    const fv = []; const fq = []; mk('t.account_id', "t.ts AT TIME ZONE 'UTC'", fv, fq);
    if (sym) { fv.push(sym); fq.push(`t.instrument=$${fv.length}`); } if (num(Q.minQty) !== null) { fv.push(num(Q.minQty)); fq.push(`t.qty>=$${fv.length}`); } if (num(Q.maxQty) !== null) { fv.push(num(Q.maxQty)); fq.push(`t.qty<=$${fv.length}`); }
    fq.push('NOT EXISTS (SELECT 1 FROM trade_accounts ta WHERE ta.fs_account=t.account_id)');
    const pv = []; const pq = ['ta.fs_account IS NOT NULL', 'f.epoch=ta.epoch']; mk('ta.fs_account', "f.created_at AT TIME ZONE 'UTC'", pv, pq);
    if (sym) { pv.push(sym + '-PERP'); pv.push('XYZ-' + sym + '-PERP'); pq.push(`f.market IN ($${pv.length - 1}, $${pv.length})`); }
    if (num(Q.minQty) !== null) { pv.push(num(Q.minQty)); pq.push(`f.sz>=$${pv.length}`); } if (num(Q.maxQty) !== null) { pv.push(num(Q.maxQty)); pq.push(`f.sz<=$${pv.length}`); }
    // each side fetches off+limit rows, then the merged list is cut; both sides are newest first
    const n = off + lim; fv.push(n); pv.push(n);
    const [fut, per] = await Promise.all([
      db.all(`SELECT t.account_id, t.ts, t.instrument, t.side, t.qty, t.pnl::float pnl, t.hold_min, a.user_id FROM trades t JOIN accounts a ON a.id=t.account_id WHERE ${fq.join(' AND ')} ORDER BY t.ts DESC LIMIT $${fv.length}`, fv),
      db.all(`SELECT ta.fs_account account_id, f.created_at ts, f.market instrument, f.side, f.sz::float qty, (f.realized - f.fee)::float pnl, a.user_id FROM trade_fills f JOIN trade_accounts ta ON ta.id=f.acct_id JOIN accounts a ON a.id=ta.fs_account WHERE ${pq.join(' AND ')} ORDER BY f.created_at DESC, f.id DESC LIMIT $${pv.length}`, pv)]);
    const ml = require('./journal_perps').marketLabel;
    const P = per.map((x) => ({ account_id: x.account_id, ts: x.ts, instrument: ml(x.instrument), side: x.side, qty: x.qty, pnl: round2(x.pnl), hold_min: null, user_id: x.user_id, perps: true }));
    return fut.concat(P).sort((x, y) => new Date(y.ts) - new Date(x.ts)).slice(off, off + lim); }));
  r.use('/tickets/:id', (req, res, next) => (req.params.id === 'sig' || req.params.id === 'live' || /^\d{1,9}$/.test(req.params.id) ? next() : res.status(404).json({ error: 'Ticket not found' })));
  // Trader search for the Support board's New Ticket drawer: every trader, by name, email or ID
  r.get('/ticket-traders', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const q = clean(req.query.q, 80).replace(/^#/, '').toLowerCase(); if (q.length < 2) return { rows: [] }; const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
    const rows = await db.all("SELECT id, tid, first, last, email FROM users WHERE role='trader' AND (lower(first || ' ' || last) LIKE $1 OR lower(email) LIKE $1 OR lower(COALESCE(tid::text,'')) LIKE $1 OR id::text = $2) ORDER BY (id::text = $2) DESC, first, last LIMIT 20", [like, q]);
    return { rows: rows.map((u) => ({ id: u.id, tid: u.tid || String(u.id), name: `${u.first} ${u.last || ''}`.trim(), email: u.email })) }; }));
  r.post('/tickets', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const b = req.body; const uid = /^\d{1,9}$/.test(String(b.user)) ? +b.user : 0; const u = uid ? await db.one('SELECT id, email, first FROM users WHERE id=$1', [uid]) : null; if (!u) bad('Pick a trader.');
    const subj = typeof b.subject === 'string' ? clean(b.subject, 160) : ''; if (!subj) bad('Add a subject.'); const body = typeof b.body === 'string' ? clean(b.body, 5000) : ''; if (!body || new RegExp('^(hi|hello|hey|dear)(\\s+' + String(u.first || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')?\\s*[,!.:]?$', 'i').test(body)) bad('Write a message for the trader.');
    const cat = await require('./support').topic(b.category); if (!cat) bad('Pick a topic from the list.');
    if (b.priority != null && b.priority !== '' && !['low', 'normal', 'high', 'urgent'].includes(b.priority)) bad('Pick a priority: low, normal, high or urgent.');
    const t = await db.tx(async (c) => { const x = await c.one("INSERT INTO tickets(user_id,subject,category,channel,status,priority,assignee) VALUES($1,$2,$3,'Email','pending',$4,$5) RETURNING id", [u.id, subj, cat, ['low', 'normal', 'high', 'urgent'].includes(b.priority) ? b.priority : 'normal', req.user.id]); const m = await c.one('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,true,$3) RETURNING id', [x.id, req.user.id, body]); x.nf = await require('./files').attach(c, req.user, x.id, m.id, require('./files').fileIds(b)); return x; });
    const fileTxt = t.nf ? `\n\nWe added ${t.nf === 1 ? 'a file' : t.nf + ' files'} to this ticket. Open it in your dashboard to see ${t.nf === 1 ? 'it' : 'them'}.` : '';
    await core.notify(null, u.id, 'Support: ' + subj, body.slice(0, 140), 'support?tkt=' + t.id); await require('./mail').send(u.email, `${subj} [#${t.id}]`, `${/^(hi|hello|hey|dear)\b/i.test(body) ? '' : `Hi ${u.first},\n\n`}${body}${fileTxt}\n\nReply from your dashboard: ${require('./auth').BASE()}/app#support?tkt=${t.id}`, 'ticket');
    await core.audit(req.user.id, 'ticket.create', String(t.id), { files: t.nf || undefined }); return { id: t.id }; }));
  // ---- Store: board settings and lists kept for each board ----
  r.put('/store/:key', h(async (req) => { const k = clean(req.params.key, 60); if (!/^[a-z0-9_.-]+$/i.test(k)) bad('Bad key'); if (k === 'competitions.winners' || k === 'competitions.dq') bad('Winners and disqualifications are changed from the Competitions board.'); need(req.user, ...storeRoles(k)); const A = require('./auth');
    // The body's shape first: every check below reads req.body.value
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || req.body.value === undefined || req.body.value === null) bad('Send the setting as { "value": ... }.');
    // the suppression list lives in its own table (mail.suppSet), one row per address
    if (k === 'emails.supp') { const r = await require('./mail').suppSet(req.body.value); await core.audit(req.user.id, 'store.emails.supp', k, r); return { ok: true }; }
    const isSet = AUDIT_FULL.includes(k) || SETTING_KEY.test(k);
    const prior = isSet ? ((await db.one('SELECT v FROM kv WHERE k=$1', ['store.' + k])) || {}).v || {} : null; const before = AUDIT_FULL.includes(k) ? prior : null;
    if (RESTRAINTS[k] && req.user.role !== 'admin') { const lo = loosened(k, before, req.body.value); if (lo) bad(`Only an admin can ${lo}. You can make it stricter.`, 403); }
    if (k === 'team.security' && req.body.value && req.body.value.ipOnly) { const nets = ((await db.one("SELECT v FROM kv WHERE k='store.team.networks'")) || {}).v || []; if (!nets.some((x) => A.netRule(x))) bad('Add at least one network first.'); if (!nets.some((x) => A.ipIn(req.ip, x))) bad('Your current network is not on the list. Add it first so you are not locked out.'); }
    // Allowed networks: only real addresses or ranges, and while the allowlist is on the list must keep the network you are on now
    if (k === 'team.networks') { if (!Array.isArray(req.body.value)) bad('Send a list of networks.'); const list = [...new Set(req.body.value.map((x) => String(x == null ? '' : x).trim()).filter(Boolean))].slice(0, 100);
      const wrong = list.find((x) => !A.netRule(x)); if (wrong) bad(`${clean(wrong, 60)} is not an IP address or range. Use one like 203.0.113.7, 203.0.113.0/24 or 2001:db8::/48.`);
      const sec = ((await db.one("SELECT v FROM kv WHERE k='store.team.security'")) || {}).v || {};
      if (sec.ipOnly) { if (!list.length) bad('Turn off Only Allow Login From These Networks before you remove the last network.'); if (!list.some((x) => A.ipIn(req.ip, x))) bad(`This would lock you out: your current network (${A.normIp(req.ip)}) would not be on the list. Keep it, or turn off the allowlist first.`); }
      req.body.value = list; }
    // Support can add refund requests for Finance, but cannot change or remove the ones already in the queue
    if (k === 'finance.refunds' && !can(req.user, 'finance')) { const cur = ((await db.one("SELECT v FROM kv WHERE k='store.finance.refunds'")) || {}).v || []; const seen = new Set(cur.map((x) => JSON.stringify(x)));
      const nv = Array.isArray(req.body.value) ? req.body.value : []; const add = nv.filter((x) => x && typeof x === 'object' && !seen.has(JSON.stringify(x)) && !cur.some((y) => y && y.order === x.order)).slice(0, 5);
      if (!add.length) { if (JSON.stringify(nv) === JSON.stringify(cur)) return { ok: true }; bad('You can add refund requests here. Finance handles the rest of the list.', 403); }
      req.body.value = cur.concat(add.map((x) => ({ order: clean(x.order, 30), reason: clean(x.reason, 300), ticket: x.ticket ? +x.ticket || undefined : undefined, by: `${req.user.first} ${req.user.last || ''}`.trim(), byId: req.user.id, at: new Date().toISOString() }))); }
    if (k === 'catalog.versions' && Array.isArray(req.body.value)) req.body.value = req.body.value.slice(0, 15); if (k === 'affiliate.payments') bad('Affiliate payouts are recorded with Pay All Due in Affiliates, Payouts. The list cannot be edited by hand.', 403);
    // Payout holds are set and lifted one payout at a time (POST /payouts/:code/hold and /release), each with its email, bell and audit entry
    if (k === 'risk.payhold') bad('Hold or release a payout from its drawer in Risk, Payouts.', 403);
    // Settings › Payouts › Perps Payouts: an invalid value is refused, never saved for payquote to replace with its default
    if (k === 'payouts.perps') { const ck = PW.payoutSettingsCheck(req.body.value); if (ck.errors.length) bad(ck.errors.join(' ')); req.body.value = ck.value; }
    // Risk alerts: alerts the scan raised since the board loaded are kept, and deciding an alert releases what the scan held or paused for it (riskscan.staffSave)
    const RS = require('./riskscan'); let decided = null; if (k === 'risk.alerts') { const sv = await RS.staffSave(req.body.value); req.body.value = sv.value; decided = sv.decided; }
    // detection thresholds: numbers, zero or more (a negative one silently turns an auto-hold detector off)
    if (k === 'risk.detectors') { const V = req.body.value; if (typeof V !== 'object' || Array.isArray(V)) bad('The detection rules are not in the right shape.'); for (const [id, d] of Object.entries(V)) if (d && d.th !== undefined && (!Array.isArray(d.th) || d.th.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0))) bad(`${id}: every threshold must be a number, zero or more.`); }
    if (k === 'catalog.draft') { await draftRevOk(req.body); req.body.value = await stampDraft(req.user, req.body.value); } await putStore(k, req.body.value);
    if (decided && decided.length) await RS.afterStaffSave(req.body.value, decided, `${req.user.first} ${req.user.last || ''}`.trim());
    await core.audit(req.user.id, 'store.' + k, k, Object.assign(before ? { before, after: req.body.value } : {}, isSet ? settingChanges(prior, req.body.value) : {})); if (k === 'catalog.draft') return { ok: true, rev: req.body.value ? req.body.value.rev : null, draft: req.body.value && { changes: ((req.body.value.s || {}).changes || []).map((c) => ({ id: c.id, who: c.who, whoId: c.whoId, approved: c.approved, by2: c.by2 })) }, approval: await priceApproval(req.user) }; }));
  // ---- Packs and credits ----
  const PK = require('./packs');
  // canEdit: only admins save pack settings (PUT /packs/config), so other roles see the settings with an "only admins" note
  r.get('/packs', h(async (req) => { need(req.user, 'support', 'finance', 'risk'); return Object.assign(await PK.adminData(), { canEdit: req.user.role === 'admin' }); }));
  r.put('/packs/config', h(async (req) => { need(req.user); return { cfg: await PK.saveConfig(req.body || {}, req.user.id) }; }));
  r.put('/packs/enabled', h(async (req) => { need(req.user); await PK.setEnabled(!!(req.body || {}).on, req.user.id); return { on: await PK.enabled() }; }));
  r.get('/packs/traders', h(async (req) => { need(req.user, 'support', 'finance', 'risk'); return { list: await PK.findTrader(req.query.q) }; }));
  r.get('/packs/traders/:id', h(async (req) => { need(req.user, 'support', 'finance', 'risk'); return PK.traderAdmin(req.params.id); }));
  r.post('/packs/traders/:id/grant', h(async (req) => { need(req.user, 'support'); return PK.grant(req.user, req.params.id, req.body || {}); }));
  r.post('/packs/cards/:id/revoke', h(async (req) => { need(req.user, 'support'); return PK.revokeCard(req.user, req.params.id, (req.body || {}).reason); }));
  r.post('/packs/owned/:id/revoke', h(async (req) => { need(req.user, 'support'); return PK.revokePack(req.user, req.params.id, (req.body || {}).reason); }));
  // Refunding a credits order: what was spent and what can go back, and the refund with the choice to take back what the credits bought
  r.get('/packs/orders/:code/refund-info', h(async (req) => { need(req.user, 'finance', 'support'); const o = await db.one('SELECT * FROM orders WHERE code=$1', [clean(req.params.code, 30)]); if (!o) bad('Order not found', 404); if (o.kind !== 'credits') bad('This is not a credits order.'); if (o.status !== 'paid') bad('Only paid orders can be refunded.'); return PK.refundInfo(o); }));
  r.post('/packs/orders/:code/refund', h(async (req) => { need(req.user, 'finance', 'support'); const b = req.body || {}; const o = await db.one('SELECT kind, total FROM orders WHERE code=$1', [clean(req.params.code, 30)]); if (!o) bad('Order not found', 404); if (o.kind !== 'credits') bad('This is not a credits order.');
    if (['support', 'risk'].includes(req.user.role)) { const lim = await require('./support').refundLimit(req.user); if (Number(o.total) > lim) bad(`This refund is over your limit of $${lim}. Send it for approval instead.`, 403); }
    return pay.refund(req.user.id, req.params.code, clean(b.note, 300), { takeBack: b.takeBack === true, confirm: true }); }));
  // Integrations (admin only)
  r.get('/integrations', h(async (req) => { need(req.user); const hooks = await db.all('SELECT * FROM webhook_log ORDER BY id DESC LIMIT 100'); const alerts = await db.one("SELECT v FROM kv WHERE k='settings.alerts'"); return { list: await I.list(), hooks, alerts: alerts ? alerts.v : {}, base: require('./auth').BASE(), discordUrls: require('./discord').setupUrls() }; }));
  r.put('/integrations/:id', h(async (req) => { need(req.user); const changes = await I.save(req.params.id, req.body, req.user.id); await require('./payments').refreshMode(); await core.audit(req.user.id, 'integration.update', req.params.id, { enabled: req.body.enabled, changes }); return { list: await I.list() }; }));
  r.post('/integrations/:id/test', h(async (req) => { need(req.user); try { const msg = await I.test(req.params.id); return { ok: true, msg }; } catch (e) { bad(e.message || 'Connection failed', 400); } }));
  // Discord bot (server/discord.js), admin only: channels and roles for the pickers, register the /link command, post the ticket or
  // rules button panel, post a status update, check every linked trader's roles now. Each write is in the audit log.
  r.get('/integrations/discord/guild', h(async (req, res) => { need(req.user); res.set('Cache-Control', 'no-store'); return require('./discord').guildLists(); }));
  r.post('/integrations/discord/commands', h(async (req) => { need(req.user); return require('./discord').registerCommands(req.user.id); }));
  r.post('/integrations/discord/panel', h(async (req) => { need(req.user); const b = req.body || {}; return require('./discord').postPanel(req.user.id, String(b.kind || ''), b.text); }));
  r.post('/integrations/discord/status', h(async (req) => { need(req.user); return require('./discord').postStatus(req.user.id, req.body || {}); }));
  // Discord plugin actions (server/dc_*.js adminActions): one route for all of them, each with the staff roles it declares (admins
  // always; none declared means admins only) and its own method. The action validates its input and writes its own audit entry.
  r.all('/discord/x/:mod/:act', h(async (req, res) => { const a = require('./discord').action('admin', req.params.mod, req.params.act); if (!a) bad('There is no such Discord action.', 404);
    need(req.user, ...a.roles); if (req.method !== a.method || (a.method === 'GET' && !a.readOnly)) bad(`Send this as ${a.method}.`, 405);
    res.set('Cache-Control', 'no-store'); return a.run(req.user, a.method === 'GET' ? req.query : (req.body || {}), req); }));
  r.post('/integrations/discord/sync', h(async (req) => { need(req.user); const r2 = require('./discord').syncAllBackground(req.user.id); if (r2.started) await core.audit(req.user.id, 'discord.sync', 'discord', {}); return r2; }));
  // Sky Data Connector for Intercom Fin (server/finconn.js), admin only: status, a new token (shown once, only its hash kept), remove it
  r.get('/integrations/intercom/fin', h(async (req) => { need(req.user); return require('./finconn').status(); }));
  // Crisp webhook key (server/crisp.js): a new random key, shown once, only its hash kept; the old key stops working
  r.post('/integrations/crisp/hook-key', h(async (req, res) => { need(req.user); res.set('Cache-Control', 'no-store'); return require('./crisp').rotateHookKey(req.user.id); }));
  r.post('/integrations/intercom/fin/rotate', h(async (req, res) => { need(req.user); res.set('Cache-Control', 'no-store'); return require('./finconn').rotate(req.user.id); }));
  r.post('/integrations/intercom/fin/remove', h(async (req) => { need(req.user); await require('./finconn').remove(req.user.id); return require('./finconn').status(); }));
  // Sky actions: each one is off until an admin switches it on (server/finconn.js ACTIONS); name and on (true or false) only
  r.post('/integrations/intercom/fin/action', h(async (req) => { need(req.user); const b = req.body || {}; if (typeof b.name !== 'string' || typeof b.on !== 'boolean') bad('Pick an action and on or off.'); await require('./finconn').setAction(req.user.id, b.name, b.on); return require('./finconn').status(); }));
  // Company Details: keep the known fields, one support email key (older saves used supportEmail / legalName)
  r.put('/settings/company', (req, res, next) => { const b = req.body || {}; const v = { legal: clean(b.legal || b.legalName, 160), brand: clean(b.brand, 60) || 'FundedSky', address: clean(b.address, 240), taxId: clean(b.taxId, 60), support: clean(b.support || b.supportEmail, 160).toLowerCase() }; if (v.support && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.support)) return res.status(400).json({ error: 'Enter a valid support email.' }); req.body = v; next(); });
  // Social links (Settings › Integrations › Social Links): admins only, each an https address on its platform (integrations.socialSave)
  r.get('/settings/social', h(async (req) => { need(req.user); return { list: await I.socialList() }; }));
  r.put('/settings/social', h(async (req) => { need(req.user); const changes = await I.socialSave(req.body); if (Object.keys(changes).length) await core.audit(req.user.id, 'settings.social', 'social', changes); return { list: await I.socialList(), changes }; }));
  r.put('/settings/:key', h(async (req, res, next) => {
    const key = req.params.key; if (!['company', 'flags', 'maint', 'alerts', 'affiliate'].includes(key)) bad('Unknown setting');
    need(req.user); const was = ((await db.one('SELECT v FROM kv WHERE k=$1', ['settings.' + key])) || {}).v;
    await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', ['settings.' + key, JSON.stringify(req.body || {})]);
    await core.audit(req.user.id, 'settings.' + key, key, core.changeOf(was, req.body || {}));
  }));
  r.put('/settings-alerts-legacy', h(async (req) => { need(req.user); const was = ((await db.one("SELECT v FROM kv WHERE k='settings.alerts'")) || {}).v; await db.q("INSERT INTO kv(k,v) VALUES('settings.alerts',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(req.body || {})]);
    await core.audit(req.user.id, 'settings.alerts', 'alerts', Object.assign({ via: 'legacy' }, core.changeOf(was, req.body || {}))); }));
  r.post('/users/:id/tax', h(async (req) => { need(req.user, 'finance', 'support', 'risk'); const st = req.body.status === undefined ? 'requested' : req.body.status; if (!['none', 'requested', 'on_file'].includes(st)) bad('Unknown tax form status'); if (!(await db.one("SELECT 1 FROM users WHERE id=$1 AND role='trader'", [+req.params.id || 0]))) bad('Trader not found', 404); await db.q('UPDATE users SET tax_status=$2 WHERE id=$1', [+req.params.id, st]); await core.audit(req.user.id, 'user.tax', String(req.params.id), { st });
    if (st === 'requested') { const on = await I.on('track1099'); await core.notify(null, +req.params.id, 'Please send your tax form', 'We need a tax form on file before we can send payouts. Open Settings, Tax Form to fill it in.', 'settings?tab=tax'); require('./mail').t('taxform', +req.params.id, { url: require('./auth').BASE() + '/app#settings?tab=tax' }); return { sent: on, emailed: true }; } }));
  r.post('/orders/:code/refund', h(async (req) => { need(req.user, 'finance', 'support');
    if (['support', 'risk'].includes(req.user.role)) { const o = await db.one('SELECT total FROM orders WHERE code=$1', [clean(req.params.code, 30)]); const lim = await require('./support').refundLimit(req.user); if (o && Number(o.total) > lim) bad(`This refund is over your limit of $${lim}. Send it for approval instead.`, 403); }
    return pay.refund(req.user.id, req.params.code, clean(req.body.note, 300), { confirm: req.body.confirm === true }); }));
  // Every account of an order for its drawer: the ones it bought and the Phase 2 and funded accounts that grew out of them
  r.get('/orders/:code/accounts', h(async (req) => { need(req.user, 'finance', 'support'); const o = await db.one('SELECT id, user_id, meta FROM orders WHERE code=$1', [clean(req.params.code, 30)]); if (!o) bad('Order not found', 404);
    const cat = await core.catalog(); return { accounts: (await core.accountsForOrder(o)).map((a) => ({ id: a.id, kind: a.kind, phase: a.phase, stage: stageWord(cat, a) || (a.kind === 'funded' ? 'Funded' : 'Evaluation') })) }; }));
  r.get('/orders/:code/refund-preview', h(async (req) => { need(req.user, 'finance', 'support'); return pay.refundPreview(req.params.code); }));
  // An order paid while its total or code changed is held (payments.js settle): Finance approves it as it is, or refunds it
  r.post('/orders/:code/review', h(async (req) => { need(req.user, 'finance'); return pay.reviewOrder(req.user.id, req.params.code, String(req.body.action || ''), req.body.note); }));
  r.get('/tickets/live', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const d = await ticketData();
    const ids = [...new Set(d.rows.map((t) => t.user_id).filter(Boolean))];
    const users = ids.length ? await db.all("SELECT id,tid,email,first,last,country,role,status,kyc_status,created_at FROM users WHERE id = ANY($1::int[])", [ids]) : [];
    return { tickets: d.out, users }; }));
  r.get('/tickets/sig', h(async () => { const r = await db.one('SELECT (SELECT count(*)::int FROM tickets) n, (SELECT COALESCE(max(id),0) FROM ticket_msgs) m, (SELECT max(updated_at) FROM tickets) u'); return { sig: `${r.n}.${r.m}.${r.u ? new Date(r.u).getTime() : 0}` }; }));
  r.post('/tickets/:id/reply', h(async (req) => {
    need(req.user, 'support', 'risk', 'finance');
    const t = await db.one('SELECT * FROM tickets WHERE id=$1', [+req.params.id]); if (!t) bad('Ticket not found', 404);
    const body = clean(req.body.body, 5000); const nf = Array.isArray(req.body.files) ? req.body.files.length : 0; if (!body && !nf) bad('Write a reply first.');
    // Live chat: the reply goes into the Intercom conversation or the Crisp chat (the trader sees it there, and the chat
    // service emails it if they left)
    if (t.intercom_conv || t.crisp_session) { const CH = t.intercom_conv ? require('./intercom') : require('./crisp'); const chName = t.intercom_conv ? 'Intercom' : 'Crisp';
      if (nf) bad(`Files cannot be sent into a live chat yet. Send the text, or attach the file in ${chName}.`); if (!body) bad('Write a reply first.');
      const fp = await CH.reply(t, body, req.user.first);
      if (t.intercom_conv) await CH.saveSent(t, req.user.id, body, fp);
      else await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body,ext_id) VALUES($1,$2,true,$3,$4) ON CONFLICT DO NOTHING', [t.id, req.user.id, body, fp]);
      await db.q('UPDATE tickets SET status=$2, updated_at=now(), assignee=COALESCE(assignee,$3) WHERE id=$1', [t.id, req.body.solve ? 'solved' : 'pending', req.user.id]);
      if (req.body.solve) await CH.setState(t, true);
      await core.audit(req.user.id, 'ticket.reply', String(t.id), { solve: !!req.body.solve, chat: chName }); return; }
    await db.tx(async (c) => { const m = await c.one('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,true,$3) RETURNING id', [t.id, req.user.id, body]); await require('./files').attach(c, req.user, t.id, m.id, require('./files').fileIds(req.body)); });
    await db.q('UPDATE tickets SET status=$2, updated_at=now(), assignee=COALESCE(assignee,$3) WHERE id=$1', [t.id, req.body.solve ? 'solved' : 'pending', req.user.id]);
    const msgTxt = body || `We added ${nf === 1 ? 'a file' : nf + ' files'} to your ticket.`; await core.notify(null, t.user_id, 'Support replied: ' + t.subject, msgTxt.length > 140 ? msgTxt.slice(0, 139).replace(/\s+\S*$/, '') + '…' : msgTxt, 'support?tkt=' + t.id);
    const u = await db.one('SELECT email, first FROM users WHERE id=$1', [t.user_id]); const SUP = require('./support');
    const rate = req.body.solve && t.status !== 'solved' ? await SUP.onSolved(t, { email: false }) : false;
    await require('./mail').sendT('reply', u.email, { first_name: u.first, ticket: t.id, subject: t.subject, agent: req.user.first, snippet: msgTxt.slice(0, 90), message: msgTxt, rate_line: rate ? SUP.RATE_LINE : '', url: `${require('./auth').BASE()}/app#support?tkt=${t.id}${rate ? '&rate=1' : ''}` }, { uid: t.user_id });
    await core.audit(req.user.id, 'ticket.reply', String(t.id), { solve: !!req.body.solve, files: nf || undefined });
  }));
  r.post('/tickets/:id/status', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const st = req.body.status === undefined ? 'open' : req.body.status; if (!['open', 'pending', 'solved', 'hold'].includes(st)) bad('Pick a status: open, pending, solved or on hold.'); const t = await db.one('SELECT * FROM tickets WHERE id=$1', [+req.params.id]); if (!t) bad('Ticket not found', 404); await db.q('UPDATE tickets SET status=$2, updated_at=now() WHERE id=$1', [t.id, st]); if (t.intercom_conv || t.crisp_session) { if ((st === 'solved') !== (t.status === 'solved')) await require(t.intercom_conv ? './intercom' : './crisp').setState(t, st === 'solved'); } else if (st === 'solved' && t.status !== 'solved') await require('./support').onSolved(t); await core.audit(req.user.id, 'ticket.status', String(t.id), { status: st }); }));

  r.put('/catalog', h(async (req) => {
    need(req.user);
    const c = req.body; if (!c || !Array.isArray(c.plans) || !c.evalRules) bad('Catalog is missing plans or rules.');
    const cur = await core.catalog(true);
    if (Number(c.version) !== (cur.version || 1) + 1) bad(`The catalog was published as v${cur.version} after this page was opened, so this would overwrite those changes. Reload the page to get v${cur.version}; your draft is kept.`, 409);
    for (const p of c.plans) for (const s of p.sizes) if (!(s.price > 0)) bad(`Every size needs a price (${p.name}).`);
    // SkyX (perps) rule sets and per-trader caps: the Catalog page's own ranges, checked again here
    { const pe = PW.catalogErrors(c, cur); if (pe.length) bad(pe.length > 3 ? `${pe.slice(0, 3).join('. ')}. And ${pe.length - 3} more.` : pe.join('. ') + '.'); }
    // Prices are whole dollars (owner, Dec 4): checkout rounds every discount to whole dollars from these, so they must be whole themselves
    for (const p of c.plans) for (const s of p.sizes) for (const [what, v] of [['price', s.price], ['scheduled price', s.sched && s.sched.price], ['activation fee', s.activation], ['reset price', s.reset]]) if (v != null && v !== '' && !Number.isInteger(Number(v))) bad(`${p.short || p.name} $${Math.round(s.size / 1000)}K ${what} must be a whole dollar amount, like 110.`);
    for (const [id, a] of Object.entries(c.addons || {})) if (a && a.flat != null && a.flat !== '' && Number(a.flat) > 0 && !Number.isInteger(Number(a.flat))) bad(`${a.name || id}: a fixed add-on price must be a whole dollar amount.`);
    // A size that keeps selling but loses its floor price (missing or $0) lets discounts go lower than before: refused unless the
    // publisher confirmed it (confirmFloorDrop, sent by the page's publish drawer). The flag itself is not saved.
    const confirmFloors = c.confirmFloorDrop === true; delete c.confirmFloorDrop;
    // This month's sales per plan are shown on the Catalog page only and never stored (older pages sent them in x.limits.plans)
    { const lp = ((c.x || {}).limits || {}).plans; if (lp && typeof lp === 'object') Object.values(lp).forEach((l) => { if (l && typeof l === 'object') delete l.sold; }); }
    const floorDrops = [];
    for (const lp of cur.plans || []) { const np = c.plans.find((x) => x.id === lp.id); if (!np) continue;
      for (const lz of lp.sizes || []) { const nz = (np.sizes || []).find((y) => Number(y.size) === Number(lz.size)); if (nz && Number(lz.floor) > 0 && !(Number(nz.floor) > 0)) floorDrops.push(`${lp.short || lp.name} $${Math.round(lz.size / 1000)}K`); } }
    if (floorDrops.length && !confirmFloors) bad(`This would remove the floor price on ${floorDrops.join(', ')}. Publish again and confirm removing the floors, or put them back.`, 409);
    for (const p of c.plans) for (const s of p.sizes) if (s.floor != null && (!(Number(s.floor) >= 0) || Number(s.floor) > Number(s.price))) bad(`${p.short || p.name} $${Math.round(s.size / 1000)}K floor price must be between $0 and its price.`);
    // Every size on sale needs its trading rules and payout limits, or accounts of that size can't be priced or paid
    const kK = (n) => '$' + Math.round(n / 1000) + 'K';
    for (const p of c.plans) for (const s of p.sizes) { const inst = p.id === 'instant' || p.kind === 'funded';
      const R = (inst ? c.instantRules : c.evalRules) || {}, CAP = (inst ? c.instantCaps : c.fundedCaps) || {};
      if (!R[s.size]) bad(`${p.short || p.name} ${kK(s.size)} has no rule set. Create one in Rule Sets first.`);
      if (!CAP[s.size] || !(CAP[s.size].first > 0)) bad(`${p.short || p.name} ${kK(s.size)} has no payout limits. Add them in Rule Sets first.`); }
    // Add-ons that accounts already bought are never deleted from the catalog: accounts read their name (and an older snapshot may rely
    // on it). One missing from what is published is put back as retired (forSale: false), not for sale, and the publish says so in
    // the audit log. A retired add-on can't be offered on a plan.
    const keptAddons = [];
    { c.addons = c.addons && typeof c.addons === 'object' ? c.addons : {};
      for (const [id, def] of Object.entries(cur.addons || {})) if (!c.addons[id]) { c.addons[id] = Object.assign({}, def, { forSale: false }); keptAddons.push(id); }
      for (const [id, def] of Object.entries(c.addons)) {
        if (def.pctBy != null && (typeof def.pctBy !== 'object' || Array.isArray(def.pctBy))) bad(`${def.name || id}: the price per plan could not be read.`);
        for (const [pid, v] of Object.entries(def.pctBy || {})) if (v !== null && v !== '' && !(Number(v) >= 0 && Number(v) <= 100)) bad(`${def.name || id}: the percent for ${pid} must be between 0 and 100.`);
        if (def.fx != null && !R.fxOf(def) && Object.keys(def.fx || {}).length) bad(`${def.name || id}: its rule effect could not be read. Use a consistency raise between 1 and 50 points, or none.`);
      }
      const off = c.plans.filter((p) => (p.addons || []).some((x) => c.addons[x] && c.addons[x].forSale === false));
      if (off.length) bad(`A retired add-on can't be offered. Take it off ${off.map((p) => p.short || p.name || p.id).join(', ')}, or set the add-on live again.`); }
    // The promotion cap covers codes and automatic promotions
    const cap = Number(c.maxPromoPct || 30); const pctOf = (pr) => ((pr.vtype || 'percent') === 'percent' ? Number(pr.value != null ? pr.value : pr.pct) || 0 : 0);
    for (const pr of (c.promos || []).concat(c.autos || [])) if (pctOf(pr) > cap || Number(pr.pct || 0) > cap) bad(`Promotions are capped at ${cap}% off (${pr.name || pr.code || 'promotion'}).`);
    // Price and rule changes need approval from someone else (Team > Approval Rules), bound to exactly what is published
    if (catSig(c) !== catSig(cur) && (await priceRuleOn(cur))) { const st = await priceApproval(req.user, c);
      if (!st.matches) bad('This catalog does not match the saved draft. Wait a moment for the draft to save, then publish again.');
      if (!st.approved) bad('Price and rule changes need approval from someone with Approve Price Changes who did not edit this draft.'); }
    await core.saveCatalog(c, req.user.id); await db.q("DELETE FROM kv WHERE k='catalog.approvals'");
    // Discord rule-updates channel (server/discord.js), only once the catalog is saved: a short summary of what changed in the rule tables, once per version
    require('./discord').rulesChanged(cur, c).catch((e) => console.error('discord rules', e.message)); await core.audit(req.user.id, 'catalog.update', 'catalog', Object.assign({ version: c.version }, floorDrops.length ? { floorsRemoved: floorDrops } : {}, keptAddons.length ? { addonsKeptRetired: keptAddons } : {}));
  }));
  // Approval state of the draft (the page sends the catalog it would publish)
  r.post('/catalog/approval', h(async (req) => priceApproval(req.user, req.body && req.body.cat && Array.isArray(req.body.cat.plans) ? req.body.cat : null)));
  // Approve the draft's price and rule changes. Older pages call it per change; it always approves the whole draft as it is now.
  const approveDraft = h(async (req) => {
    const cat = req.body && req.body.cat; if (!cat || !Array.isArray(cat.plans)) bad('Reload the page and approve again.');
    const live = await core.catalog(true); if (!canApprovePrice(req.user, live)) bad('Your role cannot approve price changes. Ask someone with Approve Price Changes in Catalog > Permissions.', 403);
    const st = await priceApproval(req.user, cat);
    if (!st.matches) bad('The draft changed since you opened it. Reload the page to see the latest changes, then approve.');
    if (st.authors.includes(req.user.id)) bad('You edited this draft, so someone else must approve it.');
    const d = await kvGet('store.catalog.draft'); const name = `${req.user.first || ''} ${req.user.last || ''}`.trim();
    await db.q("INSERT INTO kv(k,v) VALUES('catalog.approvals',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify({ sig: d.sig, by: req.user.id, name, at: new Date().toISOString() })]);
    ((d.s && d.s.changes) || []).forEach((c) => { if (c.approve) { c.approved = true; c.by2 = name; } }); await db.q("UPDATE kv SET v=$1 WHERE k='store.catalog.draft'", [JSON.stringify(d)]);
    await core.audit(req.user.id, 'catalog.approve', 'catalog', { sig: d.sig, changes: ((d.s && d.s.changes) || []).filter((c) => c.approve).map((c) => c.text).slice(0, 30) });
    return { ok: true, approval: await priceApproval(req.user, cat) };
  });
  r.post('/catalog/approve', approveDraft); r.post('/catalog/changes/:id/approve', approveDraft);
  // Identity document photos from Sumsub (server/flows.js): Support and Risk, with a reason; every list and every photo opened is logged
  // Copies the legal name, date of birth, country and ID type Sumsub verified onto the trader (for checks done before this was automatic)
  r.post('/users/:id/kyc-sync', h(async (req) => { need(req.user, 'support', 'risk'); const uid = parseInt(req.params.id, 10) || 0;
    const o = await require('./flows').kycSync(uid); await core.audit(req.user.id, 'user.kyc.sync', String(uid), { fields: Object.keys(o).filter((k) => o[k]) }); return o; }));
  r.get('/users/:id/kyc-docs', h(async (req) => { need(req.user, 'support', 'risk'); const uid = parseInt(req.params.id, 10) || 0; let why = clean(req.query.reason, 120);
    if (!why) { if ((await privacyOf()).reason) bad('Give a reason for viewing the documents.'); why = 'No reason asked (Ask for a Reason is off)'; } const o = await require('./flows').kycDocs(uid);
    await core.audit(req.user.id, 'user.documents.view', String(uid), { reason: why, images: o.items.length }); return o; }));
  // The hidden personal details (full date of birth, ID number ending, phone): Support, Risk and admins, with a reason, logged.
  // auto: the profile asks on opening when an admin turned Hide Personal Details off (still logged, never in the board's data).
  r.post('/users/:id/reveal', h(async (req) => { need(req.user, 'support', 'risk'); const uid = parseInt(req.params.id, 10) || 0; const P = await privacyOf(); const auto = req.body.auto === true;
    if (auto && P.mask) bad('Personal details are hidden until asked. Use Show Full Details.', 403);
    let why = clean(req.body.reason, 120); if (!why) { if (P.reason && !auto) bad('Pick a reason for seeing these details.'); why = auto ? 'Shown on opening the profile (Hide Personal Details is off)' : 'No reason asked (Ask for a Reason is off)'; }
    const u = await db.one("SELECT id, tid, role, COALESCE(NULLIF(phone, ''), settings->'affApp'->>'phone') phone, kyc FROM users WHERE id=$1", [uid]); if (!u) bad('User not found', 404); if (u.role !== 'trader') need(req.user);
    const k = u.kyc || {}; await core.audit(req.user.id, 'user.details.view', String(u.id), { reason: why, fields: ['dob', 'idLast4', 'phone'].filter((f) => (f === 'phone' ? u.phone : k[f])), from: clean(req.body.from, 20) || undefined, auto: auto || undefined });
    return { dob: k.dob || '', idLast4: k.idLast4 || '', phone: u.phone || '' }; }));
  // Profile > More Actions > Download All Data: admins only, with a reason, logged. The same file the trader gets from a privacy request.
  r.post('/users/:id/export', async (req, res) => { try { need(req.user); const why = clean((req.body || {}).reason, 300); if (!why) bad('Say why you need this trader\'s data.'); const uid = parseInt(req.params.id, 10) || 0;
    const u = await db.one('SELECT id, tid, role FROM users WHERE id=$1', [uid]); if (!u || u.role !== 'trader') bad('Trader not found', 404); const DX = require('./dataexport');
    const buf = Buffer.from(JSON.stringify(await DX.build(db, u.id), null, 2), 'utf8'); await core.audit(req.user.id, 'user.export', String(u.id), { reason: why, size: buf.length });
    DX.send(res, buf, `fundedsky-data-${u.tid || u.id}-${new Date().toISOString().slice(0, 10)}.json`); }
  catch (e) { if (!e.status) console.error('user export', e.message); if (!res.headersSent) res.status(e.status || 500).set('Cache-Control', 'no-store').json({ error: e.status ? e.message : 'Something went wrong. Try again in a minute.' }); } });
  r.get('/users/:id/kyc-docs/:img', async (req, res) => { try { need(req.user, 'support', 'risk'); const uid = parseInt(req.params.id, 10) || 0;
    const f = await require('./flows').kycImage(uid, req.params.img, req.query.preview === '1');
    // a full photo is logged each time; thumbnails (preview=1) once per staff member and trader every 30 minutes, so a list of
    // thumbnails is in the log without one entry per picture (counted in the database, server/guard.js)
    if (req.query.preview !== '1') await core.audit(req.user.id, 'user.documents.image', String(uid), { image: String(req.params.img) });
    else if ((await require('./guard').bump('kycprev:' + req.user.id + ':' + uid, 1800)).n === 1) await core.audit(req.user.id, 'user.documents.image', String(uid), { image: String(req.params.img), preview: true, note: 'Thumbnails; further ones in the next 30 minutes are not logged separately' });
    // personal data: never cached, never shown inside another site, never guessed as another file type
    res.set({ 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self'", 'Content-Disposition': 'inline' });
    res.type(/^image\/(jpeg|png|webp|gif|heic)|^application\/pdf/.test(f.type) ? f.type : 'application/octet-stream').send(f.buf); }
  catch (e) { res.status(e.status && e.status < 600 ? e.status : 500).json({ error: e.message }); } });
  // The email list and the home page welcome offer (server/maillist.js): Support sees the list and can unsubscribe someone; only admins change the offer or export the list
  const ML = require('./maillist');
  r.get('/maillist', h(async (req) => { need(req.user, 'support'); return ML.adminList(req.query || {}); }));
  r.put('/maillist/settings', h(async (req) => { need(req.user); const o = await ML.saveSettings(req.body || {}); await core.audit(req.user.id, 'maillist.settings', 'welcome', o); return o; }));
  r.post('/maillist/:id/unsubscribe', h(async (req) => { need(req.user, 'support'); const o = await ML.adminUnsub(req.params.id); await core.audit(req.user.id, 'maillist.unsubscribe', req.params.id, {}); return o; }));
  // The built-in text of a public page (Content > Website Pages editor starts from it). Read here so the admin host does not fetch the main site across origins.
  r.get('/pagetext/:slug', (req, res) => { try { need(req.user, 'support'); const slug = String(req.params.slug); if (!['terms', 'privacy', 'refund-policy', 'faq'].includes(slug)) return res.status(404).json({ error: 'No such page' }); const fs = require('fs'); const path = require('path'); const h = fs.readFileSync(path.join(__dirname, '..', 'web', 'dist', slug + '.html'), 'utf8'); res.json({ html: h }); } catch (e) { res.status(e.status && e.status < 600 ? e.status : 500).json({ error: e.status ? e.message : 'Could not read the page text.' }); } });
  r.get('/maillist.csv', async (req, res) => { try { need(req.user); const t = await ML.csv(); await core.audit(req.user.id, 'maillist.export', 'all', {}); res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="fundedsky-email-list.csv"').send(t); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
  // Scheduled marketing campaigns (server/campaigns.js; Emails › Campaigns). Every staff role can see the list; Support and admins
  // create, edit, preview, test, schedule, cancel, duplicate and import. Schedule, cancel, send (campaigns.js) and import are audited.
  const CP = require('./campaigns');
  const cpId = (req) => { const id = parseInt(req.params.id, 10); if (!(id > 0) || String(id) !== String(req.params.id)) bad('Campaign not found', 404); return id; };
  r.get('/campaigns', h(async (req) => needBoard(req.user, 'emails') || Object.assign(await CP.list(), { can: can(req.user, 'support'), me: req.user.email })));
  r.post('/campaigns', h(async (req) => { need(req.user, 'support'); const c = await CP.create(req.body || {}, req.user.id); await core.audit(req.user.id, 'campaign.create', String(c.id), { name: c.name, sendAt: c.sendAt, audience: c.audience, promo: c.promo || undefined }); return c; }));
  r.put('/campaigns/:id', h(async (req) => { need(req.user, 'support'); const o = await CP.update(cpId(req), req.body || {}, req.user.id); await core.audit(req.user.id, 'campaign.update', String(o.c.id), { name: o.c.name, was: o.was, sendAt: o.c.sendAt, audience: o.c.audience, promo: o.c.promo || undefined }); return o.c; }));
  r.post('/campaigns/:id/schedule', h(async (req) => { need(req.user, 'support'); const o = await CP.schedule(cpId(req), req.user.id); await core.audit(req.user.id, 'campaign.schedule', String(o.c.id), { name: o.c.name, sendAt: o.c.sendAt, sendAtEt: o.c.sendAtLabel, audience: o.c.audience, promo: o.c.promo || undefined, recipientsNow: o.n, resume: o.resume || undefined }); return Object.assign(o.c, { n: o.n, resume: o.resume }); }));
  r.post('/campaigns/:id/cancel', h(async (req) => { need(req.user, 'support'); const o = await CP.cancel(cpId(req), req.user.id); await core.audit(req.user.id, 'campaign.cancel', String(o.c.id), { name: o.c.name, was: o.was, sent: o.c.sentN }); return o.c; }));
  r.post('/campaigns/:id/duplicate', h(async (req) => { need(req.user, 'support'); const c = await CP.duplicate(cpId(req), req.user.id); await core.audit(req.user.id, 'campaign.create', String(c.id), { name: c.name, copyOf: cpId(req) }); return c; }));
  r.post('/campaigns/preview', h(async (req) => { need(req.user, 'support'); const o = await CP.previewOf(req.body && req.body.draft, req.user); return { html: o.html, subject: o.subject, preheader: o.preheader, warnings: o.warnings }; }));
  r.post('/campaigns/test', h(async (req) => { need(req.user, 'support'); const o = await CP.sendTest(req.body && req.body.draft, req.user); await core.audit(req.user.id, 'campaign.test', clean(req.body && req.body.draft && req.body.draft.name, 120) || 'draft', { to: o.to }); return o; }));
  r.post('/campaigns/import', h(async (req) => { need(req.user, 'support'); const b = req.body || {}; const o = await CP.importMany(Array.isArray(b) ? b : b.items, req.user.id); await core.audit(req.user.id, 'campaign.import', String(o.created), { ids: o.ids, warnings: o.warnings.length }); return o; }));
  // Trader videos for the website's video wall (server/videos.js). The video or cover is the whole request body.
  const V = require('./videos');
  const vCan = (req, res, next) => (can(req.user, 'support') ? next() : res.status(403).json({ error: 'Your role cannot do this.' }));
  const vRaw = (limit) => (req, res, next) => express.raw({ type: () => true, limit: limit + 1 })(req, res, (err) => (err ? res.status(err.type === 'entity.too.large' ? 413 : 400).json({ error: err.type === 'entity.too.large' ? 'That file is too large. Videos can be up to 60 MB, covers up to 1 MB.' : 'Could not read the upload. Try again.' }) : next()));
  r.get('/videos', h(async (req) => { need(req.user, 'support'); return { videos: await V.list() }; }));
  r.post('/videos', vCan, vRaw(V.MAX), h(async (req) => { const o = await V.create(req); await core.audit(req.user.id, 'video.upload', String(o.id), {}); return o; }));
  r.put('/videos/:id/poster', vCan, vRaw(V.POSTER_MAX), h(async (req) => V.setPoster(req.params.id, req)));
  r.put('/videos/:id', h(async (req) => { need(req.user, 'support'); const o = await V.update(req.params.id, req.body || {}); await core.audit(req.user.id, 'video.update', req.params.id, { live: req.body && req.body.live }); return o; }));
  r.post('/videos/order', h(async (req) => { need(req.user, 'support'); return V.order((req.body || {}).ids); }));
  r.delete('/videos/:id', h(async (req) => { need(req.user, 'support'); const o = await V.remove(req.params.id); await core.audit(req.user.id, 'video.delete', req.params.id, { name: o.name }); return o; }));
  // Blog (server/blog.js): every staff role can read the posts; admin and support write them (the same people who run Content).
  // Every change is in the audit log (blog.create, blog.update, blog.publish, blog.unpublish, blog.delete, blog.categories).
  { const BL = require('./blog');
    r.get('/blog', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); return { posts: await BL.listAll(), cats: await BL.cats(), activity: await BL.activity(), canEdit: can(req.user, 'support'), per: BL.PER }; }));
    r.post('/blog', h(async (req) => { need(req.user, 'support'); return { post: await BL.save(null, req.body || {}, req.user.id) }; }));
    r.put('/blog/:id', h(async (req) => { need(req.user, 'support'); return { post: await BL.save(req.params.id, req.body || {}, req.user.id) }; }));
    r.post('/blog/:id/publish', h(async (req) => { need(req.user, 'support'); return { post: await BL.setStatus(req.params.id, 'published', req.user.id) }; }));
    r.post('/blog/:id/unpublish', h(async (req) => { need(req.user, 'support'); return { post: await BL.setStatus(req.params.id, 'draft', req.user.id) }; }));
    r.delete('/blog/:id', h(async (req) => { need(req.user, 'support'); return BL.remove(req.params.id, req.user.id); }));
    r.put('/blog-categories', h(async (req) => { need(req.user, 'support'); return { cats: await BL.saveCats((req.body || {}).cats, req.user.id) }; }));
    // the branded cover for the editor's live preview, from the title, category and slug being typed (nothing is saved)
    r.get('/blog/cover-preview', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const q = req.query || {}; const s = BL.slugify(String(q.slug || '')) || BL.slugify(String(q.title || '')) || 'new-post';
      const cv = { title: clean(q.title, 140).replace(/\s+/g, ' ') || 'Untitled Post', cat: clean(q.cat, 40), slug: s };
      return { svg: require('./blogcover').svg(cv) }; }));
    r.get('/blog/cover-download', (req, res) => { try { need(req.user, 'support', 'risk', 'finance'); const q = req.query || {}; const s = BL.slugify(String(q.slug || '')) || BL.slugify(String(q.title || '')) || 'new-post'; const BC = require('./blogcover');
      const buf = BC.png(BC.svg({ title: clean(q.title, 140).replace(/\s+/g, ' ') || 'Untitled Post', cat: clean(q.cat, 40), slug: s }), BC.W);
      res.set({ 'Content-Type': 'image/png', 'Content-Disposition': 'attachment; filename="' + s + '.png"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(buf); } catch (e) { res.status(e.status || 400).type('text/plain').send('Not allowed'); } });
    r.post('/blog/preview', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const b = req.body || {}; if (typeof b.body !== 'string' || b.body.length > 100000) bad('Nothing to preview.'); return { html: BL.render(b.body), read: BL.readMin(b.body) }; })); }
  // Help Center (server/helpcenter.js): articles are written in Intercom; the back office shows the copy's state and can refresh it
  r.get('/help/status', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); return require('./helpcenter').status(); }));
  r.post('/help/refresh', h(async (req) => { need(req.user, 'support'); const out = await require('./helpcenter').sync('staff'); await core.audit(req.user.id, 'help.refresh', 'helpcenter', { ok: !out.error, articles: out.articles, error: out.error || undefined }); return out; }));
  r.put('/content/:key', h(async (req) => { need(req.user, 'support'); if (req.params.key === 'earn' || req.params.key === 'rewards') need(req.user); if (!content.keys.includes(req.params.key)) bad('Unknown content section', 400);
    const was = ((await db.one('SELECT v FROM kv WHERE k=$1', ['content.' + req.params.key])) || { v: content.seed[req.params.key] }).v;
    if (req.params.key === 'competitions') await require('./comps').save(req.body.value, req.user.id); else await content.set(req.params.key, req.body.value); await core.audit(req.user.id, 'content.update', req.params.key, core.changeOf(was, ((await db.one('SELECT v FROM kv WHERE k=$1', ['content.' + req.params.key])) || {}).v)); }));
  // Competitions: the ranking, winners and every status change are worked out here on the server (server/comps.js)
  { const CP = require('./comps'); const cid = (req) => clean(req.params.id, 30);
    r.get('/competitions', h(async (req) => { need(req.user, 'support', 'risk'); await CP.sync().catch(() => {}); return CP.forAdmin(); }));
    r.post('/competitions', h(async (req) => { need(req.user, 'support'); return CP.create(req.body, req.user.id); }));
    r.post('/competitions/:id/edit', h(async (req) => { need(req.user, 'support'); return CP.edit(cid(req), req.body, req.user.id); }));
    r.post('/competitions/:id/start', h(async (req) => { need(req.user, 'support'); return CP.start(cid(req), req.user.id); }));
    r.post('/competitions/:id/tiers', h(async (req) => { need(req.user, 'support'); return CP.setTiers(cid(req), req.body.tiers, req.user.id); }));
    r.post('/competitions/:id/end', h(async (req) => { need(req.user, 'support'); return CP.end(cid(req), req.user.id); }));
    r.post('/competitions/:id/disqualify', h(async (req) => { need(req.user, 'support', 'risk'); return CP.disqualify(cid(req), req.body.user, req.body.undo !== true, req.user.id); }));
    r.post('/competitions/:id/prizes/:pos/send', h(async (req) => { need(req.user, 'support'); return CP.sendPrize(cid(req), req.params.pos, req.user.id); })); }

  r.post('/sim/tick', h(async (req) => { need(req.user); return { trades: await db.job(() => sim.tick()) }; }));
  r.post('/automations/run', h(async (req) => { need(req.user); return db.job(() => require('./automations').run()); }));
  r.post('/demo/purge', h(async (req) => {
    need(req.user);
    const ids = (await db.all("SELECT id FROM users WHERE email LIKE '%@demo.fundedsky.test'")).map((x) => x.id);
    if (!ids.length) return { removed: 0 };
    await db.tx(async (c) => {
      await c.q('DELETE FROM payouts WHERE user_id = ANY($1)', [ids]);
      await c.q('DELETE FROM accounts WHERE user_id = ANY($1)', [ids]);
      await c.q('DELETE FROM orders WHERE user_id = ANY($1)', [ids]);
      await c.q('DELETE FROM tickets WHERE user_id = ANY($1)', [ids]);
      await c.q('UPDATE users SET referred_by=NULL WHERE referred_by = ANY($1)', [ids]);
      await c.q('DELETE FROM users WHERE id = ANY($1)', [ids]);
    });
    await core.audit(req.user.id, 'demo.purge', '', { users: ids.length });
    return { removed: ids.length };
  }));
  // ---- Users ----
  r.put('/users/:id/details', h(async (req) => { need(req.user, 'support'); const b = req.body; const u = await db.one('SELECT * FROM users WHERE id=$1', [+req.params.id]); if (!u) bad('User not found', 404);
    if (u.role !== 'trader') need(req.user);
    // Names go into emails and documents as typed, so markup characters are refused here
    if (/[<>]/.test(String(b.first || '') + String(b.last || ''))) bad('Names cannot contain < or >.');
    const email = clean(b.email || u.email, 200).toLowerCase(); if (!require('./util').emailOk(email)) bad('Enter a valid email address.'); if (email !== u.email && (await db.one('SELECT 1 FROM users WHERE email=$1', [email]))) bad('Another user has that email.'); if (email !== u.email && require('./util').reservedEmail(email)) bad('Addresses at fundedsky.test are for test data. Enter the trader\'s own email address.');
    // Checked before any second-approval request is queued, so a request that could never be applied is refused now
    // Country from the same list as sign-up; phone checked and stored the way Settings stores it
    const PH = require('./phone'); const country = clean(b.country || u.country, 60); const crow = PH.DIAL.find((x) => x[0].toLowerCase() === country.toLowerCase()); if (country !== u.country && !crow) bad('Pick a country from the list.');
    let phone = clean(b.phone ?? u.phone, 40); if (phone && phone !== u.phone) { const ph = PH.parse(crow ? crow[1] : 'US', phone); if (ph.err) bad(ph.err); phone = ph.phone; }
    // A new sign-in email lets someone take over the account with a password reset, so a second person approves it
    if (email !== u.email && u.role === 'trader') { const p = (await pendingAll())['email:' + u.id]; if (p && p.by !== req.user.id && p.payload.email !== email) bad(`A change to ${p.payload.email} is already waiting for this user. Approve or decline it first.`);
      const w = await secondPerson(req, 'email', String(u.id), { first: b.first, last: b.last, email, phone: b.phone, country: b.country }, `Change the email for ${u.first} ${u.last} (${u.tid}) to ${email}`); if (w) return w; }
    if (email !== u.email) { const mask = (e) => e.replace(/^(.)[^@]*(@.*)$/, '$1***$2'); require('./mail').sendT('emailchg', u.email, { first_name: u.first, old_email: mask(u.email), new_email: mask(email), url: require('./auth').BASE() + '/app#support' }, { uid: u.id, force: true }).catch(() => {}); await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]); }
    await db.q('UPDATE users SET first=$2,last=$3,email=$4,phone=$5,country=$6 WHERE id=$1', [u.id, clean(b.first || u.first, 60), clean(b.last || u.last, 60), email, phone, crow ? crow[0] : country]);
    // The new sign-in address is unconfirmed until its owner types the code sent there (auth.verifyEmail; payouts wait for it).
    // reconfirm tells verifyEmail this is not a first confirmation (no welcome email, offer or staff role again).
    if (email !== u.email) { const nu = await db.one("UPDATE users SET verified=false, settings = COALESCE(settings,'{}'::jsonb) || jsonb_build_object('reconfirm', now()::text) WHERE id=$1 RETURNING *", [u.id]); await require('./auth').resendVerify({ user: nu }).catch((e) => console.error('email change code', e.message)); }
    await core.audit(req.user.id, 'user.details', u.tid, { from: { first: u.first, last: u.last, email: u.email }, to: { first: clean(b.first || u.first, 60), last: clean(b.last || u.last, 60), email } }); }));
  r.post('/users/:id/signout', h(async (req) => { need(req.user, 'support', 'risk'); { const tu = await db.one('SELECT role FROM users WHERE id=$1', [+req.params.id]); if (tu && tu.role !== 'trader' && tu && +req.params.id !== req.user.id) need(req.user); } await db.q('DELETE FROM sessions WHERE user_id=$1', [+req.params.id]); await core.audit(req.user.id, 'user.signout', String(req.params.id), {}); }));
  // End one session (Sign-Ins table); the same people who can sign a user out everywhere can do this
  r.post('/users/:id/sessions/:sid/end', h(async (req) => { need(req.user, 'support', 'risk'); { const tu = await db.one('SELECT role FROM users WHERE id=$1', [+req.params.id]); if (tu && tu.role !== 'trader' && +req.params.id !== req.user.id) need(req.user); } const r0 = await db.one('DELETE FROM sessions WHERE user_id=$1 AND substr(md5(token),1,16)=$2 RETURNING user_id', [+req.params.id, clean(req.params.sid, 20)]); if (!r0) bad('That session already ended.', 404); await core.audit(req.user.id, 'user.signout.one', String(req.params.id), {}); }));
  r.post('/users/:id/reset-password', h(async (req) => { need(req.user, 'support'); { const tu = await db.one('SELECT role FROM users WHERE id=$1', [+req.params.id]); if (tu && tu.role !== 'trader') need(req.user); } const u = await db.one('SELECT email FROM users WHERE id=$1', [+req.params.id]); if (!u) bad('User not found', 404); await require('./auth').forgot({ body: { email: u.email } }, { staff: true }); await core.audit(req.user.id, 'user.reset_password', String(req.params.id), {}); }));
  r.post('/users/:id/note', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const body = clean(req.body.body, 2000); if (!body) bad('Write a note first.');
    if (!(await db.one('SELECT 1 FROM users WHERE id=$1', [+req.params.id || 0]))) bad('User not found', 404);
    await db.q("INSERT INTO kv(k,v) VALUES($1, jsonb_build_array($2::jsonb)) ON CONFLICT (k) DO UPDATE SET v = kv.v || $2::jsonb", ['note.user.' + (+req.params.id), JSON.stringify({ by: req.user.first + ' ' + req.user.last, uid: req.user.id, at: new Date().toISOString(), body })]); await core.audit(req.user.id, 'user.note', String(+req.params.id), { len: body.length }); }));
  // Delete one staff note (picked by the time it was written). Admins can delete any note; anyone else only their own.
  // Notes written before authors were stored by id are matched on the author's name.
  r.delete('/users/:id/note', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const k = 'note.user.' + (+req.params.id); const at = clean(String((req.body || {}).at || req.query.at || ''), 40); if (!at) bad('Pick a note.');
    const row = await db.one('SELECT v FROM kv WHERE k=$1', [k]); const list = (row && Array.isArray(row.v)) ? row.v : []; const i = list.findIndex((n) => n && n.at === at); if (i < 0) bad('That note was already deleted.', 404);
    const n = list[i]; const mine = n.uid != null ? +n.uid === req.user.id : n.by === `${req.user.first} ${req.user.last}`; if (req.user.role !== 'admin' && !mine) bad('Only an admin or the person who wrote this note can delete it.', 403);
    const left = list.filter((x, j) => j !== i); if (left.length) await db.q('UPDATE kv SET v=$2 WHERE k=$1', [k, JSON.stringify(left)]); else await db.q('DELETE FROM kv WHERE k=$1', [k]);
    await core.audit(req.user.id, 'user.note.delete', String(+req.params.id), { at, by: n.by, len: String(n.body || '').length }); }));
  // A dashboard notification to every trader in an audience, in one statement (the boards used to send one request per loaded trader,
  // which reached only part of them). preview: true only counts. comp = traders who did not turn off competition news; open = traders with a live account.
  r.post('/broadcast', h(async (req) => { need(req.user, 'support', 'risk'); const b = req.body || {}; const aud = { comp: "COALESCE(u.settings->>'nComp','true') <> 'false'", open: "EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.phase IN ('active','review'))" }[b.audience]; if (!aud) bad('Pick who to tell.');
    const where = `u.role='trader' AND u.status='active' AND ${aud}`;
    if (b.preview) return { n: (await db.one(`SELECT count(*)::int n FROM users u WHERE ${where}`)).n };
    const t = clean(b.title, 120); const body = clean(b.body, 1000); if (!t) bad('Add a title.');
    const r2 = await db.one(`WITH ins AS (INSERT INTO notifications(user_id,title,body,go,read) SELECT u.id,$1,$2,$3, COALESCE(u.settings->>'nPush','true')='false' FROM users u WHERE ${where} RETURNING 1) SELECT count(*)::int n FROM ins`, [t, body, clean(b.link, 60) || 'dashboard']);
    await core.audit(req.user.id, 'broadcast', b.audience, { t, n: r2.n }); return { n: r2.n }; }));
  // A one-way notice from a trader's profile: a bell entry, and the notice email through the gated send (mail.sendT), so it follows the
  // trader's account-email switch, the Emails board's on/off and the suppression list. email says what happened to the email: sent, skipped or suppressed.
  r.post('/users/:id/notify', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); const t = clean(req.body.title, 120); const body = clean(req.body.body, 1000); if (!t) bad('Add a title.');
    const uu = await db.one('SELECT id, email, first FROM users WHERE id=$1', [+req.params.id]); if (!uu) bad('User not found', 404); const go = clean(req.body.link, 60) || 'dashboard';
    await core.notify(null, uu.id, t, body, go);
    const oid = await require('./mail').sendT('notice', uu.email, { first_name: uu.first, title: t, message: body || t, snippet: (body || t).replace(/\s+/g, ' ').slice(0, 90), url: `${require('./auth').BASE()}/app#${go}` }, { uid: uu.id }).catch((e) => { console.error('notice', e.message); return null; });
    const o = oid ? await db.one('SELECT status FROM outbox WHERE id=$1', [oid]) : null; const email = !o ? 'skipped' : o.status === 'suppressed' ? 'suppressed' : 'sent';
    await core.audit(req.user.id, 'user.notify', String(uu.id), { t, email }); return { email }; }));
  // ---- Lists that work at any size: search, filter, sort and paging run in SQL over every trader, not over the rows the boards have loaded
  const likeQ = (q) => '%' + String(q).toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  const U_RISK = `LEAST(100, 8 + 4 * (SELECT count(*) FROM accounts a WHERE a.user_id=u.id AND a.phase='breached') + 8 * (SELECT count(*) FROM orders o WHERE o.user_id=u.id AND o.status='refunded')
    + 25 * (SELECT count(*) FROM kv WHERE k LIKE 'dispute.%' AND v->>'user' = u.id::text) + CASE WHEN u.status <> 'active' THEN 20 ELSE 0 END + CASE WHEN u.kyc_status='submitted' AND COALESCE(u.kyc->>'country','') NOT IN ('', u.country) THEN 20 ELSE 0 END)`;
  r.get('/users/search', h(async (req) => { needBoard(req.user, 'users');
    const q = clean(req.query.q, 80).trim(); const f = String(req.query.f || 'all'); const lim = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 50)); const off = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const w = ["u.role='trader'"]; const v = [];
    if (q) { v.push(likeQ(q)); w.push(`(lower(u.first || ' ' || u.last) LIKE $${v.length} OR lower(u.email) LIKE $${v.length} OR lower(u.tid) LIKE $${v.length} OR u.id::text = ${'$' + (v.length + 1)} OR lower(u.country) LIKE $${v.length} OR u.phone LIKE $${v.length} OR EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND lower(a.id) LIKE $${v.length}))`); v.push(q.replace(/^#/, '')); }
    const DEL = "u.email LIKE '%@deleted.fundedsky.invalid'";
    if (f === 'Active') w.push(`u.status='active' AND NOT ${DEL}`); else if (f === 'Locked') w.push(`u.status='suspended' AND NOT ${DEL}`); else if (f === 'Banned') w.push(`u.status='banned' AND NOT ${DEL}`); else if (f === 'funded') w.push("EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.kind='funded')"); else if (f === 'kyc') w.push("u.kyc_status IN ('none','submitted')");
    else if (f === 'kycpending') w.push("u.kyc_status='submitted'");
    const SORT = { recent: 'COALESCE(u.last_login, u.created_at) DESC', joined: 'u.created_at DESC', spent: "(SELECT COALESCE(sum(total),0) FROM orders o WHERE o.user_id=u.id AND o.status='paid') DESC", paid: "(SELECT COALESCE(sum(amount + COALESCE(fee_refund, 0)),0) FROM payouts p WHERE p.user_id=u.id AND p.status='paid') DESC", risk: U_RISK + ' DESC', kycwait: "(u.kyc->>'at') ASC NULLS LAST" };
    const total = (await db.one(`SELECT count(*)::int n FROM users u WHERE ${w.join(' AND ')}`, v)).n;
    // An exact ID, trader ID or email match comes first, whatever the sort
    const exact = q ? `(u.id::text = $2 OR lower(u.tid) = $${v.length + 1}::text OR lower(u.email) = $${v.length + 1}::text) DESC, ` : '';
    const ids = (await db.all(`SELECT u.id FROM users u WHERE ${w.join(' AND ')} ORDER BY ${exact}${SORT[req.query.sort] || SORT.recent}, u.id DESC LIMIT ${lim} OFFSET ${off}`, q ? v.concat([q.toLowerCase()]) : v)).map((x) => x.id);
    const rows = ids.length ? await db.all(`SELECT u.id, u.tid, u.email, u.first, u.last, u.country, u.status, u.kyc_status, u.kyc, u.created_at, u.last_login,
      (SELECT count(*) FROM accounts a WHERE a.user_id=u.id)::int n_acc, (SELECT count(*) FROM accounts a WHERE a.user_id=u.id AND a.kind='funded')::int funded,
      (SELECT COALESCE(sum(total),0) FROM orders o WHERE o.user_id=u.id AND o.status='paid')::float spent, (SELECT COALESCE(sum(amount + COALESCE(fee_refund, 0)),0) FROM payouts p WHERE p.user_id=u.id AND p.status='paid')::float paid, (${U_RISK})::int risk
      FROM users u WHERE u.id = ANY($1::int[])`, [ids]) : [];
    const by = new Map(rows.map((x) => [x.id, x]));
    return { total, offset: off, rows: ids.map((id) => by.get(id)).filter(Boolean).map((x) => ({ ...x, kyc: x.kyc && x.kyc.name ? { country: x.kyc.country, dobYear: req.user.role !== 'finance' && /^\d{4}/.test(x.kyc.dob || '') ? x.kyc.dob.slice(0, 4) : undefined, at: x.kyc.at } : null })) };
  }));
  // Users > Overview numbers, all counted in SQL
  r.get('/users/stats', h(async (req) => { needBoard(req.user, 'users');
    const T0 = "(date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York')"; const TR = "role='trader'";
    const one = await db.one(`SELECT (SELECT count(*) FROM users WHERE ${TR})::int total, (SELECT count(*) FROM users WHERE ${TR} AND kyc_status='verified')::int verified, (SELECT count(*) FROM users WHERE ${TR} AND kyc_status<>'none')::int "kycStarted",
      (SELECT count(*) FROM users WHERE ${TR} AND kyc_status='submitted')::int "kycQueue", (SELECT min(kyc->>'at') FROM users WHERE ${TR} AND kyc_status='submitted') "kycOldest", (SELECT count(*) FROM users WHERE ${TR} AND status IN ('suspended','banned'))::int locked,
      (SELECT count(*) FROM users WHERE ${TR} AND created_at >= ${T0})::int today, (SELECT count(DISTINCT user_id) FROM orders WHERE status='paid')::int buyers, (SELECT count(DISTINCT user_id) FROM accounts WHERE passed_at IS NOT NULL)::int passers,
      (SELECT count(DISTINCT user_id) FROM payouts WHERE status='paid')::int "paidOut",
      (SELECT count(*) FROM users WHERE kyc->>'at' > (now() - interval '30 days')::text)::int k30, (SELECT count(*) FROM users WHERE kyc->>'at' > (now() - interval '30 days')::text AND kyc_status='verified')::int "k30ok",
      (SELECT count(*) FROM users WHERE kyc->>'at' > (now() - interval '30 days')::text AND kyc_status='rejected')::int "k30no", (SELECT count(*) FROM users WHERE kyc->>'at' > (now() - interval '30 days')::text AND kyc_status='submitted')::int "k30wait"`);
    one.signups = await db.all(`SELECT ((created_at AT TIME ZONE 'America/New_York')::date)::text d, count(*)::int n FROM users WHERE ${TR} AND created_at > now() - interval '15 days' GROUP BY 1 ORDER BY 1`);
    one.countries = await db.all(`SELECT CASE WHEN country='' THEN '—' ELSE country END c, count(*)::int n FROM users WHERE ${TR} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 6`);
    return one;
  }));
  // Search Everything: people, accounts, payouts, orders and tickets found in SQL, whatever their age
  r.get('/find', h(async (req) => {
    const q = clean(req.query.q, 80).trim(); if (q.length < 2) return { users: [], accounts: [], payouts: [], orders: [], tickets: [] }; const l = likeQ(q);
    // A ticket number: "#2", "ticket 2", "TKT-2". It never matches a trader's numeric id.
    const tk = /^(?:#|ticket\s*#?\s*|tkt-?\s*)(\d{1,9})$/i.exec(q); const idq = tk ? tk[1] : q.replace(/^#/, '');
    // A trader by numeric id ("20294") or by T-id ("T-10401"); "T-20294" also finds user 20294 when no trader has that T-id
    const tn = /^t-(\d{1,9})$/i.exec(q); const uid = tk ? '' : tn ? tn[1] : /^\d{1,9}$/.test(q) ? q : '';
    const [users, accounts, payouts, orders, tickets] = await Promise.all([
      db.all(`SELECT id, tid, first, last, email, country, role FROM users u WHERE lower(first || ' ' || last) LIKE $1 OR lower(email) LIKE $1 OR lower(tid) LIKE $1 OR (id::text = $2 AND NOT EXISTS (SELECT 1 FROM users x WHERE lower(x.tid) = $3)) ORDER BY (lower(email) = $3 OR lower(tid) = $3) DESC, COALESCE(last_login, created_at) DESC LIMIT 8`, [l, uid, q.toLowerCase()]),
      db.all('SELECT a.id, a.user_id "user", u.first, u.last FROM accounts a JOIN users u ON u.id=a.user_id WHERE lower(a.id) LIKE $1 ORDER BY a.created_at DESC LIMIT 6', [l]),
      db.all('SELECT p.code, p.status, p.user_id "user", u.first, u.last FROM payouts p JOIN users u ON u.id=p.user_id WHERE lower(p.code) LIKE $1 ORDER BY p.requested_at DESC LIMIT 6', [l]),
      db.all('SELECT o.code, o.status, o.total::float total, o.user_id "user", u.first, u.last FROM orders o JOIN users u ON u.id=o.user_id WHERE lower(o.code) LIKE $1 ORDER BY o.created_at DESC LIMIT 6', [l]),
      db.all('SELECT t.id, t.subject FROM tickets t WHERE t.id::text = $2 OR lower(t.subject) LIKE $1 ORDER BY (t.id::text = $2) DESC, t.updated_at DESC LIMIT 6', [l, idq])
    ]);
    return { users, accounts, payouts, orders, tickets };
  }));
  // A trader's trades for the profile (Trading at a Glance, Trading tab), newest first, at most 3000: futures trades rows for accounts
  // without a trade account, and for SkyX accounts their closed round trips from trade_fills (journal_perps: P&L = realized
  // less fees, hold in minutes, side Long/Short). A trade-linked account's own trades rows (if any) are never counted twice.
  async function userTrades(uid) {
    const fut = await db.all('SELECT t.account_id, t.ts, t.instrument, t.side, t.qty, t.pnl::float pnl, t.hold_min FROM trades t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=$1 AND NOT EXISTS (SELECT 1 FROM trade_accounts ta WHERE ta.fs_account=t.account_id) ORDER BY t.ts DESC LIMIT 3000', [uid]);
    const fills = await db.all(`SELECT f.id, f.acct_id, ta.fs_account fs, f.market, f.side, f.sz, f.fee, f.realized, f.kind, f.created_at FROM trade_fills f JOIN trade_accounts ta ON ta.id=f.acct_id
      WHERE ta.user_id=$1 AND ta.fs_account IS NOT NULL AND f.epoch=ta.epoch ORDER BY f.id DESC LIMIT 20000`, [uid]);
    const per = require('./journal_perps').roundTrips(fills).map((t) => ({ account_id: t.acct, ts: t.ts, instrument: t.ins, side: t.side, qty: t.qty, pnl: t.pnl, hold_min: t.holdMin, perps: true }));
    return fut.concat(per).sort((x, y) => new Date(y.ts) - new Date(x.ts)).slice(0, 3000);
  }
  r.get('/users/:id/extra', h(async (req) => { needBoard(req.user, 'users'); const id = +req.params.id; const u = await db.one('SELECT email FROM users WHERE id=$1', [id]); if (!u) bad('User not found', 404);
    const [notes, sess, trades, mails, pts] = await Promise.all([db.one('SELECT v FROM kv WHERE k=$1', ['note.user.' + id]), db.all('SELECT substr(md5(token),1,16) sid, ua, ip, created_at, seen_at, expires_at FROM sessions WHERE user_id=$1 ORDER BY seen_at DESC LIMIT 40', [id]),
      userTrades(id),
      db.all('SELECT subject, template, status, created_at FROM outbox WHERE to_email=$1 ORDER BY id DESC LIMIT 60', [u.email]), db.all('SELECT label, delta, created_at FROM points_log WHERE user_id=$1 ORDER BY id DESC LIMIT 60', [id])]);
    // Login IP addresses are for Risk and admins only; other roles see the device and time
    if (!['admin', 'risk'].includes(req.user.role)) sess.forEach((x) => { x.ip = 'Risk only'; });
    // One view entry per person and profile every 30 minutes, so real actions are not pushed out of the log
    if (!(await db.one("SELECT 1 FROM audit WHERE actor_id=$1 AND action='user.view' AND target=$2 AND created_at > now() - interval '30 minutes' LIMIT 1", [req.user.id, String(id)]))) await core.audit(req.user.id, 'user.view', String(id), {});
    // What staff did on this user, with what changed (profile Staff Views; also real events for the Journey tab)
    const tid = (await db.one('SELECT tid, verified FROM users WHERE id=$1', [id])) || {};
    // Also: codes issued to them, packs granted, their privacy requests, and (for a trader) what they did themselves (payout
    // requests, agreement, rewards). Sign-ins are read apart (the newest 50), so a trader who logs in daily keeps staff actions in view.
    const role = ((await db.one('SELECT role FROM users WHERE id=$1', [id])) || {}).role;
    const acts = (await db.all(`SELECT a.id, a.created_at at, a.action, a.target, a.meta, s.first, s.last FROM audit a LEFT JOIN users s ON s.id=a.actor_id
      WHERE a.action NOT LIKE 'auth.%' AND (a.target=$1 OR (a.target=$2 AND (a.action LIKE 'user.%' OR a.action LIKE 'ui.user.%' OR a.action LIKE 'staff.%' OR a.action LIKE 'packs.%' OR a.action LIKE 'privacy.%')) OR (a.target LIKE '%:' || $2 AND a.action LIKE 'approval.%')
        OR (a.action IN ('coupon.issue', 'privacy.done') AND a.meta->>'user' = $2) OR (a.actor_id = $3 AND $4 = 'trader')) ORDER BY a.id DESC LIMIT 200`, [tid.tid || '', String(id), id, role || '']))
      .concat(await db.all("SELECT a.id, a.created_at at, a.action, a.target, a.meta, s.first, s.last FROM audit a LEFT JOIN users s ON s.id=a.actor_id WHERE a.target=$1 AND a.action LIKE 'auth.%' ORDER BY a.id DESC LIMIT 50", [tid.tid || ''])).sort((x, y) => y.id - x.id);
    // sign-in addresses are for Risk and admins, as in the Sign-Ins table above
    if (!['admin', 'risk'].includes(req.user.role)) acts.forEach((a) => { if (a.meta && a.meta.ip) a.meta = Object.assign({}, a.meta, { ip: 'Risk only' }); });
    // Saved payout methods (labels are stored masked, like "Rise · qu•••@example.com") and the rails past payouts went out on
    const pm = await db.all('SELECT rail, label, is_default def FROM payout_methods WHERE user_id=$1 ORDER BY is_default DESC, created_at DESC', [id]);
    const used = await db.all("SELECT method, rail, max(COALESCE(paid_at, requested_at)) at FROM payouts WHERE user_id=$1 AND status IN ('paid','approved','requested') GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 5", [id]);
    return { notes: notes ? notes.v : [], sessions: sess, trades, emails: mails, points: pts, verified: !!tid.verified, payMethods: pm, payUsed: used.map((x) => [x.method, x.rail].filter(Boolean).join(' · ')), audit: acts.map((a) => ({ at: a.at, by: a.first ? `${a.first} ${a.last || ''}`.trim() : (a.meta && a.meta.actor) || 'System', action: a.action, target: a.target, meta: a.meta || {} })) }; }));
  // Events only the browser knows about (notes on the Risk board). They are stored as ui.<event>, always under the signed-in person,
  // so they can never look like an action the server did. Seeing personal details, documents and exports are logged by their own routes.
  const UI_EVENTS = /^risk\.[a-z_]{1,54}$/;
  r.post('/audit', h(async (req) => { const a = String(req.body.action || ''); if (!UI_EVENTS.test(a)) bad('Unknown event'); await core.audit(req.user.id, 'ui.' + a, clean(req.body.target, 200), { ui: true }); }));
  // Users > Privacy Requests: mark a request done. The queue entry, the request's ticket (a staff reply, then solved) and the trader's
  // notice change together. Export: the staff message says how the file reaches the trader, and the export email points to it.
  // Marketing: a bell entry (marketing was switched off when they asked). Delete: only after the personal data was deleted (admins), so nobody is told.
  r.post('/datareq/:id/done', h(async (req) => { need(req.user, 'support', 'risk'); const id = clean(req.params.id, 20); const msg = clean((req.body || {}).msg, 1000);
    const out = await db.tx(async (c) => {
      const row = await c.one("SELECT v FROM kv WHERE k='store.users.datareq' FOR UPDATE"); const all = row && Array.isArray(row.v) ? row.v : [];
      const i = all.findIndex((x) => x && x.id === id); if (i < 0) bad('Request not found', 404); const r0 = all[i]; if (r0.st === 'done') bad('This request is already done.');
      if (r0.type === 'Delete My Account') { need(req.user); const du = await c.one('SELECT email FROM users WHERE id=$1', [r0.uid]); if (du && !/@deleted\.fundedsky\.invalid$/i.test(du.email)) bad('Delete the personal data first.'); }
      if (r0.type === 'Copy of My Data') bad('Use Generate Export: it builds the file and tells the trader how to download it.');
      const reply = r0.type === 'Copy of My Data' ? msg : r0.type === 'Stop Marketing' ? (msg || 'Done: you are unsubscribed from all marketing emails. Account emails, like receipts and security alerts, still reach you.') : 'Your personal data was deleted. Records we must keep by law, like orders and payouts, are kept.';
      all[i] = Object.assign({}, r0, { st: 'done', note: r0.type === 'Copy of My Data' ? 'Data copy sent.' : r0.type === 'Stop Marketing' ? 'Unsubscribed from all marketing.' : 'Personal data deleted. Legal records kept 5 years.', by: `${req.user.first} ${req.user.last}`.trim(), doneAt: new Date().toISOString() });
      await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='store.users.datareq'", [JSON.stringify(all)]);
      const t = r0.ticket ? await c.one('SELECT id, status FROM tickets WHERE id=$1 AND user_id=$2 FOR UPDATE', [r0.ticket, r0.uid]) : null;
      if (t) { await c.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,true,$3)', [t.id, req.user.id, reply]); await c.q("UPDATE tickets SET status='solved', updated_at=now(), assignee=COALESCE(assignee,$2) WHERE id=$1", [t.id, req.user.id]); }
      return { r: all[i], ticket: t && t.id }; });
    const { r: dr, ticket } = out; const go = ticket ? 'support?tkt=' + ticket : 'support';
    // a trader whose personal data was deleted meanwhile has no address left to write to
    const gone = /@deleted\.fundedsky\.invalid$/i.test(((await db.one('SELECT email FROM users WHERE id=$1', [dr.uid])) || {}).email || '');
    if (dr.type === 'Copy of My Data') { await core.notify(null, dr.uid, 'Your data export is ready', 'How to get it is on your support ticket.', go); if (!gone) require('./mail').t('export', dr.uid, { url: `${require('./auth').BASE()}/app#${go}` }); }
    else if (dr.type === 'Stop Marketing') await core.notify(null, dr.uid, 'You are unsubscribed from marketing', 'Account emails, like receipts and security alerts, still reach you.', go);
    await core.audit(req.user.id, 'privacy.done', dr.id, { type: dr.type, user: dr.uid, ticket }); return { ok: true, note: dr.note }; }));
  // Privacy Requests › Generate Export (server/dataexport.js). Support, Risk and admins make the file; staff see its state;
  // only an admin can download a trader's file, with a reason, and that is audited.
  r.post('/datareq/:id/export', h(async (req) => { need(req.user, 'support', 'risk'); return require('./dataexport').generate(req.user, clean(req.params.id, 20)); }));
  r.get('/datareq/exports', h(async (req) => { need(req.user, 'support', 'risk'); return require('./dataexport').staffList(); }));
  // The file goes out as an attachment (no-store), not as JSON in an API answer
  r.post('/datareq/:id/export/file', async (req, res) => { try { need(req.user); const why = clean((req.body || {}).reason, 300); if (!why) bad('Say why you need the trader\'s file.'); const DX = require('./dataexport'); const f = await DX.adminFile(req.user, clean(req.params.id, 20), why); DX.send(res, f.data, f.name); }
    catch (e) { if (!e.status) console.error('data export file', e.message); if (!res.headersSent) res.status(e.status || 500).set('Cache-Control', 'no-store').json({ error: e.status ? e.message : 'Something went wrong. Try again in a minute.' }); } });
  r.post('/users/:id/anonymize', h(async (req) => { need(req.user); const id = +req.params.id; const u = await db.one('SELECT * FROM users WHERE id=$1', [id]); if (!u) bad('User not found', 404); if (u.role !== 'trader') bad('Staff accounts cannot be deleted here.');
    // Banned for real before this deletion began (the audit log's last status for the trader), read now: the next steps set status banned themselves
    const wasBanned = u.status === 'banned' && (await require('./discord').lastStatus(u.tid)) === 'banned';
    // A payout that is approved or already with the payout provider may be on its way: Finance sends or denies it before the data goes
    const busy = await db.all('SELECT code FROM payouts WHERE user_id=$1 AND status = ANY($2) AND (status = $3 OR provider_ref IS NOT NULL) ORDER BY id', [id, core.OPEN_PAY, 'approved']);
    if (busy.length) bad(`Settle ${busy.map((x) => x.code).join(', ')} first: send or deny ${busy.length === 1 ? 'it' : 'them'} in Risk, Payouts. Then delete the personal data.`, 409);
    // An open chargeback needs the evidence (emails, logins, identity) that the deletion blanks: Finance closes it first
    const disp = await db.all("SELECT k, v->>'id' AS id FROM kv WHERE k LIKE 'dispute.%' AND COALESCE(v->>'status', 'open') IN ('open', 'evidence', 'submitted') AND (v->>'user' = $1::int::text OR v->>'order' IN (SELECT code FROM orders WHERE user_id=$1)) ORDER BY k", [id]);
    if (disp.length) bad(`Chargeback ${disp.map((x) => x.id || x.k.slice(8)).join(', ')} is still open: its evidence needs this trader's records. Close it in Disputes first, then delete the personal data.`, 409);
    // Then trading stops, in this order: the ban and the end of every session (nothing new can be asked for), then payouts nobody has
    // started sending are denied (held profit released, the trader told) and every open account closes (core.closeTrader)
    await db.q("UPDATE users SET status='banned' WHERE id=$1", [id]); await db.q('DELETE FROM sessions WHERE user_id=$1', [id]);
    const shut = await core.closeTrader(req.user.id, id, 'Personal data deleted at the trader\'s request', 'Not paid: your account was closed when your personal data was deleted. Contact support with any questions.');
    if (shut.left.length) bad(`The trader is banned and their accounts are closed, but ${shut.left.join(', ')} could not be denied automatically (approved in the meantime, or with the payout provider). Send or deny ${shut.left.length === 1 ? 'it' : 'them'} in Risk, Payouts, then delete the personal data.`, 409);
    // Discord: started before the update below clears the link, so a failure later in this deletion can never leave the community
    // roles on; it takes them off in the background and deletes the bot's own rows (tickets, and each plugin's). Awaited for the audit.
    // Discord accounts they linked before (Unlink or a re-link leave users.discord_id empty or newer), read just before forget
    const dcPast = await require('./discord').pastIds(id, u.tid);
    const dcGone = !!u.discord_id; const dcForget = require('./discord').forget(id, u.discord_id || null, { wasBanned, pastIds: dcPast }).catch((e) => ({ failed: ['all: ' + e.message] }));
    // One transaction for the database part, so a failure leaves nothing half done and a second try still finds the old address.
    // kyc_ref and tax_ref stay: identity checks are kept 5 years and tax forms 7 (privacy policy); privacy.scrub marks kyc_delete_pending.
    const gone = 'deleted-' + id + '@deleted.fundedsky.invalid';
    const pd = await db.tx(async (c) => {
    await c.q("UPDATE users SET email=$2, first='Deleted', last='User', phone='', kyc='{}'::jsonb, status='banned', mfa_on=false, mfa_secret=NULL, mfa_backup=NULL, discord_id=NULL, discord_username=NULL, discord_linked_at=NULL, discord_share_wins=false, discord_roles=NULL, discord_left_at=NULL, settings=settings - 'affWhere' - 'affAudience' - 'notes' - 'reviews' - 'src' - 'lsrc' - 'reconfirm' WHERE id=$1", [id, gone]);
    await c.q('DELETE FROM ticket_files WHERE owner_id=$1 OR ticket_id IN (SELECT id FROM tickets WHERE user_id=$1)', [id]); await c.q('DELETE FROM sessions WHERE user_id=$1', [id]); await c.q('DELETE FROM payout_methods WHERE user_id=$1', [id]); await c.q('DELETE FROM kv WHERE k=$1', ['note.user.' + id]); await c.q('DELETE FROM kv WHERE k=$1', ['taxform.' + id]); await c.q('DELETE FROM data_exports WHERE user_id=$1', [id]);
    // SkyX: their practice accounts go with everything in them (orders, fills, positions and funding cascade)
    const tradeGone = (await c.q('DELETE FROM trade_accounts WHERE user_id=$1', [id])).rowCount;
    // The rest of their personal data (server/privacy.js): email list, links, sent emails, tickets, devices, audit addresses, Google id, Stripe customer
    const sc = await require('./privacy').scrub(c, u, gone); return Object.assign({}, sc, { tradeAccounts: tradeGone }); });
    try { const MK = require('./mk_track'); for (const v of await db.all('SELECT DISTINCT vid FROM (SELECT vid FROM mk_visitors WHERE user_id=$1 UNION SELECT vid FROM mk_touches WHERE user_id=$1) x', [id])) await MK.forget(v.vid); } catch (e) { console.error('[mk] anonymize', e.message); }
    const dcF = await dcForget;
    // Their audit entries lose the Discord ids and usernames (discord.link, unlink, roles, and any other entry of theirs naming them).
    // Only now: pastIds and forget above read that history. The rows stay; this entry keeps counts only.
    let dcAudit = 0; try { dcAudit = await require('./discord').forgetAudit(id, u.tid, [u.discord_id].concat(dcPast), [u.discord_username]); } catch (e) { dcF.failed.push('audit'); console.error('[discord] forget audit', e.message); }
    await core.audit(req.user.id, 'user.anonymize', u.tid, { closed: shut.closed, denied: shut.denied, discordUnlinked: dcGone || undefined, discordPastAccounts: dcPast.length || undefined, discordAuditCleared: dcAudit || undefined, discordForgetFailed: dcF.failed.length ? dcF.failed : undefined, cleared: { tradeAccounts: pd.tradeAccounts || undefined, newsletter: pd.newsletter, tokens: pd.tokens, outbox: pd.outbox, tickets: pd.tickets, devices: pd.devices, audit: pd.audit }, kycDeletePending: pd.kycDeletePending || undefined }); }));
  // ---- Accounts and trades ----
  r.get('/trades', h(async (req) => { needBoard(req.user, 'risk', 'support', 'users'); const q = []; const v = []; if (req.query.account) { v.push(clean(req.query.account, 40)); q.push('t.account_id=$' + v.length); } if (req.query.user) { v.push(+req.query.user); q.push('a.user_id=$' + v.length); } if (req.query.instrument) { v.push(clean(req.query.instrument, 10)); q.push('t.instrument=$' + v.length); }
    if (req.query.today) { v.push(tradeDate()); q.push('t.day=$' + v.length); }
    // futures trades rows only for accounts without a trade account (a perps account's trades are its fills, below)
    q.push('NOT EXISTS (SELECT 1 FROM trade_accounts ta WHERE ta.fs_account=t.account_id)');
    const fut = await db.all(`SELECT t.*, a.user_id, a.plan, a.size FROM trades t JOIN accounts a ON a.id=t.account_id WHERE ${q.join(' AND ')} ORDER BY t.ts DESC LIMIT 500`, v);
    // SkyX (perps) accounts: their fills from trade_fills in the same row shape, as the Users Trades tab shows them
    // (day is the UTC date, P&L is the fill's realized P&L less its fee, no hold time; kind and px added). Newest first with the rest.
    const pq = []; const pv = [];
    if (req.query.account) { pv.push(clean(req.query.account, 40)); pq.push('ta.fs_account=$' + pv.length); }
    if (req.query.user) { pv.push(+req.query.user); pq.push('a.user_id=$' + pv.length); }
    if (req.query.instrument) { pv.push(clean(req.query.instrument, 40)); pq.push('f.market=$' + pv.length); }
    if (req.query.today) { pv.push(require('./rules').utcDay()); pq.push(`(f.created_at AT TIME ZONE 'UTC')::date = $${pv.length}::date`); }
    const per = await db.all(`SELECT f.id, ta.fs_account account_id, f.created_at ts, ((f.created_at AT TIME ZONE 'UTC')::date)::text AS day, f.market instrument, f.side, f.sz::float qty, f.px::float px, f.fee::float fee, f.kind, (f.realized - f.fee)::float pnl, a.user_id, a.plan, a.size
      FROM trade_fills f JOIN trade_accounts ta ON ta.id=f.acct_id JOIN accounts a ON a.id=ta.fs_account WHERE ta.fs_account IS NOT NULL${pq.length ? ' AND ' + pq.join(' AND ') : ''} ORDER BY f.created_at DESC, f.id DESC LIMIT 500`, pv);
    if (!per.length) return fut;
    const P = per.map((x) => Object.assign(x, { pnl: round2(x.pnl), hold_min: null, tag: null, perps: true, tz: 'UTC' }));
    return fut.concat(P).sort((x, y) => new Date(y.ts) - new Date(x.ts)).slice(0, 500); }));
  // ---- Support ----
  const ticketOf = async (req) => { need(req.user, 'support', 'risk', 'finance'); const t = await db.one('SELECT * FROM tickets WHERE id=$1', [+req.params.id]); if (!t) bad('Ticket not found', 404); return t; };
  // One ticket's context for Support: the trader's accounts, each with its SkyX account as the engine holds it (engine:
  // { id, status, closed_reason, equity, dayStartEquity, lev, lines }, null for a futures account)
  r.get('/tickets/:id', h(async (req) => { const t = await ticketOf(req);
    const accts = t.user_id ? await db.all('SELECT id, plan, size, kind, phase, comp FROM accounts WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [t.user_id]) : [];
    const tm = await PW.tradeMap(accts.map((a) => a.id)); const eng = {}; for (const id of tm.keys()) eng[id] = await PW.engineView(id);
    return { id: t.id, user: t.user_id, subject: t.subject, status: t.status, accounts: accts.map((a) => ({ id: a.id, plan: a.plan, size: Number(a.size), kind: a.kind, phase: a.phase, comp: a.comp || null, engine: eng[a.id] || null })) }; }));
  r.post('/tickets/:id/assign', h(async (req) => { const t = await ticketOf(req); const to = req.body.to === 'me' ? req.user.id : req.body.to ? +req.body.to : null; if (to && !(await db.one("SELECT 1 FROM users WHERE id=$1 AND role<>'trader'", [to]))) bad('Pick a staff member.'); await db.q('UPDATE tickets SET assignee=$2, updated_at=now() WHERE id=$1', [t.id, to]); await core.audit(req.user.id, 'ticket.assign', String(t.id), { to }); }));
  // Analytics: compact daily facts for the last 2 years (days counted in Eastern Time from 'start')
  let anCache = null;
  // SEO: each public page's title, description and whether search engines may list it (server/seo.js)
  r.get('/seo/pages', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); return { pages: await require('./seo').list() }; }));
  r.put('/seo/pages', h(async (req) => { need(req.user); const b = req.body || {}; const pages = await require('./seo').save(String(b.path || ''), b); await core.audit(req.user.id, 'seo.page', String(b.path || ''), { title: b.title, index: b.index !== false }); return { pages }; }));
  // Google Search Console numbers for the SEO tab (cached 30 minutes), and sending Google the sitemap
  r.get('/seo/search', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); return require('./gsc').report(req.query.days); }));
  r.post('/seo/sitemap', h(async (req) => { need(req.user); const host = require('./hosts').BASE() || String(req.get('host') || '').replace(/^(www|app|checkout|admin)\./, ''); const url = await require('./gsc').submitSitemap('https://' + host); await core.audit(req.user.id, 'seo.sitemap', url, {}); return { url }; }));
  // Live visitors and today's traffic from PostHog (cached and shared; see server/phlive.js)
  r.get('/analytics/live', h(async (req) => { need(req.user, 'support', 'risk', 'finance'); return require('./phlive').get(); }));
  // Plan Insights: paid payouts of the last 12 months with the plan and size of their account (the boot list of accounts is capped)
  r.get('/insights/payouts', h(async (req) => { needBoard(req.user, 'insights');
    // org: where the account came from (paid, free, comeback; packs_launch.ORIGIN), so free and Comeback accounts are counted apart
    const LA = require('./packs_launch');
    return { rows: await db.all(`SELECT p.account_id account, p.amount::float amount, p.paid_at paid, a.plan, a.size, ${LA.ORIGIN} org FROM payouts p LEFT JOIN accounts a ON a.id=p.account_id ${LA.ORIGIN_JOIN} WHERE p.status='paid' AND p.paid_at > now() - interval '370 days'`) }; }));
  r.get('/analytics', h(async () => {
    if (anCache && Date.now() - anCache.t < 60e3) return anCache.v;
    const start = (await db.one("SELECT ((now() AT TIME ZONE 'America/New_York')::date - 729)::text d")).d;
    const D = (col) => `((${col} AT TIME ZONE 'America/New_York')::date - '${start}'::date)`;
    const [visits, users, orders, accts, pays, disp, styles, pages, tickets] = await Promise.all([
      db.all(`SELECT (day - '${start}'::date) d, src, camp, country, dev, n FROM visits WHERE day >= '${start}'::date`),
      db.all(`SELECT id, ${D('created_at')} d, country, settings->'src' src, settings->'lsrc' lsrc, email LIKE '%@demo.fundedsky.test' demo, referred_by FROM users WHERE role='trader'`),
      db.all(`SELECT o.code, o.user_id u, ${D('o.created_at')} c, CASE WHEN o.paid_at IS NULL THEN NULL ELSE ${D('o.paid_at')} END p, CASE WHEN o.refunded_at IS NULL THEN NULL ELSE ${D('o.refunded_at')} END rf, o.kind, o.status, o.items, o.lines, o.discount::float disc, o.total::float tot, o.promo, o.pay_method m, o.provider pv, EXTRACT(HOUR FROM o.paid_at AT TIME ZONE 'America/New_York')::int hr, EXTRACT(ISODOW FROM o.paid_at AT TIME ZONE 'America/New_York')::int dw, o.meta->>'refundNote' rn, o.meta->>'account' acct FROM orders o WHERE o.created_at > now() - interval '731 days'`),
      db.all(`SELECT a.id, a.user_id u, a.plan, a.size, a.platform, a.kind, a.phase, ${D('a.created_at')} c, CASE WHEN a.passed_at IS NULL THEN NULL ELSE ${D('a.passed_at')} END pa, CASE WHEN a.breached_at IS NULL THEN NULL ELSE ${D('a.breached_at')} END br, a.breach_reason why, a.payout_count pc, a.parent_id par, ${require('./packs_launch').ORIGIN} org FROM accounts a ${require('./packs_launch').ORIGIN_JOIN} WHERE a.created_at > now() - interval '731 days'`),
      db.all(`SELECT user_id u, ${D('paid_at')} d, amount::float a, account_id ac FROM payouts WHERE status='paid' AND paid_at > now() - interval '731 days'`),
      db.all("SELECT v FROM kv WHERE k LIKE 'dispute.%'"),
      db.all("SELECT account_id ac, count(*)::int n, avg(hold_min)::float hold, avg(CASE WHEN tag ILIKE '%news%' THEN 1 ELSE 0 END)::float news FROM trades WHERE ts > now() - interval '180 days' GROUP BY account_id"),
      db.all(`SELECT (day - '${start}'::date) d, path, n FROM pageviews WHERE day >= '${start}'::date`),
      db.all("SELECT u.id, a.platform FROM tickets t JOIN users u ON u.id=t.user_id LEFT JOIN LATERAL (SELECT platform FROM accounts WHERE user_id=u.id ORDER BY created_at DESC LIMIT 1) a ON true WHERE t.created_at > now() - interval '90 days'")]);
    { const ab = await require('./affiliates').board().catch(() => ({ ord: {} })); orders.forEach((o) => { const x = ab.ord[o.code]; if (x) { o.af = x.aff; o.com = x.com; } delete o.code; }); }
    // Revenue by Plan: each order's paid total (after discounts) split over the plans its lines are for, so the split sums to Revenue
    { const accPlan = new Map(accts.map((a) => [a.id, a.plan])); orders.forEach((o) => { o.pa = planShares(o, accPlan); delete o.acct; }); }
    const v = { at: new Date().toISOString(), start, visits, users, orders, accts, pays, disputes: disp.map((x) => x.v).filter((x) => x && x.opened).map((x) => ({ d: Math.floor((new Date(x.opened) - new Date(start + 'T05:00:00Z')) / 864e5), a: Number(x.amount) || 0, st: x.status })), styles, pages, tickets };
    anCache = { t: Date.now(), v }; return v; }));
  // Reports go to staff addresses only; admins can also send them outside the team. Every send is in the audit log.
  r.post('/analytics/send', h(async (req) => { const to = [...new Set(String(req.body.to || req.user.email).split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))].slice(0, 10); if (!to.length) bad('Add at least one email address.');
    if (req.user.role !== 'admin') { const st = new Set((await db.all("SELECT lower(email) e FROM users WHERE role<>'trader' AND status='active'")).map((x) => x.e)); const out = to.filter((x) => !st.has(x)); if (out.length) bad(`Reports can only go to back office staff. Ask an admin to send to ${out.join(', ')}.`, 403); }
    const cc = (v) => { let t = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; }; const csv = Array.isArray(req.body.csv) ? '\n\n' + req.body.csv.slice(0, 5000).map((r2) => (Array.isArray(r2) ? r2 : [r2]).map(cc).join(',')).join('\n') : ''; for (const t of to) await require('./mail').send(t, clean(req.body.subject, 140) || 'FundedSky report', clean(req.body.body, 20000) + csv, 'report');
    if (req.body.slack) require('./integrations').alert('report', `*${clean(req.body.subject, 140)}*\n${clean(req.body.body, 3000)}`); await core.audit(req.user.id, 'analytics.send', to.join(', '), { subject: clean(req.body.subject, 140), slack: !!req.body.slack }); return { to: to.join(', ') }; }));
  // Emails board: designs, sending numbers and logs
  r.get('/emails', h(async (req) => { needBoard(req.user, 'emails'); const M = require('./mail');
    const [byDay, logs, users] = await Promise.all([
      db.all("SELECT template, (created_at AT TIME ZONE 'America/New_York')::date::text d, status, count(*)::int n FROM outbox WHERE created_at > now() - interval '91 days' GROUP BY 1,2,3"),
      db.all("SELECT o.id, o.to_email, o.subject, o.template, o.status, o.created_at, o.ext_id, o.events, o.user_id, u.tid, u.first, u.last FROM outbox o LEFT JOIN users u ON u.id=o.user_id OR (o.user_id IS NULL AND u.email=o.to_email) WHERE o.created_at > now() - interval '30 days' ORDER BY o.id DESC LIMIT 1500"),
      Promise.resolve(null)]);
    const live = await require('./fills').samples().catch(() => ({})); const SF = Object.assign({}, M.DEFS.SAMPLE_FOR); Object.keys(live).forEach((k) => { SF[k] = Object.assign({}, SF[k], live[k]); }); // previews use the live sale, rules and platform settings
    // announce: the emails staff can send to traders from the board (Send to Traders), with the audiences and platforms to pick from
    const plats = (await db.all('SELECT DISTINCT platform FROM accounts WHERE platform IS NOT NULL ORDER BY 1')).map((x) => x.platform);
    return { defs: Object.assign({}, M.boardDefs(), { SAMPLE_FOR: SF }), byDay, logs, sample: await M.sample(null, req.user), announce: { keys: M.ANNOUNCE, audiences: M.AUDIENCES, platforms: plats, can: can(req.user, 'support', 'risk') } }; }));
  // The board's preview: the exact HTML the server sends (server/mail.js render), with sample values and any unsaved edits
  r.post('/emails/preview', h(async (req) => { need(req.user, 'support'); const M = require('./mail'); const key = String(req.body.key || ''); const C = await M.cfg(); const base = M.tplOf(C, key); if (!base) bad('Unknown email');
    const d0 = req.body.draft && typeof req.body.draft === 'object' ? req.body.draft : {}; const d = {}; ['n', 'w', 'fr', 'mk', 's', 'p', 'e', 'h', 'a', 'b', 'cta', 'n2'].forEach((k) => { if (d0[k] !== undefined) d[k] = d0[k]; });
    const e = Object.assign({}, base, d, { id: base.id, flow: base.flow }); const vars = Object.assign(await M.sample(key, req.user), { url: require('./auth').BASE() + '/app', unsub: '#', prefs: '#' });
    return { html: M.render(e, vars, C.brand) }; }));
  // Send to Traders: an announcement email (outage, holiday hours, platform change) to an audience. preview: true only counts and
  // shows the subject. The send runs in the background (one gated send per trader); its start and its result are in the audit log.
  // The same announcement twice within 10 minutes (a double click, a second tab) is refused.
  r.post('/emails/announce', h(async (req) => { need(req.user, 'support', 'risk'); const M = require('./mail'); const b = req.body || {};
    const key = String(b.key || ''); const A = M.ANNOUNCE[key]; if (!A) bad('This email cannot be sent from here.');
    const aud = String(b.audience || ''); if (!A.aud.includes(aud)) bad('Pick who gets it.');
    const plats = (await db.all('SELECT DISTINCT platform FROM accounts WHERE platform IS NOT NULL')).map((x) => x.platform); const v0 = b.vars && typeof b.vars === 'object' ? b.vars : {}; const v = {};
    let plat = ''; if (A.plat) { plat = clean(b.platform, 40); if (!plats.includes(plat)) bad(`Pick a platform for ${A.plat.label}.`); v[A.plat.k] = plat; }
    for (const f of A.f) { const x = clean(v0[f.k], f.type === 'platform' ? 40 : f.max || 200).trim(); if (f.req && !x) bad(`Fill in ${f.label}.`); if (f.type === 'platform' && x && !plats.includes(x)) bad(`Pick a platform for ${f.label}.`); v[f.k] = x; }
    for (const f of A.f) { const g = f.pair && A.f.find((y) => y.k === f.pair); if (g && !v[f.k] !== !v[g.k]) bad(`Fill in both ${f.label} and ${g.label}, or leave both empty.`); }
    if (key === 'platswitch' && v.platform === v.old_platform) bad('Moving To must be a different platform.');
    const C = await M.cfg(); const e = M.tplOf(C, key); if (!e || !e.on) bad('This email is turned off on the Emails board. Turn it on first.');
    const list = await M.announceTo(key, aud, plat); const off = list.filter((u) => u.off).length;
    const sample = M.announceVars(key, v, list[0] || { first: req.user.first, accts: ['FS-50K-10432'] }); const subject = String(e.s).replace(/\{(\w+)\}/g, (m, k) => (sample[k] != null ? sample[k] : '')).replace(/\s+/g, ' ').trim();
    if (b.preview) return { n: list.length, off, subject, audience: M.AUDIENCES[aud] };
    if (!list.length) bad('Nobody is in this audience.');
    const sig = require('crypto').createHash('sha256').update(JSON.stringify([key, aud, plat, v])).digest('hex').slice(0, 24);
    const fresh = await db.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT (key) DO UPDATE SET at=now() WHERE auto_sent.at < now() - interval \'10 minutes\' RETURNING key', ['announce:' + sig]);
    if (!fresh) bad('This same announcement was sent in the last 10 minutes. Check Email Logs before sending it again.');
    await core.audit(req.user.id, 'email.announce', key, { audience: aud, platform: plat || undefined, n: list.length, settingsOff: off, subject, vars: v });
    setImmediate(() => M.announceSend(key, v, list).then((r2) => core.audit(req.user.id, 'email.announce.done', key, Object.assign({ audience: aud, n: list.length, subject }, r2)), (er) => console.error('announce', key, er.message)));
    return { n: list.length, off, subject }; }));
  r.post('/emails/test', h(async (req) => { need(req.user, 'support'); const M = require('./mail'); const key = String(req.body.key || ''); const C = await M.cfg(); const base = M.tplOf(C, key); if (!base) bad('Unknown email');
    const d = req.body.draft && typeof req.body.draft === 'object' ? req.body.draft : {}; const e = Object.assign({}, base, d, { flow: base.flow });
    const vars = Object.assign(await M.sample(key, req.user), { url: require('./auth').BASE() + '/app' }); const f = (t) => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : ''));
    // what really happened: sent (or queued), only logged (no email provider connected), suppressed or failed
    const report = {}; await M.deliverRaw({ to: req.user.email, subject: '[Test] ' + f(e.s), body: M.text(e, vars), html: M.render(e, vars, C.brand), template: 'test:' + key, from: M.DEFS.SENDERS[e.fr], uid: req.user.id, report }); await core.audit(req.user.id, 'email.test', key, { status: report.status || '' }); return { to: req.user.email, status: report.status || '' }; }));
  r.post('/emails/resend/:id', h(async (req) => { need(req.user, 'support'); const o = await db.one('SELECT * FROM outbox WHERE id=$1', [+req.params.id]); if (!o) bad('Message not found', 404);
    // a deleted trader's emails are blanked, and a one-time link or code is never kept (mail.maskStored): nothing to send again
    if (/@deleted\.fundedsky\.invalid$/i.test(o.to_email)) bad('This trader\'s personal data was deleted. The email cannot be sent again.');
    if (String(o.body).includes(require('./mail').HIDDEN) || String(o.subject).includes(require('./mail').HIDDEN)) bad('This email had a one-time link or code, which is not kept. Ask the person to request a new one.');
    const sup = await require('./mail').suppOf(o.to_email); if (sup && sup.k === 'Bounced') bad('This address is on the suppression list. Remove it first.');
    await db.q('UPDATE outbox SET retry=NULL, retry_at=NULL WHERE id=$1', [o.id]); /* staff sent it again by hand: no automatic retry of the old row as well */
    await require('./mail').send(o.to_email, o.subject, o.body, o.template); await core.audit(req.user.id, 'email.resend', String(o.id), {}); }));
  r.get('/emails/domain', h(async (req) => { needBoard(req.user, 'emails'); const c = await require('./integrations').cfg('resend').catch(() => null); const key = (c && c.apiKey) || process.env.RESEND_API_KEY; if (!key) return { connected: false, from: (c && c.from) || '' };
    const H = { Authorization: 'Bearer ' + key }; const l = await fetch('https://api.resend.com/domains', { headers: H, signal: AbortSignal.timeout(10000) }).then((r2) => r2.json()).catch(() => ({}));
    const doms = l.data || []; const want = (((c && c.from) || '').match(/@([^>\s]+)/) || [])[1]; const d0 = doms.find((d) => d.name === want) || doms[0];
    const det = d0 ? await fetch('https://api.resend.com/domains/' + d0.id, { headers: H, signal: AbortSignal.timeout(10000) }).then((r2) => r2.json()).catch(() => null) : null;
    return { connected: true, from: (c && c.from) || '', domains: doms.map((d) => ({ name: d.name, status: d.status, created: d.created_at, region: d.region })), domain: det && { name: det.name, status: det.status, created: det.created_at, region: det.region, records: (det.records || []).map((x) => ({ rec: x.record, type: x.type, name: x.name, value: x.value, status: x.status })) } }; }));
  r.post('/tickets/:id/category', h(async (req) => { const t = await ticketOf(req); const cat = await require('./support').topic(req.body.category); if (!cat) bad('Pick a topic from the list.'); await db.q('UPDATE tickets SET category=$2, updated_at=now() WHERE id=$1', [t.id, cat]); await core.audit(req.user.id, 'ticket.category', String(t.id), { category: cat }); }));
  // An internal note can carry up to 3 files, with the same rules as a reply. The trader never sees the note or its files (GET /api/files answers 404).
  r.post('/tickets/:id/note', h(async (req) => { const t = await ticketOf(req); const body = clean(req.body.body, 5000); const nf = Array.isArray(req.body.files) ? req.body.files.length : 0; if (!body && !nf) bad('Write a note first.');
    await db.tx(async (c) => { const m = await c.one('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body) VALUES($1,$2,true,true,$3) RETURNING id', [t.id, req.user.id, body]); await require('./files').attach(c, req.user, t.id, m.id, require('./files').fileIds(req.body)); });
    await core.audit(req.user.id, 'ticket.note', String(t.id), { files: nf || undefined }); }));
  r.post('/tickets/:id/priority', h(async (req) => { const t = await ticketOf(req); const pr = req.body.priority; if (!['low', 'normal', 'high', 'urgent'].includes(pr)) bad('Pick a priority: low, normal, high or urgent.'); await db.q('UPDATE tickets SET priority=$2 WHERE id=$1', [t.id, pr]); await core.audit(req.user.id, 'ticket.priority', String(t.id), { priority: pr }); }));
  // Breach reviews: one person proposes, a different person confirms; the trader hears the outcome
  const REVK = 'store.support.reviews'; const revs = async () => ((await db.one('SELECT v FROM kv WHERE k=$1', [REVK])) || { v: {} }).v || {};
  const saveRevs = (v) => db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', [REVK, JSON.stringify(v)]);
  const revTicket = async (tid) => { const t = await db.one('SELECT * FROM tickets WHERE id=$1', [+tid]); if (!t) bad('Ticket not found', 404); const a = await db.one("SELECT * FROM accounts WHERE user_id=$1 AND phase='breached' ORDER BY breached_at DESC NULLS LAST LIMIT 1", [t.user_id]); return { t, a }; };
  r.post('/tickets/:id/review', h(async (req) => { need(req.user, 'support', 'risk'); const { t, a } = await revTicket(req.params.id); if (!a) bad('This trader has no closed account to review.'); if (!t.review) require('./mail').t('appeal', t.user_id, { url: require('./auth').BASE() + '/app#support?tkt=' + t.id }); await db.q("UPDATE tickets SET review=true, category='Breach Dispute', updated_at=now() WHERE id=$1", [t.id]); await core.audit(req.user.id, 'ticket.review', String(t.id), { acct: a.id }); }));
  r.post('/reviews/:tid/propose', h(async (req) => { need(req.user, 'support', 'risk'); const { t, a } = await revTicket(req.params.tid); if (!a) bad('The account is no longer closed.');
    const k = 'BR-' + t.id; const v = await revs(); if (v[k] && v[k].st !== 'open') bad('This review already has a decision.');
    const decision = req.body.decision === 'reinstated' ? 'reinstated' : 'upheld'; const note = clean(req.body.note, 2000);
    v[k] = { st: 'second', decision, first: req.user.first, firstId: req.user.id, note, acct: a.id, at: new Date().toISOString() }; await saveRevs(v);
    await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body) VALUES($1,$2,true,true,$3)', [t.id, req.user.id, `${req.user.first} proposed: ${decision === 'reinstated' ? 'reinstate' : 'uphold the closure'}. ${note}`.trim()]);
    await core.audit(req.user.id, 'review.propose', k, { decision }); }));
  r.post('/reviews/:tid/confirm', h(async (req) => { need(req.user, 'risk'); const { t } = await revTicket(req.params.tid); const k = 'BR-' + t.id; const v = await revs(); const rv = v[k];
    if (!rv || rv.st !== 'second') bad('Nothing is waiting for a second reviewer.'); if (rv.firstId === req.user.id) bad('A different person must confirm this decision.', 403);
    let ri = { voided: 0 };
    if (rv.decision === 'reinstated') { const a = await db.one('SELECT * FROM accounts WHERE id=$1', [rv.acct]); if (!a || a.phase !== 'breached') bad('The account is no longer closed.'); ri = await reinstate(a.id, req.user.id); }
    v[k] = Object.assign({}, rv, { st: rv.decision, second: req.user.first, secondId: req.user.id, decidedAt: new Date().toISOString() }); await saveRevs(v);
    const u = await db.one('SELECT id, email, first FROM users WHERE id=$1', [t.user_id]);
    const msg = rv.decision === 'reinstated' ? `Hi ${u.first}, we reviewed the closure of ${rv.acct} and reinstated it. ${ri.perps ? "It's active again." : `It's active again at its balance from the start of that day.${voidTxt(ri.voided)}`}${rv.note ? '\n\n' + rv.note : ''}` : `Hi ${u.first}, we reviewed the closure of ${rv.acct}. The trades show the rule was broken, so the closure stands.${rv.note ? '\n\n' + rv.note : ''}\n\nYou can reset the account from its page.`;
    await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,true,$3)', [t.id, req.user.id, msg]);
    await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body) VALUES($1,$2,true,true,$3)', [t.id, req.user.id, `${k} decided: ${rv.decision === 'reinstated' ? 'account reinstated' : 'closure upheld'} by ${rv.first} and ${req.user.first}.`]);
    await db.q("UPDATE tickets SET status='solved', updated_at=now() WHERE id=$1", [t.id]);
    // a perps reinstatement is told by the outbox ('reinstated': bell and email) once; the ticket reply and appealdec email still go
    if (!(rv.decision === 'reinstated' && ri.perps)) await core.notify(null, u.id, rv.decision === 'reinstated' ? `${rv.acct} was reinstated` : `Review of ${rv.acct} finished`, rv.decision === 'reinstated' ? `It's active again at its balance from the start of the day it closed.${voidTxt(ri.voided)}` : msg.slice(0, 140), 'support?tkt=' + t.id);
    await require('./mail').sendT('appealdec', u.email, { first_name: u.first, decision_short: rv.decision === 'reinstated' ? `${rv.acct} is open again.` : 'The closure stands.', decision: msg, url: `${require('./auth').BASE()}/app#support?tkt=${t.id}` }, { uid: u.id });
    await require('./support').onSolved(t, { email: false });
    await core.audit(req.user.id, 'review.confirm', k, { decision: rv.decision }); return v[k]; }));
  r.post('/reviews/:tid/back', h(async (req) => { need(req.user, 'risk'); await revTicket(req.params.tid); const k = 'BR-' + (+req.params.tid); const v = await revs(); if (v[k] && ['upheld', 'reinstated'].includes(v[k].st)) bad('This review is already decided.'); delete v[k]; await saveRevs(v);
    await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body) VALUES($1,$2,true,true,$3)', [+req.params.tid, req.user.id, `${req.user.first} sent the review back for another look.`]); await core.audit(req.user.id, 'review.back', k, {}); }));
  // ---- Generic lists stored in kv: announcements, macros, blocklist, countries, incidents ----
  const KV = ['announcements', 'macros', 'blocklist', 'countries', 'incidents', 'affiliates', 'docs', 'complaints'];
  // Announcements: check dates, link, audience and type before the list is saved
  r.put('/list/announcements', async (req, res, next) => { try { req.body.value = require('./announce').validate((req.body || {}).value || [], ((await db.one("SELECT v FROM kv WHERE k='list.announcements'")) || {}).v || []); next(); } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong on our side. Try again.' }); } });
  // Announcements marked Post to Discord go out once live: right after a save, and on the 15-minute run for scheduled ones (server/discord.js)
  r.put('/list/announcements', (req, res, next) => { res.on('finish', () => { if (res.statusCode < 300) setTimeout(() => require('./discord').postAnnouncements().catch((e) => console.error('discord announcements', e.message)), 1000).unref(); }); next(); });
  r.put('/list/:key', h(async (req) => { if (!KV.includes(req.params.key)) bad('Unknown list'); need(req.user, ...(LIST_ROLES[req.params.key] || [])); if (req.params.key === 'affiliates') { await require('./affiliates').saveList(req.body.value, core, req.user.id); await core.audit(req.user.id, 'list.affiliates', '', {}); return; } await db.q('INSERT INTO kv(k,v) VALUES($1,$2) ON CONFLICT (k) DO UPDATE SET v=$2, updated_at=now()', ['list.' + req.params.key, JSON.stringify(req.body.value || [])]); await core.audit(req.user.id, 'list.' + req.params.key, '', {});
  }));
  // Affiliates board actions. Each one changes a single affiliate on the list as it is now, so a page left open cannot undo someone else's change.
  r.post('/affiliates/act', h(async (req) => { need(req.user, ...(LIST_ROLES.affiliates || [])); const A = require('./affiliates'); const b = req.body || {}; const uid = +b.user; const op = String(b.op || '');
    const cur = ((await db.one("SELECT v FROM kv WHERE k='list.affiliates'")) || {}).v || []; const mine = cur.find((x) => x && x.user === uid); const rest = cur.filter((x) => x && x.user !== uid);
    if (!uid) bad('Pick a trader.'); let next;
    // never on one's own record: adding oneself, one's own tier, code or status, or deciding one's own application (affiliates.SELF_AFF)
    if (Number(req.user.id) === uid) bad(A.SELF_AFF, 403);
    if (op === 'add') { if (mine && mine.status !== 'declined') bad('This trader is already an affiliate.'); next = rest.concat([{ user: uid, code: A.up(b.code), status: 'active', tier: clean(b.tier, 40) || 'Bronze', since: new Date().toISOString(), where: clean(b.where, 200) }]); }
    // Delete Application: the application is removed with no decision and no email; the trader can apply again straight away (for tests and mistaken sends)
    else if (op === 'withdraw') { if (mine && mine.status !== 'declined') bad('This trader is already an affiliate. Pause them instead.'); const u = await db.one('SELECT settings FROM users WHERE id=$1', [uid]); if (!u || !(u.settings || {}).affApplied) bad('There is no application from this trader.');
      await db.q("UPDATE users SET settings = settings - 'affApplied' - 'affAt' - 'affWhere' - 'affAudience' - 'affApp' - 'affDeclined' WHERE id=$1", [uid]); if (mine) await A.saveList(rest, core);
      await core.audit(req.user.id, 'affiliate.withdraw', String(uid), {}); return { ok: true }; }
    else if (op === 'decline') { if (mine && mine.status !== 'declined') bad('This trader is already an affiliate. Pause them instead.'); if (mine) bad('This application was already declined.'); next = rest.concat([{ user: uid, status: 'declined', reason: clean(b.reason, 300) }]); }
    else if (op === 'patch') { if (!mine || mine.status === 'declined') bad('Affiliate not found', 404); const p = {}; if (b.status) p.status = b.status === 'paused' ? 'paused' : 'active'; if (b.tier) p.tier = clean(b.tier, 40); if (b.code != null) p.code = A.up(b.code); next = cur.map((x) => (x && x.user === uid ? Object.assign({}, x, p) : x)); }
    else bad('Unknown action');
    await A.saveList(next, core); await core.audit(req.user.id, 'affiliate.' + op, String(uid), { code: b.code ? A.up(b.code) : undefined, status: b.status, tier: b.tier, reason: op === 'decline' ? clean(b.reason, 300) : undefined }); return { ok: true }; }));
  // A code nobody else uses, for the approve and invite forms
  r.get('/affiliates/code', h(async (req) => { needBoard(req.user, 'affiliates'); const A = require('./affiliates'); const uid = +req.query.user || 0; const code = A.up(req.query.code); const who = await A.codeTaken(code, uid); return { code, taken: who || '', free: who ? await A.freeCode(code, uid) : code }; }));
  // Pay All Due: the amounts are worked out and checked on the server. Affiliates with no payout method, a missing tax form, less than the minimum, or a banned, suspended or deleted account are skipped and listed.
  let PAYING = false;
  r.post('/affiliates/pay-all', h(async (req) => { need(req.user, 'finance'); if (PAYING) bad('A payout run is already going. Try again in a moment.'); PAYING = true; try { return await require('./affiliates').payAll(req.user, core, !!(req.body && req.body.dry), { twoOn: await ruleOn('payout') }); } finally { PAYING = false; } }));
  // Commission payouts after Pay All Due (affiliates.js): a second approval over Risk's payoutTwo, Mark Sent once Finance sent the
  // money by hand (only then the "commission sent" email), or Cancel one that was never sent. Finance only; never one's own.
  r.post('/affiliates/payments/:id/:act', h(async (req) => { need(req.user, 'finance'); const A = require('./affiliates'); const id = clean(req.params.id, 60);
    if (req.params.act === 'approve') return A.payApprove(req.user, id, core);
    if (req.params.act === 'sent') return A.paySent(req.user, id, req.body.ref, core);
    if (req.params.act === 'cancel') return A.payCancel(req.user, id, req.body.reason, core);
    bad('Unknown action'); }));
  // ---- Compliance > Monitoring: run the rules now (they also run with the automations every 15 minutes, server/aml.js) ----
  r.post('/compliance/check', h(async (req) => { need(req.user, 'risk'); return require('./aml').scan(req.user.id); }));
  // ---- Disputes ----
  r.post('/disputes', h(async (req) => { need(req.user, 'finance', 'support'); const o = await db.one('SELECT * FROM orders WHERE code=$1', [clean(req.body.order, 30)]); if (!o) bad('Order not found'); const id = 'CB-' + Date.now().toString(36).toUpperCase();
    // A refunded order already gave the money back: a chargeback on top would count it twice in the Ledger (the refund side refuses the reverse, payments.refundPreview)
    if (o.status === 'refunded') bad(`Order ${o.code} was already refunded${o.refunded_at ? ' on ' + new Date(o.refunded_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : ''}, so the money is back with the trader. Recording a dispute as well would count it twice. If the bank opened one anyway, answer it at the processor with the refund as your evidence.`);
    if (o.meta && o.meta.reviewed && o.meta.reviewed.action === 'refund') bad(`The payment for order ${o.code} was already refunded after review, so the money is back with the trader. Recording a dispute as well would count it twice.`);
    if (o.meta && o.meta.dispute) { const prev = await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + o.meta.dispute]); if (prev && prev.v.status !== 'won') bad(`Order ${o.code} already has dispute ${o.meta.dispute}${['lost', 'accepted'].includes(prev.v.status) ? ', which was lost' : ''}. Update that one instead.`); }
    const amtIn = req.body.amount; const amt = amtIn == null || amtIn === '' ? Number(o.total) : Number(amtIn); if (!Number.isFinite(amt) || amt <= 0) bad('Enter the disputed amount as a number above zero.'); if (amt > Number(o.total) + 0.005) bad(`The disputed amount cannot be more than the order total of $${Number(o.total).toFixed(2)}.`);
    if (req.body.due && !/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.due))) bad('Enter the due date as YYYY-MM-DD.');
    await db.q('INSERT INTO kv(k,v) VALUES($1,$2)', ['dispute.' + id, JSON.stringify({ id, provider: o.provider, order: o.code, user: o.user_id, amount: Math.round(amt * 100) / 100, reason: clean(req.body.reason, 120) || 'Not specified', status: 'open', opened: new Date().toISOString(), due: req.body.due || null, evidence: [] })]);
    // mark the order, pause the trader's accounts and tell them (shared with processor webhooks, payments.disputeOpened)
    await pay.disputeOpened(o, id);
    await core.audit(req.user.id, 'dispute.open', id, { order: o.code }); return { id }; }));
  // Closing a dispute (won, lost or accepted) happens once, in payments.disputeClosed, the same function the processor's
  // charge.dispute.closed event uses: the kv row is locked FOR UPDATE, the status, the order's chargeback mark, the accounts that open
  // again or close and the credits taken back are written in one transaction, and the payouts, packs, affiliates and Blocklist steps
  // run once after it. A second close (a double click, a second person, or the processor's event) finds the dispute decided and is
  // refused here. Deciding moves money and closes accounts, so only Finance (and admins) can do it; Support can still add notes and evidence.
  const DECIDED = ['won', 'lost', 'accepted'];
  r.put('/disputes/:id', h(async (req) => { need(req.user, 'finance', 'support'); const id = clean(req.params.id, 40); const k = 'dispute.' + id; const b = req.body || {};
    if (b.status && !['open', 'evidence', 'submitted', ...DECIDED].includes(b.status)) bad('Unknown status');
    const hasNotes = !!b.evidence || !!(b.ev && typeof b.ev === 'object');
    // the notes and evidence sent with this change, saved under the dispute's row lock
    const edit = (v) => { if (b.ev && typeof b.ev === 'object') v.ev = b.ev; if (b.evidence) v.evidence = (v.evidence || []).concat([{ at: new Date().toISOString(), by: req.user.first, text: clean(b.evidence, 1000) }]); };
    const now = await db.one('SELECT v FROM kv WHERE k=$1', [k]); if (!now) bad('Dispute not found', 404);
    if (DECIDED.includes(b.status) && !DECIDED.includes(now.v.status)) {
      if (!can(req.user, 'finance')) bad('Only Finance can close a dispute as won, lost or accepted. You can still add notes and evidence.', 403);
      const r = await pay.disputeClosed(id, b.status, req.user.id, { via: 'staff', edit });
      if (r.missing) bad('Dispute not found', 404);
      // decided by someone else (or the processor) a moment before
      if (r.already) bad(r.status === b.status ? `This dispute was already closed as ${r.status}.` : `This dispute was already closed as ${r.status}. It cannot be changed.`);
      return { blocked: r.blocked || null, settleErrors: r.settleErrors };
    }
    // Notes, evidence and the open, evidence and submitted steps
    const v = await db.tx(async (c) => {
      const row = await c.one('SELECT v FROM kv WHERE k=$1 FOR UPDATE', [k]); if (!row) bad('Dispute not found', 404);
      const v = { ...row.v };
      // A decided dispute stays decided: its accounts and credits were already settled
      if (b.status) { if (DECIDED.includes(row.v.status) && b.status !== row.v.status) bad(`This dispute was already closed as ${row.v.status}. It cannot be changed.`); v.status = b.status; }
      // the same close sent again (a double click, or a second person at the same moment) changes nothing and is not logged twice
      if (DECIDED.includes(row.v.status) && b.status === row.v.status && !hasNotes) bad(`This dispute was already closed as ${row.v.status}.`);
      edit(v); if (b.status === 'submitted') v.submitted = new Date().toISOString();
      await c.q('UPDATE kv SET v=$2, updated_at=now() WHERE k=$1', [k, JSON.stringify(v)]);
      return v;
    });
    await core.audit(req.user.id, 'dispute.update', v.id || id, { status: v.status });
    return { blocked: v.blocked || null }; }));
  // Build (or build again) the evidence pack for a dispute on the server: Disputes > Build Evidence Pack, and Send Evidence
  r.post('/disputes/:id/pack', h(async (req) => { need(req.user, 'finance', 'support'); const id = clean(req.params.id, 40); const pack = await require('./disputes').savePack(id, req.user.id); if (!pack) bad('Dispute not found', 404); return { pack }; }));
  // ---- Health and fraud data ----
  // Everyone on staff sees the Health board; webhook details (payloads, emails, outgoing addresses) and error messages are for admins only
  r.get('/health', h(async (req) => { const admin = req.user.role === 'admin'; const [errors, jobs, hooks, db1] = await Promise.all([db.all('SELECT * FROM error_log ORDER BY id DESC LIMIT 200'), db.all('SELECT * FROM jobs_log ORDER BY id DESC LIMIT 200'), db.all('SELECT * FROM webhook_log ORDER BY id DESC LIMIT 200'), db.one("SELECT pg_database_size(current_database())::bigint size, (SELECT count(*) FROM trades)::int trades")]);
    const RS = global.FS_REQSTAT || { hours: {}, routes: {} }; const all = [].concat(...Object.values(RS.hours).map((x) => x.ms)).sort((a, c) => a - c); const tot = Object.values(RS.hours).reduce((s2, x) => s2 + x.n, 0); const fail = Object.values(RS.hours).reduce((s2, x) => s2 + x.fail, 0);
    const hd = ((await db.one("SELECT v FROM kv WHERE k='store.health.days'")) || {}).v || {};
    const hookRow = (x) => (admin ? x : { id: x.id, provider: /^out:/.test(x.provider) ? 'out' : x.provider, event: x.event, ok: x.ok, created_at: x.created_at });
    // Deleted traders whose identity check is still at Sumsub (privacy.scrub sets kyc_delete_pending): the owner asks Sumsub to delete them
    const kd = await db.all("SELECT kyc_ref AS ref, settings->>'kyc_delete_pending' AS at, count(*) OVER ()::int AS n FROM users WHERE settings ? 'kyc_delete_pending' ORDER BY 2 LIMIT 10");
    const trade = await PW.health();
    return { trade, errors: admin ? errors : errors.map((x) => ({ id: x.id, path: x.path, msg: 'Details are for admins', created_at: x.created_at })), jobs, kycDelete: { n: kd.length ? kd[0].n : 0, rows: kd.map((x) => ({ ref: x.ref, at: x.at })) }, hooks: hooks.map((x) => (/ignored$/.test(x.event || '') ? Object.assign({}, hookRow(x), { ok: true, ignored: true }) : hookRow(x))), db: db1, uptime: process.uptime(), memory: process.memoryUsage().rss, node: process.version, market: require('./sim').marketOpen(), p95: all.length ? all[Math.floor(all.length * 0.95)] : 0, failPct: tot ? fail / tot * 100 : 0, reqs: tot, hours: Object.fromEntries(Object.entries(RS.hours).map(([k, v]) => [k, { n: v.n, fail: v.fail, p50: v.ms.slice().sort((a, c) => a - c)[Math.floor(v.ms.length / 2)] || 0 }])), routes: RS.routes, days: hd, warnings: healthWarnings() }; }));
  // Rewards board numbers come from the whole ledger. A redemption is a ledger line of kind 'redeem' (ref: reward id | code, ticket or account).
  r.get('/rewards', h(async (req) => { needBoard(req.user, 'rewards');
    const [red, byRw, month, refs, cv] = await Promise.all([
      db.all("SELECT p.id, p.user_id, p.label, p.delta, p.ref, p.created_at, u.first, u.last, c.used, c.order_id, o.code AS order_code, o.status AS order_status FROM points_log p JOIN users u ON u.id=p.user_id LEFT JOIN coupons c ON c.code = split_part(p.ref, '|', 2) LEFT JOIN orders o ON o.id=c.order_id WHERE p.kind='redeem' ORDER BY p.id DESC LIMIT 500"),
      db.all("SELECT split_part(ref, '|', 1) AS rid, label, count(*)::int n FROM points_log WHERE kind='redeem' GROUP BY 1, 2"),
      db.one("SELECT count(*)::int n FROM points_log WHERE kind='redeem' AND (created_at AT TIME ZONE 'America/New_York') >= date_trunc('month', now() AT TIME ZONE 'America/New_York')"),
      db.all("SELECT user_id, COALESCE(sum(delta),0)::int n FROM points_log WHERE label LIKE 'Friend%' GROUP BY user_id"),
      db.one("SELECT v FROM kv WHERE k='certviews'")]);
    // whole-database totals for the Overview and Rules (Credits Owed uses the same sum as the Packs board's Credits Outstanding)
    const tot = await db.one("SELECT (SELECT COALESCE(sum(points),0)::bigint FROM users WHERE points > 0) owed, (SELECT count(*)::int FROM users WHERE points > 0) members, (SELECT count(DISTINCT user_id)::int FROM orders WHERE status='paid') buyers, (SELECT count(DISTINCT o.user_id)::int FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status='paid' AND u.points > 0) \"buyersWith\"");
    return { tot: { owed: Number(tot.owed), members: tot.members, buyers: tot.buyers, buyersWith: tot.buyersWith }, redemptions: red.map((x) => { const what = String(x.ref || '').split('|')[1] || ''; return { when: x.created_at, user: x.user_id, name: `${x.first} ${(x.last || '').charAt(0)}.`, reward: x.label.replace(/^Redeemed:?\s*/i, ''), cost: -x.delta, what,
      status: what.startsWith('ticket:') ? 'Support Ticket #' + what.slice(7) : what.startsWith('acct:') ? 'On ' + what.slice(5) : x.used ? 'Used' + (x.order_code ? ' on ' + x.order_code : '') : x.used === false ? (x.order_code && x.order_status === 'pending' ? 'Held for ' + x.order_code : 'Code Not Used Yet') : 'Done' }; }),
      counts: byRw, month: month.n, refEarned: Object.fromEntries(refs.map((x) => [x.user_id, x.n])), views: (cv && cv.v) || {}, refSet: await core.referralSettings(), types: require('./content').RW_TYPES, life: require('./trader').LIFE,
      // competition certificates (one per recorded prize place), in the row shape the board lists: id, trader, type, for, issued, user id, what the design draws
      compCerts: (await require('./certs').compAll()).map((c) => ({ row: [c.id, c.staffName, 'Competition', c.v, c.when, c.user], d: c.d })),
      certFull: (await db.all("SELECT id FROM users WHERE (settings->>'certFull')='true'")).map((x) => x.id), certHost: require('./certs').host() };
  }));
  // A code issued by staff always belongs to one trader (only its owner can use it) and must be new
  r.post('/coupons', h(async (req) => { need(req.user, 'support'); const b = req.body; const kind = ['discount', 'free_reset', 'free_eval'].includes(b.kind) ? b.kind : 'discount'; const pctv = Math.min(100, Math.max(0, Number(b.pct) || 0)); const code = (clean(b.code, 24) || ('FS-' + require('crypto').randomBytes(4).toString('hex'))).toUpperCase(); const uid = ['number', 'string'].includes(typeof b.user) && /^\d{1,9}$/.test(String(b.user)) ? +b.user : null; // a whole number that fits the id column
    if (!uid || !(await db.one('SELECT 1 FROM users WHERE id=$1', [uid]))) bad('Pick the trader this code is for.'); if (!/^[A-Z0-9-]{4,24}$/.test(code)) bad('Use 4 to 24 letters, numbers and dashes for the code.'); if (kind === 'discount' && !(pctv >= 1)) bad('Set the discount from 1 to 100 percent.');
    if (await db.one('SELECT 1 FROM coupons WHERE code=$1', [code])) bad('That code already exists. Pick another one.');
    // SkyX accounts cannot be reset, so a free reset code would be worth nothing
    if (kind === 'free_reset' && require('./catalog').isPerpsCatalog(await core.catalog())) bad('SkyX accounts cannot be reset, so there is no free reset to give. Issue a discount or a free evaluation instead.');
    // Staff other than admins issue codes within the promotion cap (Catalog > Max Promo %, 30% if unset) and free evaluations up to $50K.
    // Anything bigger is worth real money on its own, so it needs an admin.
    if (req.user.role !== 'admin') { const capP = Number((await core.catalog()).maxPromoPct || 30);
      if (kind === 'discount' && pctv > capP) bad(`Codes over ${capP}% off need an admin.`, 403);
      if (kind === 'free_eval' && Number.isInteger(+b.size) && +b.size > 50000) bad('Free evaluations over $50K need an admin.', 403); }
    const lab = clean(b.label, 80) || 'Issued by staff'; const size = kind === 'free_eval' ? ((Number.isInteger(+b.size) && +b.size >= 5000 && +b.size <= 1000000 ? +b.size : 0) || (Number((lab.match(/\$(\d+)K/i) || [])[1]) * 1000) || 25000) : null;
    if (kind === 'free_eval' && size > 50000 && req.user.role !== 'admin') bad('Free evaluations over $50K need an admin.', 403);
    // two people saving the same code at once: the second one is told it exists (never a server error)
    if (!(await db.one("INSERT INTO coupons(code,user_id,pct,label,kind,source,size) VALUES($1,$2,$3,$4,$5,'staff',$6) ON CONFLICT (code) DO NOTHING RETURNING code", [code, uid, kind === 'discount' ? pctv : 0, lab, kind, size]))) bad('That code already exists. Pick another one.');
    await core.notify(null, uid, 'You have a new reward', lab === 'Issued by staff' ? 'A code was added to your account.' : lab, 'rewards'); await core.audit(req.user.id, 'coupon.issue', code, { user: uid, kind, pct: kind === 'discount' ? pctv : 0, label: lab, size }); return { code }; }));
  r.post('/staff/:id/role', h(async (req) => { need(req.user); const role = req.body.role; if (!['trader', 'admin', 'support', 'risk', 'finance'].includes(role)) bad('Unknown role'); if (+req.params.id === req.user.id) bad('You cannot change your own role.');
    const tu = await db.one('SELECT role FROM users WHERE id=$1', [+req.params.id || 0]); if (!tu) bad('User not found', 404);
    // any change of role ends the person's sessions (as an accepted invite does), so the new role starts from a fresh sign-in
    await db.q('UPDATE users SET role=$2 WHERE id=$1', [+req.params.id, role]); if (role !== tu.role) await db.q('DELETE FROM sessions WHERE user_id=$1', [+req.params.id]); await core.audit(req.user.id, 'staff.role', String(req.params.id), { role, was: tu.role }); }));
  r.post('/approvals/:key/:act', h(async (req) => { const all = await pendingAll(); const key = decodeURIComponent(req.params.key); const p = all[key]; if (!p) bad('This request was already handled.', 404);
    if (req.params.act === 'reject') { if (p.by !== req.user.id && !canApprove(req.user, p)) bad('Your role cannot decline this.', 403); delete all[key]; await pendingSave(all); await core.audit(req.user.id, 'approval.reject', key, { desc: p.desc, first: p.byName }); return { ok: true }; }
    if (req.params.act !== 'approve') bad('Unknown request');
    // Nothing is saved here: the action itself checks the role, completes the request and takes it out of the queue
    if (p.by === req.user.id) bad('A different person must approve this.'); if (!canApprove(req.user, p)) bad('Your role cannot approve this.', 403);
    // If the action no longer needed the request (already done, or the rule was switched off), it still leaves the queue
    // An action that refuses after secondPerson took the request off the queue (a 409: the reinstate would break a rule again) puts
    // it back, so it can be approved once fixed or declined; one the action dropped as stale (dropStale, logged as rejected) stays gone
    const restore = async (e) => { const a3 = await pendingAll(); if (a3[key]) return; const last = await db.one("SELECT action FROM audit WHERE target=$1 AND action LIKE 'approval.%' ORDER BY id DESC LIMIT 1", [key]);
      if (last && last.action === 'approval.approve') { a3[key] = p; await pendingSave(a3); await core.audit(req.user.id, 'approval.restored', key, { desc: p.desc, error: String((e && e.message) || e).slice(0, 200) }); } };
    const run = async (path, method) => { const out = await fetchSelf(path, { method, body: Object.assign({}, p.payload), user: req.user }).catch(async (e) => { await restore(e).catch((x) => console.error('approval restore', key, x && x.message)); throw e; }); const a2 = await pendingAll(); if (a2[key]) { delete a2[key]; await pendingSave(a2); await core.audit(req.user.id, 'approval.approve', key, { desc: p.desc, first: p.byName, firstId: p.by }); } return out; };
    if (p.kind === 'close' || p.kind === 'reinstate') return run(`/accounts/${encodeURIComponent(p.target)}/${p.kind === 'close' ? 'breach' : 'reinstate'}`);
    if (['ban', 'unban', 'kyc', 'kycok'].includes(p.kind)) return run(`/users/${+p.target}`);
    if (p.kind === 'email') return run(`/users/${+p.target}/details`, 'PUT');
    if (p.kind === 'adjust') return run(`/accounts/${encodeURIComponent(p.target)}/adjust`);
    if (p.kind === 'advance' || p.kind === 'rules') return run(`/accounts/${encodeURIComponent(p.target)}/${p.kind}`);
    if (p.kind === 'riseresolve') return run(`/payouts/${encodeURIComponent(p.target)}/rise-resolve`);
    bad('Unknown request'); }));
  // A trader who lost their phone: Support or Risk turns their Two-Step Login off (logs them out everywhere and emails them)
  r.post('/users/:id/mfa-reset', h(async (req) => { need(req.user, 'support', 'risk'); const id = +req.params.id; const u = await db.one('SELECT id, tid, role, mfa_on FROM users WHERE id=$1', [id]); if (!u) bad('User not found', 404); if (u.role !== 'trader') bad('Staff two-step login is reset in Team.'); if (!u.mfa_on) bad('Two-Step Login is already off for this trader.');
    await require('./mfa').resetTrader(id); await core.audit(req.user.id, 'user.mfa_reset', u.tid, { reason: clean(req.body.reason, 200) || undefined }); }));
  r.post('/staff/:id/mfa-reset', h(async (req) => { need(req.user); const id = +req.params.id; if (id === req.user.id) bad('Ask another admin to reset your own two-step login.'); const u = await db.one('SELECT id, role FROM users WHERE id=$1', [id]); if (!u || u.role === 'trader') bad('Staff member not found', 404); await require('./mfa').reset(id); await core.audit(req.user.id, 'staff.mfa_reset', String(id), {}); }));
  r.post('/staff/invite', h(async (req) => { need(req.user); const email = clean(req.body.email, 120).toLowerCase(); const role = req.body.role; if (!['admin', 'support', 'risk', 'finance'].includes(role)) bad('Unknown role'); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad('Enter an email address.');
    // The role is only given to an account whose email is confirmed. Anyone else (no account yet, or signed up but not confirmed) gets a
    // waiting invitation, and the role is given when that email is confirmed, the same as a new sign-up.
    const u = await db.one('SELECT id, first, last, verified, role FROM users WHERE lower(email)=$1', [email]);
    if (u && u.id === req.user.id) bad('You cannot change your own role.');
    // Someone already on the team changes role at once. A trader account, even a confirmed one, never gets a role straight from an
    // invite: a confirmed email can be stale or was confirmed for another reason, so the role waits until the person who reads that
    // inbox now opens a fresh link sent there (auth.staffInviteSend) and accepts.
    if (u && u.verified && u.role !== 'trader') { await db.q('UPDATE users SET role=$2 WHERE id=$1', [u.id, role]); if (u.role !== role) await db.q('DELETE FROM sessions WHERE user_id=$1', [u.id]); await core.audit(req.user.id, 'staff.role', email, { role }); return { ok: true, granted: true, name: `${u.first} ${u.last || ''}`.trim() }; }
    const waiting = !u ? 'signup' : u.verified ? 'confirm' : 'verify'; const byName = `${req.user.first} ${req.user.last || ''}`.trim();
    const invs = (((await db.one("SELECT v FROM kv WHERE k='store.team.invites'")) || {}).v || []).filter((x) => String(x.email).toLowerCase() !== email);
    invs.push({ email, role, by: req.user.id, byName, at: new Date().toISOString(), waiting });
    await db.q("INSERT INTO kv(k,v) VALUES('store.team.invites',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(invs)]); await core.audit(req.user.id, 'staff.invite', email, { role, waiting });
    if (waiting === 'confirm') await require('./auth').staffInviteSend(Object.assign({}, u, { email }), role, byName);
    return { ok: true, granted: false, waiting }; }));
  // Fraud signals: each shared thing is keyed by a full SHA-256 of its value, so two different values never land on the same key.
  // Identity keys (name and date of birth, ID number ending) are keyed with the server secret, the same as the Users board's idk,
  // because the board never shows those values and a plain hash of so few possibilities could be reversed.
  r.get('/fraud', h(async (req) => { need(req.user, 'risk'); const [sess, methods, kyc] = await Promise.all([db.all('SELECT user_id, ip, ua, created_at FROM sessions'), db.all('SELECT user_id, label FROM payout_methods'), db.all("SELECT id, kyc FROM users WHERE kyc ? 'name'")]);
    const sha = (v) => require('crypto').createHash('sha256').update(String(v)).digest('hex');
    return { sess: sess.map((x) => ({ ...x, ki: x.ip ? sha('ip|' + x.ip) : null, kd: x.ip && x.ua ? sha('dev|' + x.ip + '|' + x.ua) : null })), methods: methods.map((m) => ({ ...m, k: sha('pm|' + String(m.label || '').trim().toLowerCase()) })),
      kyc: kyc.map((u) => ({ id: u.id, name: u.kyc.name, kn: kycKey(u.kyc), kl: u.kyc.idLast4 ? I.mac('id|' + u.kyc.idLast4) : null })) }; }));
  // ---- Exports ----
  // Accountant files. Dates are Eastern Time ("2026-11-25 20:32:53"), the month filter uses the date that matters for each file,
  // and the sales file only has orders that were paid (refunded ones stay, with their status and refund date).
  r.get('/export/:what.csv', async (req, res) => { try { if (!can(req.user, 'finance')) return res.status(403).json({ error: 'Your role cannot do this.' }); const w = req.params.what;
    const cell = (v) => { if (v == null) return ''; let t = typeof v === 'object' ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = "'" + t; return /[",\r\n]/.test(t) || /^\s|\s$/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const csv = (cols, rows) => cols.join(',') + '\r\n' + rows.map((x) => cols.map((k) => cell(x[k])).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
    const ET = (col, as) => `to_char(${col} AT TIME ZONE 'America/New_York', 'YYYY-MM-DD HH24:MI:SS') AS ${as || col.replace(/^\w+\./, '')}`;
    const inMonth = (col) => `to_char(${col} AT TIME ZONE 'America/New_York', 'YYYY-MM') = $1`;
    const mo = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : '';
    const Q = {
      orders: { cols: ['code', 'paid_at', 'refunded_at', 'created_at', 'email', 'kind', 'subtotal', 'discount', 'total', 'promo', 'status', 'provider', 'pay_method'], sql: `SELECT o.code, ${ET('o.paid_at')}, ${ET('o.refunded_at')}, ${ET('o.created_at')}, u.email, o.kind, o.subtotal, o.discount, o.total, o.promo, o.status, o.provider, o.pay_method FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status IN ('paid','refunding','refunded') AND o.paid_at IS NOT NULL${mo ? ` AND (${inMonth('o.paid_at')} OR (o.refunded_at IS NOT NULL AND ${inMonth('o.refunded_at')}))` : ''} ORDER BY o.paid_at, o.id` },
      payouts: { cols: ['code', 'paid_at', 'requested_at', 'approved_at', 'email', 'country', 'account_id', 'number', 'gross', 'split', 'amount', 'fee_refund', 'total_paid', 'method', 'rail', 'status', 'batch', 'tx_hash'], sql: `SELECT p.code, ${ET('p.paid_at')}, ${ET('p.requested_at')}, ${ET('p.approved_at')}, u.email, u.country, p.account_id, p.number, p.gross, p.split, p.amount, COALESCE(p.fee_refund, 0) fee_refund, p.amount + COALESCE(p.fee_refund, 0) total_paid, p.method, p.rail, p.status, p.batch, p.tx_hash FROM payouts p JOIN users u ON u.id=p.user_id${mo ? ` WHERE p.status='paid' AND ${inMonth('p.paid_at')}` : ''} ORDER BY COALESCE(p.paid_at, p.requested_at), p.id` },
      // every commission in one file: what was paid out (Paid), what is owed (Cleared, past the hold) and what is still On Hold, with refunded ones kept for the record
      commission: { cols: ['id', 'date', 'status', 'email', 'code', 'order', 'amount', 'method', 'ref', 'paid_by'], rows: async () => {
        const AF = require('./affiliates'); const ps = ((await db.one("SELECT v FROM kv WHERE k='store.affiliate.payments'")) || {}).v || []; const L = await AF.list(); const st = await AF.settings(); const bd = await AF.board(); const os = await AF.orders(null, L);
        const ids = [...new Set(ps.map((p) => +p.user || 0).concat(os.map((o) => o.aff)))]; const em = new Map((await db.all('SELECT id, email FROM users WHERE id = ANY($1)', [ids])).map((u) => [u.id, u.email])); const code = new Map(L.map((x) => [x.user, x.code]));
        const et = (d) => new Date(d).toLocaleString('sv-SE', { timeZone: 'America/New_York' }); const inMo = (d) => !mo || et(d).slice(0, 7) === mo;
        const paid = ps.filter((p) => inMo(p.at)).map((p, i) => ({ id: p.id || 'AC-' + (i + 1), date: et(p.at), status: 'Paid', email: em.get(+p.user) || '', code: p.code || '', order: '', amount: Number(p.amount).toFixed(2), method: p.method || '', ref: p.ref || '', paid_by: p.by || '' }));
        const com = os.filter((o) => inMo(o.paid_at) && bd.ord[o.code]).map((o) => { const old = st.hold30 === false || (Date.now() - new Date(o.paid_at)) > 30 * 86400000; return { id: 'CM-' + o.id, date: et(o.paid_at), status: o.status === 'refunded' ? 'Refunded' : old ? 'Cleared' : 'On Hold', email: em.get(o.aff) || '', code: code.get(o.aff) || '', order: o.code, amount: Number(bd.ord[o.code].com || 0).toFixed(2), method: '', ref: '', paid_by: '' }; });
        return paid.concat(com).sort((a, b) => String(b.date).localeCompare(String(a.date))); } },
      users: { cols: ['tid', 'created_at', 'email', 'first', 'last', 'country', 'role', 'status', 'kyc_status', 'tax_status', 'points'], sql: `SELECT tid, ${ET('created_at')}, email, first, last, country, role, status, kyc_status, tax_status, points FROM users${mo ? ` WHERE ${inMonth('created_at')}` : ''} ORDER BY id` },
      accounts: { cols: ['id', 'created_at', 'user_id', 'plan', 'size', 'kind', 'phase', 'start_bal', 'balance', 'floor', 'days_traded', 'payout_count', 'paid_total', 'passed_at', 'breached_at', 'breach_reason'], sql: `SELECT id, ${ET('created_at')}, user_id, plan, size, kind, phase, start_bal, balance, floor, days_traded, payout_count, paid_total, ${ET('passed_at')}, ${ET('breached_at')}, breach_reason FROM accounts${mo ? ` WHERE ${inMonth('created_at')}` : ''} ORDER BY created_at` } };
    if (!Q[w]) return res.status(404).end(); const rows = Q[w].rows ? await Q[w].rows() : await db.all(Q[w].sql, mo ? [mo] : []);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    // every download is logged: who (a person, or a read-only API key by name), which file, the month filter and how many rows
    await core.audit(req.user.id || null, 'export.csv', w, { month: mo || 'all', rows: rows.length, via: req.user.id === 0 ? 'api key' : 'staff', actor: req.user.id === 0 ? 'API key: ' + req.user.last : undefined });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="fundedsky-${w}-${mo || today}.csv"`); res.send(csv(Q[w].cols, rows)); } catch (e) { console.error('export', e.message); res.status(500).send('error'); } });
  return r;
}
// secondPerson / dropStale / ruleOn: the same two-person approvals for other back-office routers (server/trade/adminapi.js staff Close)
module.exports = { router, healthWarnings, secondPerson, dropStale, ruleOn, _acctRows: acctRows };

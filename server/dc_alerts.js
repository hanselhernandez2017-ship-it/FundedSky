// Discord bot plugin (dc_alerts): DM alerts. Built in lane dc-alerts. Plugin interface: server/discord.js section 6.
//
// What goes out. The alert emails (discord.js MAIL_KEYS) are offered to onMail as mail.t() sends them; each becomes one short DM: the
// email's own name as the title (Title Case), its subject and one line of its text with the same merge values (nothing else is
// filled in, and a line whose value is missing is left out), the account, and a link to the dashboard. Thresholds are the email's:
// sim.js sends ddwarn within 20% of the max loss and dailywarn at 80% of the daily limit; this file only forwards them.
//   Type (switch)  Emails
//   dd             ddwarn, dailywarn          near max loss and daily loss
//   pass           passed
//   breach         breach, fbreach
//   payout         payok, paysent, payhold, paydeny
//   kyc            kyc, kycmore, plus one reminder (tick) 3 days after the trader first became eligible for a payout, still unverified
//
// Who gets them: linked, real traders only (REAL_USER, role trader, not banned, still in the server). Every type is on until the
// trader switches it off in Settings › Profile › Discord (traderActions.set). Only the opt-outs are stored:
// users.settings.dcAlerts = { <type>: false }.
//
// At most once per account per day per alert: claimed with D.claim (auto_sent) as dc:al:<email key>:<account>:<ET day>, so payok
// and paysent on the same day both go out, and ddwarn and dailywarn stay separate. A payout email that names its payout (payhold:
// payout; paysent: ref, the provider's reference or the payout code) is claimed per payout instead (dc:al:<key>:p<ref>), so two
// payouts on one day each get a DM. Without one (payok today: core.js passes no payout code) it counts per trader per day (u<id>).
// KYC counts per trader. The KYC reminder is claimed once for good (dc:al:kycrem:<user id>) and also takes that day's kyc claim
// (never the kyc email and the reminder on one day). A claim is given back when Discord could not be reached (5xx, 429 after
// retries, no answer); a refusal keeps it. A DM that goes through marks the integration healthy (I.seen).
//
// Discord answers 50007 when it cannot DM someone (DMs from server members off, or no shared server): the trader is backed off for
// 7 days (users.settings.dcDmBlocked = when it happened), Settings shows "We can't DM you. Allow DMs from server members.", and the
// audit log gets discord.alerts.blocked. The next DM after the 7 days, or a re-link (onLink), tries again; a DM that goes through
// clears it. Requests go through discord.js call(): one at a time, 429 handled there. The reminder run sends at most 20 a tick,
// a second apart.
//
// Phase 3 (lane dc-dms, docs/plans/discord-phase3.md items 6 to 9): four more DMs with no email of their own, sent from tick (every
// 15 minutes), at most 20 a tick between them, a second apart, after the KYC reminder. The same targets, switches, back-off and claims.
//   paywin   Payout Window Open: once per account and payout window (dc:al:paywin:<account>:<payout_count>), when the payout rules
//            pass (the same quote as the dashboard and requestPayout: rules.payoutQuote with open payouts, chargebacks and pauses).
//            A window found while the trader can't get the DM (not linked, switched off, backed off) is claimed without one, so
//            nobody is told late about a window that opened long ago. The first run claims every window already open without a DM.
//   idle     Inactivity Warning: when automations.js warns that an account closes for inactivity (its idlewarn:<account>:<day>
//            claim, 3 days before the plan's limit, once per stretch without a trade), from the email's own template (inactive2)
//            and the plan's rule (rules.rulesFor .inactivity). Only while the account is still open and untraded since; warnings
//            from the last 48 hours. Claimed as dc:al:idle:<account>:<day>. The first run (dc:al:idle:seed) claims every warning
//            from the last 48 hours without a DM, so nothing from before the deploy goes out.
//   evalend  Evaluation Ended: a kind note 2 to 48 hours after an evaluation fails (breached; not competitions, not closed by staff),
//            with a link to Education (to the dashboard when Education is switched off). No offer and no discount code. Once per
//            account (dc:al:evalend:<account>) and at most one a day per trader. The first run (dc:al:evalend:seed) claims every
//            evaluation that failed in the last 48 hours without a DM, so nothing from before the deploy goes out.
//   Welcome series: a DM 1 day and 3 days after someone joins the server, while they have not linked a FundedSky account. The bot
//            has no gateway, so joins come from List Guild Members (REST, the same call dc_safety.js pages; needs the Server Members
//            intent; a 403 is left to dc_safety's Mod Log note): up to 10 pages of 1000 a run, from its own cursor (in memory, per
//            server: no Discord id is stored; kv dc.alerts.welcome holds only when the series began). Only members who joined after
//            the series first ran. Never bots, members holding the Moderator or Admin Discord role, anyone linked now, or anyone
//            who ever linked (audit discord.link). Each member gets at most these 2, ever (dc:al:welcome<1|3>:<idKey>, a keyed hash,
//            never the Discord id). There is no Settings switch: these members have no account to hold one, and the DM says it is
//            1 of 2. A refusal (50007) on day 1 also takes day 3's claim (no second try).
const db = require('./db');
const DC = require('./discord');

const TYPES = { dd: ['ddwarn', 'dailywarn'], pass: ['passed'], breach: ['breach', 'fbreach'], payout: ['payok', 'paysent', 'payhold', 'paydeny'], kyc: ['kyc', 'kycmore'], followup: [] };
// The phase 3 types (no email behind them; sent from tick), each with its own switch
const MORE = ['paywin', 'idle', 'evalend'];
const TYPE_KEYS = Object.keys(TYPES).concat(MORE);
const TYPE_OF = {}; for (const [t, ks] of Object.entries(TYPES)) for (const k of ks) TYPE_OF[k] = t;
const BLOCK_DAYS = 7;
const REMIND_DAYS = 3;
// A reminder is only sent for eligibility from the last 14 days (never a sweep of old accounts when this first goes live)
const REMIND_WINDOW_DAYS = 14;
const REMIND_PER_TICK = 20;
// The parts of each email used in the DM: s subject, p preview line, al the highlighted line, b the first paragraph, st0 the first step
const PARTS = { kyc: ['s', 'p'], kycmore: ['s'], passed: ['s', 'st0'], ddwarn: ['s', 'al'], dailywarn: ['s', 'al'], breach: ['s', 'b'], fbreach: ['s', 'b'],
  payok: ['s', 'p'], paysent: ['s', 'p'], payhold: ['s', 'p'], paydeny: ['s', 'p', 'al'] };
// Emails read only for their wording (not offered by onMail): the inactivity warning
const PARTS_MORE = { inactive2: ['s', 'al'] };
// Used only if the email has no name of its own
const TITLE = { kyc: 'Verify Your Identity', kycmore: 'We Need One More Document', passed: 'You Passed', ddwarn: 'Close to Your Max Loss', dailywarn: 'Close to Your Daily Loss Limit',
  breach: 'Your Account Was Closed', fbreach: 'Your Funded Account Was Closed', payok: 'Payout Approved', paysent: 'Payout Sent', payhold: 'Payout On Hold', paydeny: 'Payout Not Approved', inactive2: 'Account Closing for Inactivity' };
const FOOTER = 'Turn these alerts off in Settings › Profile › Discord Alerts.';
// Overridable in tests: the clock
const A = { now: () => new Date() };

// ---------- the trader's switches ----------
const prefsOf = (s) => ((s && typeof s.dcAlerts === 'object' && s.dcAlerts) || {});
const wants = (s, type) => prefsOf(s)[type] !== false;
// The end of the back-off, or null when not backed off
function blockedUntil(s, now = A.now()) {
  const at = s && s.dcDmBlocked ? new Date(s.dcDmBlocked) : null; if (!at || isNaN(at)) return null;
  const until = new Date(at.getTime() + BLOCK_DAYS * 86400e3); return until > now ? until : null;
}
// Linked, real traders who can get a DM. Banned traders and anyone Discord says left the server are skipped.
const TARGET = `u.discord_id IS NOT NULL AND u.discord_left_at IS NULL AND u.role='trader' AND u.status <> 'banned' AND ${DC.REAL_USER}`;
const target = (uid) => db.one(`SELECT u.id, u.tid, u.first, u.discord_id, u.settings FROM users u WHERE u.id=$1 AND ${TARGET}`, [uid]);
// The email's {first_name}, as mail.sendT fills it (mail.t adds it after onMail is called), so an edited line using it is kept
const firstName = (u) => require('./util').safeName(u && u.first) || 'there';

// ---------- the message ----------
// Merge values go in as plain text: Discord formatting characters are escaped (< too, so a value can never form a mention or a
// timestamp tag). lineSafe: a line that starts with a heading, quote or list mark (#, >, -, *, +, or "1.") is escaped there too.
const md = (v) => String(v).replace(/([\\*_~`|<>[\]])/g, '\\$1');
const lineSafe = (l) => String(l).replace(/^(\s*)([#>*+-])/, '$1\\$2').replace(/^(\s*\d+)\.(?=\s)/, '$1\\.');
// One line of the email with its values, or '' when any value it needs is missing (never a line with a gap or a made-up figure)
function fill(t, vars) {
  if (t == null) return ''; let gap = false;
  const out = String(t).replace(/\{(\w+)\}/g, (m, k) => { const v = Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : null; if (v == null || String(v).trim() === '') { gap = true; return ''; } return md(String(v).trim()); });
  return gap ? '' : out.replace(/\s+/g, ' ').trim();
}
const sentence = (s) => (s && !/[.!?…]$/.test(s) ? s + '.' : s);
const cap1 = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
function partOf(e, part, vars) {
  if (part === 's') return cap1(sentence(fill(e.s, vars)));
  if (part === 'p') return sentence(fill(e.p, vars));
  if (part === 'al') return Array.isArray(e.al) ? sentence(fill(e.al[1], vars)) : '';
  if (part === 'b') return sentence(fill([].concat(e.b || [])[0], vars));
  if (part === 'st0') { const st = Array.isArray(e.st) && Array.isArray(e.st[0]) ? fill(e.st[0][0], vars) : ''; return st ? `Next: ${sentence(st)}` : ''; }
  return '';
}
// The dashboard address: the email's own link when it is on this site, otherwise the dashboard
function linkOf(vars) {
  const base = String(require('./auth').BASE() || '').replace(/\/+$/, ''); const u = String((vars && vars.url) || '');
  return base && /^https?:\/\//.test(u) && u.startsWith(base + '/') && !/[\s<>]/.test(u) ? u : DC.appUrl('/');
}
// The DM for one email (pure apart from the template lookup): an embed, or null when the email has no template
// e: the email template (mail.tplOf), so edits saved on the Emails board are used
function messageOf(key, vars, e, opt = {}) {
  const parts = PARTS[key] || PARTS_MORE[key]; if (!e || !parts) return null; vars = vars || {};
  const lines = parts.map((p) => partOf(e, p, vars)).filter(Boolean).map(lineSafe); if (!lines.length) return null;
  const url = opt.url || linkOf(vars); const cta = String(e.cta || 'Open Dashboard').trim() || 'Open Dashboard';
  const acct = /^[A-Za-z0-9-]{1,40}$/.test(String(vars.account || '')) ? String(vars.account) : '';
  const title = (opt.prefix || '') + (String(e.n || '').trim() || TITLE[key]);
  return DC.embed({ title, url, description: (opt.lead ? opt.lead + '\n' : '') + lines.join('\n') + `\n\n[${cta}](${url})`, fields: acct ? [{ name: 'Account', value: acct, inline: true }] : undefined, footer: { text: FOOTER }, timestamp: A.now().toISOString() });
}
async function template(key) { const M = require('./mail'); return M.tplOf(await M.cfg(), key); }
// The claim's unit: the account when the email names one, otherwise the trader
const unitOf = (key, uid, vars) => (TYPE_OF[key] !== 'kyc' && /^[A-Za-z0-9-]{1,40}$/.test(String((vars || {}).account || '')) ? String(vars.account) : 'u' + uid);
const dayKey = (key, unit) => `dc:al:${key}:${unit}:${DC.etDay(A.now())}`;
// A payout email's own payout: the payout code (payout, payout_id), or for paysent its ref (provider reference, else the code)
function payoutOf(key, vars) {
  if (TYPE_OF[key] !== 'payout' || !vars) return '';
  const v = [vars.payout, vars.payout_id, key === 'paysent' ? vars.ref : null].find((x) => x != null && String(x).trim() !== '');
  return v != null && /^[A-Za-z0-9_.:-]{1,80}$/.test(String(v).trim()) ? String(v).trim() : '';
}
// The once claim for one email: per payout when it names one, otherwise per account (or trader) and ET day
const claimOf = (key, uid, vars) => { const po = payoutOf(key, vars); return po ? `dc:al:${key}:p${po}` : dayKey(key, unitOf(key, uid, vars)); };

// ---------- sending ----------
// Claims every key in order (all or none), sends, and settles the claims. Returns 'sent', 'dup', 'blocked' or 'failed'.
async function deliver(u, keys, msg, what, extra) {
  const got = [];
  for (const k of keys) { if (!(await DC.D.claim(k))) { for (const g of got) await DC.D.release(g).catch(() => {}); return 'dup'; } got.push(k); }
  try { await DC.dm(u.discord_id, Object.assign({ embeds: [msg] }, extra || {})); } catch (e) {
    if (e instanceof DC.DiscordError && e.code === 50007) { await block(u, what); return 'blocked'; }
    if (DC.retryable(e)) for (const g of got) await DC.D.release(g).catch(() => {});
    DC.failed('Discord alert', e); return 'failed';
  }
  // Sent: the claims stay whatever happens next
  Promise.resolve().then(() => require('./integrations').seen('discord', true)).catch(() => {});
  if (u.id && u.settings && u.settings.dcDmBlocked) await db.q("UPDATE users SET settings = settings - 'dcDmBlocked' WHERE id=$1", [u.id]).catch((e) => console.error('[discord] alerts unblock', e.message));
  return 'sent';
}
// Discord can't DM them: no DMs for 7 days, shown in Settings, and in the audit log
async function block(u, what) {
  const at = A.now();
  if (!u.id) return;
  await db.q("UPDATE users SET settings = COALESCE(settings,'{}'::jsonb) || jsonb_build_object('dcDmBlocked', $2::text) WHERE id=$1", [u.id, at.toISOString()]);
  await require('./core').audit(null, 'discord.alerts.blocked', u.tid, { alert: what, until: new Date(at.getTime() + BLOCK_DAYS * 86400e3).toISOString() });
}
// mail.t() sent one of the alert emails (discord.js has already checked the key, a real trader, and that the bot is set up)
async function onMail(key, uid, vars) {
  const type = TYPE_OF[key]; if (!type) return 'skip';
  const u = await target(uid); if (!u) return 'skip';
  if (!wants(u.settings, type)) return 'off';
  if (blockedUntil(u.settings)) return 'blocked';
  const msg = messageOf(key, Object.assign({ first_name: firstName(u) }, vars), await template(key)); if (!msg) return 'skip';
  return deliver(u, [claimOf(key, uid, vars)], msg, key);
}

// ---------- the KYC reminder (every 15 minutes) ----------
// Traders still unverified (kyc_status none: never started, or asked to try again) whose first account that is still open became
// eligible for a payout (automations.js, auto_sent eligible:<account>) 3 to 14 days ago, and not before the bot was set up. Traders
// who switched KYC alerts off, or are backed off ($1 is now; dcDmBlocked is always an ISO time written by block()), are left out here,
// before the LIMIT.
const KYC_DUE = `SELECT u.id, u.tid, u.first, u.discord_id, u.settings, min(s.at) AS at FROM auto_sent s JOIN accounts a ON s.key = 'eligible:' || a.id JOIN users u ON u.id = a.user_id
  WHERE s.key LIKE 'eligible:%' AND a.kind='funded' AND a.comp IS NULL AND a.phase IN ('active','review') AND u.kyc_status='none' AND ${TARGET}
    AND NOT EXISTS (SELECT 1 FROM auto_sent r WHERE r.key = 'dc:al:kycrem:' || u.id)
    AND COALESCE(u.settings->'dcAlerts'->>'kyc','') <> 'false'
    AND NOT (COALESCE(u.settings->>'dcDmBlocked','') ~ '^\\d{4}-\\d{2}-\\d{2}T' AND (u.settings->>'dcDmBlocked')::timestamptz > $1::timestamptz - make_interval(days => ${BLOCK_DAYS}))
  GROUP BY u.id HAVING min(s.at) <= $1::timestamptz - make_interval(days => ${REMIND_DAYS}) AND min(s.at) > $1::timestamptz - make_interval(days => ${REMIND_WINDOW_DAYS}) AND min(s.at) >= $2::timestamptz
  ORDER BY min(s.at) LIMIT 200`;
async function kycTick() {
  const now = A.now(); let n = 0, tries = 0; let e = null;
  for (const u of await db.all(KYC_DUE, [now.toISOString(), (await DC.since()).toISOString()])) {
    if (tries >= REMIND_PER_TICK) break;
    if (!wants(u.settings, 'kyc') || blockedUntil(u.settings, now)) continue;
    if (!e) { e = await template('kyc'); if (!e) return 0; }
    const msg = messageOf('kyc', { first_name: firstName(u) }, e, { prefix: 'Reminder: ', url: DC.appUrl('/settings?tab=identity') }); if (!msg) return 0;
    if (tries++) await DC.D.sleep(1000);
    const r = await deliver(u, ['dc:al:kycrem:' + u.id, dayKey('kyc', 'u' + u.id)], msg, 'kycremind');
    if (r === 'sent') n++;
    if (r === 'failed') break;
  }
  return n;
}

// ---------- phase 3 (every 15 minutes): payout window, inactivity, evaluation ended, welcome series ----------
const MORE_PER_TICK = 20;
const IDLE_WINDOW_H = 48;
const EVALEND_AFTER_H = 2, EVALEND_WINDOW_H = 48;
// Welcome DMs: days after joining (from, up to)
const WELCOME = [{ n: 1, from: 1, to: 3 }, { n: 3, from: 3, to: 7 }];
const WELCOME_PAGES = 10, PAGE = 1000;
const SNOWFLAKE = /^\d{17,20}$/;
const ACCT = /^[A-Za-z0-9-]{1,40}$/;
const isAcct = (v) => typeof v === 'string' && ACCT.test(v);
// The switch and the back-off in SQL ($1 is now), as in KYC_DUE
const SWITCH_SQL = (t) => `COALESCE(u.settings->'dcAlerts'->>'${t}','') <> 'false'`;
const NOT_BLOCKED_SQL = `NOT (COALESCE(u.settings->>'dcDmBlocked','') ~ '^\\d{4}-\\d{2}-\\d{2}T' AND (u.settings->>'dcDmBlocked')::timestamptz > $1::timestamptz - make_interval(days => ${BLOCK_DAYS}))`;
// One budget shared by the steps of one tick: at most max DMs tried, a second apart; a step that could not reach Discord stops the rest
function pacer(max) {
  let tries = 0; const p = { dead: false, left: () => !p.dead && tries < max, next: async () => { if (tries++) await DC.D.sleep(1000); } };
  return p;
}
const stamp = () => A.now().toISOString();

// Payout window open. The accounts that could have a new window: funded, open, not competitions, of real active traders, whose
// window (payout_count) has no claim yet.
const PAY_ACCTS = `SELECT a.* FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.kind='funded' AND a.phase='active' AND a.comp IS NULL
  AND u.role='trader' AND u.status='active' AND ${DC.REAL_USER}
  AND NOT EXISTS (SELECT 1 FROM auto_sent s WHERE s.key = 'dc:al:paywin:' || a.id || ':' || a.payout_count) ORDER BY a.id`;
const payKey = (a) => `dc:al:paywin:${a.id}:${Number(a.payout_count) || 0}`;
// The accounts among these that can request a payout now, with their quote (the dashboard's own check, trader.js acctView)
async function eligibleNow(accts) {
  if (!accts.length) return [];
  const core = require('./core'); const R = require('./rules'); const cat = await core.catalog();
  const open = await db.all('SELECT account_id, status, gross FROM payouts WHERE account_id = ANY($1) AND status = ANY($2)', [accts.map((a) => a.id), core.OPEN_PAY]);
  const cbs = await db.all("SELECT id, user_id, meta FROM orders WHERE user_id = ANY($1) AND meta ? 'chargeback'", [[...new Set(accts.map((a) => a.user_id))]]);
  const out = []; await require('./trade/bridge').preload(accts);
  for (const a of accts) {
    try {
      const opn = open.filter((x) => x.account_id === a.id); const stop = R.payoutStop(a, R.cbFor(a, cbs.filter((o) => o.user_id === a.user_id)));
      const q = R.payoutQuote(cat, a, { pending: opn.some((x) => x.status !== 'failed'), failed: opn.some((x) => x.status === 'failed'), held: opn.reduce((t, x) => t + Number(x.gross), 0), stop });
      if (q.ok) out.push({ a, q });
    } catch (e) { console.error('[discord] payout window', a.id, e.message); }
  }
  return out;
}
function payMessage(a, q) {
  const { money } = require('./util'); const url = DC.appUrl('/payouts'); const id = md(a.id);
  return DC.embed({ title: 'Payout Window Open', url, description: `${id} can request a payout now. Up to ${money(q.max)} is available at your ${Number(q.split)}% split.\n\n[Request Payout](${url})`,
    fields: [{ name: 'Account', value: id, inline: true }], footer: { text: FOOTER }, timestamp: stamp() });
}
async function payWindows(pace) {
  const list = await eligibleNow((await db.all(PAY_ACCTS)).filter((a) => isAcct(a.id)));
  // The first run: every window already open is claimed without a DM
  if (await DC.D.claim('dc:al:paywin:seed')) {
    try { for (const { a } of list) await DC.D.claim(payKey(a)); } catch (e) { await DC.D.release('dc:al:paywin:seed').catch(() => {}); throw e; }
    return 0;
  }
  if (!list.length) return 0;
  const users = new Map((await db.all(`SELECT u.id, u.tid, u.first, u.discord_id, u.settings, (${TARGET}) AS dm FROM users u WHERE u.id = ANY($1)`, [[...new Set(list.map((x) => x.a.user_id))]])).map((u) => [u.id, u]));
  let n = 0;
  for (const { a, q } of list) {
    const u = users.get(a.user_id); const key = payKey(a);
    // Nobody to tell now: the window is used up quietly
    if (!u || !u.dm || !wants(u.settings, 'paywin') || blockedUntil(u.settings)) { await DC.D.claim(key); continue; }
    if (!pace.left()) break;
    await pace.next();
    const r = await deliver(u, [key], payMessage(a, q), 'paywin');
    if (r === 'sent') n++; if (r === 'failed') { pace.dead = true; break; }
  }
  return n;
}

// Inactivity warning: automations.js warned (idlewarn:<account>:<day of the last activity>) in the last 48 hours
const IDLE_DUE = `SELECT split_part(s.key, ':', 2) AS acct, split_part(s.key, ':', 3) AS day, u.id, u.tid, u.first, u.discord_id, u.settings FROM auto_sent s
  JOIN accounts a ON a.id = split_part(s.key, ':', 2) JOIN users u ON u.id = a.user_id
  WHERE s.key LIKE 'idlewarn:%' AND s.at > $1::timestamptz - make_interval(hours => ${IDLE_WINDOW_H}) AND s.at >= $2::timestamptz AND a.phase='active' AND a.comp IS NULL
    AND ${TARGET} AND ${SWITCH_SQL('idle')} AND ${NOT_BLOCKED_SQL}
    AND NOT EXISTS (SELECT 1 FROM auto_sent d WHERE d.key = 'dc:al:idle:' || split_part(s.key, ':', 2) || ':' || split_part(s.key, ':', 3))
  ORDER BY s.at LIMIT 200`;
// The first run: every warning of the last 48 hours (whoever it was for) is claimed without a DM
const IDLE_SEED = `SELECT split_part(key, ':', 2) AS acct, split_part(key, ':', 3) AS day FROM auto_sent WHERE key LIKE 'idlewarn:%' AND at > $1::timestamptz - make_interval(hours => ${IDLE_WINDOW_H})`;
// Claims seedKey once; the first time, claims each key of the rows and returns true (the caller sends nothing this run)
async function seeded(seedKey, sql, keyOf) {
  if (!(await DC.D.claim(seedKey))) return false;
  try { for (const r of await db.all(sql, [A.now().toISOString()])) { const k = keyOf(r); if (k) await DC.D.claim(k); } } catch (e) { await DC.D.release(seedKey).catch(() => {}); throw e; }
  return true;
}
async function idleWarnings(pace) {
  if (await seeded('dc:al:idle:seed', IDLE_SEED, (r) => (isAcct(r.acct) && /^\d{4}-\d{2}-\d{2}$/.test(String(r.day)) ? `dc:al:idle:${r.acct}:${r.day}` : null))) return 0;
  const now = A.now(); const rows = (await db.all(IDLE_DUE, [now.toISOString(), (await DC.since()).toISOString()])).filter((r) => isAcct(r.acct) && /^\d{4}-\d{2}-\d{2}$/.test(String(r.day)));
  if (!rows.length) return 0;
  const R = require('./rules'); const cat = await require('./core').catalog(); const lastActive = require('./automations').lastActive;
  const accts = new Map((await db.all('SELECT * FROM accounts WHERE id = ANY($1)', [rows.map((r) => r.acct)])).map((a) => [a.id, a]));
  let n = 0, e = null;
  for (const u of rows) {
    const a = accts.get(u.acct); if (!a || a.phase !== 'active') continue;
    if (!wants(u.settings, 'idle') || blockedUntil(u.settings, now)) continue;
    // Still the stretch that was warned about (no trade since), and the plan's rule still closes it
    const last = lastActive(a); if (last.toISOString().slice(0, 10) !== u.day) continue;
    const r = R.rulesFor(cat, a); if (!(r.inactivity > 0)) continue;
    const idle = (now - last) / 864e5; if (idle >= r.inactivity) continue;
    if (!e) { e = await template('inactive2'); if (!e) return n; }
    const vars = Object.assign({ first_name: firstName(u), account: a.id }, require('./fills').idleVars(r.inactivity, idle, now));
    const msg = messageOf('inactive2', vars, e, { url: DC.appUrl('/account?acct=' + encodeURIComponent(a.id)) }); if (!msg) continue;
    if (!pace.left()) break;
    await pace.next();
    const res = await deliver(u, [`dc:al:idle:${a.id}:${u.day}`], msg, 'idle');
    if (res === 'sent') n++; if (res === 'failed') { pace.dead = true; break; }
  }
  return n;
}

// Evaluation ended: failed evaluations 2 to 48 hours ago (not competitions, not closed by staff), not before the bot was set up
const EVALEND_DUE = `SELECT a.id AS acct, a.size, u.id, u.tid, u.first, u.discord_id, u.settings FROM accounts a JOIN users u ON u.id = a.user_id
  WHERE a.kind='evaluation' AND a.phase='breached' AND a.comp IS NULL AND a.breached_at IS NOT NULL
    AND a.breached_at <= $1::timestamptz - make_interval(hours => ${EVALEND_AFTER_H}) AND a.breached_at > $1::timestamptz - make_interval(hours => ${EVALEND_WINDOW_H}) AND a.breached_at >= $2::timestamptz
    AND COALESCE(a.sim->>'staffClosed','') IN ('', 'false') AND ${TARGET} AND ${SWITCH_SQL('evalend')} AND ${NOT_BLOCKED_SQL}
    AND NOT EXISTS (SELECT 1 FROM auto_sent d WHERE d.key = 'dc:al:evalend:' || a.id)
  ORDER BY a.breached_at LIMIT 200`;
// Education on (the dashboard's flag, as trader.js reads it)
const eduOn = async () => ((((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}).education !== false);
function evalEndMessage(u, row, edu) {
  const url = edu ? DC.appUrl('/education') : DC.appUrl('/'); const size = Number(row.size) > 0 ? DC.K(row.size) + ' ' : '';
  const lines = [`Hi ${md(firstName(u))}. Your ${size}evaluation ${md(row.acct)} has ended.`, 'That is a hard day, and it is part of learning to trade. Take the time you need.'];
  if (edu) lines.push('When you are ready, Education in your dashboard has lessons on trading within the rules.');
  lines.push('Your trade history stays on your dashboard if you want to look back at what happened.');
  return DC.embed({ title: 'Your Evaluation Has Ended', url, description: lines.join('\n') + `\n\n[${edu ? 'Open Education' : 'Open Dashboard'}](${url})`,
    fields: [{ name: 'Account', value: md(row.acct), inline: true }], footer: { text: FOOTER }, timestamp: stamp() });
}
// The first run: every evaluation that failed in the last 48 hours (up to now, whoever it was) is claimed without a DM
const EVALEND_SEED = `SELECT a.id AS acct FROM accounts a WHERE a.kind='evaluation' AND a.phase='breached' AND a.breached_at > $1::timestamptz - make_interval(hours => ${EVALEND_WINDOW_H})`;
async function evalEnded(pace) {
  if (await seeded('dc:al:evalend:seed', EVALEND_SEED, (r) => (isAcct(r.acct) ? 'dc:al:evalend:' + r.acct : null))) return 0;
  const now = A.now(); const rows = (await db.all(EVALEND_DUE, [now.toISOString(), (await DC.since()).toISOString()])).filter((r) => isAcct(r.acct));
  if (!rows.length) return 0;
  const edu = await eduOn(); let n = 0;
  for (const u of rows) {
    if (!wants(u.settings, 'evalend') || blockedUntil(u.settings, now)) continue;
    if (!pace.left()) break;
    await pace.next();
    const r = await deliver(u, ['dc:al:evalend:' + u.acct, dayKey('evalend', 'u' + u.id)], evalEndMessage(u, u, edu), 'evalend');
    if (r === 'sent') n++; if (r === 'failed') { pace.dead = true; break; }
  }
  return n;
}

// Welcome series (no Settings switch: these members have no linked account)
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v || null;
const kvSet = (k, v) => db.q("INSERT INTO kv(k,v) VALUES($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now()", [k, JSON.stringify(v)]);
const welcomeKey = (n, id) => `dc:al:welcome${n}:${DC.idKey(id)}`;
function welcomeMessage(n) {
  const url = DC.settingsUrl(); const how = 'Open Settings › Profile in your dashboard and click Link Discord, or type /link in the server.';
  if (n === 1) return DC.embed({ title: 'Welcome to the FundedSky Community', url, description: `Thanks for joining the FundedSky Discord.\nIf you have a FundedSky account, link it to get your Evaluation or Funded Trader role and private alerts about your accounts. ${how}\n\n[Link My Account](${url})`,
    footer: { text: 'This is 1 of 2 welcome messages: one more message comes in a couple of days.' }, timestamp: stamp() });
  return DC.embed({ title: 'Link Your FundedSky Account', url, description: `A quick reminder from FundedSky: linking your account gives you your trader role and private alerts about your max loss, payouts and more. ${how}\n\n[Link My Account](${url})`,
    footer: { text: 'This is our last welcome message. We won\'t send more.' }, timestamp: stamp() });
}
// Where the member list read stopped (the last member's Discord id), per server, in memory only: no Discord id is stored between
// runs. A restart starts the list again from the top; the claims keep anyone from a second DM.
const cursor = new Map();
// The members due a welcome DM, from one run of the member list: [{ id, n }]
async function welcomeDue(c) {
  const now = A.now(); let st = (await kvGet('dc.alerts.welcome')) || {};
  // The first run only notes the time: members already in the server are never swept up
  if (!st.since || isNaN(Date.parse(st.since))) { await kvSet('dc.alerts.welcome', { since: now.toISOString() }); return []; }
  const since = new Date(st.since); const g = String(c.guildId); let after = /^\d{1,20}$/.test(String(cursor.get(g) || '')) ? cursor.get(g) : '0';
  const mods = [DC.role(c, 'moderator'), SNOWFLAKE.test(String(c.role_admin || '')) ? String(c.role_admin) : ''].filter(Boolean);
  const self = String(c.clientId || ''); const due = []; let pages = 0, done = false, last = after;
  while (pages < WELCOME_PAGES) {
    let list;
    try { list = await DC.call('GET', `/guilds/${c.guildId}/members?limit=${PAGE}&after=${after}`, { token: c.botToken }); }
    catch (e) {
      // 403: the Server Members intent is off (dc_safety.js posts the Mod Log note about it)
      if (!(e && e.status === 403)) DC.failed('Welcome member list', e);
      return [];
    }
    list = Array.isArray(list) ? list : []; pages++;
    for (const m of list) {
      const u = (m && m.user) || {}; const id = String(u.id || ''); if (!SNOWFLAKE.test(id)) continue; last = id;
      if (u.bot || u.system || id === self || (Array.isArray(m.roles) && mods.some((r) => m.roles.includes(r)))) continue;
      const j = new Date(m.joined_at); if (isNaN(j) || j < since) continue;
      const age = (now - j) / 864e5; const w = WELCOME.find((x) => age >= x.from && age < x.to); if (w) due.push({ id, n: w.n });
    }
    if (list.length < PAGE) { done = true; break; }
    after = last;
  }
  cursor.set(g, done ? '0' : last);
  // Older versions kept the cursor in kv: drop it
  if ('after' in st) await kvSet('dc.alerts.welcome', { since: st.since });
  if (!due.length) return [];
  // Anyone linked now, or who ever linked (their discord.link entries; after a data deletion the keyed hash), is left out
  const ids = due.map((d) => d.id); const keys = ids.map((x) => DC.idKey(x));
  const linked = new Set((await db.all('SELECT discord_id FROM users WHERE discord_id = ANY($1)', [ids])).map((r) => String(r.discord_id)));
  for (const r of await db.all("SELECT meta->>'discord' AS d, meta->>'dkey' AS k FROM audit WHERE action='discord.link' AND (meta->>'discord' = ANY($1::text[]) OR meta->>'dkey' = ANY($2::text[]))", [ids, keys])) {
    if (r.d) linked.add(String(r.d)); if (r.k) { const i = keys.indexOf(r.k); if (i >= 0) linked.add(ids[i]); }
  }
  const sent = new Set((await db.all('SELECT key FROM auto_sent WHERE key = ANY($1)', [due.map((d) => welcomeKey(d.n, d.id))])).map((r) => r.key));
  return due.filter((d) => !linked.has(d.id) && !sent.has(welcomeKey(d.n, d.id)));
}
async function welcome(c, pace) {
  if (!c || !SNOWFLAKE.test(String(c.guildId || ''))) return 0;
  let n = 0;
  for (const d of await welcomeDue(c)) {
    if (!pace.left()) break;
    const k = welcomeKey(d.n, d.id); if (!(await DC.D.claim(k))) continue;
    await pace.next();
    try { await DC.dm(d.id, { embeds: [welcomeMessage(d.n)] }); n++; Promise.resolve().then(() => require('./integrations').seen('discord', true)).catch(() => {}); }
    catch (e) {
      // DMs closed: no second try on day 3 either
      if (e instanceof DC.DiscordError && e.code === 50007) { if (d.n === 1) await DC.D.claim(welcomeKey(3, d.id)).catch(() => {}); continue; }
      if (DC.retryable(e)) await DC.D.release(k).catch(() => {});
      DC.failed('Discord welcome', e); pace.dead = true; break;
    }
  }
  return n;
}

// Every 15 minutes: the KYC reminder, then the phase 3 DMs (the most urgent first), each step on its own
async function tick(c) {
  let n = await kycTick(); const pace = pacer(MORE_PER_TICK);
  for (const [name, fn] of [['idle', () => idleWarnings(pace)], ['paywin', () => payWindows(pace)], ['evalend', () => evalEnded(pace)], ['welcome', () => welcome(c, pace)]]) {
    try { n += (await fn()) || 0; } catch (e) { console.error('[discord] alerts ' + name, e.message); }
  }
  return n;
}

// ---------- Settings ----------
// The dashboard's DISCORD.x.alerts: each switch, and when DMs are backed off until. Linked traders only.
async function forTrader(u) {
  if (!u || !u.discord_id) return null;
  const s = ((await db.one('SELECT settings FROM users WHERE id=$1', [u.id])) || {}).settings || {};
  const until = blockedUntil(s);
  return { types: Object.fromEntries(TYPE_KEYS.map((t) => [t, wants(s, t)])), blocked: !!until, until: until ? until.toISOString() : null };
}
// POST /api/discord/x/alerts/set { type, on }: one switch. Only a change is saved and audited.
async function setAlert(user, input) {
  const { bad } = require('./util'); const type = String((input && input.type) || ''); const on = input && input.on;
  if (!TYPE_KEYS.includes(type)) bad('Choose one of the Discord alerts.');
  if (typeof on !== 'boolean') bad('Choose on or off.');
  const u = await db.one('SELECT id, tid, discord_id, settings FROM users WHERE id=$1', [user.id]); if (!u || !u.discord_id) bad('Link your Discord account first.');
  const was = wants(u.settings, type);
  if (was !== on) {
    // Only opt-outs are kept: on removes the key, off stores false
    await db.q(`UPDATE users SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{dcAlerts}', CASE WHEN $3 THEN COALESCE(settings->'dcAlerts','{}'::jsonb) - $2::text ELSE COALESCE(settings->'dcAlerts','{}'::jsonb) || jsonb_build_object($2::text, false) END) WHERE id=$1`, [u.id, type, on]);
    await require('./core').audit(user.id, 'discord.alerts', u.tid, { type, from: was, to: on });
  }
  return { ok: true, type, on };
}

module.exports = {
  onMail: (key, uid, vars) => onMail(key, uid, vars).then(() => undefined),
  tick,
  forTrader,
  // A re-link may come after the trader allowed DMs again: try again at the next alert
  onLink: async (uid) => { await db.q("UPDATE users SET settings = settings - 'dcDmBlocked' WHERE id=$1 AND settings ? 'dcDmBlocked'", [uid]); },
  // Personal data deleted: the switches and the back-off go (the auto_sent claims hold only account and user ids)
  forget: async (uid) => { if (uid) await db.q("UPDATE users SET settings = settings - 'dcAlerts' - 'dcDmBlocked' WHERE id=$1", [uid]); },
  traderActions: { set: { method: 'POST', run: (user, input) => setAlert(user, input) } },
  // Tests only
  _t: { TYPES, TYPE_OF, PARTS, A, wants, blockedUntil, messageOf, fill, unitOf, dayKey, claimOf, md, lineSafe, onMail, deliver, setAlert, KYC_DUE, linkOf,
    MORE, TYPE_KEYS, kycTick, pacer, PAY_ACCTS, payKey, eligibleNow, payMessage, payWindows, IDLE_DUE, IDLE_SEED, idleWarnings, EVALEND_DUE, EVALEND_SEED, evalEndMessage, evalEnded, welcomeMessage, welcomeDue, welcomeKey, welcome, WELCOME, cursor }
};

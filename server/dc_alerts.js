// Discord bot plugin (dc_alerts): DM alerts. Built in lane dc-alerts. Plugin interface: server/discord.js section 6.
//
// What goes out. The alert emails (discord.js MAIL_KEYS) are offered to onMail as mail.t() sends them; each becomes one short DM: the
// email's own name as the title (Title Case), its subject and one line of its text with the same merge values (nothing else is
// filled in, and a line whose value is missing is left out), the account, and a link to the dashboard. Thresholds are the email's:
// sim.js sends ddwarn within 20% of the max loss and dailywarn at 80% of the daily limit; this file only forwards them.
//   Type (switch)  Emails
//   dd             ddwarn, dailywarn          near drawdown and daily loss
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
const db = require('./db');
const DC = require('./discord');

const TYPES = { dd: ['ddwarn', 'dailywarn'], pass: ['passed'], breach: ['breach', 'fbreach'], payout: ['payok', 'paysent', 'payhold', 'paydeny'], kyc: ['kyc', 'kycmore'], followup: [] };
const TYPE_KEYS = Object.keys(TYPES);
const TYPE_OF = {}; for (const [t, ks] of Object.entries(TYPES)) for (const k of ks) TYPE_OF[k] = t;
const BLOCK_DAYS = 7;
const REMIND_DAYS = 3;
// A reminder is only sent for eligibility from the last 14 days (never a sweep of old accounts when this first goes live)
const REMIND_WINDOW_DAYS = 14;
const REMIND_PER_TICK = 20;
// The parts of each email used in the DM: s subject, p preview line, al the highlighted line, b the first paragraph, st0 the first step
const PARTS = { kyc: ['s', 'p'], kycmore: ['s'], passed: ['s', 'st0'], ddwarn: ['s', 'al'], dailywarn: ['s', 'al'], breach: ['s', 'b'], fbreach: ['s', 'b'],
  payok: ['s', 'p'], paysent: ['s', 'p'], payhold: ['s', 'p'], paydeny: ['s', 'p', 'al'] };
// Used only if the email has no name of its own
const TITLE = { kyc: 'Verify Your Identity', kycmore: 'We Need One More Document', passed: 'You Passed', ddwarn: 'Close to Your Max Drawdown', dailywarn: 'Close to Your Daily Loss Limit',
  breach: 'Your Account Was Closed', fbreach: 'Your Funded Account Was Closed', payok: 'Payout Approved', paysent: 'Payout Sent', payhold: 'Payout On Hold', paydeny: 'Payout Not Approved' };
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
  if (!e || !PARTS[key]) return null; vars = vars || {};
  const lines = PARTS[key].map((p) => partOf(e, p, vars)).filter(Boolean).map(lineSafe); if (!lines.length) return null;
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
async function tick() {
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
  _t: { TYPES, TYPE_OF, PARTS, A, wants, blockedUntil, messageOf, fill, unitOf, dayKey, claimOf, md, lineSafe, onMail, deliver, setAlert, KYC_DUE, linkOf }
};

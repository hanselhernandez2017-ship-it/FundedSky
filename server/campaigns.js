// Scheduled marketing email campaigns (Back Office › Emails › Campaigns).
//
// A campaign is one marketing email (subject, preview text and a simple structured body) sent at a set New York time to an
// audience of people who agreed to marketing. Staff create it as a draft, schedule it, and the automations run (and a one-minute
// campaign tick) sends it once it is due. Marketing can load a whole calendar from a JSON file: imports are always drafts.
//
// Who counts as agreeing to marketing (the same switches the rest of the app uses):
// - someone with an account: users.settings.nMkt is true (ticked at sign-up, by joining the list with the popup, or in Settings;
//   set false by any unsubscribe link and by a Stop Marketing request). Their account must be an active trader account (not
//   suspended or banned) with a confirmed email, or the address must also be on the email list with consent. Their account's switch wins over
//   the list, so turning marketing off in Settings stops campaigns even if the list row was never unsubscribed.
// - someone on the email list without an account: their newsletter row has a consent_at (ticked the box in the popup, as
//   maillist.onVerified asks) and no unsub_at. Footer and blog sign-ups without consent_at are left out for now (owner to decide).
// Always left out: addresses on the Suppression List (bounced, spam reports, added by staff), demo, mock and test addresses
// (*.test, example.com and the other reserved domains, settings.mock), staff accounts, and, while the Sending Rules say so,
// traders whose account closed in the last 24 hours.
//
// Sending: each address gets a campaign once. A row in campaign_sends (campaign id + lowercased address) is written before the
// email is queued, and the outbox id after. One sender at a time (kv campaigns.running, like automations.running), and each
// campaign is claimed by the sender working on it. A sender that crashes between the two writes leaves a row without an outbox id;
// the next sender looks for that email in the outbox and clears the row only when it is not there, so nobody gets it twice.
// Sends are throttled (CAMPAIGN_RATE emails a second while Resend is connected; default 2, Resend's default limit) and each run
// stops after CAMPAIGN_BUDGET_MIN minutes, leaving the campaign in Sending for the next run. People are loaded one batch at a
// time and the Sending Rules, footer address and promo are checked before every batch, so an unsubscribe, a suppression, Pause
// All Marketing or a promo that ends part way through takes effect within one batch. The claim is refreshed (and Cancel seen)
// before every single send.
const db = require('./db');
const { bad, clean, bizDate, safeName } = require('./util');

const ET = 'America/New_York';
const AUDIENCES = { subscribers: 'All Marketing Subscribers', neverbought: 'Never Bought', traders: 'Traders With an Account' };
const TEMPLATES = { standard: 'Standard Campaign' };
const STATUS = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Cancelled', failed: 'Failed', held: 'Held: Promo Not Live' };
const MERGE = { first_name: 'First name (or "there")', code: 'The linked promo code', pct: 'The promo discount, like 30%' };
// demo, mock and test addresses: reserved domains that never reach a person
// links in campaign emails: FundedSky pages only (https, fundedsky.com or a subdomain)
const FS_URL = /^https:\/\/([a-z0-9-]+\.)*fundedsky\.com([/?#][^\s"'<>\\]*)?$/i;
const TEST_RE = '@(.+\\.)?(test|example|invalid|localhost)$|@(.+\\.)?example\\.(com|org|net)$';
const BATCH = 50;
const RATE = () => Math.max(0.2, Number(process.env.CAMPAIGN_RATE) || 2);
const BUDGET_MS = () => Math.max(1, Number(process.env.CAMPAIGN_BUDGET_MIN) || 10) * 60e3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- New York time ----------
const PF = new Intl.DateTimeFormat('en-US', { timeZone: ET, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const wall = (d) => { const p = {}; PF.formatToParts(d).forEach((x) => { p[x.type] = x.value; }); return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute }; };
// 'YYYY-MM-DDTHH:MM' as New York wall time (or a full ISO time with Z or an offset) to a Date; null when it is not a time
function etToDate(s) {
  const t = String(s == null ? '' : s).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(t)) { const d = new Date(t); return isNaN(d) ? null : d; }
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(t); if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number); const want = Date.UTC(y, mo - 1, d, h, mi); let at = want;
  for (let i = 0; i < 3; i++) { const w = wall(new Date(at)); const diff = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - want; if (!diff) break; at -= diff; }
  const w = wall(new Date(at));
  // Feb 30, 25:00, or the hour skipped when clocks go forward
  if (w.y !== y || w.mo !== mo || w.d !== d || w.h !== h || w.mi !== mi) return 'gap';
  return new Date(at);
}
const etInput = (d) => { if (!d) return ''; const w = wall(new Date(d)); const z = (n) => String(n).padStart(2, '0'); return `${w.y}-${z(w.mo)}-${z(w.d)}T${z(w.h)}:${z(w.mi)}`; };
const etLabel = (d) => (d ? new Date(d).toLocaleString('en-US', { timeZone: ET, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET' : '');

// ---------- promos ----------
const promoRow = (cat, code) => (cat.promos || []).find((x) => String(x.code || '').toUpperCase() === String(code || '').toUpperCase()) || null;
// Whether the catalog promo works at checkout at that moment (the same checks core.priceCart makes on the code: on, and inside its
// New York start and end days). at send time a fully used code counts as not live too.
async function promoLive(code, when, opt = {}) {
  // at send time the catalog is read fresh (not the 15-second cache), so a promo switched off a moment ago stops the next batch
  const cat = await require('./core').catalog(!!opt.used); const p = promoRow(cat, code);
  if (!p) return { ok: false, why: `The promo ${code} no longer exists in the catalog.` };
  if (p.active === false) return { ok: false, why: `The promo ${code} is switched off.`, p };
  const d = bizDate(when); const st = p.starts || p.start || ''; const en = p.ends || p.end || '';
  if (st && d < st) return { ok: false, why: `The promo ${code} starts on ${st}, after the send time.`, p };
  if (en && d > en) return { ok: false, why: `The promo ${code} ended on ${en}, before the send time.`, p };
  if (opt.used && Number(p.total) > 0) { const n = (await db.one("SELECT count(*)::int n FROM orders WHERE upper(promo)=$1 AND status='paid'", [String(p.code).toUpperCase()])).n; if (n >= Number(p.total)) return { ok: false, why: `The promo ${code} has been fully used.`, p }; }
  return { ok: true, p };
}
const pctOf = (p) => (p ? (p.vtype && p.vtype !== 'percent' ? '' : ((v) => (v === '' ? '' : v + '%'))(String(p.value != null ? p.value : p.pct != null ? p.pct : ''))) : '');

// ---------- checking what staff or an import file send ----------
const TXT = (v, n) => clean(typeof v === 'string' || typeof v === 'number' ? v : '', n);
// Checks one campaign. full: everything a send needs (scheduling, imports); otherwise only a name is required (a draft).
// Returns { v: the columns to save, errs: plain-English problems }.
async function check(x, full, cat) {
  const errs = []; const warns = []; const e = (m) => errs.push(m); x = x && typeof x === 'object' && !Array.isArray(x) ? x : {};
  const b0 = x.body && typeof x.body === 'object' && !Array.isArray(x.body) ? x.body : {};
  const offer = b0.offer && typeof b0.offer === 'object' ? b0.offer : {}; const cta = b0.cta && typeof b0.cta === 'object' ? b0.cta : {};
  const v = { name: TXT(x.name, 120), subject: TXT(x.subject, 150).replace(/\s+/g, ' '), preheader: TXT(x.preheader, 200).replace(/\s+/g, ' '), tpl: TXT(x.template || 'standard', 30),
    body: { headline: TXT(b0.headline, 150), intro: TXT(b0.intro, 4000), offer: { title: TXT(offer.title, 80), text: TXT(offer.text, 400) }, cta: { label: TXT(cta.label, 40), url: TXT(cta.url, 500) }, fine: TXT(b0.finePrint != null ? b0.finePrint : b0.fine, 1000), art: TXT(b0.art, 30) },
    audience: TXT(x.audience || 'subscribers', 30), promo: TXT(x.promo, 40).toUpperCase() || null, send_at: null };
  if (!own(ARTS, v.body.art)) e(`Unknown picture "${v.body.art}". Pick one from the Picture list.`);
  if (!v.body.art) delete v.body.art;
  if (!v.name) e('Give the campaign a name.');
  if (!TEMPLATES[v.tpl]) e(`Unknown template "${v.tpl}". Use ${Object.keys(TEMPLATES).join(', ')}.`);
  if (!AUDIENCES[v.audience]) e(`Unknown audience "${v.audience}". Use ${Object.keys(AUDIENCES).join(', ')}.`);
  if (x.sendAt != null && x.sendAt !== '') { const d = etToDate(x.sendAt); if (d === 'gap') e('That send time does not exist in New York (a date like Feb 30, or the hour skipped when clocks go forward).'); else if (!d) e('Write the send time as YYYY-MM-DDTHH:MM in New York time, like 2027-01-05T10:00.'); else v.send_at = d; }
  else if (full) e('Pick a send time.');
  if (full) { if (!v.subject) e('Add a subject.'); if (!v.body.headline) e('Add a headline.'); if (!v.body.intro) e('Add the intro text.'); }
  const { label, url } = v.body.cta;
  if (!!label !== !!url) e('Give the button both a label and a link, or leave both empty.');
  if (url && !(FS_URL.test(url) || /^\/(?!\/)[^\s"'<>\\]*$/.test(url))) e('The Button Link must be a FundedSky page: https://fundedsky.com/… (or a subdomain), or a path like /checkout.');
  if (v.promo) { if (!/^[A-Z0-9_-]{2,40}$/.test(v.promo)) e('A promo code has only letters, numbers, - and _.'); else if (!promoRow(cat, v.promo)) e(`Unknown promo code ${v.promo}. Add it in Plans and Catalog first.`); }
  // merge fields: only the ones every recipient has; {code} and {pct} need the linked promo
  const all = [v.subject, v.preheader, v.body.headline, v.body.intro, v.body.offer.title, v.body.offer.text, v.body.cta.label, v.body.fine].join('\n');
  const seen = new Set((all.match(/\{(\w+)\}/g) || []).map((t) => t.slice(1, -1)));
  seen.forEach((k) => { if (!MERGE[k]) e(`Unknown merge field {${k}}. Use ${Object.keys(MERGE).map((m) => '{' + m + '}').join(', ')}.`); else if ((k === 'code' || k === 'pct') && !v.promo) e(`{${k}} needs a linked promo code.`); });
  const pr = v.promo && promoRow(cat, v.promo);
  if (seen.has('pct') && pr && !pctOf(pr)) warns.push(`{pct} comes out empty: the promo ${v.promo} is not a percentage off. Write the discount out instead.`);
  return { v, errs, warns };
}

// ---------- audience ----------
// The people a campaign can go to right now, one row per address: email, uid (their account, if any), first, nid (email list row).
// skipFor: leave out addresses this campaign already went to.
async function audienceSql(aud, skipFor) {
  const rules = (await require('./mail').cfg()).rules;
  const W = [`c.email ~* '${TEST_RE}'`].map((x) => 'NOT (' + x + ')');
  if (aud === 'traders') W.push('c.uid IS NOT NULL');
  if (aud === 'neverbought') W.push("(c.uid IS NULL OR NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id=c.uid AND o.status IN ('paid','refunded')))");
  if (rules.noMkAfterBreach) W.push("(c.uid IS NULL OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=c.uid AND a.breached_at > now() - interval '24 hours'))");
  if (skipFor) W.push(`NOT EXISTS (SELECT 1 FROM campaign_sends s WHERE s.campaign_id=${parseInt(skipFor, 10)} AND s.email=c.email)`);
  return `WITH supp AS (SELECT DISTINCT lower(trim(email)) a FROM email_suppressions),
    acct AS (SELECT DISTINCT ON (lower(u.email)) lower(u.email) email, u.id uid, u.first, u.role, u.status, u.verified, u.settings FROM users u ORDER BY lower(u.email), u.id),
    nl AS (SELECT DISTINCT ON (lower(n.email)) lower(n.email) email, n.id nid, n.unsub_at, n.consent_at FROM newsletter n ORDER BY lower(n.email), n.unsub_at NULLS FIRST, n.consent_at NULLS LAST),
    c AS (SELECT COALESCE(a.email, n.email) email, a.uid, a.first, CASE WHEN n.unsub_at IS NULL AND n.consent_at IS NOT NULL THEN n.nid END nid FROM acct a FULL OUTER JOIN nl n ON n.email = a.email
      WHERE CASE WHEN a.uid IS NOT NULL
        THEN a.role='trader' AND a.status='active' AND (a.settings->>'nMkt')='true' AND COALESCE(a.settings->>'mock','') <> 'true' AND (a.verified OR (n.nid IS NOT NULL AND n.unsub_at IS NULL AND n.consent_at IS NOT NULL))
        ELSE n.unsub_at IS NULL AND n.consent_at IS NOT NULL END)
    SELECT c.email, c.uid, c.first, c.nid FROM c WHERE c.email LIKE '%_@_%' AND c.email NOT IN (SELECT a FROM supp WHERE a IS NOT NULL) AND ${W.join(' AND ')}`;
}
async function audience(aud, skipFor, limit) { await require('./maillist').init(); return db.all((await audienceSql(aud, skipFor)) + ' ORDER BY c.email' + (limit ? ' LIMIT ' + (parseInt(limit, 10) || 1) : '')); }
async function counts() { await require('./maillist').init(); const out = {}; for (const k of Object.keys(AUDIENCES)) out[k] = (await db.one(`SELECT count(*)::int n FROM (${await audienceSql(k)}) z`)).n; return out; }

// ---------- the email ----------
const paras = (t) => String(t || '').replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
// The campaign as an email design for mail.render (the sale layout: the promo's percent as a large "35% Off", the offer block with
// the code and the promo's dates), the intro as paragraphs, the button, small print
// The picture for a campaign: the one picked on the campaign, else by occasion from its name, subject and headline (the first match
// wins, so a Cyber Monday email that mentions Black Friday still gets the laptop), else the month's colour for a monthly sale (its tag, gift card or trader card, its stopwatch
// when ending), a stopwatch for any other sale
// that is ending, a price tag for any other sale, the newspaper for news. Keys are objects in tools/mail/hart.py (web/runtime/mail/h/<key>.jpg).
const OCCASIONS = [[/cyber monday|\bcyber\b/i, 'laptop'], [/black friday/i, 'bag'], [/new year|\bnye\b/i, 'champagne'], [/christmas|xmas/i, 'ornament'],
  [/\bmlk\b|martin luther king/i, 'dove'], [/valentine/i, 'heart'], [/presidents?['’]?\s*day/i, 'rosette'], [/st\.? patrick/i, 'clover'], [/memorial day/i, 'flag'],
  [/juneteenth/i, 'juneteenth'], [/independence day|july 4|4th of july|fourth of july/i, 'fireworks'], [/back to school/i, 'apple'],
  [/labor day/i, 'hardhat'], [/columbus|indigenous peoples/i, 'compass'], [/halloween/i, 'pumpkin'], [/veterans? day/i, 'flagfold'],
  // broad words last, so "Labor Day: Last of Summer" keeps the hard hat and a "Memorial Day Holiday Sale" never gets the ornament
  [/summer/i, 'beachball'], [/holiday sale/i, 'ornament']];
const ARTS = { '': 'Automatic (by Occasion)', tag: 'Price Tag (Monthly Sale)', stopwatch: 'Stopwatch (Ending Soon)', gift: 'Gift Card', newspaper: 'Newspaper (News)',
  ornament: 'Christmas Ornament', champagne: 'New Year Champagne', dove: 'Dove (MLK Day)', heart: 'Heart (Valentine\'s Day)', rosette: 'Rosette (Presidents\' Day)',
  clover: 'Four-Leaf Clover (St. Patrick\'s Day)', flag: 'US Flag (Memorial Day)', juneteenth: 'Juneteenth Emblem', fireworks: 'Fireworks (Independence Day)',
  beachball: 'Beach Ball (Summer)', apple: 'Apple and Books (Back to School)', hardhat: 'Hard Hat (Labor Day)', compass: 'Compass (Columbus Day)',
  pumpkin: 'Pumpkin (Halloween)',
  jan: 'January: Price Tag', jan48: 'January: Stopwatch', feb: 'February: Gift Card', feb48: 'February: Stopwatch', mar: 'March: Trader Card', mar48: 'March: Stopwatch', apr: 'April: Price Tag', apr48: 'April: Stopwatch', may: 'May: Gift Card', may48: 'May: Stopwatch', jun: 'June: Trader Card', jun48: 'June: Stopwatch', jul: 'July: Price Tag', jul48: 'July: Stopwatch', aug: 'August: Gift Card', aug48: 'August: Stopwatch', sep: 'September: Trader Card', sep48: 'September: Stopwatch', oct: 'October: Price Tag', oct48: 'October: Stopwatch', nov: 'November: Gift Card', nov48: 'November: Stopwatch', dec: 'December: Trader Card', dec48: 'December: Stopwatch', flagfold: 'Folded Flag (Veterans Day)', bag: 'Shopping Bag (Black Friday)', laptop: 'Laptop (Cyber Monday)' };
const MONTHS = { january: 'jan', february: 'feb', march: 'mar', april: 'apr', may: 'may', june: 'jun', july: 'jul', august: 'aug', september: 'sep', october: 'oct', november: 'nov', december: 'dec' };
const MONTH_RE = new RegExp(`\\b(${Object.keys(MONTHS).join('|')})\\b`, 'i');
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function artOf(c) {
  const b = c.body || {}; if (b.art && own(ARTS, b.art)) return b.art;
  // the name first, then the subject, then the headline: a Black Friday email that says "through Cyber Monday" keeps the bag
  for (const f of [c.name, c.subject, b.headline]) { const hit = OCCASIONS.find(([re]) => re.test(String(f || ''))); if (hit) return hit[1]; }
  // no holiday: the month's own picture (a monthly sale's launch and its last 48 hours), by the full month name
  const t = [c.name, c.subject, b.headline].join(' \n ');
  const ending = /last 48|48 hours|ends soon|ending soon|last chance|last day|ends tonight/i.test(t);
  // the month's colour: its tag, gift card or trader card for the launch, its stopwatch for the last 48 hours
  for (const f of [c.name, b.headline, c.subject]) { const m = MONTH_RE.exec(String(f || '')); if (m) return MONTHS[m[1].toLowerCase()] + (ending ? '48' : ''); }
  if (!c.promo) return 'newspaper';
  return ending ? 'stopwatch' : 'tag';
}
function design(c) {
  const b = c.body || {}; const o = b.offer || {}; const cta = b.cta || {};
  return { id: 'campaign', art: artOf(c), mk: 1, ld: 1, flow: 'marketing', fr: 'hello', s: c.subject || '', p: c.preheader || '', e: c.promo ? '{sale_name}' : 'News', h: b.headline || '', b: paras(b.intro),
    ob: o.title || o.text || c.promo ? [o.title || '', o.text || '', c.promo ? '{code}' : ''] : null, cta: cta.label && cta.url ? cta.label : '', n2: b.fine || '' };
}
const absUrl = (u) => (!u ? '' : /^\//.test(u) ? require('./auth').BASE() + u : u);
async function varsFor(c, who, promo, preview) {
  const base = require('./auth').BASE();
  const v = Object.assign({ first_name: safeName(who.first) || 'there', code: c.promo || '', pct: pctOf(promo), sale_name: c.promo ? (promo && promo.name) || c.promo : '', url: absUrl(((c.body || {}).cta || {}).url) || base + '/' }, require('./fills').saleDates(promo));
  // the preview on the board gets a dead link: clicking it there must not unsubscribe the staff member
  if (preview) { v.unsub = '#'; v.prefs = '#'; } else if (who.uid) { v.unsub = await require('./mail').unsubLink(who.uid); v.prefs = base + '/app#settings?tab=notif'; }
  else if (who.nid) v.unsub = await require('./maillist').unsubLink(who.nid);
  return v;
}
const fill = (t, V) => String(t == null ? '' : t).replace(/\{(\w+)\}/g, (m, k) => (V[k] != null ? V[k] : ''));
async function build(c, who, promo, preview) {
  const M = require('./mail'); const C = await M.cfg(); const e = design(c); const V = await varsFor(c, who, promo, preview);
  return { subject: fill(e.s, V).replace(/\s+/g, ' ').trim(), html: M.render(e, V, C.brand), text: M.text(e, V) + (V.unsub ? `\n\nUnsubscribe: ${V.unsub}` : ''), unsub: V.unsub, e };
}

// ---------- reading ----------
const pub = (r, cnt) => r && ({ id: r.id, name: r.name, subject: r.subject, preheader: r.preheader, template: r.tpl, body: r.body, audience: r.audience, audienceLabel: AUDIENCES[r.audience] || r.audience,
  promo: r.promo, status: r.status, statusLabel: STATUS[r.status] || r.status, sendAt: r.send_at, sendAtEt: etInput(r.send_at), sendAtLabel: etLabel(r.send_at), hold: r.hold_reason, note: r.note, err: r.last_error,
  stats: r.stats || {}, recipients: ['sent', 'sending', 'failed'].includes(r.status) || (r.status === 'held' && (r.stats || {}).sent) ? (r.stats || {}).n || 0 : cnt ? cnt[r.audience] || 0 : null,
  sentN: r.sent_n == null ? (r.stats || {}).sent || 0 : r.sent_n, createdAt: r.created_at, createdBy: r.created_name || '', updatedAt: r.updated_at, scheduledAt: r.scheduled_at, scheduledBy: r.scheduled_name || '', sentAt: r.sent_at, cancelledAt: r.cancelled_at, cancelledBy: r.cancelled_name || '' });
const SEL = `SELECT c.*, (SELECT count(*)::int FROM campaign_sends s WHERE s.campaign_id=c.id AND s.outbox_id IS NOT NULL) sent_n,
  (SELECT trim(u.first || ' ' || u.last) FROM users u WHERE u.id=c.created_by) created_name, (SELECT trim(u.first || ' ' || u.last) FROM users u WHERE u.id=c.scheduled_by) scheduled_name,
  (SELECT trim(u.first || ' ' || u.last) FROM users u WHERE u.id=c.cancelled_by) cancelled_name FROM campaigns c`;
async function list() {
  const rows = await db.all(SEL + ' ORDER BY COALESCE(c.send_at, c.created_at) DESC, c.id DESC LIMIT 1000'); const cnt = await counts();
  const cat = await require('./core').catalog();
  const promos = (cat.promos || []).map((p) => ({ code: String(p.code || '').toUpperCase(), name: p.name || p.code, active: p.active !== false, starts: p.starts || p.start || '', ends: p.ends || p.end || '', pct: pctOf(p) })).filter((p) => p.code);
  return { list: rows.map((r) => pub(r, cnt)), counts: cnt, audiences: AUDIENCES, arts: ARTS, templates: TEMPLATES, statuses: STATUS, merge: MERGE, promos };
}
async function get(id) { const r = await db.one(SEL + ' WHERE c.id=$1', [parseInt(id, 10) || 0]); if (!r) bad('Campaign not found', 404); return r; }

// ---------- writing (the admin routes check the role and write the audit log) ----------
async function create(body, uid) {
  const { v, errs, warns } = await check(body, false, await require('./core').catalog()); if (errs.length) bad(errs[0]);
  const r = await db.one(`INSERT INTO campaigns(name,subject,preheader,tpl,body,send_at,audience,promo,status,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$9) RETURNING id`,
    [v.name, v.subject, v.preheader, v.tpl, JSON.stringify(v.body), v.send_at, v.audience, v.promo, uid]);
  return Object.assign(pub(await get(r.id)), { warnings: warns });
}
// An edit puts a scheduled or held campaign back to Draft: it is checked again when it is scheduled again
async function update(id, body, uid) {
  const c = await get(id); if (!['draft', 'scheduled', 'held', 'failed'].includes(c.status)) bad(`A ${STATUS[c.status].toLowerCase()} campaign can't be edited. Duplicate it instead.`);
  if (await db.one('SELECT 1 FROM campaign_sends WHERE campaign_id=$1 LIMIT 1', [c.id])) bad('Some of this campaign already went out. Duplicate it to change the wording.');
  const { v, errs, warns } = await check(body, false, await require('./core').catalog()); if (errs.length) bad(errs[0]);
  const r = await db.one(`UPDATE campaigns SET name=$2, subject=$3, preheader=$4, tpl=$5, body=$6, send_at=$7, audience=$8, promo=$9, status='draft', hold_reason=NULL, note=NULL, last_error=NULL, stats='{}'::jsonb, updated_by=$10, updated_at=now()
    WHERE id=$1 AND status IN ('draft','scheduled','held','failed') AND NOT EXISTS (SELECT 1 FROM campaign_sends s WHERE s.campaign_id=$1) RETURNING id, $11::text was`, [c.id, v.name, v.subject, v.preheader, v.tpl, JSON.stringify(v.body), v.send_at, v.audience, v.promo, uid, c.status]);
  if (!r) bad('This campaign changed while you were editing. Reload and try again.', 409);
  await heldClear(c.id); return { c: Object.assign(pub(await get(c.id)), { warnings: warns }), was: c.status };
}
async function schedule(id, uid) {
  const c = await get(id); if (!['draft', 'held', 'failed'].includes(c.status)) bad(c.status === 'scheduled' ? 'This campaign is already scheduled.' : `A ${STATUS[c.status].toLowerCase()} campaign can't be scheduled. Duplicate it instead.`);
  if (!(await addressOk())) bad(ADDR_MSG);
  const { v, errs } = await check(toInput(c), true, await require('./core').catalog()); if (errs.length) bad(errs[0]);
  // A held or failed campaign that already reached some people resumes now, for the people it has not reached (each address
  // still gets it once); the promo must be live now. Anything else needs a send time at least a minute ahead.
  const resume = ['held', 'failed'].includes(c.status) && !!(await db.one('SELECT 1 FROM campaign_sends WHERE campaign_id=$1 LIMIT 1', [c.id]));
  if (resume) { if (v.promo) { const pl = await promoLive(v.promo, new Date(), { used: true }); if (!pl.ok) bad(pl.why + ' It can resume once the promo is live.'); } }
  else {
    if (v.send_at <= new Date(Date.now() + 60e3)) bad('Pick a send time at least a minute from now.');
    if (v.promo) { const pl = await promoLive(v.promo, v.send_at); if (!pl.ok) bad(pl.why + ' The promo must be live at the send time.'); }
  }
  const r = await db.one(`UPDATE campaigns SET status='scheduled', send_at=CASE WHEN $3::boolean THEN LEAST(send_at, now()) ELSE send_at END, hold_reason=NULL, note=NULL, last_error=NULL, scheduled_by=$2, scheduled_at=now(), updated_at=now() WHERE id=$1 AND status IN ('draft','held','failed') RETURNING id`, [c.id, uid, resume]);
  if (!r) bad('This campaign changed in the meantime. Reload and try again.', 409);
  await heldClear(c.id); const n = (await counts())[c.audience]; return { c: pub(await get(c.id)), n, resume };
}
async function cancel(id, uid) {
  const c = await get(id); if (!['draft', 'scheduled', 'held', 'sending'].includes(c.status)) bad(`A ${STATUS[c.status].toLowerCase()} campaign can't be cancelled.`);
  const r = await db.one(`UPDATE campaigns SET status='cancelled', cancelled_by=$2, cancelled_at=now(), claim=NULL, updated_at=now() WHERE id=$1 AND status IN ('draft','scheduled','held','sending') RETURNING id`, [c.id, uid]);
  if (!r) bad('This campaign changed in the meantime. Reload and try again.', 409);
  await heldClear(c.id); return { c: pub(await get(c.id)), was: c.status };
}
async function duplicate(id, uid) {
  const c = await get(id); const name = ('Copy of ' + c.name).slice(0, 120);
  const r = await db.one(`INSERT INTO campaigns(name,subject,preheader,tpl,body,send_at,audience,promo,status,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$9) RETURNING id`,
    [name, c.subject, c.preheader, c.tpl, JSON.stringify(c.body || {}), c.send_at && new Date(c.send_at) > new Date() ? c.send_at : null, c.audience, c.promo, uid]);
  return pub(await get(r.id));
}
const toInput = (c) => ({ name: c.name, subject: c.subject, preheader: c.preheader, template: c.tpl, body: c.body || {}, sendAt: c.send_at ? new Date(c.send_at).toISOString() : '', audience: c.audience, promo: c.promo || '' });

// Bulk create from a JSON file (an array of campaigns), for a year's calendar. Everything is checked first and nothing is saved
// unless every item passes; they are saved as drafts, never scheduled. A campaign with the same name and send time as one that
// is not cancelled is refused, so loading the same file twice does not double the calendar.
async function importMany(items, uid) {
  if (!Array.isArray(items)) bad('The file must hold a JSON array of campaigns.'); if (!items.length) bad('The file has no campaigns in it.'); if (items.length > 500) bad('Import at most 500 campaigns at a time.');
  const cat = await require('./core').catalog(); const errs = []; const ok = []; const warn = []; const keys = new Set();
  for (let i = 0; i < items.length; i++) {
    const x = items[i]; const lab = `Campaign ${i + 1}${x && typeof x === 'object' && x.name ? ` (${String(x.name).slice(0, 60)})` : ''}`;
    if (x && typeof x === 'object' && x.status && x.status !== 'draft') warn.push(`${lab}: imported as a draft, not ${String(x.status).slice(0, 20)}.`);
    const { v, errs: es, warns: ws } = await check(x, true, cat); ws.forEach((m) => warn.push(`${lab}: ${m}`));
    if (v.send_at instanceof Date && v.send_at <= new Date()) es.push('The send time is in the past.');
    const key = v.name.toLowerCase() + '|' + (v.send_at instanceof Date ? v.send_at.toISOString() : '');
    if (keys.has(key)) es.push('The file has this name and send time twice.'); keys.add(key);
    if (!es.length && (await db.one("SELECT 1 FROM campaigns WHERE lower(name)=$1 AND send_at=$2 AND status <> 'cancelled' LIMIT 1", [v.name.toLowerCase(), v.send_at]))) es.push('A campaign with this name and send time already exists.');
    if (!es.length && v.promo) { const pl = await promoLive(v.promo, v.send_at); if (!pl.ok) warn.push(`${lab}: ${pl.why} It can't be scheduled until the promo is live at its send time.`); }
    es.forEach((m) => errs.push(`${lab}: ${m}`)); ok.push(v);
  }
  if (errs.length) bad(`Nothing was imported. Fix ${errs.length === 1 ? 'this' : 'these ' + errs.length + ' problems'} and try again: ` + errs.slice(0, 12).join(' ') + (errs.length > 12 ? ` And ${errs.length - 12} more.` : ''));
  const ids = await db.tx(async (t) => { const out = []; for (const v of ok) { const r = await t.one(`INSERT INTO campaigns(name,subject,preheader,tpl,body,send_at,audience,promo,status,created_by,updated_by,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$9,'Imported from a JSON file.') RETURNING id`,
    [v.name, v.subject, v.preheader, v.tpl, JSON.stringify(v.body), v.send_at, v.audience, v.promo, uid]); out.push(r.id); } return out; });
  return { created: ids.length, ids, warnings: warn };
}

// Preview and test: the email as it will look, for staff. draft: unsaved edits from the editor (checked like a draft save).
async function previewOf(draft, staff, preview = true) {
  const cat = await require('./core').catalog(); const { v, errs, warns } = await check(Object.assign({ name: 'Preview' }, draft || {}), false, cat);
  const p = v.promo ? promoRow(cat, v.promo) : null;
  const m = await build(Object.assign({}, v, { promo: p ? v.promo : null }), { first: staff.first, uid: staff.id }, p, preview);
  return { html: m.html, subject: m.subject, preheader: fill(v.preheader, { first_name: safeName(staff.first) || 'there', code: v.promo || '', pct: pctOf(p) }), warnings: errs.concat(warns), errs, v, m };
}
async function sendTest(draft, staff) {
  const r = await previewOf(draft, staff, false); if (r.errs.length) bad(r.errs[0]); if (!r.v.subject) bad('Add a subject first.');
  const M = require('./mail');
  await M.deliverRaw({ to: staff.email, subject: '[Test] ' + r.subject, body: r.m.text, html: r.html, template: 'test:campaign', from: M.DEFS.SENDERS.hello, uid: staff.id, unsub: r.m.unsub });
  return { to: staff.email };
}

// ---------- staff notice for a held campaign: Slack (if connected, Settings › Notifications), the back office bell, the audit log ----------
const HELD_K = 'store.emails.campheld';
async function heldAdd(c, why) {
  const item = { id: c.id, name: c.name, promo: c.promo, why, at: new Date().toISOString() };
  await db.q(`INSERT INTO kv(k,v) VALUES($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET v = (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(kv.v)='array' THEN kv.v ELSE '[]'::jsonb END) x WHERE (x->>'id')::int <> $3) || $2::jsonb, updated_at=now()`, [HELD_K, JSON.stringify([item]), c.id]);
  await require('./core').audit(null, 'campaign.held', String(c.id), { name: c.name, promo: c.promo, reason: why });
  require('./integrations').alert('campaign', `:warning: Campaign held: "${c.name}" is not sending because its promo is not live. ${why} Nothing more goes out until someone schedules it again in Back Office › Emails › Campaigns.`);
}
const heldClear = (id) => db.q(`UPDATE kv SET v = (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM jsonb_array_elements(v) x WHERE (x->>'id')::int <> $1), updated_at=now() WHERE k=$2 AND jsonb_typeof(v)='array'`, [parseInt(id, 10) || 0, HELD_K]);

// ---------- sending ----------
const LOCK_SQL = "INSERT INTO kv(k,v) VALUES('campaigns.running', jsonb_build_object('at', now(), 'by', $1::text)) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now() WHERE (kv.v->>'at') IS NULL OR (kv.v->>'at')::timestamptz < now() - interval '20 minutes' RETURNING k";
// Sends every campaign that is due. Safe to call from any number of places at once: one runs, the others return { skipped }.
async function runDue() {
  const by = require('crypto').randomBytes(8).toString('hex');
  if (!(await db.one(LOCK_SQL, [by]))) return { skipped: 'running' };
  const out = { sent: 0, held: 0, done: 0 }; const until = Date.now() + BUDGET_MS();
  try {
    const due = await db.all("SELECT id FROM campaigns WHERE (status='scheduled' AND send_at <= now()) OR (status='sending' AND (claim IS NULL OR claim_at < now() - interval '5 minutes')) ORDER BY send_at, id LIMIT 20");
    for (const { id } of due) {
      if (stopped || Date.now() > until) break;
      try { const r = await sendOne(id, by, until); out.sent += r.sent || 0; if (r.held) out.held++; if (r.done) out.done++; }
      catch (e) { console.error('campaign', id, e.message); await failed(id, by, e.message); }
    }
    // A campaign with a promo code that just went out is posted once to the Discord deals channel (server/discord.js)
    if (due.length) require('./discord').postCampaigns().catch((e) => console.error('discord deals', e.message));
  } finally { await db.q("DELETE FROM kv WHERE k='campaigns.running' AND v->>'by' = $1", [by]).catch((e) => console.error('campaigns unlock', e.message)); }
  return out;
}
async function failed(id, by, msg) {
  const r = await db.one("UPDATE campaigns SET status='failed', claim=NULL, last_error=$3, updated_at=now() WHERE id=$1 AND status='sending' AND claim=$2 RETURNING name", [id, by, String(msg || '').slice(0, 300)]).catch(() => null);
  if (!r) return;
  await require('./core').audit(null, 'campaign.failed', String(id), { name: r.name, error: String(msg || '').slice(0, 300) }).catch(() => {});
  require('./integrations').alert('campaign', `:x: Campaign "${r.name}" stopped with an error and is marked Failed in Back Office › Emails › Campaigns. Resume Now (or Schedule, if nothing went out) sends only to the people it has not reached.`);
}
// The footer's postal address (Settings › Company Details, or Emails › Brand and Footer). Marketing emails must show one (CAN-SPAM).
async function addressOk() { const a = String(((await require('./mail').cfg()).brand || {}).address || '').trim(); return !!a && !/^\[/.test(a) && !/^(tbd|todo|n\/?a|address|your address)$/i.test(a); }
const ADDR_MSG = 'Add the company postal address in Settings › Company Details (or Emails › Brand and Footer) first. Every marketing email must show it.';
// What must hold before every batch: the Sending Rules allow marketing, the footer has an address, and the linked promo is live.
// Returns { promo } to go on, or { stop } after waiting (claim released, still scheduled or sending) or holding the campaign.
async function gate(c, by) {
  const rules = (await require('./mail').cfg()).rules;
  const wait = rules.pauseMk ? 'Waiting: Marketing Is Paused in Sending Rules.' : rules.test ? 'Waiting: Test Mode Is On in Sending Rules.' : !(await addressOk()) ? 'Waiting: ' + ADDR_MSG : null;
  // waits, still scheduled (or sending), and carries on once it is fixed
  if (wait) { await db.q(`UPDATE campaigns SET note=$2, claim=NULL WHERE id=$1 AND status IN ('scheduled','sending') AND (claim IS NULL OR claim=$3 OR claim_at < now() - interval '5 minutes')`, [c.id, wait, by]); return { stop: 'wait' }; }
  if (!c.promo) return { promo: null };
  const pl = await promoLive(c.promo, new Date(), { used: true });
  if (pl.ok) return { promo: pl.p };
  // held, and staff are told; also when the promo ends or runs out part way through
  const h = await db.one(`UPDATE campaigns SET status='held', hold_reason=$2, claim=NULL, note=NULL, updated_at=now() WHERE id=$1 AND (status='scheduled' OR (status='sending' AND (claim IS NULL OR claim=$3 OR claim_at < now() - interval '5 minutes'))) RETURNING *`, [c.id, pl.why, by]);
  if (h) await heldAdd(h, pl.why); return { stop: 'held', held: !!h };
}
async function sendOne(id, by, until) {
  const c0 = await db.one('SELECT * FROM campaigns WHERE id=$1', [id]); if (!c0) return {};
  const g0 = await gate(c0, by); if (g0.stop) return { held: g0.held };
  const c = await db.one(`UPDATE campaigns SET status='sending', started_at=COALESCE(started_at, now()), claim=$2, claim_at=now(), note=NULL, updated_at=now()
    WHERE id=$1 AND ((status='scheduled' AND send_at <= now()) OR (status='sending' AND (claim IS NULL OR claim_at < now() - interval '5 minutes'))) RETURNING *`, [id, by]);
  if (!c) return {};
  if (c0.status === 'scheduled') await require('./core').audit(null, 'campaign.send', String(id), { name: c.name, audience: c.audience, promo: c.promo || undefined, resumed: (c.stats || {}).n != null || undefined });
  // a sender that stopped between writing the send row and queuing the email: keep the row if the email is in the outbox, else clear it
  for (const s of await db.all('SELECT email FROM campaign_sends WHERE campaign_id=$1 AND outbox_id IS NULL AND error IS NULL', [id])) {
    const o = await db.one('SELECT id FROM outbox WHERE template=$1 AND lower(to_email)=$2 ORDER BY id LIMIT 1', ['campaign:' + id, s.email]);
    if (o) await db.q('UPDATE campaign_sends SET outbox_id=$3 WHERE campaign_id=$1 AND email=$2', [id, s.email, o.id]); else await db.q('DELETE FROM campaign_sends WHERE campaign_id=$1 AND email=$2 AND outbox_id IS NULL', [id, s.email]);
  }
  const M = require('./mail'); const st = Object.assign({ n: 0, sent: 0, failed: 0 }, c.stats || {});
  if (c.stats == null || c.stats.n == null) st.n = (await db.one(`SELECT count(*)::int n FROM (${await audienceSql(c.audience, id)}) z`)).n + (await db.one('SELECT count(*)::int n FROM campaign_sends WHERE campaign_id=$1', [id])).n;
  const e = design(c); const live = !!((await require('./integrations').cfg('resend').catch(() => null) || {}).apiKey || process.env.RESEND_API_KEY);
  const gap = live ? Math.ceil(1000 / RATE()) : 0; let sent = 0; let promo = g0.promo;
  const release = () => db.q('UPDATE campaigns SET claim=NULL, stats=$3 WHERE id=$1 AND claim=$2', [id, by, JSON.stringify(st)]);
  for (;;) {
    // before every batch: Sending Rules, address and promo again, then the next people, worked out again so anyone who unsubscribed,
    // was suppressed or locked since the last batch is left out
    if (stopped || Date.now() > until) { await release(); return { sent }; }
    const g = await gate(c, by); if (g.stop) { await release(); return { sent, held: g.held }; } promo = g.promo;
    const C = await M.cfg(); const batch = await audience(c.audience, id, BATCH);
    if (!batch.length) break;
    for (const who of batch) {
      // before every send: the claim and the lock stay fresh, and a cancel (or anyone else taking it over) stops it here
      if (stopped || Date.now() > until) { await release(); return { sent }; }
      const mine = await db.one("UPDATE campaigns SET claim_at=now() WHERE id=$1 AND claim=$2 AND status='sending' RETURNING 1", [id, by]);
      if (!mine) return { sent };
      await db.q("UPDATE kv SET v = jsonb_build_object('at', now(), 'by', $1::text), updated_at=now() WHERE k='campaigns.running' AND v->>'by' = $1", [by]);
      const got = await db.one('INSERT INTO campaign_sends(campaign_id,email,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1', [id, who.email, who.uid || null]);
      if (!got) continue;
      try {
        const V = await varsFor(c, who, promo);
        const oid = await M.deliverRaw({ to: who.email, subject: fill(e.s, V).replace(/\s+/g, ' ').trim(), body: M.text(e, V) + (V.unsub ? `\n\nUnsubscribe: ${V.unsub}` : ''), html: M.render(e, V, C.brand), template: 'campaign:' + id, from: M.DEFS.SENDERS.hello, uid: who.uid || null, unsub: V.unsub });
        await db.q('UPDATE campaign_sends SET outbox_id=$3 WHERE campaign_id=$1 AND email=$2', [id, who.email, oid]); st.sent++; sent++;
      } catch (er) { st.failed++; console.error('campaign send', id, er.message); await db.q('UPDATE campaign_sends SET error=$3 WHERE campaign_id=$1 AND email=$2', [id, who.email, String(er.message).slice(0, 200)]).catch(() => {}); }
      if (gap) await sleep(gap);
    }
    await db.q('UPDATE campaigns SET stats=$3 WHERE id=$1 AND claim=$2', [id, by, JSON.stringify(st)]);
    if (!live) await sleep(50);
  }
  // sent: every address this campaign reached, also by a sender before this one
  st.sent = (await db.one('SELECT count(*)::int n FROM campaign_sends WHERE campaign_id=$1 AND outbox_id IS NOT NULL', [id])).n;
  const done = await db.one("UPDATE campaigns SET status='sent', sent_at=now(), claim=NULL, stats=$3, updated_at=now() WHERE id=$1 AND claim=$2 AND status='sending' RETURNING name", [id, by, JSON.stringify(st)]);
  if (done) await require('./core').audit(null, 'campaign.sent', String(id), { name: done.name, audience: c.audience, recipients: st.n, sent: st.sent, failed: st.failed });
  return { sent, done: !!done };
}

// The one-minute tick (automations.start), so a campaign goes within a minute or two of its time instead of on the 15-minute run
let timer = null; let current = null; let stopped = false;
function tick() { if (stopped || current) return; current = runDue().catch((e) => console.error('campaigns', e.message)).finally(() => { current = null; }); }
function start() { timer = setInterval(tick, 60e3); timer.unref(); }
function stop() { stopped = true; clearInterval(timer); return current || Promise.resolve(); }

module.exports = { AUDIENCES, ARTS, OCCASIONS, artOf, TEMPLATES, STATUS, MERGE, etToDate, etInput, etLabel, check, audience, counts, design, list, get, create, update, schedule, cancel, duplicate, importMany, previewOf, sendTest, runDue, promoLive, start, stop };

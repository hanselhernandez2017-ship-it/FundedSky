// Intercom live chat inside Support. It takes Crisp's place when both are on (server/crisp.js stays as a fallback).
// Each Intercom conversation is one Support ticket (channel "Chat"):
// - Intercom calls POST /api/hooks/intercom for the topics below. The body is signed (X-Hub-Signature: sha1=HMAC-SHA1 of the raw
//   body with the app's client secret); anything else is answered 401.
// - A reply sent from the Support board goes back into the conversation through the REST API (access token, as the teammate
//   set in adminId).
// - A conversation is linked to a trader only through the contact's user_id (external_id), which Intercom accepts only when the
//   Messenger booted with a JWT this server signed (Messenger Security). An email typed into the chat is shown, never used to link.
// Keys are read through I.cfg() at call time and are never logged or returned.
const crypto = require('crypto');
const db = require('./db');
const I = require('./integrations');
// HttpError: the board and the dashboard show these messages as they are (a plain Error would show a generic one)
const { HttpError } = require('./util');
const fail = (status, msg) => new HttpError(status, msg);

// REST API version sent on every call. Verify it is still supported before changing it:
// https://developers.intercom.com/docs/references/rest-api/api.intercom.io (API versioning, Changelog)
const IC_VERSION = '2.11';
// Workspace region: the REST API host and the Messenger's api_base (they must match where the workspace is hosted)
const REGIONS = {
  us: { api: 'https://api.intercom.io', messenger: 'https://api-iam.intercom.io' },
  eu: { api: 'https://api.eu.intercom.io', messenger: 'https://api-iam.eu.intercom.io' },
  au: { api: 'https://api.au.intercom.io', messenger: 'https://api-iam.au.intercom.io' }
};
const region = (c) => REGIONS[String((c && c.region) || 'us').toLowerCase()] || REGIONS.us;
// INTERCOM_STUB_BASE: a local stand-in for tests on a laptop only, ignored in production and on Railway.
// Calls go to <stub>/<api host><path>, the same shape as mk_send's MK_STUB_BASE.
const isProd = () => process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const urlFor = (c, path) => { const base = region(c).api; const stub = !isProd() && process.env.INTERCOM_STUB_BASE; return stub ? String(stub).replace(/\/$/, '') + '/' + new URL(base).host + path : base + path; };
const headers = (c) => ({ Authorization: 'Bearer ' + c.accessToken, Accept: 'application/json', 'Content-Type': 'application/json', 'Intercom-Version': IC_VERSION });

async function conf() { const c = await I.cfg('intercom'); return c && c.appId ? c : null; }
async function apiConf() { const c = await conf(); return c && c.accessToken ? c : null; }
// Every real call records whether Intercom answered (Health, Settings and the top-bar badge show it failing when it keeps failing)
async function call(c, method, path, body) {
  let r; try { r = await fetch(urlFor(c, path), { method, headers: headers(c), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) }); }
  catch (e0) { const why = `Could not reach Intercom (${(e0 && e0.cause && e0.cause.code) || (e0 && e0.name === 'TimeoutError' ? 'timed out' : 'no answer')})`; I.seen('intercom', false, why); throw fail(502, why); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const first = (j.errors && j.errors[0]) || {};
    const msg = r.status === 401 ? 'Intercom rejected the access token. Check it in Settings > Integrations > Intercom.'
      : r.status === 403 ? 'The Intercom access token is missing a permission (it needs to read and write conversations).'
        : 'Intercom did not accept the request (' + String(first.message || first.code || r.status).slice(0, 160) + ').';
    I.seen('intercom', false, msg); throw fail(502, msg);
  }
  I.seen('intercom', true); return j;
}

// ---------- Messenger ----------
// What the website, checkout and dashboard need to boot the Messenger: public values only (no keys)
async function messenger() { const c = await conf(); return c ? { appId: c.appId, apiBase: region(c).messenger, secure: !!c.messengerSecret } : null; }
const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
// Messenger Security: an HS256 JWT for the signed-in user. The payload names who they are and nothing else.
function jwtFor(user, secret, now) {
  const t = Math.floor((now || Date.now()) / 1000);
  const payload = { user_id: String(user.tid || user.id), email: user.email || undefined, name: `${user.first || ''} ${user.last || ''}`.trim() || undefined, exp: t + 3600 };
  const data = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u(payload);
  return data + '.' + crypto.createHmac('sha256', secret).update(data).digest('base64url');
}
// GET /api/support/intercom-jwt (signed in only; the route sits behind needUser)
async function jwt(user) {
  const c = await conf(); if (!c) throw fail(404, 'Live chat is not available right now.');
  if (!c.messengerSecret) return { jwt: null };
  return { jwt: jwtFor(user, c.messengerSecret), exp: Math.floor(Date.now() / 1000) + 3600 };
}

// ---------- webhook ----------
// Intercom message bodies are HTML: keep the text, line breaks, link and image addresses
function textOf(html) {
  let s = String(html || '');
  s = s.replace(/<img[^>]*\bsrc="([^"]+)"[^>]*>/gi, '\n[Image] $1\n').replace(/<a[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href, t) => (t.replace(/<[^>]+>/g, '').trim() === href ? href : `${t} (${href})`));
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|pre|blockquote)>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => { try { return String.fromCodePoint(+n); } catch (e) { return ''; } }).replace(/&amp;/g, '&');
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const filesOf = (p) => (Array.isArray(p.attachments) ? p.attachments : []).map((f) => `[File] ${String(f.name || 'attachment').slice(0, 120)}${f.url ? '\n' + String(f.url).slice(0, 500) : ''}`).join('\n');
const VISITOR = ['user', 'lead', 'contact'];
const isVisitor = (a) => !!(a && VISITOR.includes(a.type));
const subjectOf = (t) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > 80 ? s.slice(0, 79).replace(/\s+\S*$/, '') + '…' : s || 'Live chat'; };

// The contact's user_id can be trusted only when Intercom refuses a user_id the server did not sign: the Messenger Security secret
// is saved here AND the owner has confirmed Enforce is on in Intercom (field "enforced"). Without both, anyone could boot the
// Messenger with another trader's ID, so every chat is treated as a guest's.
const linkable = (c) => !!(c && c.messengerSecret && String(c.enforced || '') === 'Yes');
// Who wrote in: the verified user_id links a trader (only when linkable); a name or email typed in the chat is only shown
async function whoIs(c, item, author) {
  const cs = (item.contacts && Array.isArray(item.contacts.contacts) ? item.contacts.contacts : []);
  const ext = String((cs.find((x) => x && x.external_id) || {}).external_id || (item.user && item.user.user_id) || '').slice(0, 64);
  let uid = null; if (ext && linkable(c)) { const u = await db.one('SELECT id FROM users WHERE tid=$1', [ext]); if (u) uid = u.id; }
  return { uid, name: String((author && author.name) || '').slice(0, 120) || null, email: String((author && author.email) || '').slice(0, 200) || null };
}

const ticketFor = (cid) => db.one('SELECT * FROM tickets WHERE intercom_conv=$1', [cid]);

// The parts of a conversation a webhook carries: the opening message (source) and the new conversation parts, oldest first.
// A conversation.admin.closed notification without its close part gets one made from the notification itself.
function partsOf(item, topic, ev) {
  const out = [];
  const s = item.source;
  if (s && (s.body || (s.attachments && s.attachments.length))) out.push({ ext: 'src:' + String(s.id || item.id), kind: 'comment', author: s.author || {}, body: s.body, attachments: s.attachments, at: item.created_at });
  const ps = item.conversation_parts && Array.isArray(item.conversation_parts.conversation_parts) ? item.conversation_parts.conversation_parts : [];
  for (const p of ps) if (p && p.id != null) out.push({ ext: 'part:' + String(p.id), kind: String(p.part_type || ''), author: p.author || {}, body: p.body, attachments: p.attachments, at: p.created_at });
  if (topic === 'conversation.admin.closed' && !out.some((p) => p.kind === 'close') && ev && ev.id) out.push({ ext: 'notif:' + String(ev.id).slice(0, 80), kind: 'close', author: { type: 'admin', name: 'Intercom' }, at: Number(ev.created_at) || null });
  return out.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
}
// When the ticket's status last changed for a reason that is not an Intercom close or reopen: the newest visitor message, close or
// reopen line, or status change on the board (audit ticket.status). Unix seconds, 0 when none.
async function lastChange(tid) {
  const r = await db.one(`SELECT GREATEST(
      (SELECT max(created_at) FROM ticket_msgs WHERE ticket_id=$1 AND (staff=false OR (internal AND (ext_id LIKE 'part:%' OR ext_id LIKE 'notif:%') AND body ~ '^(Closed|Reopened) in Intercom'))),
      (SELECT max(created_at) FROM audit WHERE action='ticket.status' AND target=$2)) AS at`, [tid, String(tid)]);
  return r && r.at ? new Date(r.at).getTime() / 1000 : 0;
}
// Our own reply coming back from Intercom when the reply call did not tell us its part id: the same text from our teammate, saved
// on the board in the last 10 minutes without a part id, gets this part id instead of a second copy
const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim();
async function claimEcho(c, t, p, text) {
  if (!c || !p.author || p.author.type !== 'admin' || String(p.author.id) !== String(c.adminId)) return false;
  const r = await db.one(`UPDATE ticket_msgs SET ext_id=$3 WHERE id=(SELECT id FROM ticket_msgs WHERE ticket_id=$1 AND staff AND NOT internal AND author_id IS NOT NULL AND ext_id IS NULL
      AND created_at > now() - interval '10 minutes' AND regexp_replace(trim(body), '[[:space:]]+', ' ', 'g')=$2 ORDER BY id DESC LIMIT 1) RETURNING id`, [t.id, norm(text), p.ext]).catch(() => null);
  return !!r;
}

// One webhook notification. Idempotent: every message is stored with its Intercom part id (ext_id), and the same part again is
// skipped by the unique index on (ticket_id, ext_id).
async function handle(c, topic, item, ev) {
  const cid = String(item.id || ''); if (!/^[A-Za-z0-9_-]{1,64}$/.test(cid)) return { skip: 'no conversation id' };
  const parts = partsOf(item, topic, ev); let t = await ticketFor(cid); let isNew = false; let added = 0;
  for (const p of parts) {
    const visitor = isVisitor(p.author);
    if (p.kind === 'comment' || p.kind === 'note') {
      const text = [textOf(p.body), filesOf(p)].filter(Boolean).join('\n'); if (!text) continue;
      if (!t) {
        // greetings, bots and outbound messages before the visitor writes do not open a ticket
        if (!visitor || p.kind === 'note') continue;
        const who = await whoIs(c, item, p.author);
        const row = await db.one(`INSERT INTO tickets(user_id,subject,category,channel,status,intercom_conv,guest_name,guest_email) VALUES($1,$2,'General','Chat','open',$3,$4,$5)
          ON CONFLICT (intercom_conv) WHERE intercom_conv IS NOT NULL DO NOTHING RETURNING *`, [who.uid, subjectOf((item.source && item.source.subject && textOf(item.source.subject)) || text), cid, who.name, who.email]);
        if (row) { t = row; isNew = true; if (!who.uid) await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body) VALUES($1,NULL,true,true,$2)', [t.id, 'Live chat from a visitor who is not signed in. Their name and email are what they typed in the chat; confirm who they are before sharing account details.']); }
        else t = await ticketFor(cid);
        if (!t) continue;
      }
      if (!visitor && p.kind === 'comment' && (await claimEcho(c, t, p, text))) continue;
      const by = visitor ? null : String(p.author.name || 'Intercom').slice(0, 60);
      const ins = await db.one('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body,ext_id,ext_by,created_at) VALUES($1,NULL,$2,$3,$4,$5,$6,COALESCE(to_timestamp($7::double precision), now())) ON CONFLICT DO NOTHING RETURNING id',
        [t.id, !visitor, p.kind === 'note', text.slice(0, 5000), p.ext, by, Number(p.at) || null]);
      if (!ins) continue; added++;
      // A visitor message (re)opens the ticket; an answer given in Intercom waits on the trader; a note changes nothing
      const st = visitor ? 'open' : p.kind === 'note' ? t.status : 'pending';
      await db.q('UPDATE tickets SET status=$2, updated_at=now() WHERE id=$1', [t.id, st]); t.status = st;
      if (visitor) await require('./support').onTraderMessage(t.id, text, { isNew: isNew && added === 1, chat: true });
    } else if (t && (p.kind === 'close' || p.kind === 'open')) {
      // closed or reopened in Intercom: kept as a staff-only line (so a repeat is skipped) and mirrored on the ticket.
      // One older than the ticket's last status change (a replay, or overtaken by a newer message or a board change) is skipped.
      if (Number(p.at) && Number(p.at) < (await lastChange(t.id))) continue;
      const who = String(p.author.name || 'Intercom').slice(0, 60);
      const ins = await db.one('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body,ext_id,ext_by,created_at) VALUES($1,NULL,true,true,$2,$3,$4,COALESCE(to_timestamp($5::double precision), now())) ON CONFLICT DO NOTHING RETURNING id',
        [t.id, (p.kind === 'close' ? 'Closed in Intercom by ' : 'Reopened in Intercom by ') + who + '.', p.ext, who, Number(p.at) || null]);
      if (!ins) continue; added++;
      if (p.kind === 'close' && t.status !== 'solved') { await db.q("UPDATE tickets SET status='solved', updated_at=now() WHERE id=$1", [t.id]); t.status = 'solved'; }
      if (p.kind === 'open' && t.status === 'solved') { await db.q("UPDATE tickets SET status='open', updated_at=now() WHERE id=$1", [t.id]); t.status = 'open'; }
    }
  }
  // a verified user_id that arrives after the ticket was opened still links it (never replaces a link)
  if (t && !t.user_id) { const who = await whoIs(c, item, null); if (who.uid) await db.q('UPDATE tickets SET user_id=$2 WHERE id=$1 AND user_id IS NULL', [t.id, who.uid]); }
  if (isNew) I.alert('ticket', `:speech_balloon: New live chat #${t.id}: ${t.subject}`);
  return { ticket: t ? t.id : null, added, isNew };
}

const TOPICS = ['conversation.user.created', 'conversation.user.replied', 'conversation.admin.replied', 'conversation.admin.closed'];
// A refused delivery is logged at most once a minute, so a flood of bad requests cannot fill the log
let badAt = 0;
const hookLog = (event, ok, detail) => db.q('INSERT INTO webhook_log(provider,event,ok,detail) VALUES($1,$2,$3,$4)', ['intercom', String(event || '').slice(0, 80), ok, String(detail || '').slice(0, 500)]).catch(() => {});

// Constant-time check of X-Hub-Signature against HMAC-SHA1 of the raw body
function signedOk(raw, header, secret) {
  const m = /^sha1=([0-9a-f]{40})$/i.exec(String(header || '').trim()); if (!m || !secret || !Buffer.isBuffer(raw)) return false;
  const want = crypto.createHmac('sha1', secret).update(raw).digest();
  const got = Buffer.from(m[1].toLowerCase(), 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

async function hook(req, res) {
  const c = await conf(); const raw = req.body;
  if (!c || !c.clientSecret || !signedOk(raw, req.get('x-hub-signature'), c.clientSecret)) { if (Date.now() - badAt > 60000) { badAt = Date.now(); await hookLog('bad signature', false, ''); } return res.status(401).json({ error: 'Signature did not match.' }); }
  let ev; try { ev = JSON.parse(raw.toString('utf8')); } catch (e) { return res.status(400).json({ error: 'Not JSON.' }); }
  const topic = String((ev && ev.topic) || '');
  if (topic === 'ping') { await hookLog('ping', true, ''); return res.json({ ok: true }); }
  if (ev.app_id && String(ev.app_id) !== String(c.appId)) { await hookLog(topic, false, 'another workspace'); return res.json({ ok: true, ignored: 'app' }); }
  if (!TOPICS.includes(topic)) return res.json({ ok: true, ignored: 'topic' });
  // an old signed notification sent again must not change a ticket: older than 7 days is ignored
  const at = Number(ev.created_at) || 0; if (at && Date.now() / 1000 - at > 7 * 86400) { await hookLog(topic, false, 'old notification ignored'); return res.json({ ok: true, ignored: 'old' }); }
  const item = (ev.data && ev.data.item) || {}; if (item.type && item.type !== 'conversation') return res.json({ ok: true, ignored: 'item' });
  // done before answering: a failure answers 500 and Intercom sends it again, which is safe because each part is stored once
  const out = await handle(c, topic, item, ev);
  await hookLog(topic, true, JSON.stringify({ conversation: String(item.id || '').slice(0, 64), ticket: out.ticket, added: out.added }));
  return res.json({ ok: true });
}

// ---------- replies from the Support board ----------
const bodyHtml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])).split(/\n{2,}/).map((p) => '<p>' + p.replace(/\n/g, '<br>') + '</p>').join('');
function needReply(c) {
  if (!c) throw fail(400, 'Add the Intercom access token in Settings > Integrations > Intercom to answer chats from here.');
  if (!/^\d{1,20}$/.test(String(c.adminId || ''))) throw fail(400, 'Add the Admin ID (the teammate replies are sent as) in Settings > Integrations > Intercom.');
}
// Returns the new part's id ("part:<id>") so the webhook echo of this reply is not saved twice. Only a comment by our own teammate
// counts; without one it returns null and the echo is matched by text instead (claimEcho, saveSent).
async function reply(t, body) {
  const c = await apiConf(); needReply(c);
  const j = await call(c, 'POST', '/conversations/' + encodeURIComponent(t.intercom_conv) + '/reply', { message_type: 'comment', type: 'admin', admin_id: String(c.adminId), body: bodyHtml(body) });
  const ps = (j && j.conversation_parts && j.conversation_parts.conversation_parts) || [];
  const mine = ps.filter((p) => p && p.part_type === 'comment' && p.author && String(p.author.id) === String(c.adminId)); const p = mine[mine.length - 1];
  return p && p.id != null ? 'part:' + String(p.id) : null;
}
// Save a reply sent from the board. With a part id the unique index stops a second copy. Without one, the echo may already have
// arrived (saved by the webhook as from Intercom): that line becomes this teammate's reply instead of adding another.
async function saveSent(t, userId, body, fp) {
  if (fp) return db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body,ext_id) VALUES($1,$2,true,$3,$4) ON CONFLICT DO NOTHING', [t.id, userId, body, fp]);
  const r = await db.one(`UPDATE ticket_msgs SET author_id=$3, ext_by=NULL WHERE id=(SELECT id FROM ticket_msgs WHERE ticket_id=$1 AND staff AND NOT internal AND author_id IS NULL AND ext_id LIKE 'part:%'
      AND created_at > now() - interval '10 minutes' AND regexp_replace(trim(body), '[[:space:]]+', ' ', 'g')=$2 ORDER BY id DESC LIMIT 1) RETURNING id`, [t.id, norm(body), userId]).catch(() => null);
  if (!r) await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,body) VALUES($1,$2,true,$3)', [t.id, userId, body]);
}
// Solved or reopened on the board: the same in Intercom. A failure here never blocks the board.
async function setState(t, solved) {
  try { const c = await apiConf(); if (!c || !t.intercom_conv || !/^\d{1,20}$/.test(String(c.adminId || ''))) return;
    await call(c, 'POST', '/conversations/' + encodeURIComponent(t.intercom_conv) + '/parts', { message_type: solved ? 'close' : 'open', type: 'admin', admin_id: String(c.adminId) }); }
  catch (e) { console.error('Intercom state', e.message); }
}

// ---------- Settings > Integrations > Test ----------
async function test(c) {
  if (!/^[a-z0-9]{6,12}$/i.test(String(c.appId || ''))) throw new Error('The App ID looks wrong. Copy it from Intercom > Settings > Installation > Web (app_id, about 8 letters and numbers).');
  if (!REGIONS[String(c.region || 'us').toLowerCase()]) throw new Error('Pick the region your Intercom workspace is hosted in: us, eu or au.');
  const me = await call(c, 'GET', '/me');
  const app = me.app || {};
  if (app.id_code && String(app.id_code) !== String(c.appId)) throw new Error(`The access token belongs to the workspace ${app.id_code}${app.name ? ' (' + app.name + ')' : ''}, not to App ID ${c.appId}.`);
  const todo = [];
  if (!/^\d{1,20}$/.test(String(c.adminId || ''))) todo.push(`add the Admin ID replies are sent as${me.id ? ' (yours is ' + me.id + ')' : ''}`);
  if (!c.clientSecret) todo.push('add the client secret so chats reach Support');
  if (!c.messengerSecret) todo.push('add the Messenger Security secret so signed-in traders are recognised');
  else if (!linkable(c)) todo.push('turn on Enforce under Messenger Security in Intercom, then set Messenger Security Enforced to Yes (until then chats are not linked to trader accounts)');
  return `Connected to ${app.name || 'Intercom'}${me.name ? ' as ' + me.name : ''}${todo.length ? '. Still to do: ' + todo.join('; ') : '. Add the Webhook Address below in Intercom'}`;
}

module.exports = { IC_VERSION, REGIONS, messenger, jwt, jwtFor, hook, handle, signedOk, reply, saveSent, setState, test, textOf, urlFor, linkable };

// Crisp live chat inside Support. Each Crisp chat session is one Support ticket (channel "Chat"):
// - Crisp calls /api/hooks/crisp?key=… (a Website Hook) for every message, and we add it to the ticket.
// - A reply sent from the Support board goes back into the chat through the Crisp REST API (website token).
// - A chat is linked to a trader only when the signed-in dashboard proved who they are (fs_uid + fs_sig session data,
//   signed by the server). An email typed into the chat is shown on the ticket but never used to link an account.
const db = require('./db');
const I = require('./integrations');

const API = 'https://api.crisp.chat/v1/website/';
const headers = (c) => ({ Authorization: 'Basic ' + Buffer.from(c.tokenId + ':' + c.tokenKey).toString('base64'), 'X-Crisp-Tier': 'website', 'Content-Type': 'application/json' });
// The proof that a chat's fs_uid is the signed-in trader: "<expiry>.<mac>", where expiry is a Unix time in seconds SIG_TTL from when
// the page was served and the mac covers "uid|expiry". A copied signature stops working at its expiry (each page load gives a new
// one, and a reload links a chat whose signature ran out: session:set_data below). Signatures from before Dec 2026 (the mac of the
// uid alone, no expiry) are no longer accepted: such a chat opens as a guest ticket until the trader's next page load.
const SIG_TTL = 24 * 3600;
const macFor = (uid, exp) => I.mac('crisp-user:' + uid + '|' + exp).slice(0, 40);
const sigFor = (uid, now = Date.now()) => { const exp = Math.floor(now / 1000) + SIG_TTL; return exp + '.' + macFor(uid, exp); };
// True when sig is a signature we made for uid that has not expired (an expiry further ahead than SIG_TTL is refused as well)
function sigOk(uid, sig, now = Date.now()) {
  const m = /^(\d{10})\.([0-9a-f]{40})$/.exec(String(sig || '')); if (!m || !/^\d{1,9}$/.test(String(uid || ''))) return false;
  const exp = Number(m[1]); const t = Math.floor(now / 1000); if (exp <= t || exp > t + SIG_TTL + 300) return false;
  return require('./hooks').same(m[2], macFor(uid, exp));
}
// What the dashboard and checkout give Crisp for a signed-in trader
const identity = (user) => (user ? { id: String(user.id), sig: sigFor(user.id) } : null);

async function conf() { const c = await I.cfg('crisp'); return c && c.tokenId && c.tokenKey ? c : null; }
async function call(c, method, path, body) {
  // Every real call records whether Crisp answered (Health, Settings and the top-bar badge show it failing when it keeps failing)
  let r; try { r = await fetch(API + c.websiteId + path, { method, headers: headers(c), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) }); }
  catch (e0) { const why = `Could not reach Crisp (${(e0 && e0.cause && e0.cause.code) || (e0 && e0.name === 'TimeoutError' ? 'timed out' : (e0 && e0.message) || 'no answer')})`; I.seen('crisp', false, why); const e = new Error(why); e.status = 502; throw e; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = new Error(r.status === 401 || r.status === 403 ? 'Crisp rejected the API token. Check it in Settings > Integrations > Crisp.' : 'Crisp did not accept the message (' + (j.reason || r.status) + ').'); e.status = 502; I.seen('crisp', false, e.message); throw e; }
  I.seen('crisp', true); return j.data;
}
const ready = async () => !!(await conf());

// Text for a Crisp message, or null for kinds we do not keep (typing, events, pickers)
function textOf(d) {
  if (d.type === 'text' || d.type === 'note') return String(d.content || '').trim() || null;
  if (d.type === 'file' || d.type === 'audio') { const f = d.content || {}; return `[File] ${f.name || 'attachment'}${f.url ? '\n' + f.url : ''}`; }
  if (d.type === 'picker' && d.content && d.content.text) return String(d.content.text);
  return null;
}

// Who the visitor is: a signed-in trader (verified), else the name and email they gave
async function whoIs(c, sid) {
  let meta = {}; try { meta = (await call(c, 'GET', '/conversation/' + sid + '/meta')) || {}; } catch (e) { /* keep what the hook gave */ }
  const data = meta.data || {}; let uid = null;
  if (sigOk(String(data.fs_uid || ''), data.fs_sig)) { const u = await db.one('SELECT id FROM users WHERE id=$1', [+data.fs_uid]); if (u) uid = u.id; }
  return { uid, name: (meta.nickname || '').slice(0, 120) || null, email: (meta.email || '').slice(0, 200) || null };
}

const subjectOf = (t) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > 80 ? s.slice(0, 79).replace(/\s+\S*$/, '') + '…' : s || 'Live chat'; };

// The web hook address carries a key (Crisp does not sign its web hooks). An admin makes a random key in Settings > Integrations >
// Crisp (rotateHookKey): it is shown once and only its SHA-256 is kept (kv crisp.hookkey), and the previous key stops working.
// Until the first key is made, the older key derived from SECRETS_KEY (integrations.crispHookKey) is still accepted, so the
// address already pasted in Crisp keeps working after a deploy.
const keyHash = (k) => require('crypto').createHash('sha256').update(String(k)).digest('hex');
async function hookKeyInfo() { const r = await db.one("SELECT v FROM kv WHERE k='crisp.hookkey'"); return r && r.v && r.v.hash ? r.v : null; }
async function hookKeyOk(key) {
  const H = require('./hooks'); if (!key || key.length > 128) return false;
  const k = await hookKeyInfo();
  return k ? H.same(keyHash(key), k.hash) : H.same(key, I.crispHookKey());
}
async function rotateHookKey(actorId) {
  const key = require('crypto').randomBytes(24).toString('hex'); const at = new Date().toISOString();
  await db.q("INSERT INTO kv(k,v) VALUES('crisp.hookkey',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify({ hash: keyHash(key), at, by: actorId || null })]);
  await require('./core').audit(actorId || null, 'crisp.hookkey.rotate', 'crisp', { at });
  return { url: require('./auth').BASE() + '/api/hooks/crisp?key=' + key, at };
}

// Web hook from Crisp. The event is handled before the answer: 200 once it is saved, 500 when saving failed (logged in webhook_log,
// ids only), so a failed insert is never reported to Crisp as delivered. Crisp waits about 2 seconds; a slower event is still
// finished here after Crisp stops waiting. A repeat is harmless: the ticket is one per chat (crisp_session) and a message one per
// fingerprint (ext_id).
async function hook(req, res) {
  const H = require('./hooks'); const c = await conf(); const key = String(req.query.key || '');
  if (!c || !(await hookKeyOk(key))) { await H.refused('crisp', req, c ? 'bad key' : 'not configured'); return res.status(403).end(); }
  let ev; try { ev = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body)); } catch (e) { return res.status(400).end(); }
  if (!ev || ev.website_id !== c.websiteId) return res.status(200).end();
  const event = String(ev.event || '').slice(0, 60);
  try { await handle(c, ev.event, ev.data || {}); }
  catch (e) { console.error('Crisp hook', event, e.message); await H.log('crisp', event, false, 'not saved: ' + String((e && e.code) || 'error').slice(0, 40)); return res.status(500).end(); }
  res.status(200).end();
}

async function ticketFor(sid) { return db.one('SELECT * FROM tickets WHERE crisp_session=$1', [sid]); }

async function handle(c, event, d) {
  const sid = String(d.session_id || ''); if (!/^session_[0-9a-f-]{36}$/i.test(sid)) return;
  if (event === 'message:send' || event === 'message:received') {
    const text = textOf(d); if (!text) return;
    const visitor = d.from === 'user'; const fp = d.fingerprint != null ? String(d.fingerprint) : null;
    let t = await ticketFor(sid); let isNew = false;
    if (!t) {
      if (!visitor) return; // greetings and bot messages before the visitor writes do not open a ticket
      const who = await whoIs(c, sid);
      const row = await db.one(`INSERT INTO tickets(user_id,subject,category,channel,status,crisp_session,guest_name,guest_email) VALUES($1,$2,'General','Chat','open',$3,$4,$5)
        ON CONFLICT (crisp_session) WHERE crisp_session IS NOT NULL DO NOTHING RETURNING *`, [who.uid, subjectOf(text), sid, who.name || (d.user && d.user.nickname) || null, who.email]);
      if (row) { t = row; isNew = true; if (!who.uid) await db.q('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body) VALUES($1,NULL,true,true,$2)', [t.id, 'Live chat from a visitor who is not signed in. Their name and email are what they typed in the chat; confirm who they are before sharing account details.']); }
      else t = await ticketFor(sid);
    }
    if (fp && (await db.one('SELECT 1 FROM ticket_msgs WHERE ticket_id=$1 AND ext_id=$2', [t.id, fp]))) return; // our own reply coming back, or a repeat
    const by = visitor ? null : String((d.user && d.user.nickname) || 'Crisp').slice(0, 60);
    // a repeat delivered while the first is still being handled stops here too (the insert finds the fingerprint already saved)
    const saved = await db.one('INSERT INTO ticket_msgs(ticket_id,author_id,staff,internal,body,ext_id,ext_by,created_at) VALUES($1,NULL,$2,$3,$4,$5,$6,COALESCE(to_timestamp($7::double precision/1000), now())) ON CONFLICT DO NOTHING RETURNING id',
      [t.id, !visitor, d.type === 'note', text.slice(0, 5000), fp, by, d.timestamp || null]);
    if (!saved) return;
    // A visitor message (re)opens the ticket; an answer given in Crisp (an agent, or the AI agent) waits on the trader,
    // unless the AI agent handed the chat to the team.
    const handoff = !visitor && /transferred to our support team|team member will|connect you (with|to) (a|our)/i.test(text);
    const st = visitor || handoff ? 'open' : d.type === 'note' ? t.status : 'pending';
    await db.q('UPDATE tickets SET status=$2, updated_at=now() WHERE id=$1', [t.id, st]);
    if (visitor) await require('./support').onTraderMessage(t.id, text, { isNew, chat: true });
    if (isNew) require('./integrations').alert('ticket', `:speech_balloon: New live chat #${t.id}: ${subjectOf(text)}`);
    return;
  }
  const t = await ticketFor(sid); if (!t) return;
  if (event === 'session:set_email') { const em = String(d.email || '').slice(0, 200); if (em) await db.q('UPDATE tickets SET guest_email=$2 WHERE id=$1', [t.id, em]); }
  else if (event === 'session:set_nickname') { const n = String(d.nickname || '').slice(0, 120); if (n) await db.q('UPDATE tickets SET guest_name=$2 WHERE id=$1', [t.id, n]); }
  else if (event === 'session:set_data') { if (!t.user_id) { const who = await whoIs(c, sid); if (who.uid) await db.q('UPDATE tickets SET user_id=$2 WHERE id=$1 AND user_id IS NULL', [t.id, who.uid]); } }
  else if (event === 'session:set_state') { if (d.state === 'resolved' && t.status !== 'solved') await db.q("UPDATE tickets SET status='solved', updated_at=now() WHERE id=$1", [t.id]);
    else if (d.state === 'unresolved' && t.status === 'solved') await db.q("UPDATE tickets SET status='open', updated_at=now() WHERE id=$1", [t.id]); }
}

// Reply from the Support board into the chat. Returns Crisp's fingerprint so the echo is not saved twice.
async function reply(t, body, agent) {
  const c = await conf(); if (!c) { const e = new Error('Add the Crisp API token in Settings > Integrations > Crisp to answer chats from here.'); e.status = 400; throw e; }
  const d = await call(c, 'POST', '/conversation/' + t.crisp_session + '/message', { type: 'text', from: 'operator', origin: 'chat', content: body, user: { nickname: agent || 'FundedSky Support' } });
  return d && d.fingerprint != null ? String(d.fingerprint) : null;
}
// Solved or reopened on the board: same state in Crisp. A failure here never blocks the board.
async function setState(t, solved) { try { const c = await conf(); if (c && t.crisp_session) await call(c, 'PATCH', '/conversation/' + t.crisp_session + '/state', { state: solved ? 'resolved' : 'unresolved' }); } catch (e) { console.error('Crisp state', e.message); } }

module.exports = { hookKeyInfo, rotateHookKey, hook, reply, setState, identity, headers, ready, handle, sigFor, sigOk, SIG_TTL };

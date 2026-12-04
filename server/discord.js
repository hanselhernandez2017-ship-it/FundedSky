// Discord bot for the FundedSky community server. HTTP only: no gateway connection. Set up in Back Office › Settings ›
// Integrations › Discord (server/integrations.js); owner guide in docs/integrations/discord.md.
//
// 1. REST client (call): bot-token auth, a 10-second timeout per request, one request at a time from a small in-memory queue
//    (interaction work jumps the queue), 429 handled by waiting Retry-After (a global limit pauses the whole queue), one retry on a
//    5xx or a dropped connection. Every address is built by netguard.discordUrl, so nothing but https://discord.com/api/v10 is
//    reachable (a local stand-in via DISCORD_API_BASE outside production only). Certificate PNGs go up as multipart files.
// 2. Link Discord (OAuth2, scopes identify and guilds.join) from the trader dashboard. The state is tied to the session (an HMAC
//    of the session key, user, time and a nonce) and used once (auto_sent). Discord's access token is used for /users/@me and to
//    add the trader to the server, then dropped: no Discord user token is ever stored.
// 3. Role sync: Member for everyone linked, Evaluation with an open evaluation, Funded Trader with an open funded account
//    (decide). Run on link, a few seconds after account changes (syncSoon), every 15 minutes for anyone whose roles no longer match
//    what was last given (users.discord_roles), and once a night for everyone linked (force). Unlink takes them off.
// 4. Posts (plain embeds in #7CC4FF): payout paid, Just Funded, announcements, rule changes, campaigns with a promo, competitions
//    (start, end, a daily leaderboard of real standings) and status updates. Each one is claimed once (automations.once, the
//    auto_sent table) before it is sent and given back if Discord could not be reached, so a repeat (the immediate trigger and the
//    15-minute catch-up, two servers during a deploy) never posts twice and a failed post is tried again. Nothing from before the
//    bot was first set up (kv discord.since) is posted. Mock and test traders are never posted.
//    A trader is named (an @mention and their certificate) only when linked and "Share my wins on Discord" is on; otherwise the
//    post says "a trader" and carries the certificate variant with no name and no certificate ID (certs.png anon).
// 5. Interactions (POST /discord/interactions, index.js): Ed25519 signature on the raw body with the Public Key, PING, /link,
//    the Open a Ticket button (a private thread in the support channel with the trader added and the Moderator role pinged) and
//    the I Agree to the Rules button (the Member role).
const crypto = require('crypto');
const db = require('./db');
const NG = require('./netguard');
const I = require('./integrations');
const { clean, money, bad } = require('./util');

const BLUE = 0x7CC4FF;
const UA = 'DiscordBot (https://fundedsky.com, 1.0)';
const ET = 'America/New_York';
const K = (n) => '$' + Number(n) / 1000 + 'K';
const etDay = (d = new Date()) => new Date(d).toLocaleDateString('en-CA', { timeZone: ET });
const etHour = (d = new Date()) => Number(new Intl.DateTimeFormat('en-US', { timeZone: ET, hour: 'numeric', hourCycle: 'h23' }).format(d)) % 24;
const cut = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s; };
// Overridable in tests (tools/qa/discord.test.js): the once() claim, giving a claim back, the clock for waits
const D = {
  claim: (k) => require('./automations').once(k),
  release: (k) => db.q('DELETE FROM auto_sent WHERE key=$1', [k]).then(() => true),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms))
};

// ---------- settings ----------
// The saved settings when the integration is on (null when off). bot(): the same, only when a bot token and server are saved.
const conf = () => I.cfg('discord');
async function bot() { const c = await conf(); return c && c.botToken && /^\d{17,20}$/.test(c.guildId || '') ? c : null; }
// The settings whether on or off (the interactions endpoint must answer Discord's PING while the owner is still setting up)
const stored = () => require('./hooks').stored('discord');
const chan = (c, k) => (c && /^\d{17,20}$/.test(c['ch_' + k] || '') ? c['ch_' + k] : '');
const role = (c, k) => (c && /^\d{17,20}$/.test(c['role_' + k] || '') ? c['role_' + k] : '');
const oauthReady = (c) => !!(c && c.botToken && c.clientId && c.clientSecret && /^\d{17,20}$/.test(c.guildId || ''));

// ---------- REST client ----------
// A path safe to log: interaction follow-ups carry the live interaction token (/webhooks/<appId>/<token>/...), which is cut off
const safePath = (p) => String(p || '').replace(/^(\/webhooks\/\d+)\/.*$/, '$1/…').replace(/\?.*$/, '');
class DiscordError extends Error { constructor(status, body, path) { super((body && body.message) || 'Discord returned ' + status); this.status = status; this.code = body && body.code; this.path = safePath(path); } }
// A post worth trying again later: Discord did not answer, answered 5xx, or kept saying 429
const retryable = (e) => !(e instanceof DiscordError) || e.status >= 500 || e.status === 429;
const Q = []; let busy = false; let pauseUntil = 0; const MAXQ = 500;
function enqueue(fn, first) {
  if (Q.length >= MAXQ) return Promise.reject(new Error('Too many Discord requests waiting'));
  return new Promise((resolve, reject) => { const job = { fn, resolve, reject }; if (first) Q.unshift(job); else Q.push(job); pump(); });
}
async function pump() {
  if (busy) return; busy = true;
  try { while (Q.length) { const j = Q.shift(); try { j.resolve(await j.fn()); } catch (e) { j.reject(e); } } } finally { busy = false; }
}
// One request. opt: { token (bot token; default the saved one), auth: 'bot' | 'bearer' | 'none', bearer, json, form (urlencoded),
// files: [{ name, data: Buffer, type }], reason (audit log reason in Discord), first (jump the queue) }
async function call(method, path, opt = {}) {
  const url = NG.discordUrl(path);
  let token = opt.token; if (opt.auth !== 'none' && opt.auth !== 'bearer' && !token) { const c = await stored(); token = c && c.botToken; if (!token) throw new Error('Add the Bot Token in Settings › Integrations › Discord.'); }
  const run = async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = pauseUntil - Date.now(); if (wait > 0) await D.sleep(Math.min(wait, 30000));
      const headers = { 'User-Agent': UA };
      if (opt.auth === 'bearer') headers.Authorization = 'Bearer ' + opt.bearer; else if (opt.auth !== 'none') headers.Authorization = 'Bot ' + token;
      if (opt.reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(cut(opt.reason, 400));
      let body;
      if (opt.files && opt.files.length) { const fd = new FormData(); fd.append('payload_json', JSON.stringify(Object.assign({}, opt.json || {}, { attachments: opt.files.map((f, i) => ({ id: i, filename: f.name })) })));
        opt.files.forEach((f, i) => fd.append(`files[${i}]`, new Blob([f.data], { type: f.type || 'application/octet-stream' }), f.name)); body = fd; }
      else if (opt.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(opt.form).toString(); }
      else if (opt.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opt.json); }
      let r;
      try { r = await fetch(url, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(10000) }); }
      catch (e) { if (attempt < 1) { await D.sleep(1000); continue; } throw e; }
      const text = await r.text().catch(() => ''); let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) { j = null; }
      if (r.status === 429) {
        const sec = Number((j && j.retry_after) != null ? j.retry_after : r.headers.get('retry-after')) || 1;
        if ((j && j.global) || r.headers.get('x-ratelimit-global')) pauseUntil = Date.now() + sec * 1000;
        if (attempt < 3 && sec <= 60) { await D.sleep(Math.ceil(sec * 1000) + 50); continue; }
        throw new DiscordError(429, j, path);
      }
      if (r.status >= 500 && attempt < 1) { await D.sleep(1000); continue; }
      if (!r.ok) throw new DiscordError(r.status, j, path);
      return j;
    }
    throw new DiscordError(429, null, path);
  };
  return enqueue(run, !!opt.first);
}
// Tests only: resolves once no request is waiting or running, and clears a global rate-limit pause left by an earlier test
const _idle = async () => { while (busy || Q.length) await new Promise((r) => setTimeout(r, 5)); pauseUntil = 0; };
const embed = (o) => Object.assign({ color: BLUE }, o, { title: o.title ? cut(o.title, 256) : undefined, description: o.description ? cut(o.description, 4000) : undefined });
// Send a message to a mapped channel. mentions: Discord user ids that may be pinged (everything else, @everyone included, is not).
async function send(channelId, msg, files, mentions, roles) {
  return call('POST', `/channels/${channelId}/messages`, { json: Object.assign({}, msg, { allowed_mentions: { parse: [], users: mentions || [], roles: roles || [] } }), files, reason: 'FundedSky post' });
}
// Records a failure where Settings, Health and the top bar show it, never with a secret (Discord's message and the path only)
const failed = (what, e) => { const msg = `${what}: ${e.status ? 'Discord said ' + (e.message || e.status) : 'Discord did not answer'}`; console.error('[discord]', msg, safePath(e.path)); I.seen('discord', false, msg); };

// ---------- once() ----------
// Claim, send, and give the claim back when the send can be retried. Returns 'posted', 'dup' or 'failed'.
async function postOnce(key, what, fn) {
  if (!(await D.claim(key))) return 'dup';
  try { await fn(); I.seen('discord', true); return 'posted'; } catch (e) { if (retryable(e)) await D.release(key).catch(() => {}); failed(what, e); return 'failed'; }
}
// auto_sent keys never hold a Discord user id: a keyed hash of it instead (records survive a personal data deletion)
const idKey = (id) => I.mac('dcuser|' + id).slice(0, 24);
// When the bot was first set up: nothing that happened before it is posted
// markSince: called when the integration is saved with a bot token or webhook (integrations.save) and on each 15-minute run while
// it is set up, so the moment is fixed before the first post rather than by it
async function markSince() { await db.q("INSERT INTO kv(k,v) VALUES('discord.since', to_jsonb(now()::text)) ON CONFLICT (k) DO NOTHING"); }
async function since() {
  const r = await db.one("SELECT v FROM kv WHERE k='discord.since'"); if (r && r.v) return new Date(r.v);
  await db.q("INSERT INTO kv(k,v) VALUES('discord.since', to_jsonb(now()::text)) ON CONFLICT (k) DO NOTHING");
  return new Date(((await db.one("SELECT v FROM kv WHERE k='discord.since'")) || { v: new Date().toISOString() }).v);
}
// Mock and test traders (mock.js, seed.js demo traders) are never posted
const REAL_USER = "u.email NOT LIKE '%.fundedsky.test' AND COALESCE(u.settings->>'mock','') <> 'true'";

// ---------- signatures (interactions) ----------
const ED_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
// Discord signs timestamp + raw body with the application's Ed25519 key. publicKey and sig are hex. authentic() also refuses a
// timestamp more than 5 minutes off, so a captured request cannot be replayed later.
const authentic = (publicKey, sig, ts, raw) => require('./hooks').fresh(ts, 300) && verify(publicKey, sig, ts, raw);
function verify(publicKey, sig, ts, raw) {
  try {
    if (!/^[0-9a-f]{64}$/i.test(String(publicKey || '')) || !/^[0-9a-f]{128}$/i.test(String(sig || '')) || !/^\d{1,12}$/.test(String(ts || ''))) return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([ED_PREFIX, Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.concat([Buffer.from(String(ts)), Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ''))]), key, Buffer.from(sig, 'hex'));
  } catch (e) { return false; }
}

// ---------- addresses ----------
const H = () => require('./hosts');
const appUrl = (p) => (H().BASE() ? H().urlFor('app', p) : require('./auth').BASE() + '/app' + p);
const siteUrl = (p) => (H().BASE() ? H().urlFor('root', p) : require('./auth').BASE() + p);
// Where Discord sends the trader back. Under /api it answers on every host; app.<base> is where the dashboard lives, so that is
// the one registered in the Developer Portal: https://app.fundedsky.com/api/discord/callback in production.
const callbackUrl = () => (H().BASE() ? H().urlFor('app', '/api/discord/callback') : require('./auth').BASE() + '/api/discord/callback');
// The two addresses the owner pastes in the Developer Portal (Settings › Integrations › Discord shows them)
const setupUrls = () => ({ interactions: siteUrl('/discord/interactions'), redirect: callbackUrl() });
const settingsUrl = (q) => appUrl('/settings?tab=profile' + (q ? '&' + q : ''));

// ---------- OAuth state ----------
// state = <time>.<nonce>.<mac>: the mac covers the session key and the user, so a state made for one session is refused in any
// other (a link started by someone else cannot attach their Discord to this account). Valid 10 minutes, used once.
const STATE_MIN = 10;
function makeState(sessKey, uid, now = Date.now()) { const t = Math.floor(now / 1000).toString(36); const n = crypto.randomBytes(12).toString('base64url'); return `${t}.${n}.${I.mac(['dcstate', sessKey, uid, t, n].join('|')).slice(0, 32)}`; }
function checkState(state, sessKey, uid, now = Date.now()) {
  const m = /^([0-9a-z]{1,10})\.([A-Za-z0-9_-]{16})\.([0-9a-f]{32})$/.exec(String(state || '')); if (!m || !sessKey || !uid) return null;
  const want = I.mac(['dcstate', sessKey, uid, m[1], m[2]].join('|')).slice(0, 32);
  if (!crypto.timingSafeEqual(Buffer.from(want), Buffer.from(m[3]))) return null;
  const age = now / 1000 - parseInt(m[1], 36); if (!(age >= -60 && age <= STATE_MIN * 60)) return null;
  return m[2];
}

// ---------- role sync ----------
const MANAGED = ['member', 'evaluation', 'funded'];
// The roles a linked trader should have. row: { status, ev (an open evaluation), fu (an open funded account) }
// Competition practice accounts never count. A banned trader keeps nothing; a suspended one keeps Member only.
function decide(row) {
  if (!row || row.status === 'banned') return { member: false, evaluation: false, funded: false };
  const ok = row.status === 'active';
  return { member: true, evaluation: ok && !!row.ev, funded: ok && !!row.fu };
}
const ROLE_SQL = `SELECT u.id, u.tid, u.discord_id, u.status, u.discord_roles, u.discord_left_at,
  EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.comp IS NULL AND a.kind='evaluation' AND a.phase IN ('active','review','passed')) ev,
  EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.comp IS NULL AND a.kind='funded' AND a.phase IN ('active','review')) fu
  FROM users u WHERE u.discord_id IS NOT NULL`;
const keysOf = (want) => MANAGED.filter((k) => want[k]);
const same = (a, b) => JSON.stringify((a || []).slice().sort()) === JSON.stringify((b || []).slice().sort());
// Puts the roles right for one trader. force (link, nightly, Check Roles Now): read the member's roles from Discord and send only
// what differs from them; otherwise compare with what was last given (users.discord_roles) and send only what changed.
async function syncRow(c, u, force) {
  const want = decide(u); const prev = Array.isArray(u.discord_roles) ? u.discord_roles : null; const now = keysOf(want);
  // Not in the server any more (discord_left_at): nothing is sent until they re-link, click I Agree to the Rules, or the nightly
  // check (force) finds them back. Without this, every 15-minute run would try again for ever.
  if (!force && u.discord_left_at) return { changed: false, skipped: 'left' };
  if (!force && prev && same(prev, now)) return { changed: false };
  const left = async () => { if (!u.discord_left_at) await db.q("UPDATE users SET discord_roles='[]'::jsonb, discord_left_at=now() WHERE id=$1", [u.id]); return { changed: false, left: true }; };
  let have = null;
  if (force) { try { const m = await call('GET', `/guilds/${c.guildId}/members/${u.discord_id}`, { token: c.botToken }); have = new Set((m && m.roles) || []); } catch (e) { if (e.status === 404 && e.code === 10007) return left(); throw e; }
    if (u.discord_left_at) await db.q('UPDATE users SET discord_left_at=NULL WHERE id=$1', [u.id]); }
  for (const k of MANAGED) {
    const rid = role(c, k); if (!rid) continue; const had = have ? have.has(rid) : prev ? prev.includes(k) : null;
    if (had === want[k]) continue;
    try { await call(want[k] ? 'PUT' : 'DELETE', `/guilds/${c.guildId}/members/${u.discord_id}/roles/${rid}`, { token: c.botToken, reason: 'FundedSky role sync' }); }
    catch (e) { if (e.status === 404 && e.code === 10007) return left(); throw e; }
  }
  await db.q('UPDATE users SET discord_roles=$2 WHERE id=$1', [u.id, JSON.stringify(now)]);
  if (!same(prev || [], now) || u.discord_left_at) await require('./core').audit(null, 'discord.roles', u.tid, { discord: u.discord_id, from: prev || [], to: now });
  return { changed: true, roles: now };
}
async function syncUser(uid, force) {
  const c = await bot(); if (!c) return null; const u = await db.one(ROLE_SQL + ' AND u.id=$1', [uid]); if (!u) return null;
  return syncRow(c, u, force);
}
// A few seconds after an account changes (the change's transaction has committed by then); several changes at once sync once
const soon = new Map();
function syncSoon(uid) { if (!uid || soon.has(uid)) return; soon.set(uid, setTimeout(() => { soon.delete(uid); syncUser(uid).catch((e) => failed('Role sync', e)); }, 5000).unref()); }
// Everyone whose roles no longer match (every 15 minutes), or everyone linked (force, nightly)
async function syncAll(force) {
  const c = await bot(); if (!c) return 0; let n = 0;
  for (const u of await db.all(ROLE_SQL)) { const prev = Array.isArray(u.discord_roles) ? u.discord_roles : null; if (!force && (u.discord_left_at || (prev && same(prev, keysOf(decide(u)))))) continue;
    try { if ((await syncRow(c, u, force)).changed) n++; } catch (e) { failed('Role sync', e); if (!retryable(e)) continue; break; } }
  return n;
}

// ---------- link, unlink, share ----------
// Takes the community roles off one Discord account. keepAgreed: Member stays for someone who clicked I Agree to the Rules
// themselves. A member who is not in the server (404) has nothing to take off. Returns the roles that could not be removed.
async function dropRoles(c, discordId, reason, keepAgreed, first) {
  const out = []; if (!c || !discordId) return out;
  const agreed = keepAgreed && !!(await db.one('SELECT 1 FROM auto_sent WHERE key=$1', ['dc:agreed:' + idKey(discordId)]));
  for (const k of MANAGED) { const rid = role(c, k); if (!rid || (k === 'member' && agreed)) continue;
    try { await call('DELETE', `/guilds/${c.guildId}/members/${discordId}/roles/${rid}`, { token: c.botToken, reason, first }); } catch (e) { if (e.status !== 404) { out.push(k); failed('Remove roles', e); } } }
  return out;
}
async function forTrader(u) {
  const c = await conf(); const on = oauthReady(c);
  return { on, linked: !!u.discord_id, username: u.discord_username || '', linkedAt: u.discord_linked_at || null, share: !!u.discord_share_wins, open: on ? 'https://discord.com/channels/' + c.guildId : '' };
}
async function start(req, res) {
  if (!req.user) return res.redirect(appUrl('/login?next=' + encodeURIComponent('/settings?tab=profile')));
  const c = await conf(); if (!oauthReady(c)) return res.redirect(settingsUrl('dc=off'));
  const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: callbackUrl(), response_type: 'code', scope: 'identify guilds.join', state: makeState(req.sess, req.user.id), prompt: 'consent' });
  res.redirect('https://discord.com/oauth2/authorize?' + q);
}
async function callback(req, res) {
  const back = (code) => res.redirect(settingsUrl('dc=' + code));
  if (!req.user) return res.redirect(appUrl('/login?next=' + encodeURIComponent('/settings?tab=profile')));
  if (req.query.error) return back(req.query.error === 'access_denied' ? 'denied' : 'failed');
  const nonce = checkState(req.query.state, req.sess, req.user.id); if (!nonce || !(await D.claim('dcstate:' + nonce))) return back('state');
  const c = await conf(); if (!oauthReady(c)) return back('off');
  let tok, me;
  try {
    tok = await call('POST', '/oauth2/token', { auth: 'none', form: { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'authorization_code', code: String(req.query.code || '').slice(0, 200), redirect_uri: callbackUrl() }, first: true });
    if (!tok || !tok.access_token) throw new Error('no token');
    me = await call('GET', '/users/@me', { auth: 'bearer', bearer: tok.access_token, first: true });
    if (!me || !/^\d{17,20}$/.test(String(me.id || ''))) throw new Error('no user');
  } catch (e) { failed('Link Discord', e); return back('failed'); }
  const name = clean(me.global_name || me.username, 60) || clean(me.username, 60);
  const other = await db.one('SELECT id FROM users WHERE discord_id=$1 AND id<>$2', [me.id, req.user.id]); if (other) return back('taken');
  const was = await db.one('SELECT discord_id FROM users WHERE id=$1', [req.user.id]);
  // Linking a different Discord account: the old one loses the roles it got through this link first, as Unlink does
  const replaced = was && was.discord_id && was.discord_id !== me.id ? was.discord_id : null;
  const oldLeft = replaced ? await dropRoles(c, replaced, 'Linked a different Discord account in the FundedSky dashboard', true, true) : [];
  try { await db.q('UPDATE users SET discord_id=$2, discord_username=$3, discord_linked_at=now(), discord_roles=NULL, discord_left_at=NULL WHERE id=$1', [req.user.id, me.id, name]); }
  catch (e) { if (e.code === '23505') return back('taken'); throw e; }
  await require('./core').audit(req.user.id, 'discord.link', req.user.tid, { discord: me.id, username: name, replaced: replaced || undefined, oldRolesLeft: oldLeft.length ? oldLeft : undefined });
  // Add them to the server (201 added; 204 already a member, when Discord ignores the roles sent, so role sync gives them below)
  let joined = true;
  try { await call('PUT', `/guilds/${c.guildId}/members/${me.id}`, { token: c.botToken, json: Object.assign({ access_token: tok.access_token }, role(c, 'member') ? { roles: [role(c, 'member')] } : {}), reason: 'Linked from the FundedSky dashboard', first: true }); }
  catch (e) { joined = false; failed('Add to server', e); }
  tok = null;
  if (joined) await syncUser(req.user.id, true).catch((e) => failed('Role sync', e));
  return back(joined ? 'linked' : 'nojoin');
}
async function unlink(user) {
  const u = await db.one('SELECT id, tid, discord_id, discord_roles FROM users WHERE id=$1', [user.id]); if (!u || !u.discord_id) bad('Your Discord account is not linked.');
  // Member stays for someone who agreed to the server rules themselves (the rules button), as it would for anyone else there
  const left = await dropRoles(await bot(), u.discord_id, 'Unlinked in the FundedSky dashboard', true, true);
  await db.q('UPDATE users SET discord_id=NULL, discord_username=NULL, discord_linked_at=NULL, discord_share_wins=false, discord_roles=NULL, discord_left_at=NULL WHERE id=$1', [u.id]);
  await require('./core').audit(user.id, 'discord.unlink', u.tid, { discord: u.discord_id, rolesLeft: left.length ? left : undefined });
  return { ok: true, rolesLeft: left };
}
// Personal data deleted (admin.js anonymize, which clears the discord_* columns in its own update): every community role off the
// Discord account. Fire-and-forget, capped at 30 seconds, so a Discord outage never holds up the deletion.
function forgetRoles(discordId) {
  if (!discordId) return;
  const work = bot().then((c) => dropRoles(c, discordId, 'Personal data deleted', false, false));
  Promise.race([work, new Promise((r) => setTimeout(r, 30000).unref())]).catch((e) => console.error('[discord] forget', e.message));
}
async function setShare(user, on) {
  if (typeof on !== 'boolean') bad('Choose on or off.');
  const u = await db.one('SELECT tid, discord_id, discord_share_wins FROM users WHERE id=$1', [user.id]); if (!u.discord_id && on) bad('Link your Discord account first.');
  if (!!u.discord_share_wins !== on) { await db.q('UPDATE users SET discord_share_wins=$2 WHERE id=$1', [user.id, on]); await require('./core').audit(user.id, 'discord.share', u.tid, { from: !!u.discord_share_wins, to: on }); }
  return { ok: true, share: on };
}

// ---------- payout and Just Funded posts ----------
// Named on Discord only when linked, Share My Wins on Discord is on, and not banned (a banned trader falls back to anonymous)
const optedIn = (u) => !!(u && u.discord_id && u.discord_share_wins && (u.status || u.ustatus) !== 'banned');
const planName = (cat, id) => { const p = cat && (cat.plans || []).find((x) => x.id === id); return (p && (p.short || p.name)) || ''; };
// The message for a paid payout (pure: tests call it). p: payout, a: account, u: trader, cat: catalog.
function payoutMessage(p, a, u, cat) {
  const named = optedIn(u); const plan = planName(cat, a.plan); const what = `${K(a.size)}${plan ? ' ' + plan : ''} ${a.kind === 'funded' && plan !== 'Instant' ? 'funded account' : 'account'}`;
  return { named, mention: named ? u.discord_id : null, json: { embeds: [embed({ title: 'Payout Sent', description: named ? `<@${u.discord_id}> was paid **${money(p.amount)}** from a ${what}. Congrats!` : `A FundedSky trader was paid **${money(p.amount)}** from a ${what}. Congrats!`,
    fields: [{ name: 'Amount', value: money(p.amount), inline: true }, { name: 'Account Size', value: K(a.size), inline: true }].concat(plan ? [{ name: 'Plan', value: plan, inline: true }] : []), image: { url: 'attachment://certificate.png' }, url: undefined })] } };
}
function fundedMessage(a, u, cat) {
  const named = optedIn(u); const plan = planName(cat, a.plan); const ev = `${K(a.size)}${plan ? ' ' + plan : ''} Evaluation`;
  return { named, mention: named ? u.discord_id : null, json: { embeds: [embed({ title: 'Just Funded', description: named ? `<@${u.discord_id}> passed the ${ev} and is now funded. Congrats!` : `A FundedSky trader passed a ${ev} and is now funded. Congrats!`,
    fields: [{ name: 'Account Size', value: K(a.size), inline: true }].concat(plan ? [{ name: 'Plan', value: plan, inline: true }] : []), image: { url: 'attachment://certificate.png' } })] } };
}
// The certificate as a file, or none (switched off, revoked, or it could not be drawn: the post still goes out without it)
async function certFile(kind, ref, named) {
  try { const C = require('./certs'); const c = await C.forPost(kind, ref); if (!c) return null; return { name: 'certificate.png', type: 'image/png', data: C.png(c, !named) }; } catch (e) { console.error('[discord] certificate', e.message); return null; }
}
const withImage = (m, f) => { if (!f) m.json.embeds.forEach((e) => { delete e.image; }); return m; };
// Payouts paid from an account FundedSky closed with the trader (banned, data deleted) are never posted, as before
const PAY_SQL = `SELECT p.code, p.amount, p.paid_at, p.status, a.size, a.plan, a.kind, a.phase, a.breach_reason, u.id uid, u.discord_id, u.discord_share_wins, u.status ustatus
  FROM payouts p JOIN accounts a ON a.id=p.account_id JOIN users u ON u.id=p.user_id WHERE ${REAL_USER}`;
async function postPayout(code) {
  const r = await db.one(PAY_SQL + ' AND p.code=$1', [code]); if (!r || r.status !== 'paid' || r.ustatus === 'banned' || (r.phase === 'closed' && r.breach_reason === 'Account closed by FundedSky')) return 'skip';
  if (new Date(r.paid_at) < (await since())) return 'skip';
  const c = await bot();
  if (!c) { const old = await conf(); if (!old || !old.webhookUrl) return 'skip';
    return postOnce('dc:payout:' + code, 'Payout post (webhook)', async () => { if (!(await I.announce(`Another payout sent: ${money(r.amount)} to a ${r.size / 1000}K ${r.plan === 'instant' ? 'Instant' : 'funded'} trader. Congrats!`))) throw new Error('webhook'); }); }
  const ch = chan(c, 'payouts'); if (!ch) return 'skip';
  return postOnce('dc:payout:' + code, 'Payout post', async () => {
    const cat = await require('./core').catalog(); const u = { discord_id: r.discord_id, discord_share_wins: r.discord_share_wins, status: r.ustatus };
    const m = payoutMessage({ amount: r.amount }, { size: r.size, plan: r.plan, kind: r.kind }, u, cat); const f = await certFile('payout', code, m.named);
    await send(ch, withImage(m, f).json, f ? [f] : null, m.mention ? [m.mention] : []);
  });
}
async function postFunded(fundedId) {
  const a = await db.one(`SELECT a.id, a.parent_id, a.size, a.plan, a.kind, a.funded_at, u.discord_id, u.discord_share_wins, u.status ustatus FROM accounts a JOIN users u ON u.id=a.user_id WHERE ${REAL_USER} AND a.id=$1 AND a.kind='funded' AND a.parent_id IS NOT NULL AND a.comp IS NULL`, [fundedId]);
  if (!a || a.ustatus === 'banned' || !a.funded_at || new Date(a.funded_at) < (await since())) return 'skip';
  const c = await bot(); const ch = chan(c, 'payouts'); if (!ch) return 'skip';
  return postOnce('dc:funded:' + a.id, 'Just Funded post', async () => {
    const m = fundedMessage(a, a, await require('./core').catalog()); const f = await certFile('passed', a.parent_id, m.named);
    await send(ch, withImage(m, f).json, f ? [f] : null, m.mention ? [m.mention] : []);
  });
}
// Called inside the transaction that pays (core.reviewPayout) or funds (core.activateFunded): posted a few seconds later, after
// the commit. A rolled-back change is not 'paid' or not there by then, so nothing is posted.
const later = (fn) => { setTimeout(() => { fn().catch((e) => failed('Post', e)); }, 3000).unref(); };
const payoutSoon = (code) => later(() => postPayout(code));
const fundedSoon = (id) => later(() => postFunded(id));
const compsSoon = () => later(() => postComps());

// ---------- announcements ----------
const abs = (l) => (!l ? '' : /^https:\/\//.test(l) ? l : /^\/app(#|\/|$)/.test(l) ? appUrl(l.replace(/^\/app#?/, '/').replace(/^\/\//, '/')) : siteUrl(l));
const annMessage = (a) => ({ embeds: [embed({ title: a.title, description: a.body || undefined, url: abs(a.link) || undefined })] });
async function postAnnouncements() {
  const c = await bot(); if (!c) return 0; const A = require('./announce'); const L = ((await db.one("SELECT v FROM kv WHERE k='list.announcements'")) || {}).v || []; let n = 0;
  for (const a of L) {
    if (!a || !a.id || !A.isLive(a)) continue;
    if (a.discord && chan(c, 'announcements') && (await postOnce('dc:ann:' + a.id, 'Announcement post', () => send(chan(c, 'announcements'), annMessage(a)))) === 'posted') n++;
    if (a.discordFunded && a.who === 'Funded Traders' && chan(c, 'funded_news') && (await postOnce('dc:annf:' + a.id, 'Funded news post', () => send(chan(c, 'funded_news'), annMessage(a)))) === 'posted') n++;
  }
  return n;
}

// ---------- rule changes ----------
// What changed in the trader-facing rule tables (server/ruletable.js, the same tables as the public Rules page) between two catalogs
function ruleDiff(prev, next) {
  const RT = require('./ruletable'); const out = []; const ids = [...new Set([...(prev.plans || []), ...(next.plans || [])].filter((p) => p.active !== false).map((p) => p.id))];
  for (const id of ids) {
    const a = (() => { try { return (prev.plans || []).some((p) => p.id === id && p.active !== false) ? RT.planTable(prev, id) : null; } catch (e) { return null; } })();
    const b = (() => { try { return (next.plans || []).some((p) => p.id === id && p.active !== false) ? RT.planTable(next, id) : null; } catch (e) { return null; } })();
    const name = ((b || a) && ((b || a).plan.short || (b || a).plan.name)) || id;
    if (!a && b) { out.push(`${name}: new plan`); continue; } if (a && !b) { out.push(`${name}: no longer offered`); continue; } if (!a || !b) continue;
    b.sizes.filter((z) => !a.sizes.includes(z)).forEach((z) => out.push(`${name} ${K(z)}: new size`)); a.sizes.filter((z) => !b.sizes.includes(z)).forEach((z) => out.push(`${name} ${K(z)}: no longer offered`));
    const rowsOf = (t) => { const m = new Map(); let sec = ''; t.rows.forEach((r) => { if (r.length === 1) { sec = r[0]; return; } t.sizes.forEach((z, i) => m.set(`${sec}|${r[0]}|${z}`, r[i + 1])); }); return m; };
    const ra = rowsOf(a), rb = rowsOf(b); const by = new Map();
    for (const [k, v] of rb) { if (!ra.has(k) || ra.get(k) === v) continue; const [sec, label, z] = k.split('|'); const g = `${sec}|${label}`; if (!by.has(g)) by.set(g, []); by.get(g).push(`${K(z)} ${ra.get(k)} → ${v}`); }
    for (const [g, ch] of by) { const [sec, label] = g.split('|'); out.push(`${name}${sec && sec !== 'Payouts' ? ' ' + sec : ''}, ${label}: ${ch.join('; ')}`); }
  }
  return out;
}
async function rulesChanged(prev, next) {
  const c = await bot(); const ch = chan(c, 'rules_updates'); if (!ch) return 'skip';
  const lines = ruleDiff(prev, next); if (!lines.length) return 'skip';
  const shown = lines.slice(0, 12); const more = lines.length - shown.length;
  return postOnce('dc:rules:v' + (next.version || Date.now()), 'Rule update post', () => send(ch, { embeds: [embed({ title: 'Rule Update', description: shown.map((l) => '• ' + l).join('\n') + (more ? `\n• and ${more} more` : '') + '\n\nThese apply to accounts bought from now on. Each account keeps the rules shown on its own Rules tab.', url: siteUrl('/rules') })] }));
}

// ---------- campaigns (deals) ----------
const HERO = (art) => require('path').join(__dirname, '..', 'web', 'runtime', 'mail', 'h', art + '.jpg');
const dayShort = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '');
async function campaignMessage(cp, p) {
  const CA = require('./campaigns'); const b = cp.body || {};
  const pctN = (p && (p.vtype || 'percent') === 'percent' && (p.value != null || p.pct != null)) ? String(p.value != null ? p.value : p.pct) + '%' : ''; const pct = pctN ? pctN + ' Off' : '';
  const fill = (t) => String(t || '').replace(/\{code\}/g, cp.promo).replace(/\{pct\}/g, pctN).replace(/\{first_name\}/g, 'there').replace(/\{\w+\}/g, '');
  const st = dayShort(p.starts || p.start), en = dayShort(p.ends || p.end); const dates = st && en ? `${st} to ${en}` : en ? `Until ${en}` : st ? `From ${st}` : '';
  const url = /^\//.test((b.cta || {}).url || '') || /^https:\/\//.test((b.cta || {}).url || '') ? abs(b.cta.url) : H().BASE() ? H().urlFor('checkout', '/?code=' + encodeURIComponent(cp.promo)) : siteUrl('/checkout?code=' + encodeURIComponent(cp.promo));
  const art = CA.artOf(cp); const file = require('fs').existsSync(HERO(art)) ? { name: 'deal.jpg', type: 'image/jpeg', data: require('fs').readFileSync(HERO(art)) } : null;
  const e = embed({ title: fill(b.headline || cp.subject || cp.name), description: cut(fill((b.offer || {}).text || String(b.intro || '').split(/\n{2,}/)[0]), 600) || undefined, url,
    fields: [{ name: 'Promo Code', value: '`' + cp.promo + '`', inline: true }].concat(pct ? [{ name: 'Discount', value: pct, inline: true }] : [], dates ? [{ name: 'Dates', value: dates, inline: true }] : []) });
  if (file) e.image = { url: 'attachment://deal.jpg' };
  return { json: { embeds: [e] }, file };
}
// Campaigns with a promo code that went out (sending or sent) in the last 2 days, once each, while the code still works
async function postCampaigns() {
  const c = await bot(); const ch = chan(c, 'deals'); if (!ch) return 0; const s0 = await since(); let n = 0; const CA = require('./campaigns');
  for (const cp of await db.all("SELECT * FROM campaigns WHERE promo IS NOT NULL AND status IN ('sending','sent') AND send_at <= now() AND send_at > now() - interval '2 days' AND send_at >= $1 ORDER BY send_at", [s0])) {
    const live = await CA.promoLive(cp.promo, new Date()).catch(() => ({ ok: false })); if (!live.ok) continue;
    if ((await postOnce('dc:campaign:' + cp.id, 'Deal post', async () => { const m = await campaignMessage(cp, live.p); await send(ch, m.json, m.file ? [m.file] : null); })) === 'posted') n++;
  }
  return n;
}

// ---------- competitions ----------
const signed = (v) => (v >= 0 ? '+' : '−') + money(Math.abs(v));
// Owner's rule (Dec 3): a trader is named in competition posts only when linked AND Share My Wins on Discord is on, and then only as
// their @mention. Everyone else is "Trader #<rank>": no name, no country. Standings and winners are posted only when every trader in
// them is real: a mock or test trader anywhere in them means no post.
async function allReal(uids) { if (!uids.length) return true; const r = await db.all(`SELECT u.id FROM users u WHERE u.id = ANY($1) AND ${REAL_USER}`, [uids]); return r.length === new Set(uids).size; }
// uid -> Discord id, for the traders in a post who opted in
async function optedMap(uids) { if (!uids.length) return new Map(); return new Map((await db.all("SELECT id, discord_id FROM users WHERE id = ANY($1) AND discord_id IS NOT NULL AND discord_share_wins AND status <> 'banned'", [uids])).map((r) => [r.id, r.discord_id])); }
const who = (opted, uid, rank) => (opted.has(uid) ? `<@${opted.get(uid)}>` : `Trader #${rank}`);
// The two posts that list traders (pure: tests call them). top: ranked board rows { uid, rank, pnl, pct }; W: stored winners
// { uid, place, pos, rank, prize }; opted: optedMap(). Returns { json, mentions }.
function leaderboardMessage(cp, top, total, opted, day) {
  const lines = top.map((x) => `**${x.rank}.** ${who(opted, x.uid, x.rank)} · ${signed(x.pnl)} (${x.pct}%)`);
  return { mentions: top.filter((x) => opted.has(x.uid)).map((x) => opted.get(x.uid)), json: { embeds: [embed({ title: 'Daily Leaderboard', description: `**${cp.n}**, standings at the end of ${day}\n\n${lines.join('\n')}\n\n${total} ranked ${total === 1 ? 'trader' : 'traders'}.`, url: siteUrl('/competitions') })] } };
}
function resultsMessage(cp, W, opted, showWinners) {
  const lines = showWinners && W.length ? '\n\n' + W.slice(0, 10).map((w) => `**${w.place}:** ${who(opted, w.uid, w.rank || w.pos)} · ${w.prize}`).join('\n') : '';
  const desc = `**${cp.n}** has ended.` + (lines || (W.length ? ' The winners have been told in their dashboard.' : ' Nobody finished in profit, so no prizes were won.'));
  return { mentions: showWinners ? W.slice(0, 10).filter((w) => opted.has(w.uid)).map((w) => opted.get(w.uid)) : [], json: { embeds: [embed({ title: 'Competition Results', description: desc, url: siteUrl('/competitions') })] } };
}
async function postComps() {
  const c = await bot(); const ch = chan(c, 'competitions'); if (!ch) return 0; const CO = require('./comps'); const sinceDay = etDay(await since()); const today = etDay(); let n = 0;
  const set = await CO.settings();
  for (const cp of await CO.list()) {
    if (/^M-/.test(cp.id)) continue; const url = appUrl('/competitions');
    if (cp.st !== 'upcoming' && cp.startAt && cp.startAt >= sinceDay && (await postOnce('dc:comp:start:' + cp.id, 'Competition post', () => send(ch, { embeds: [embed({ title: 'Competition Started', description: `**${cp.n}** is live${cp.start && cp.end ? ` from ${cp.start} to ${cp.end}` : ''}. Every entrant trades a free ${cp.size}. ${cp.rule}.`, url, fields: [{ name: 'Prizes', value: cut(cp.prize || 'See the Competitions page', 1000) }, { name: 'Entry', value: cp.entry || 'Free', inline: true }] })] }))) === 'posted') n++;
    if (cp.st === 'ended' && cp.endAt && cp.endAt >= sinceDay) {
      const W = (((await db.one("SELECT v FROM kv WHERE k='store.competitions.winners'")) || {}).v || {})[cp.id] || [];
      if (await allReal(W.map((w) => w.uid))) {
        const m = resultsMessage(cp, W, await optedMap(W.map((w) => w.uid)), set.pubLb !== false);
        if ((await postOnce('dc:comp:end:' + cp.id, 'Competition post', () => send(ch, m.json, null, m.mentions))) === 'posted') n++;
      }
    }
    // Daily leaderboard: once a day after 5:00 PM ET, real standings only (the board every page ranks with), only when someone is ranked
    if (cp.st === 'live' && etHour() >= 17 && set.pubLb !== false) {
      const B = await CO.board(cp.id); const top = B.rows.filter((x) => x.state === 'ranked').slice(0, 10);
      if (top.length && (await allReal(top.map((x) => x.uid)))) {
        const m = leaderboardMessage(cp, top, B.total.ranked, await optedMap(top.map((x) => x.uid)), new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: ET }));
        if ((await postOnce(`dc:comp:lb:${cp.id}:${today}`, 'Leaderboard post', () => send(ch, m.json, null, m.mentions))) === 'posted') n++;
      }
    }
  }
  return n;
}

// ---------- status, panels, commands (back office) ----------
async function postStatus(actor, b) {
  const c = await bot(); if (!c) bad('Set up the Discord bot first (Bot Token and Server ID).'); const ch = chan(c, 'status'); if (!ch) bad('Pick the Status channel in Settings › Integrations › Discord.');
  const title = clean(b && b.title, 120); const body = clean(b && b.body, 1800); if (!title) bad('Give the update a title.'); if (!body) bad('Write the update.');
  try { const m = await send(ch, { embeds: [embed({ title, description: body, url: siteUrl('/status'), timestamp: new Date().toISOString() })] }); await require('./core').audit(actor, 'discord.status', ch, { title, message: m && m.id }); I.seen('discord', true); return { ok: true }; }
  catch (e) { failed('Status post', e); bad('Discord did not take the post: ' + (e.message || 'no answer') + '. Check the bot can send messages in the Status channel.', 502); }
}
const PANELS = {
  ticket: { ch: 'support', label: 'Open a Ticket', style: 1, id: 'fs:ticket', text: 'Need help with your account? Click **Open a Ticket**. A private thread opens here that only you and our team can see.' },
  rules: { ch: 'rules', label: 'I Agree to the Rules', style: 3, id: 'fs:rules', text: 'Read the server rules above. Then click **I Agree to the Rules** to get access to the rest of the server.' }
};
async function postPanel(actor, kind, text) {
  const P = PANELS[kind]; if (!P) bad('Pick the ticket panel or the rules panel.'); const c = await bot(); if (!c) bad('Set up the Discord bot first (Bot Token and Server ID).');
  const ch = chan(c, P.ch); if (!ch) bad(`Pick the ${P.ch === 'support' ? 'Support' : 'Rules'} channel in Settings › Integrations › Discord.`);
  if (kind === 'rules' && !role(c, 'member')) bad('Pick the Member role first: the button gives it.'); if (kind === 'ticket' && !role(c, 'moderator')) bad('Pick the Moderator role first: new tickets ping it.');
  const content = clean(text, 1800) || P.text;
  try { const m = await send(ch, { content, components: [{ type: 1, components: [{ type: 2, style: P.style, label: P.label, custom_id: P.id }] }] }); await require('./core').audit(actor, 'discord.panel', ch, { kind, message: m && m.id }); return { ok: true }; }
  catch (e) { failed('Panel post', e); bad('Discord did not take the post: ' + (e.message || 'no answer') + '.', 502); }
}
const COMMANDS = [{ name: 'link', type: 1, description: 'Link your Discord to your FundedSky account to get your trader roles', dm_permission: false }];
async function registerCommands(actor) {
  const c = await bot(); if (!c || !/^\d{17,20}$/.test(c.appId || '')) bad('Save the Application ID, Bot Token and Server ID first.');
  try { const r = await call('PUT', `/applications/${c.appId}/guilds/${c.guildId}/commands`, { token: c.botToken, json: COMMANDS }); await require('./core').audit(actor, 'discord.commands', c.guildId, { commands: (r || []).map((x) => x.name) }); return { ok: true, n: (r || []).length }; }
  catch (e) { failed('Register commands', e); bad('Discord did not register the commands: ' + (e.message || 'no answer') + '. Check the Application ID and that the bot was added with the applications.commands scope.', 502); }
}
// Channels and roles of the server, for the pickers in the Keys drawer (works before the integration is switched on)
async function guildLists() {
  const c = await stored(); if (!c || !c.botToken || !/^\d{17,20}$/.test(c.guildId || '')) bad('Save the Bot Token and Server ID first.');
  try { const [chs, rs] = await Promise.all([call('GET', `/guilds/${c.guildId}/channels`, { token: c.botToken }), call('GET', `/guilds/${c.guildId}/roles`, { token: c.botToken })]);
    return { channels: (chs || []).filter((x) => [0, 5, 15].includes(x.type)).sort((a, b) => a.position - b.position).map((x) => ({ id: x.id, name: x.name })), roles: (rs || []).filter((x) => x.name !== '@everyone' && !x.managed).sort((a, b) => b.position - a.position).map((x) => ({ id: x.id, name: x.name })) }; }
  catch (e) { bad('Discord did not list the server: ' + (e.message || 'no answer') + '. Check the Bot Token, the Server ID and that the bot is in the server.', 502); }
}
// Settings › Test: the token (GET /users/@me), the server, every mapped channel the bot must see, every mapped role, and the bot's
// own role sitting above the roles it gives. Posts nothing.
async function test(c) {
  if (!/^\d{17,20}$/.test(c.guildId || '')) throw new Error('Add the Server ID.');
  let me; try { me = await call('GET', '/users/@me', { token: c.botToken, first: true }); } catch (e) { throw new Error(e.status === 401 ? 'Discord refused the Bot Token. Reset it in the Developer Portal > Bot and paste the new one.' : 'Discord did not answer: ' + e.message); }
  const probs = []; let g = null; try { g = await call('GET', `/guilds/${c.guildId}`, { token: c.botToken, first: true }); } catch (e) { throw new Error(`The bot is not in the server ${c.guildId}. Invite it with the link in docs/integrations/discord.md.`); }
  const L = I.DC_CHANNELS; const unset = [];
  for (const [k, label] of L) { const id = chan(c, k); if (!id) { unset.push(label.replace(/ \(.*$/, '')); continue; }
    try { const x = await call('GET', `/channels/${id}`, { token: c.botToken, first: true }); if (x.guild_id !== c.guildId) probs.push(`${label.replace(/ \(.*$/, '')} is in another server`); } catch (e) { probs.push(`the bot cannot see ${label.replace(/ \(.*$/, '')} (${e.status === 403 ? 'Missing Access' : e.status === 404 ? 'no such channel' : e.message})`); } }
  const rs = await call('GET', `/guilds/${c.guildId}/roles`, { token: c.botToken, first: true }).catch(() => []); const pos = new Map((rs || []).map((x) => [x.id, x.position]));
  for (const [k, label] of I.DC_ROLES) { const id = role(c, k); if (id && !pos.has(id)) probs.push(`no role ${label.replace(/ \(.*$/, '')} with that ID`); }
  const mine = await call('GET', `/guilds/${c.guildId}/members/${me.id}`, { token: c.botToken, first: true }).catch(() => null); const top = Math.max(0, ...((mine && mine.roles) || []).map((r) => pos.get(r) || 0));
  const low = ['member', 'evaluation', 'funded'].filter((k) => role(c, k) && pos.has(role(c, k)) && pos.get(role(c, k)) >= top).map((k) => I.DC_ROLES.find((x) => x[0] === k)[1]);
  if (low.length) probs.push(`move the bot's role above ${low.join(', ')} in Server Settings > Roles`);
  if (probs.length) throw new Error(`Connected as ${me.username}, but ${probs.join('; ')}.`);
  return `Connected as ${me.username} to ${g.name}.` + (unset.length ? ` Not picked yet: ${unset.join(', ')}.` : ' Every channel and role checks out.');
}

// ---------- interactions ----------
const EPH = 64;
const reply = (content) => ({ type: 4, data: { content, flags: EPH, allowed_mentions: { parse: [] } } });
// Edit the deferred reply ("thinking…") with the answer. Interaction webhooks use the interaction token, not the bot token.
const finish = (appId, token, content) => call('PATCH', `/webhooks/${appId}/${token}/messages/@original`, { auth: 'none', json: { content, allowed_mentions: { parse: [] } }, first: true });
async function rulesGate(c, it) {
  const uid = it.member && it.member.user && it.member.user.id; const rid = role(c, 'member');
  if (!rid) return { now: reply('Setup is not finished yet. Ask a moderator for access.') };
  if ((it.member.roles || []).includes(rid)) return { now: reply('You already have access. Welcome back.') };
  return { now: { type: 5, data: { flags: EPH } }, later: async () => {
    let msg = "You're in. Welcome to FundedSky.";
    try { await call('PUT', `/guilds/${c.guildId}/members/${uid}/roles/${rid}`, { token: c.botToken, reason: 'Agreed to the rules', first: true }); await D.claim('dc:agreed:' + idKey(uid)); await db.q('UPDATE users SET discord_left_at=NULL WHERE discord_id=$1 AND discord_left_at IS NOT NULL', [uid]); await require('./core').audit(null, 'discord.rules_agree', 'discord:' + uid, {}); }
    catch (e) { failed('Rules button', e); msg = 'We could not give you access just now. Try again in a minute, or ask a moderator.'; }
    await finish(it.application_id, it.token, msg); } };
}
async function openTicket(c, it) {
  const u = it.member && it.member.user; const sup = chan(c, 'support'); const mod = role(c, 'moderator');
  if (!sup) return { now: reply('Tickets are not set up yet. Email support@fundedsky.com and we will help.') };
  if (!(await D.claim(`dc:ticket:${idKey(u.id)}:${Math.floor(Date.now() / 600000)}`))) return { now: reply('You opened a ticket a few minutes ago. Check your threads in this channel.') };
  return { now: { type: 5, data: { flags: EPH } }, later: async () => {
    let msg;
    try {
      const name = ('Ticket ' + String(u.global_name || u.username || u.id).replace(/[^\p{L}\p{N} ._-]/gu, '')).slice(0, 90);
      const th = await call('POST', `/channels/${sup}/threads`, { token: c.botToken, json: { name, type: 12, invitable: false, auto_archive_duration: 10080 }, reason: 'Ticket opened', first: true });
      await call('PUT', `/channels/${th.id}/thread-members/${u.id}`, { token: c.botToken, first: true });
      await call('POST', `/channels/${th.id}/messages`, { token: c.botToken, json: { content: `<@${u.id}> thanks for reaching out. Tell us what you need here${mod ? `, and <@&${mod}> will reply in this thread` : ''}. Never share your password or card details.`, allowed_mentions: { parse: [], users: [u.id], roles: mod ? [mod] : [] } }, first: true });
      if (chan(c, 'mod_log')) send(chan(c, 'mod_log'), { content: `Ticket opened by <@${u.id}>: <#${th.id}>` }).catch(() => {});
      msg = `Your ticket is open: <#${th.id}>`;
    } catch (e) { failed('Open a Ticket', e); msg = 'We could not open a ticket just now. Try again in a minute, or email support@fundedsky.com.'; }
    await finish(it.application_id, it.token, msg); } };
}
// Decides the answer to one verified interaction: { now: the HTTP answer, later: work after answering (deferred replies) }
async function handle(c, it, on) {
  if (it.type === 1) return { now: { type: 1 } };
  if (!on) return { now: reply('The FundedSky bot is switched off right now.') };
  if (!it.guild_id || it.guild_id !== c.guildId || !it.member || !it.member.user) return { now: reply('This only works in the FundedSky server.') };
  if (it.type === 2 && it.data && it.data.name === 'link') return { now: reply(`Link your Discord in your FundedSky dashboard to get your Evaluation or Funded Trader role: ${settingsUrl()}`) };
  if (it.type === 3 && it.data && it.data.custom_id === 'fs:rules') return rulesGate(c, it);
  if (it.type === 3 && it.data && it.data.custom_id === 'fs:ticket') return openTicket(c, it);
  return { now: reply('That button is no longer in use.') };
}
async function interactions(req, res) {
  const c = await stored(); const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!c || !c.publicKey || !authentic(c.publicKey, req.get('x-signature-ed25519'), req.get('x-signature-timestamp'), raw)) { require('./hooks').refused('discord', req, 'bad signature'); return res.status(401).send('invalid request signature'); }
  let it; try { it = JSON.parse(raw.toString('utf8')); } catch (e) { return res.status(400).end(); }
  const on = !!(await bot());
  const out = await handle(c, it, on);
  res.json(out.now);
  if (out.later) out.later().catch((e) => failed('Interaction', e));
}

let nightly = null;
// Back office Check Roles Now: starts the forced check in the background and returns at once ({ started } or { running })
function syncAllBackground(actor) {
  if (nightly) return { ok: true, running: true };
  nightly = syncAll(true).then((n) => require('./core').audit(actor, 'discord.sync.done', 'discord', { changed: n }), (e) => console.error('[discord] check roles', e.message)).finally(() => { nightly = null; });
  return { ok: true, started: true };
}
// ---------- every 15 minutes (automations.js) ----------
// Catch-up for anything the immediate triggers missed (a restart, Discord down), role changes made by any path, and the nightly
// full role check after 3:00 AM ET. Each step on its own, so one failure does not stop the rest.
async function tick() {
  const out = {}; const c0 = await conf(); if (c0 && (c0.botToken || c0.webhookUrl)) await markSince(); const c = await bot(); if (!c) return out;
  const step = async (name, fn) => { try { const n = await fn(); if (n) out[name] = n; } catch (e) { console.error('[discord] ' + name, e.message); } };
  await step('discordRoles', () => syncAll(false));
  // The nightly check can take a while with many traders (one read each, Discord's limits), so it runs on its own, outside the
  // automations run and its 30-minute lock; claimed once a day across servers
  await step('discordNightly', async () => { if (nightly || etHour() < 3 || !(await D.claim('dc:nightly:' + etDay()))) return 0; nightly = syncAll(true).catch((e) => console.error('[discord] nightly', e.message)).finally(() => { nightly = null; }); return 'started'; });
  await step('discordPayouts', async () => { let n = 0; for (const p of await db.all("SELECT code FROM payouts WHERE status='paid' AND paid_at > now() - interval '2 days' ORDER BY paid_at")) if ((await postPayout(p.code)) === 'posted') n++; return n; });
  await step('discordFunded', async () => { let n = 0; for (const a of await db.all("SELECT id FROM accounts WHERE kind='funded' AND parent_id IS NOT NULL AND funded_at > now() - interval '2 days' ORDER BY funded_at")) if ((await postFunded(a.id)) === 'posted') n++; return n; });
  await step('discordAnnouncements', postAnnouncements);
  await step('discordDeals', postCampaigns);
  await step('discordComps', postComps);
  return out;
}

module.exports = { optedMap, postComps, leaderboardMessage, resultsMessage, authentic, idKey, call, send, verify, decide, makeState, checkState, payoutMessage, fundedMessage, ruleDiff, postOnce, retryable, DiscordError, handle, interactions,
  start, callback, unlink, forgetRoles, dropRoles, safePath, setShare, forTrader, callbackUrl, setupUrls, syncUser, syncSoon, syncAll, postPayout, postFunded, payoutSoon, fundedSoon, postAnnouncements, rulesChanged, postCampaigns, postComps, compsSoon,
  markSince, syncAllBackground, postStatus, postPanel, registerCommands, guildLists, test, tick, PANELS, COMMANDS, D, _q: Q, _idle };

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
// 3. Role sync: Member for everyone linked, Evaluation with an open evaluation, Funded Trader with an open funded account, a size
//    role for each size among the open accounts, Veteran (first paid order 6+ months ago), and with Share My Wins on, the highest
//    payout milestone reached (Paid Out, Paid 5×, Paid 10×) and Competition Champion (decide; real traders only for these).
//    Run on link, a few seconds after account changes (syncSoon), every 15 minutes for anyone whose roles no longer match what was
//    last given (users.discord_roles), and once a night for everyone linked (force). Unlink, re-link and data deletion take every
//    managed role off (dropRoles).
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
//    Timing: Discord needs the first answer within 3 seconds, or the interaction token dies and every follow-up fails with Unknown
//    Webhook (10015); follow-ups also stop working 15 minutes after the interaction. interactions() answers within D.budget: a
//    handler still busy by then gets a private defer (type 5) and its answer is delivered as an edit of that reply (late()).
//    finish() never uses a token whose first answer was late, whose first answer has no reply to edit, or that is near 15 minutes old.
//    DMs: a button on a message the bot sent in a DM carries user (no guild, no member). Only the component prefixes a plugin lists
//    in dm are taken from a DM; every other interaction must come from the FundedSky server.
// 6. Plugins (phase 2): each feature module (server/dc_*.js, MODS below) exports one plugin object; this file dispatches to it.
//    Every part is optional. A plugin whose shape is wrong is skipped with a logged error; the rest of the bot keeps working.
//    {
//      commands:      { <name>: { def: <Discord command JSON without name>, run: async (ctx) => Answer } }
//      autocomplete:  { <command name>: async (ctx) => [{ name, value }] }     at most 25 kept; must answer in 2.5 s
//      components:    { <custom_id prefix>: async (ctx) => Answer }            buttons, selects and modal submits; the text
//                     before the first ':' is a namespace owned by one plugin ('fs' is the core's); longest prefix wins
//      dm:            [<custom_id prefix>, ...]            those of its own components also taken from a DM (ctx.member null,
//                                                          ctx.roles [], ctx.user from it.user); check who clicked in the handler
//      tick:          async (c) => n                       every 15 minutes (automations.js), after the core steps
//      retention:     async () => n                        once a day (privacy.daily via retention() below), whether or not the bot is set
//                                                          up: deletes or blanks this plugin's old rows, never calls Discord
//      clock:         async (c, at) => n                   every minute, one server per minute (D.minute); at = etParts()
//      stop:          async () => void                     the automations stopped (shutdown): finish or end any work the plugin runs detached
//      onMail:        async (key, userId, vars, c) => void mail.t() of the alert emails in MAIL_KEYS only, real traders only
//                                                          (no mock or .fundedsky.test users), in the background
//      onLink:        async (userId, discordId, c) => void after Link Discord (background)
//      forget:        async (userId, discordId, { wasBanned, pastIds }) => void    personal data deleted (wasBanned: banned before the deletion began;
//                     discordId: the current link or null; pastIds: Discord ids they linked before): delete or blank this plugin's rows
//      forTrader:     async (user, c) => object|null       added to the dashboard's DISCORD.x.<plugin>
//      adminActions:  { <act>: { roles: ['support', ...], method: 'POST', run: async (staffUser, input, req) => json } }
//      traderActions: { <act>: { method: 'POST', run: async (user, input, req) => json } }      GET or POST only
//                     method 'GET' needs readOnly: true (and readOnly: true means GET): a GET never changes anything.
//                     A suspended trader may use readOnly actions only (xGuard).
//    }
//    Answer = { now: <interaction response>, later?: async () => void } (deferred(fn) builds one). ctx: see ctxOf().
//    Routes: /api/admin/discord/x/<plugin>/<act> (need() with the action's roles; admins always) and /api/discord/x/<plugin>/<act>.
//    <plugin> is the module name without dc_ (account, alerts, ...). Actions audit their own changes (core.audit).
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
// The Eastern Time wall clock for a moment: { now, minute (UTC 'YYYY-MM-DDTHH:MM', the clock's claim), day ('YYYY-MM-DD' ET),
// hour, min, hm ('HH:MM' ET, 24-hour), dow (0 Sunday to 6 Saturday, ET), weekday }
const ETF = new Intl.DateTimeFormat('en-US', { timeZone: ET, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function etParts(d = new Date()) {
  const now = new Date(d); const p = Object.fromEntries(ETF.formatToParts(now).map((x) => [x.type, x.value])); const hour = Number(p.hour) % 24; const min = Number(p.minute); const dow = DOW[p.weekday];
  return { now, minute: now.toISOString().slice(0, 16), day: `${p.year}-${p.month}-${p.day}`, hour, min, hm: String(hour).padStart(2, '0') + ':' + p.minute, dow, weekday: dow >= 1 && dow <= 5 };
}
// The UTC wall clock for a moment, in the same shape as etParts. SkyX markets run 24/7 and its day starts at 00:00 UTC,
// so every perps schedule (market brief, funding, quiz days, tips) reads this, never the Eastern clock.
function utcParts(d = new Date()) {
  const now = new Date(d); const iso = now.toISOString(); const dow = now.getUTCDay();
  return { now, minute: iso.slice(0, 16), day: iso.slice(0, 10), hour: now.getUTCHours(), min: now.getUTCMinutes(), hm: iso.slice(11, 16), dow, weekday: dow >= 1 && dow <= 5 };
}
// A Discord timestamp: every member sees it in their own time zone. style: t, T, d, D, f (default), F, R
const tstamp = (d, style) => `<t:${Math.floor(new Date(d).getTime() / 1000)}:${/^[tTdDfFR]$/.test(style || '') ? style : 'f'}>`;
// Overridable in tests (tools/qa/discord.test.js, dc_core.test.js): the once() claim, giving a claim back, whether a key is already
// claimed, the clock for waits, and
// the clock's per-minute claim (one kv row moved forward minute by minute, so two servers never both run the same minute)
const D = {
  claim: (k) => require('./automations').once(k),
  release: (k) => db.q('DELETE FROM auto_sent WHERE key=$1', [k]).then(() => true),
  // Already claimed (a post that went out): lets a caller skip its queries before claiming
  taken: (k) => db.one('SELECT 1 FROM auto_sent WHERE key=$1', [k]).then((r) => !!r),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  // How long an interaction handler may take before the first answer becomes a defer (Discord allows 3 seconds in all)
  budget: 2000,
  // How long the Link Discord callback keeps the trader waiting in all (callback(): what is left then finishes in the background)
  linkWait: 8000,
  minute: async (m) => !!(await db.one("INSERT INTO kv(k,v) VALUES('discord.clock', jsonb_build_object('m', $1::text)) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now() WHERE (kv.v->>'m') IS NULL OR (kv.v->>'m') < $1::text RETURNING k", [m]))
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
// The queue: one request at a time, in two lines. HI holds 'first' jobs (someone is waiting on a page or a button: Link Discord,
// interactions, Settings checks), LO everything else (posts, role sync runs, DMs). A ready HI job always goes before LO.
// Nothing sleeps inside pump: a job Discord answered with 429 (or a 5xx or no answer, tried once more) is put back at the front of its
// line with a wake-up timer (job.waiting), and the other ready jobs run meanwhile. A 429 on a background job also holds the whole LO
// line until its retry time (the background keeps the old pace and does not pile more 429s on Discord); a global 429 holds both lines.
const HI = []; const LO = []; let busy = false; const MAXQ = 500;
const hold = { all: null, bg: null };
function holdFor(kind, ms) {
  const until = Date.now() + ms; if (hold[kind] && hold[kind].until >= until) return;
  const h = { until }; hold[kind] = h; D.sleep(ms).then(() => { if (hold[kind] === h) hold[kind] = null; pump(); });
}
function enqueue(fn, first) {
  if (HI.length + LO.length >= MAXQ) return Promise.reject(new Error('Too many Discord requests waiting'));
  return new Promise((resolve, reject) => { (first ? HI : LO).push({ fn, resolve, reject, first: !!first, attempt: 0, waiting: false }); pump(); });
}
function nextJob() {
  if (hold.all) return null;
  for (const L of hold.bg ? [HI] : [HI, LO]) { const i = L.findIndex((j) => !j.waiting); if (i >= 0) return L.splice(i, 1)[0]; }
  return null;
}
async function pump() {
  if (busy) return; busy = true;
  try {
    for (let j = nextJob(); j; j = nextJob()) {
      let out; try { out = await j.fn(j); } catch (e) { j.reject(e); continue; }
      if (out && out.again != null) { j.attempt++; j.waiting = true; (j.first ? HI : LO).unshift(j); D.sleep(out.again).then(() => { j.waiting = false; pump(); }); }
      else j.resolve(out ? out.value : undefined);
    }
  } finally { busy = false; }
}
// One request. opt: { token (bot token; default the saved one), auth: 'bot' | 'bearer' | 'none', bearer, json, form (urlencoded),
// files: [{ name, data: Buffer, type }], reason (audit log reason in Discord), first (jump the queue),
// until (a time in ms: not sent after it, for interaction tokens; throws an Error with expired: true instead) }
async function call(method, path, opt = {}) {
  const url = NG.discordUrl(path);
  let token = opt.token; if (opt.auth !== 'none' && opt.auth !== 'bearer' && !token) { const c = await stored(); token = c && c.botToken; if (!token) throw new Error('Add the Bot Token in Settings › Integrations › Discord.'); }
  const expired = () => Object.assign(new Error('The interaction token expired before this request could be sent'), { expired: true });
  // One attempt per turn in the queue (job.attempt counts the turns). Returns { value }, or { again: ms } to be put back and tried
  // again after ms (never past opt.until: that throws expired now); throws when the answer is final.
  const run = async (job) => {
    const again = (ms) => { if (opt.until && Date.now() + ms > opt.until) throw expired(); return { again: ms }; };
    if (opt.until && Date.now() > opt.until) throw expired();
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
    catch (e) { if (job.attempt < 1) return again(1000); throw e; }
    const text = await r.text().catch(() => ''); let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) { j = null; }
    if (r.status === 429) {
      const sec = Number((j && j.retry_after) != null ? j.retry_after : r.headers.get('retry-after')) || 1; const ms = Math.ceil(sec * 1000) + 50;
      // a global limit holds every request; a limit on a background request holds the background line (interactive ones still go)
      if ((j && j.global) || r.headers.get('x-ratelimit-global')) holdFor('all', Math.min(ms, 30000)); else if (!job.first) holdFor('bg', Math.min(ms, 60050));
      if (job.attempt < 3 && sec <= 60) return again(ms);
      throw new DiscordError(429, j, path);
    }
    if (r.status >= 500 && job.attempt < 1) return again(1000);
    if (!r.ok) throw new DiscordError(r.status, j, path);
    return { value: j };
  };
  return enqueue(run, !!opt.first);
}
// Tests only: resolves once no request is waiting or running, and clears a rate-limit hold left by an earlier test
const _idle = async () => { while (busy || HI.length || LO.length) await new Promise((r) => setTimeout(r, 5)); hold.all = null; hold.bg = null; };
const embed = (o) => Object.assign({ color: BLUE }, o, { title: o.title ? cut(o.title, 256) : undefined, description: o.description ? cut(o.description, 4000) : undefined });
// Send a message to a mapped channel. mentions: Discord user ids that may be pinged (everything else, @everyone included, is not).
async function send(channelId, msg, files, mentions, roles) {
  return call('POST', `/channels/${channelId}/messages`, { json: Object.assign({}, msg, { allowed_mentions: { parse: [], users: mentions || [], roles: roles || [] } }), files, reason: 'FundedSky post' });
}
// A direct message to one Discord user (they must share the server and allow DMs from its members). Discord's refusal comes back
// as a DiscordError (code 50007: cannot DM this user), which the caller backs off on; never retried here.
async function dm(discordId, msg, files) {
  if (!/^\d{17,20}$/.test(String(discordId || ''))) throw new Error('No Discord account to message');
  const ch = await call('POST', '/users/@me/channels', { json: { recipient_id: String(discordId) } });
  return call('POST', `/channels/${ch.id}/messages`, { json: Object.assign({}, msg, { allowed_mentions: { parse: [] } }), files });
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
// The last status the back office set on a trader (the audit log's user.update entries that carry one), or null. The source of truth for
// whether someone was banned: anonymize sets status banned itself, without such an entry.
const lastStatus = async (tid) => { const r = await db.one("SELECT meta->>'status' AS s FROM audit WHERE action='user.update' AND target=$1 AND meta ? 'status' ORDER BY id DESC LIMIT 1", [String(tid || '')]); return r ? r.s : null; };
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
// Every role key role sync gives or takes off: the fixed ones, then one size role per catalog size plus any size role still saved
// after its size left the catalog (I.dcSizeKeys, as of the last settings read). Moderator and Live Ping are never touched here.
const FIXED_ROLES = ['member', 'evaluation', 'funded', 'paid1', 'paid5', 'paid10', 'champion', 'veteran'];
const MANAGED = () => FIXED_ROLES.concat(I.dcSizeKeys());
// Payout milestones, highest first: only the highest one reached (among the roles picked in Settings) is given
const PAID = [['paid10', 10], ['paid5', 5], ['paid1', 1]];
// The roles a linked trader should have, for the keys that can be given (default: every managed key). row (ROLE_SQL):
// { status, ev (an open evaluation), fu (an open funded account), real (not a mock or test trader), sizes (sizes of the open
//   accounts), paid (paid payouts), champ (1st place in a competition), vet (first paid order 6 or more months ago),
//   share (Share My Wins on Discord) }
// Competition practice accounts never count. A banned trader keeps nothing; a suspended one keeps Member only. Size, milestone,
// Champion and Veteran roles go to real traders only; milestones and Champion only while Share My Wins is on.
function decide(row, keys = MANAGED()) {
  const on = new Set();
  if (row && row.status !== 'banned') {
    on.add('member');
    if (row.status === 'active') {
      if (row.ev) on.add('evaluation'); if (row.fu) on.add('funded');
      if (row.real) {
        for (const n of row.sizes || []) on.add('size_' + Number(n));
        if (row.vet) on.add('veteran');
        if (row.share) { const t = PAID.find(([k, n]) => keys.includes(k) && Number(row.paid || 0) >= n); if (t) on.add(t[0]); if (row.champ) on.add('champion'); }
      }
    }
  }
  return Object.fromEntries(keys.map((k) => [k, on.has(k)]));
}
// One statement for everyone linked (the 15-minute run and the nightly check) or, with ' AND u.id=$1' added, for one trader: each
// part is an indexed lookup on user_id inside the query, never a query per trader. Champion: pos 1 in the stored winners of any
// competition (mock competitions, M-..., never count); it stays while the result stands.
const ROLE_SQL = `SELECT u.id, u.tid, u.discord_id, u.status, u.discord_roles, u.discord_left_at, u.discord_share_wins share, (${REAL_USER}) "real",
  EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.comp IS NULL AND a.kind='evaluation' AND a.phase IN ('active','review','passed')) ev,
  EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=u.id AND a.comp IS NULL AND a.kind='funded' AND a.phase IN ('active','review')) fu,
  ARRAY(SELECT DISTINCT a.size FROM accounts a WHERE a.user_id=u.id AND a.comp IS NULL AND ((a.kind='evaluation' AND a.phase IN ('active','review','passed')) OR (a.kind='funded' AND a.phase IN ('active','review'))) ORDER BY a.size) sizes,
  (SELECT count(*) FROM payouts p WHERE p.user_id=u.id AND p.status='paid')::int paid,
  u.id::text IN (SELECT w->>'uid' FROM kv, jsonb_each(CASE WHEN jsonb_typeof(kv.v)='object' THEN kv.v ELSE '{}'::jsonb END) e(cid, list), jsonb_array_elements(CASE WHEN jsonb_typeof(e.list)='array' THEN e.list ELSE '[]'::jsonb END) w
    WHERE kv.k='store.competitions.winners' AND e.cid NOT LIKE 'M-%' AND w->>'pos'='1') champ,
  COALESCE((SELECT min(o.paid_at) FROM orders o WHERE o.user_id=u.id AND o.status='paid' AND o.total > 0) <= now() - interval '6 months', false) vet
  FROM users u WHERE u.discord_id IS NOT NULL`;
// The sizes in the catalog (every plan, on sale or not), or null when it cannot be read (then every size role can be given)
async function catSizes() {
  try { const s = new Set(); for (const p of (await require('./core').catalog()).plans || []) for (const z of (p && p.sizes) || []) s.add(Number(z && z.size)); return s.size ? s : null; } catch (e) { return null; }
}
// The keys to work with under these settings. manage: every managed key with a role picked (given or taken off). give: those that
// can be given; a size role whose size left the catalog is only taken off. An unset role key is in neither.
function roleKeys(c, sizes) {
  const manage = MANAGED().filter((k) => role(c, k));
  return { manage, give: manage.filter((k) => !/^size_\d+$/.test(k) || !sizes || sizes.has(Number(k.slice(5)))) };
}
const keysOf = (want, K) => K.give.filter((k) => want[k]);
const same = (a, b) => JSON.stringify((a || []).slice().sort()) === JSON.stringify((b || []).slice().sort());
// Puts the roles right for one trader. force (link, nightly, Check Roles Now): read the member's roles from Discord and send only
// what differs from them; otherwise compare with what was last given (users.discord_roles: the keys given, picked roles only) and
// send only what changed. K: roleKeys() (worked out once per run by syncAll). first: someone is waiting (Link Discord), so the
// requests go in the interactive line of the queue.
async function syncRow(c, u, force, K, first) {
  if (!K) K = roleKeys(c, await catSizes());
  const want = decide(u, K.give); const prev = Array.isArray(u.discord_roles) ? u.discord_roles : null; const now = keysOf(want, K);
  // Not in the server any more (discord_left_at): nothing is sent until they re-link, click I Agree to the Rules, or the nightly
  // check (force) finds them back. Without this, every 15-minute run would try again for ever.
  if (!force && u.discord_left_at) return { changed: false, skipped: 'left' };
  if (!force && prev && same(prev, now)) return { changed: false };
  const left = async () => { if (!u.discord_left_at) await db.q("UPDATE users SET discord_roles='[]'::jsonb, discord_left_at=now() WHERE id=$1", [u.id]); return { changed: false, left: true }; };
  let have = null;
  if (force) { try { const m = await call('GET', `/guilds/${c.guildId}/members/${u.discord_id}`, { token: c.botToken, first }); have = new Set((m && m.roles) || []); } catch (e) { if (e.status === 404 && e.code === 10007) return left(); throw e; }
    if (u.discord_left_at) await db.q('UPDATE users SET discord_left_at=NULL WHERE id=$1', [u.id]); }
  for (const k of K.manage) {
    const rid = role(c, k); if (!rid) continue; const had = have ? have.has(rid) : prev ? prev.includes(k) : null; const w = !!want[k];
    if (had === w) continue;
    try { await call(w ? 'PUT' : 'DELETE', `/guilds/${c.guildId}/members/${u.discord_id}/roles/${rid}`, { token: c.botToken, reason: 'FundedSky role sync', first }); }
    catch (e) { if (e.status === 404 && e.code === 10007) return left(); throw e; }
  }
  await db.q('UPDATE users SET discord_roles=$2 WHERE id=$1', [u.id, JSON.stringify(now)]);
  if (!same(prev || [], now) || u.discord_left_at) await require('./core').audit(null, 'discord.roles', u.tid, { discord: u.discord_id, from: prev || [], to: now });
  return { changed: true, roles: now };
}
async function syncUser(uid, force, first) {
  const c = await bot(); if (!c) return null; const u = await db.one(ROLE_SQL + ' AND u.id=$1', [uid]); if (!u) return null;
  return syncRow(c, u, force, null, first);
}
// A few seconds after an account changes (the change's transaction has committed by then); several changes at once sync once
const soon = new Map();
function syncSoon(uid) { if (!uid || soon.has(uid)) return; soon.set(uid, setTimeout(() => { soon.delete(uid); syncUser(uid).catch((e) => failed('Role sync', e)); }, 5000).unref()); }
// Everyone whose roles no longer match (every 15 minutes), or everyone linked (force, nightly)
async function syncAll(force) {
  const c = await bot(); if (!c) return 0; let n = 0; const K = roleKeys(c, await catSizes());
  for (const u of await db.all(ROLE_SQL)) { const prev = Array.isArray(u.discord_roles) ? u.discord_roles : null; if (!force && (u.discord_left_at || (prev && same(prev, keysOf(decide(u, K.give), K))))) continue;
    try { if ((await syncRow(c, u, force, K)).changed) n++; } catch (e) { failed('Role sync', e); if (!retryable(e)) continue; break; } }
  return n;
}

// ---------- link, unlink, share ----------
// Takes the community roles off one Discord account: every managed role with a role picked (size roles included, those whose size
// left the catalog too), whatever was last recorded. The member is read once: not in the server (404) means nothing to take off,
// otherwise only the managed roles they hold are removed; if Discord cannot be read, every managed role is removed as before.
// keepAgreed: Member stays for someone who clicked I Agree to the Rules themselves. Returns the roles that could not be removed.
async function dropRoles(c, discordId, reason, keepAgreed, first) {
  const out = []; if (!c || !discordId) return out;
  const agreed = keepAgreed && !!(await db.one('SELECT 1 FROM auto_sent WHERE key=$1', ['dc:agreed:' + idKey(discordId)]));
  let held = null;
  try { const m = await call('GET', `/guilds/${c.guildId}/members/${discordId}`, { token: c.botToken, first }); if (m && Array.isArray(m.roles)) held = new Set(m.roles); } catch (e) { if (e.status === 404) return out; }
  for (const k of MANAGED()) { const rid = role(c, k); if (!rid || (k === 'member' && agreed) || (held && !held.has(rid))) continue;
    try { await call('DELETE', `/guilds/${c.guildId}/members/${discordId}/roles/${rid}`, { token: c.botToken, reason, first }); } catch (e) { if (e.status !== 404) { out.push(k); failed('Remove roles', e); } } }
  return out;
}
async function forTrader(u) {
  const c = await conf(); const on = oauthReady(c);
  const out = { on, linked: !!u.discord_id, username: u.discord_username || '', linkedAt: u.discord_linked_at || null, share: !!u.discord_share_wins, open: on ? 'https://discord.com/channels/' + c.guildId : '' };
  // Each plugin's part of the dashboard (Settings): DISCORD.x.<plugin>. Only present when a plugin returns something.
  const x = {};
  for (const p of plugins().values()) { if (!p.forTrader) continue; try { const v = await p.forTrader(u, c); if (v != null) x[p.name] = v; } catch (e) { console.error('[discord] forTrader ' + p.name, e.message); } }
  if (Object.keys(x).length) out.x = x;
  return out;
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
  // The trader is waiting on this page: the code exchange and the user read are not sent once D.linkWait is up (a rate limit);
  // the trader is sent back with dc=failed ("Discord did not answer. Try again in a minute")
  const until = Date.now() + D.linkWait;
  let tok, me;
  try {
    tok = await call('POST', '/oauth2/token', { auth: 'none', form: { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'authorization_code', code: String(req.query.code || '').slice(0, 200), redirect_uri: callbackUrl() }, first: true, until });
    if (!tok || !tok.access_token) throw new Error('no token');
    me = await call('GET', '/users/@me', { auth: 'bearer', bearer: tok.access_token, first: true, until });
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
  // Add them to the server (201 added; 204 already a member, when Discord ignores the roles sent, so role sync gives them below),
  // then sync their roles. The trader waits for this only until D.linkWait (8 s, counted from the start) is up: after that they go
  // back to Settings ("your roles are on their way") and the join and the sync finish in the background, in the interactive line.
  const access = tok.access_token; tok = null;
  const rest = (async () => {
    let joined = true;
    try { await call('PUT', `/guilds/${c.guildId}/members/${me.id}`, { token: c.botToken, json: Object.assign({ access_token: access }, role(c, 'member') ? { roles: [role(c, 'member')] } : {}), reason: 'Linked from the FundedSky dashboard', first: true }); }
    catch (e) { joined = false; failed('Add to server', e); }
    if (joined) await syncUser(req.user.id, true, true).catch((e) => failed('Role sync', e));
    fanout('onLink', req.user.id, me.id, c);
    return joined;
  })();
  let timer; const joined = await Promise.race([rest, new Promise((r) => { timer = setTimeout(() => r(null), Math.max(0, until - Date.now())); })]); clearTimeout(timer);
  return back(joined === false ? 'nojoin' : 'linked');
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
// The Discord accounts a trader linked before their current one (Unlink, or a re-link to another account), for a data deletion:
// users.discord_id holds only the current one. From data already kept: the audit log's discord.link (discord, replaced),
// discord.unlink and discord.roles entries for the trader, and the ticket and flag rows that carry their account. Left out: the
// current link, and any account another FundedSky user holds now or held after this one did (the newest link, unlink, role sync or
// replaced-by-a-re-link entry for that account names someone else): that data is theirs, not this trader's. A deleted user's
// entries name the account by its keyed hash only (dkey, replaced_dkey: forgetAudit below), and still count as theirs here.
const DC_KINDS = ['discord.link', 'discord.unlink', 'discord.roles'];
async function pastIds(uid, tid) {
  if (!uid) return [];
  tid = String(tid || '');
  const had = (await db.all(`SELECT DISTINCT id FROM (
      SELECT meta->>'discord' AS id FROM audit WHERE $2::text <> '' AND target=$2::text AND action = ANY($3::text[])
      UNION SELECT meta->>'replaced' FROM audit WHERE $2::text <> '' AND target=$2::text AND action='discord.link'
      UNION SELECT discord_id FROM discord_tickets WHERE user_id=$1
      UNION SELECT discord_id FROM discord_flags WHERE user_id=$1) h
    WHERE id ~ '^[0-9]{17,20}$' AND id NOT IN (SELECT discord_id FROM users WHERE id=$1 AND discord_id IS NOT NULL)`, [uid, tid, DC_KINDS])).map((r) => r.id);
  if (!had.length) return [];
  const rows = await db.all(`WITH m AS (SELECT * FROM unnest($3::text[], $4::text[]) AS m(id, k)),
    ev AS (SELECT a.id, a.target, m.id AS did FROM audit a JOIN m ON (a.meta->>'discord' = m.id OR a.meta->>'dkey' = m.k) WHERE a.action = ANY($5::text[])
      UNION ALL SELECT a.id, a.target, m.id FROM audit a JOIN m ON (a.meta->>'replaced' = m.id OR a.meta->>'replaced_dkey' = m.k) WHERE a.action='discord.link'),
    last AS (SELECT DISTINCT ON (did) did, target FROM ev ORDER BY did, id DESC)
    SELECT m.id FROM m WHERE NOT EXISTS (SELECT 1 FROM users o WHERE o.discord_id=m.id AND o.id<>$1)
      AND NOT EXISTS (SELECT 1 FROM last l WHERE l.did=m.id AND l.target<>$2::text) ORDER BY m.id`, [uid, tid, had, had.map(idKey), DC_KINDS]);
  return rows.map((r) => r.id);
}
// Personal data deleted (admin.js anonymize, AFTER pastIds() and forget(), which read these entries): the trader's own audit entries
// lose the Discord ids and usernames they hold; the rows themselves (action, time, actor) stay. Their entries: target = their tid,
// or written by them (actor) under a discord.* action. Another user's entries are never touched, even for the same Discord account.
//   discord.link, discord.unlink, discord.roles: discord and replaced become null, and the keyed hash takes their place (dkey,
//   replaced_dkey: idKey(), the scheme of the banned_link fingerprint), so another user's pastIds() still sees who linked the
//   account last. username is set to null.
//   Any other entry of theirs: a top-level field whose value is one of their Discord ids (ids: the current link and pastIds, plus
//   every id named in those three kinds of entry) is set to null, and a username field (username, name, replaced_username) whose
//   value is one of their Discord usernames (names, plus every username in their discord.link entries). A field that merely
//   equals a username under another name is left alone.
// Returns the number of entries changed.
const NAME_FIELDS = ['username', 'name', 'replaced_username'];
async function forgetAudit(uid, tid, ids, names) {
  tid = String(tid || ''); if (!uid || !tid) return 0;
  const OWN = "(target=$2::text OR (actor_id=$1::int AND action LIKE 'discord.%')) AND jsonb_typeof(meta)='object'";
  const okId = (x) => /^\d{17,20}$/.test(String(x || ''));
  const idSet = new Set((ids || []).filter(okId).map(String)); const nameSet = new Set((names || []).filter((x) => x != null && String(x) !== '').map(String));
  const kinds = await db.all(`SELECT id, action, meta FROM audit WHERE ${OWN} AND action = ANY($3::text[]) ORDER BY id`, [uid, tid, DC_KINDS]);
  for (const r of kinds) { const m = r.meta; if (okId(m.discord)) idSet.add(String(m.discord)); if (okId(m.replaced)) idSet.add(String(m.replaced)); if (m.username) nameSet.add(String(m.username)); }
  const others = await db.all(`SELECT id, action, meta FROM audit a WHERE ${OWN} AND NOT (action = ANY($3::text[]))
    AND EXISTS (SELECT 1 FROM jsonb_each_text(a.meta) e WHERE e.value = ANY($4::text[]) OR (e.key = ANY($5::text[]) AND e.value = ANY($6::text[]))) ORDER BY id`, [uid, tid, DC_KINDS, [...idSet], NAME_FIELDS, [...nameSet]]);
  let n = 0;
  for (const r of kinds.concat(others)) {
    const m = Object.assign({}, r.meta); const kind = DC_KINDS.includes(r.action);
    if (kind) {
      for (const [f, k] of [['discord', 'dkey'], ['replaced', 'replaced_dkey']]) { if (okId(m[f])) m[k] = idKey(String(m[f])); if (m[f] != null) m[f] = null; }
      if (m.username != null) m.username = null;
    }
    for (const [f, v] of Object.entries(m)) {
      if (v == null || typeof v === 'object') continue;
      if (idSet.has(String(v)) || (NAME_FIELDS.includes(f) && nameSet.has(String(v)))) m[f] = null;
    }
    if (JSON.stringify(m) === JSON.stringify(r.meta)) continue;
    await db.q('UPDATE audit SET meta=$2::jsonb WHERE id=$1', [r.id, JSON.stringify(m)]); n++;
  }
  return n;
}
// opts.wasBanned: the trader was banned before the deletion began (anonymize bans everyone first; the plugins cannot tell otherwise).
// opts.pastIds: the Discord accounts they linked before (pastIds() above; anonymize reads them before it changes anything). Their
// rows go as well: tickets opened, transcripts written in, flags. Roles are not taken off them (Unlink did that already). The one
// record made for them is the dc_safety ban fingerprint of a banned trader (dkey only), as for the current link.
// Personal data deleted (admin.js anonymize): the roles come off in the background (forgetRoles), the ticket rows this file wrote go,
// then every plugin's forget hook runs (their own rows), each capped at 20 seconds. Runs whether or not Discord was linked (a
// plugin may hold rows by user id only). Returns { failed: [the parts that could not finish] } for the audit entry; never throws.
async function forget(uid, discordId, opts) {
  const ok = (x) => /^\d{17,20}$/.test(String(x || ''));
  const left = []; const id = ok(discordId) ? String(discordId) : null;
  const past = [...new Set(((opts && Array.isArray(opts.pastIds)) ? opts.pastIds : []).filter(ok).map(String))].filter((x) => x !== id);
  const all = (id ? [id] : []).concat(past);
  if (id) forgetRoles(id);
  // Their tickets: by account, and those opened by any Discord account of theirs while it was not linked (no account on the row)
  try { await db.q('DELETE FROM discord_tickets WHERE ($1::int IS NOT NULL AND user_id=$1::int) OR (user_id IS NULL AND discord_id = ANY($2::text[]))', [uid || null, all]); } catch (e) { left.push('tickets'); console.error('[discord] forget tickets', e.message); }
  for (const p of plugins().values()) {
    if (!p.forget) continue;
    try { await capped(Promise.resolve().then(() => p.forget(uid || null, id, { wasBanned: !!(opts && opts.wasBanned), pastIds: past.slice() })), 20000, 'forget ' + p.name); } catch (e) { left.push(p.name); console.error('[discord] forget ' + p.name, e.message); }
  }
  return { failed: left };
}
const capped = (pr, ms, what) => { let t; return Promise.race([pr, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ' took too long')), ms); t.unref(); })]).finally(() => clearTimeout(t)); };
async function setShare(user, on) {
  if (typeof on !== 'boolean') bad('Choose on or off.');
  const u = await db.one('SELECT tid, discord_id, discord_share_wins FROM users WHERE id=$1', [user.id]); if (!u.discord_id && on) bad('Link your Discord account first.');
  if (!!u.discord_share_wins !== on) { await db.q('UPDATE users SET discord_share_wins=$2 WHERE id=$1', [user.id, on]); await require('./core').audit(user.id, 'discord.share', u.tid, { from: !!u.discord_share_wins, to: on }); syncSoon(user.id); }
  return { ok: true, share: on };
}

// ---------- payout and Just Funded posts ----------
// Named on Discord only when linked, Share My Wins on Discord is on, and not banned (a banned trader falls back to anonymous)
const optedIn = (u) => !!(u && u.discord_id && u.discord_share_wins && (u.status || u.ustatus) !== 'banned');
const planName = (cat, id) => { const p = cat && (cat.plans || []).find((x) => x.id === id); return (p && (p.short || p.name)) || ''; };
// The message for a paid payout (pure: tests call it). p: payout, a: account, u: trader, cat: catalog.
function payoutMessage(p, a, u, cat) {
  const named = optedIn(u); const plan = planName(cat, a.plan); const what = `${K(a.size)}${plan ? ' ' + plan : ''} ${a.kind === 'funded' ? 'funded account' : 'account'}`;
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
// Payouts paid from an account FundedSky closed with the trader (banned, data deleted) are never posted, as before, nor a
// Record Hand-Sent Payout (core.reviewPayout: its payout.pay audit entry carries the override)
const HAND_SENT = (col) => `EXISTS (SELECT 1 FROM audit x WHERE x.target=${col} AND x.action='payout.pay' AND x.meta ? 'override')`;
const PAY_SQL = `SELECT p.code, p.amount, p.paid_at, p.status, a.size, a.plan, a.kind, a.phase, a.breach_reason, u.id uid, u.discord_id, u.discord_share_wins, u.status ustatus, ${HAND_SENT('p.code')} hand
  FROM payouts p JOIN accounts a ON a.id=p.account_id JOIN users u ON u.id=p.user_id WHERE ${REAL_USER}`;
async function postPayout(code) {
  const r = await db.one(PAY_SQL + ' AND p.code=$1', [code]); if (!r || r.status !== 'paid' || r.ustatus === 'banned' || (r.phase === 'closed' && r.breach_reason === 'Account closed by FundedSky') || r.hand) return 'skip';
  if (new Date(r.paid_at) < (await since())) return 'skip';
  const c = await bot();
  if (!c) { const old = await conf(); if (!old || !old.webhookUrl) return 'skip';
    return postOnce('dc:payout:' + code, 'Payout post (webhook)', async () => { if (!(await I.announce(`Another payout sent: ${money(r.amount)} to a ${r.size / 1000}K funded trader. Congrats!`))) throw new Error('webhook'); }); }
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
  // an engine funded account not open yet (core.activateFunded queues it): posted once it opens (core.fundedNote), never before,
  // also not by the catch-up in tick()
  { const e = await db.one("SELECT t.status FROM accounts x LEFT JOIN trade_accounts t ON t.fs_account=x.id WHERE x.id=$1 AND x.engine='pte' ORDER BY t.id DESC LIMIT 1", [a.id]); if (e && (!e.status || e.status === 'provisioning')) return 'skip'; }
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
  const c = await bot(); const ch = chan(c, 'competitions'); if (!ch) return 0; const CO = require('./comps'); const utcDay = (d = new Date()) => new Date(d).toISOString().slice(0, 10); const sinceDay = utcDay(await since()); let n = 0;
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
    // Daily leaderboard: competitions run on the UTC day, so once a day just after 00:00 UTC (before 06:00 UTC, else that day is skipped)
    // for the UTC day that has just closed, while the competition is live. Real standings only (the board every page ranks with), only
    // when someone is ranked.
    const now = new Date(); const yday = utcDay(new Date(now.getTime() - 864e5));
    if (cp.st === 'live' && now.getUTCHours() < 6 && (!cp.startAt || cp.startAt <= yday) && (!cp.endAt || cp.endAt >= yday) && yday >= sinceDay && set.pubLb !== false) {
      const B = await CO.board(cp.id); const top = B.rows.filter((x) => x.state === 'ranked').slice(0, 10);
      if (top.length && (await allReal(top.map((x) => x.uid)))) {
        const m = leaderboardMessage(cp, top, B.total.ranked, await optedMap(top.map((x) => x.uid)), new Date(yday + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) + ' (UTC)');
        if ((await postOnce(`dc:comp:lb:${cp.id}:${yday}`, 'Leaderboard post', () => send(ch, m.json, null, m.mentions))) === 'posted') n++;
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
  rules: { ch: 'rules', label: 'I Agree to the Rules', style: 3, id: 'fs:rules', text: 'Read the server rules above. Then click **I Agree to the Rules** to get access to the rest of the server. Staff never DM you first.' }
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
// Every command the server should have: the core's and each plugin's, sorted by name. A bulk overwrite (PUT) sends the whole list,
// so a command a plugin no longer has is removed from Discord too.
function commandList() {
  const out = COMMANDS.slice();
  for (const p of plugins().values()) for (const [name, x] of Object.entries(p.commands || {})) out.push(Object.assign({ type: 1, dm_permission: false }, x.def, { name }));
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
// JSON with sorted keys, so the same list always gives the same hash
const stable = (v) => (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}' : JSON.stringify(v));
// The list's hash, with the application and server: a change in any of them means the server's commands are out of date
const commandHash = (c, list) => crypto.createHash('sha256').update(stable({ app: c.appId, guild: c.guildId, list })).digest('hex').slice(0, 20);
const putCommands = (c, list) => call('PUT', `/applications/${c.appId}/guilds/${c.guildId}/commands`, { token: c.botToken, json: list });
async function registerCommands(actor) {
  const c = await bot(); if (!c || !/^\d{17,20}$/.test(c.appId || '')) bad('Save the Application ID, Bot Token and Server ID first.');
  const list = commandList();
  try { const r = await putCommands(c, list); await D.claim('dc:cmds:' + commandHash(c, list)).catch(() => false); await require('./core').audit(actor, 'discord.commands', c.guildId, { commands: (r || []).map((x) => x.name) }); return { ok: true, n: (r || []).length }; }
  catch (e) { failed('Register commands', e); bad('Discord did not register the commands: ' + (e.message || 'no answer') + '. Check the Application ID and that the bot was added with the applications.commands scope.', 502); }
}
// 15-minute run: registers the commands again when the list (a deploy added or changed a command), the Application ID or the
// Server ID changed since the last registration. Claimed once per hash, so two servers do not both send it, and a refusal (the
// applications.commands scope missing) is not repeated every 15 minutes: it shows in Settings, and Register Commands retries it.
async function autoCommands(c) {
  if (!/^\d{17,20}$/.test(c.appId || '')) return 0;
  const list = commandList(); const key = 'dc:cmds:' + commandHash(c, list);
  if (!(await D.claim(key))) return 0;
  try { const r = await putCommands(c, list); await require('./core').audit(null, 'discord.commands', c.guildId, { commands: (r || []).map((x) => x.name), auto: true }); I.seen('discord', true); return (r || []).length || 1; }
  catch (e) { if (retryable(e)) await D.release(key).catch(() => {}); failed('Register commands', e); return 0; }
}
// Channels and roles of the server, for the pickers in the Keys drawer (works before the integration is switched on)
async function guildLists() {
  const c = await stored(); if (!c || !c.botToken || !/^\d{17,20}$/.test(c.guildId || '')) bad('Save the Bot Token and Server ID first.');
  try { const [chs, rs] = await Promise.all([call('GET', `/guilds/${c.guildId}/channels`, { token: c.botToken }), call('GET', `/guilds/${c.guildId}/roles`, { token: c.botToken })]);
    return { channels: (chs || []).filter((x) => [0, 2, 5, 13, 15].includes(x.type)).sort((a, b) => a.position - b.position).map((x) => ({ id: x.id, name: x.name })), roles: (rs || []).filter((x) => x.name !== '@everyone' && !x.managed).sort((a, b) => b.position - a.position).map((x) => ({ id: x.id, name: x.name })) }; }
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
  // Every role the bot gives: the synced ones (sizes included) and the opt-in Live Ping role
  const low = MANAGED().concat('live_ping').filter((k) => role(c, k) && pos.has(role(c, k)) && pos.get(role(c, k)) >= top).map((k) => ((I.DC_ROLES.find((x) => x[0] === k) || [k, k])[1]).replace(/ \(.*$/, ''));
  if (low.length) probs.push(`move the bot's role above ${low.join(', ')} in Server Settings > Roles`);
  if (probs.length) throw new Error(`Connected as ${me.username}, but ${probs.join('; ')}.`);
  return `Connected as ${me.username} to ${g.name}.` + (unset.length ? ` Not picked yet: ${unset.join(', ')}.` : ' Every channel and role checks out.');
}

// ---------- interactions ----------
const EPH = 64;
const reply = (content) => ({ type: 4, data: { content, flags: EPH, allowed_mentions: { parse: [] } } });
// ---------- interaction timing (section 5) ----------
// Per interaction, in memory only (keyed by the parsed interaction object, never by its token): when it arrived (at), until when
// its token may be used (until: 15 minutes after Discord made it, less a margin), when and with which type the first answer went
// (sent, first), and why the token is unusable (dead: 'late' when the first answer took over 3 seconds).
const FIRST_LIMIT = 3000; const TOKEN_LIFE = 15 * 60000; const TOKEN_MARGIN = 30000;
const TIMES = new WeakMap();
// When Discord made the interaction, from its snowflake id (0 when the id is not a plausible recent one)
const snowAt = (id) => { try { const ms = Number((BigInt(String(id)) >> 22n) + 1420070400000n); return Math.abs(Date.now() - ms) < 864e5 ? ms : 0; } catch (e) { return 0; } };
function timing(it, at) {
  let t = TIMES.get(it); if (t) return t; const now = at || Date.now(); const born = Math.min(now, snowAt(it && it.id) || now);
  t = { at: now, until: born + TOKEN_LIFE - TOKEN_MARGIN, sent: 0, first: 0, dead: '' }; if (it && typeof it === 'object') TIMES.set(it, t); return t;
}
// What an interaction was, safe to log: the command name, or the custom_id's first two parts (never ids of people, never the token)
const whatOf = (it) => { const d = (it && it.data) || {}; return String(it && (it.type === 2 || it.type === 4) ? '/' + (d.name || '') : String(d.custom_id || '').split(':').slice(0, 2).join(':')).replace(/[^A-Za-z0-9_:/.-]/g, '').slice(0, 40) || 'interaction'; };
// The first answers that leave a reply of ours at @original: a message (4), a defer (5), and 0 when the first answer is not known
// (handle() called directly). After 6 or 7, @original is the message the button is on (a panel the bot posted with send()), and
// after 9 (a modal) or 8 there is none: finish() writes an answer for the member, so it never edits those.
const EDITABLE = [0, 4, 5];
function skipped(it, why) { const t = timing(it); console.error(`[discord] Interaction: follow-up not sent (${why}), ${whatOf(it)}, first answer type ${t.first || '?'} after ${t.sent ? t.sent - t.at + ' ms' : '?'}`); return null; }
// Edit the deferred reply ("thinking…") with the answer. Interaction webhooks use the interaction token, not the bot token.
// content: the text, or a message body ({ content, embeds, components }); mentions never ping. Resolves null without calling
// Discord when the token is no longer usable (see timing above); Discord's own refusals are thrown as before.
async function finish(it, content) {
  const t = timing(it);
  if (t.dead) return skipped(it, 'the first answer missed Discord\'s 3 seconds');
  if (!EDITABLE.includes(t.first)) return skipped(it, 'the first answer has no reply to edit');
  if (Date.now() > t.until) return skipped(it, 'the token is older than 15 minutes');
  const json = Object.assign(typeof content === 'string' ? { content } : Object.assign({}, content), { allowed_mentions: { parse: [] } });
  try { return await call('PATCH', `/webhooks/${it.application_id}/${it.token}/messages/@original`, { auth: 'none', json, first: true, until: t.until }); }
  catch (e) { if (e && e.expired) return skipped(it, 'the token expired while waiting to send'); throw e; }
}
// fn returns this when it already gave the final answer itself (finish), so the reply is not edited again
const ANSWERED = Symbol('answered');
// A deferred, private answer: Discord shows "thinking…" at once (it allows 3 seconds), then fn's result replaces it (a string or a
// message body, or ANSWERED). If fn throws, the member sees a plain apology and the error is logged without the interaction token.
function deferred(it, fn, what) {
  return { now: { type: 5, data: { flags: EPH } }, later: async () => {
    let out; try { out = await fn(); if (out === ANSWERED) return; } catch (e) { if (e instanceof DiscordError) failed(what || 'Command', e); else console.error('[discord] ' + (what || 'command'), e.message); out = (e && e.status && e.status < 500 && !(e instanceof DiscordError) && e.message) || 'Something went wrong. Try again in a minute.'; }
    await finish(it, out == null ? 'Done.' : out); } };
}
async function rulesGate(c, it) {
  const uid = it.member && it.member.user && it.member.user.id; const rid = role(c, 'member');
  if (!rid) return { now: reply('Setup is not finished yet. Ask a moderator for access.') };
  if ((it.member.roles || []).includes(rid)) return { now: reply('You already have access. Welcome back.') };
  return { now: { type: 5, data: { flags: EPH } }, later: async () => {
    let msg = "You're in. Welcome to FundedSky. Staff never DM you first — report anyone who does.";
    try { await call('PUT', `/guilds/${c.guildId}/members/${uid}/roles/${rid}`, { token: c.botToken, reason: 'Agreed to the rules', first: true }); await D.claim('dc:agreed:' + idKey(uid)); await db.q('UPDATE users SET discord_left_at=NULL WHERE discord_id=$1 AND discord_left_at IS NOT NULL', [uid]); await require('./core').audit(null, 'discord.rules_agree', 'discord:' + uid, {}); }
    catch (e) { failed('Rules button', e); msg = 'We could not give you access just now. Try again in a minute, or ask a moderator.'; }
    await finish(it, msg); } };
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
      await call('POST', `/channels/${th.id}/messages`, { token: c.botToken, json: { content: `<@${u.id}> thanks for reaching out. Tell us what you need here${mod ? `, and <@&${mod}> will reply in this thread` : ''}. Never share your password or card details.`, allowed_mentions: { parse: [], users: [u.id], roles: mod ? [mod] : [] }, components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Close Ticket', custom_id: 'tk:close' }] }] }, first: true });
      // The ticket on record (transcripts, Close Ticket and personal-data deletion use it); a failure here never stops the ticket
      await db.q('INSERT INTO discord_tickets(thread_id, channel_id, discord_id, user_id, name) VALUES($1, $2, $3::text, (SELECT id FROM users WHERE discord_id=$3::text), $4) ON CONFLICT (thread_id) DO NOTHING', [th.id, sup, u.id, name]).catch((e) => console.error('[discord] ticket row', e.message));
      if (chan(c, 'mod_log')) send(chan(c, 'mod_log'), { content: `Ticket opened by <@${u.id}>: <#${th.id}>` }).catch(() => {});
      msg = `Your ticket is open: <#${th.id}>`;
    } catch (e) { failed('Open a Ticket', e); msg = 'We could not open a ticket just now. Try again in a minute, or email support@fundedsky.com.'; }
    await finish(it, msg); } };
}
// Decides the answer to one verified interaction: { now: the HTTP answer, later: work after answering (deferred replies) }
async function handle(c, it, on) {
  if (it.type === 1) return { now: { type: 1 } };
  if (!on) return { now: reply('The FundedSky bot is switched off right now.') };
  // A button on a bot message in a DM (ticket follow-up): only the prefixes a plugin lists in dm (section 6)
  if (inDm(it)) return (await dispatch(c, it, true)) || { now: reply('This only works in the FundedSky server.') };
  if (!it.guild_id || it.guild_id !== c.guildId || !it.member || !it.member.user) return { now: reply('This only works in the FundedSky server.') };
  if (it.type === 2 && it.data && it.data.name === 'link') return { now: reply(`Link your Discord in your FundedSky dashboard to get your Evaluation or Funded Trader role: ${settingsUrl()}`) };
  if (it.type === 3 && it.data && it.data.custom_id === 'fs:rules') return rulesGate(c, it);
  if (it.type === 3 && it.data && it.data.custom_id === 'fs:ticket') return openTicket(c, it);
  const r = await dispatch(c, it); if (r) return r;
  if (it.type === 4) return { now: { type: 8, data: { choices: [] } } };
  if (it.type === 3 && it.data && it.data.custom_id === 'tk:close') return closeAsked(c, it);
  if (it.type === 2) return { now: reply('That command is no longer in use.') };
  return { now: reply('That button is no longer in use.') };
}
// Close Ticket before a plugin handles it (dc_live, transcripts): Moderators are told in the Mod Log, once per ticket
async function closeAsked(c, it) {
  const th = String(it.channel_id || ''); const ml = chan(c, 'mod_log');
  if (ml && /^\d{17,20}$/.test(th) && (await D.claim('dc:tkclose:' + th))) send(ml, { content: `<@${it.member.user.id}> asked to close <#${th}>.` }).catch((e) => failed('Close Ticket', e));
  return { now: reply('Thanks. A moderator will close this ticket.') };
}
// A component or modal submit from the bot's DM with one user: no guild, no member, only user (context 1 when Discord sends it)
const inDm = (it) => !it.guild_id && !it.member && !!(it.user && /^\d{17,20}$/.test(String(it.user.id || ''))) && (it.type === 3 || it.type === 5) && (it.context == null || it.context === 1);
// The first answers Discord takes for each interaction type (1 PING, 2 command, 3 component, 4 autocomplete, 5 modal submit)
const FITS = { 1: [1], 2: [4, 5, 9], 3: [4, 5, 6, 7, 9], 4: [8], 5: [4, 5, 6, 7] };
// An answer of the wrong type would be refused by Discord (and kill the token): a plain apology instead, its later work kept
function fit(it, out) {
  if (out && out.now && (FITS[it.type] || []).includes(out.now.type)) return out;
  console.error(`[discord] Interaction: answer type ${out && out.now && out.now.type} does not fit interaction type ${it.type}, ${whatOf(it)}`);
  return Object.assign({}, out, { now: it.type === 4 ? { type: 8, data: { choices: [] } } : reply(SORRY) });
}
// The first answer, and when it went
function respond(res, it, now) {
  res.json(now); const t = timing(it); t.sent = Date.now(); t.first = now.type; const ms = t.sent - t.at;
  if (ms > FIRST_LIMIT) t.dead = 'late';
  if (ms > 1000) console.error(`[discord] Interaction: first answer took ${ms} ms, ${whatOf(it)}`);
}
// Work after the first answer failed. Unknown Webhook (10015) means the token was dead: log the timings that explain why.
function laterFailed(it, e) {
  failed('Interaction', e); if (!(e && e.code === 10015)) return; const t = timing(it);
  console.error(`[discord] Interaction token refused: ${whatOf(it)}, first answer type ${t.first || '?'} after ${t.sent ? t.sent - t.at + ' ms' : '?'}, follow-up ${Math.round((Date.now() - t.at) / 1000)} s after it arrived`);
}
// The handler's answer after the budget, when a private defer (type 5) already went: delivered as an edit of that reply
async function late(c, it, o) {
  const now = (o && o.now) || {}; const d = now.data || {}; const then = () => (o && o.later ? o.later() : null);
  // autocomplete: the empty list already went, and there is nothing to edit
  if (it.type === 4) return null;
  if (now.type === 5 || now.type === 6) return o.later ? o.later() : finish(it, 'Done.');
  if (now.type === 4) { const body = Object.assign({}, d); delete body.flags; delete body.tts; await finish(it, body); return then(); }
  if (now.type === 7) {
    // The message the button is on (the bot's own, in the server or a DM) is updated with the bot token; the private reply says Done.
    const m = it.message; if (m && /^\d{17,20}$/.test(String(m.id || '')) && /^\d{17,20}$/.test(String(it.channel_id || ''))) {
      try { await call('PATCH', `/channels/${it.channel_id}/messages/${m.id}`, { token: c.botToken, json: Object.assign({}, d, { allowed_mentions: { parse: [] } }), first: true }); } catch (e) { failed('Interaction message update', e); }
    }
    await finish(it, typeof d.content === 'string' && d.content ? d.content : 'Done.'); return then();
  }
  // a modal (9) cannot follow a defer
  return finish(it, 'That took too long. Try again in a minute.');
}
async function interactions(req, res) {
  const at = Date.now();
  const c = await stored(); const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!c || !c.publicKey || !authentic(c.publicKey, req.get('x-signature-ed25519'), req.get('x-signature-timestamp'), raw)) { require('./hooks').refused('discord', req, 'bad signature'); return res.status(401).send('invalid request signature'); }
  let it; try { it = JSON.parse(raw.toString('utf8')); } catch (e) { return res.status(400).end(); }
  if (!it || typeof it !== 'object') return res.status(400).end();
  if (it.type === 1) return res.json({ type: 1 });
  timing(it, at);
  // The handler races the budget (counted from arrival, the signature check included): Discord must hear back within 3 seconds
  const work = (async () => fit(it, await handle(c, it, !!(await bot()))))();
  let timer; const left = Math.max(0, D.budget - (Date.now() - at));
  const out = await Promise.race([work, new Promise((r) => { timer = setTimeout(() => r(null), left); })]); clearTimeout(timer);
  if (out) { respond(res, it, out.now); if (out.later) out.later().catch((e) => laterFailed(it, e)); return; }
  respond(res, it, it.type === 4 ? { type: 8, data: { choices: [] } } : { type: 5, data: { flags: EPH } });
  console.error(`[discord] Interaction: handler took over ${D.budget} ms, deferred, ${whatOf(it)}`);
  work.then((o) => late(c, it, o), (e) => { console.error('[discord] Interaction', e.message); return it.type === 4 ? null : finish(it, SORRY); }).catch((e) => laterFailed(it, e));
}

// ---------- plugins (section 6 at the top) ----------
const MODS = ['dc_account', 'dc_alerts', 'dc_content', 'dc_market', 'dc_giveaway', 'dc_safety', 'dc_live', 'dc_ops', 'dc_engage', 'dc_recog', 'dc_help'];
const HOOKS = ['tick', 'retention', 'clock', 'stop', 'onMail', 'onLink', 'forget', 'forTrader'];
const STAFF_ROLES = ['admin', 'support', 'risk', 'finance'];
const METHODS = ['GET', 'POST', 'PUT', 'DELETE'];
const TRADER_METHODS = ['GET', 'POST'];
// The emails the plugins see (DM alerts): KYC, pass, drawdown and daily-loss warnings, breaches, payout status. Nothing else.
const MAIL_KEYS = new Set(['kyc', 'kycmore', 'passed', 'ddwarn', 'dailywarn', 'breach', 'fbreach', 'payok', 'paysent', 'payhold', 'paydeny']);
let REG = null;
// Checks one plugin against the others already in reg and adds it (throws on a wrong shape or a clash: nothing of it is added)
function addPlugin(reg, mod, p) {
  if (!/^dc_[a-z][a-z0-9]{0,20}$/.test(mod)) throw new Error('plugin module names are dc_<word>');
  if (!p || typeof p !== 'object') throw new Error('exports no plugin object');
  const name = mod.slice(3); const fn = (v) => typeof v === 'function'; const obj = (v) => v == null || (typeof v === 'object' && !Array.isArray(v));
  for (const k of HOOKS) if (p[k] != null && !fn(p[k])) throw new Error(k + ' must be a function');
  for (const k of ['commands', 'autocomplete', 'components', 'adminActions', 'traderActions']) if (!obj(p[k])) throw new Error(k + ' must be an object');
  const taken = new Set(COMMANDS.map((x) => x.name)); const spaces = new Map([['fs', 'core']]);
  for (const q of reg.values()) { Object.keys(q.commands || {}).forEach((k) => taken.add(k)); Object.keys(q.components || {}).forEach((k) => spaces.set(k.split(':')[0], q.name)); }
  for (const [k, x] of Object.entries(p.commands || {})) {
    if (!/^[a-z0-9_-]{1,32}$/.test(k)) throw new Error(`command ${k}: lowercase, 1 to 32 characters`);
    if (taken.has(k)) throw new Error(`command /${k} is already registered`);
    if (!x || !fn(x.run) || !x.def || typeof x.def !== 'object' || !x.def.description) throw new Error(`command ${k}: needs { def: { description, ... }, run }`);
  }
  for (const [k, f] of Object.entries(p.autocomplete || {})) if (!fn(f) || !(p.commands || {})[k]) throw new Error(`autocomplete ${k}: a function for one of this plugin's own commands`);
  for (const [k, f] of Object.entries(p.components || {})) {
    if (!/^[a-z][a-z0-9_]{0,15}:[A-Za-z0-9_:.-]{0,40}$/.test(k) || !fn(f)) throw new Error(`component ${k}: '<namespace>:<rest>' and a function`);
    const ns = k.split(':')[0]; if (spaces.has(ns) && spaces.get(ns) !== name) throw new Error(`component namespace ${ns}: belongs to ${spaces.get(ns)}`);
  }
  if (p.dm != null && (!Array.isArray(p.dm) || p.dm.some((k) => typeof k !== 'string' || !Object.prototype.hasOwnProperty.call(p.components || {}, k)))) throw new Error('dm lists some of this plugin\'s own component prefixes');
  for (const side of ['adminActions', 'traderActions']) for (const [k, a] of Object.entries(p[side] || {})) {
    if (!/^[a-z][a-z0-9_-]{0,40}$/.test(k) || !a || !fn(a.run)) throw new Error(`${side} ${k}: a lowercase name and { run }`);
    const ms = side === 'traderActions' ? TRADER_METHODS : METHODS; const m = a.method || (a.readOnly === true ? 'GET' : 'POST');
    if (!ms.includes(m)) throw new Error(`${side} ${k}: method is one of ${ms.join(', ')}`);
    if ((m === 'GET') !== (a.readOnly === true)) throw new Error(`${side} ${k}: GET is for readOnly: true actions only, and readOnly actions use GET`);
    if (side === 'adminActions' && a.roles != null && (!Array.isArray(a.roles) || a.roles.some((r) => !STAFF_ROLES.includes(r)))) throw new Error(`adminActions ${k}: roles are staff roles (${STAFF_ROLES.join(', ')})`);
  }
  reg.set(name, Object.assign({}, p, { name, mod }));
}
// The plugins, loaded on first use (they require this file for its helpers, so not at load time)
function plugins() {
  if (REG) return REG; const reg = new Map();
  for (const mod of MODS) { try { addPlugin(reg, mod, require('./' + mod)); } catch (e) { console.error(`[discord] plugin ${mod} skipped: ${e.message}`); } }
  REG = reg; return REG;
}
// Tests only: add a plugin (refused as a real one would be), or go back to the real ones
const _use = (mod, p) => addPlugin(plugins(), mod, p);
const _reset = () => { REG = null; };
// Runs one hook in every plugin that has it, in the background; each failure is logged on its own
function fanout(hook, ...args) {
  let ps; try { ps = [...plugins().values()].filter((p) => p[hook]); } catch (e) { return; } if (!ps.length) return;
  setImmediate(async () => { for (const p of ps) { try { await p[hook](...args); } catch (e) { console.error(`[discord] ${hook} ${p.name}`, e.message); } } });
}
// mail.js t(): every templated email to a trader is offered to the plugins (DM alerts). Never throws, never delays the email.
function onMail(key, userId, vars) {
  try { if (!userId || !MAIL_KEYS.has(key) || ![...plugins().values()].some((p) => p.onMail)) return;
    setImmediate(async () => { try { const c = await bot(); if (!c) return; if (!(await db.one(`SELECT 1 FROM users u WHERE u.id=$1 AND ${REAL_USER}`, [userId]))) return; for (const p of plugins().values()) { if (!p.onMail) continue; try { await p.onMail(key, userId, vars || {}, c); } catch (e) { console.error('[discord] onMail ' + p.name, e.message); } } } catch (e) { console.error('[discord] onMail', e.message); } });
  } catch (e) { console.error('[discord] onMail', e.message); }
}
// A back office (side 'admin') or dashboard (side 'trader') action: { roles, method, run } or null. Admin actions with no roles
// declared are for admins only.
function action(side, name, act) {
  const p = plugins().get(String(name || '')); const a = p && (side === 'admin' ? p.adminActions : p.traderActions); const x = a && Object.prototype.hasOwnProperty.call(a, act) ? a[act] : null;
  return x ? { roles: (x.roles || []).filter((r) => r !== 'admin'), method: x.method || (x.readOnly === true ? 'GET' : 'POST'), readOnly: x.readOnly === true, run: x.run, plugin: p.name } : null;
}
// /api/discord/x for a suspended trader: reads (GET, HEAD) only. Mounted before the route in index.js, next to the suspended guard
// there, on purpose: plugin actions are never on that guard's allow list.
function xGuard(req, res, next) {
  if (req.user && req.user.status === 'suspended' && req.method !== 'GET' && req.method !== 'HEAD') return res.status(403).json({ error: 'Your account is suspended. Contact support for details.' });
  next();
}
// The options of a slash command, flattened: { sub: 'group sub' or '', opts: { name: value }, focused: { name, value } or null }
function optsOf(options) {
  const out = { sub: [], opts: {}, focused: null };
  const walk = (list) => { for (const o of list || []) { if (o.type === 1 || o.type === 2) { out.sub.push(o.name); walk(o.options); } else { out.opts[o.name] = o.value; if (o.focused) out.focused = { name: o.name, value: o.value }; } } };
  walk(options); out.sub = out.sub.join(' '); return out;
}
// What a plugin's command, autocomplete or component handler gets
function ctxOf(c, it, extra) {
  const user = (it.member && it.member.user) || it.user || {}; const d = it.data || {}; const o = optsOf(d.options);
  return Object.assign({ c, it, user, uid: user.id, member: it.member || null, roles: (it.member && it.member.roles) || [], guildId: it.guild_id, channelId: it.channel_id, command: d.name || '', sub: o.sub, opts: o.opts, focused: o.focused, customId: d.custom_id || '', args: '', values: d.values || [],
    fields: Object.fromEntries((d.components || []).flatMap((row) => row.components || [row.component]).filter(Boolean).map((x) => [x.custom_id, x.value])),
    // The FundedSky account linked to this Discord account, or null
    trader: () => db.one('SELECT id, tid, first, status, role, email, settings, discord_id, discord_share_wins, kyc_status FROM users WHERE discord_id=$1', [String(user.id || '')]),
    reply, deferred: (fn, what) => deferred(it, fn, what) }, extra || {});
}
const SORRY = 'Something went wrong. Try again in a minute.';
// Sends an interaction to the plugin that owns it; null when none does. dm: from a DM, only components listed in a plugin's dm.
async function dispatch(c, it, dm) {
  const d = it.data || {}; const ps = [...plugins().values()];
  if (dm && !(it.type === 3 || it.type === 5)) return null;
  if (it.type === 2 || it.type === 4) {
    const p = ps.find((q) => q.commands && Object.prototype.hasOwnProperty.call(q.commands, d.name)); if (!p) return null;
    if (it.type === 4) {
      const f = p.autocomplete && p.autocomplete[d.name]; if (!f) return { now: { type: 8, data: { choices: [] } } };
      let ch = []; try { ch = await capped(Promise.resolve().then(() => f(ctxOf(c, it))), 2500, 'autocomplete ' + d.name); } catch (e) { console.error('[discord] autocomplete ' + p.name, e.message); }
      return { now: { type: 8, data: { choices: (Array.isArray(ch) ? ch : []).filter((x) => x && x.name != null && x.value != null).slice(0, 25).map((x) => ({ name: cut(x.name, 100), value: typeof x.value === 'number' ? x.value : cut(x.value, 100) })) } } };
    }
    return answer(p, d.name, () => p.commands[d.name].run(ctxOf(c, it)));
  }
  if (it.type === 3 || it.type === 5) {
    const id = String(d.custom_id || ''); let best = null;
    for (const p of ps) for (const k of Object.keys(p.components || {})) if (id.startsWith(k) && (!dm || (p.dm || []).includes(k)) && (!best || k.length > best.k.length)) best = { p, k };
    if (!best) return null;
    return answer(best.p, best.k, () => best.p.components[best.k](ctxOf(c, it, { args: id.slice(best.k.length) })));
  }
  return null;
}
async function answer(p, what, fn) {
  try { const r = await fn(); if (r && r.now && typeof r.now.type === 'number') return r; throw new Error('no answer'); }
  catch (e) { console.error(`[discord] ${p.name} ${what}`, e.message); return { now: reply(e && e.status && e.status < 500 && !(e instanceof DiscordError) ? e.message : SORRY) }; }
}

// ---------- every minute ----------
// For posts that go out at a set time (calendar, bells, tips, recap, live reminders). One server runs each minute: the kv row
// discord.clock is moved forward to this minute (D.minute), so a second server, or a second run in the same minute, does nothing.
// Plugins still claim each post with postOnce (a key with the day or the event), and must catch up: test a window ('09:30' <= hm
// < '10:00'), not one exact minute, because a restart or a slow minute can skip one.
let clockT = null, clockRun = null, clockStopped = false;
async function clock(now = new Date()) {
  const ps = [...plugins().values()].filter((p) => p.clock); if (!ps.length) return { skipped: 'none' };
  const c = await bot(); if (!c) return { skipped: 'off' };
  const at = etParts(now); if (!(await D.minute(at.minute))) return { skipped: 'claimed' };
  const out = {};
  for (const p of ps) { try { const n = await p.clock(c, at); if (n) out[p.name] = n; } catch (e) { console.error('[discord] clock ' + p.name, e.message); } }
  return out;
}
// Started and stopped with the automations (automations.js start and stop), 2 seconds after each minute begins
function startClock() {
  if (clockT) return; clockStopped = false;
  const arm = () => { clockT = setTimeout(fire, 60000 - (Date.now() % 60000) + 2000); clockT.unref(); };
  const fire = () => { if (clockStopped) return; arm(); if (clockRun) return; clockRun = clock().catch((e) => console.error('[discord] clock', e.message)).finally(() => { clockRun = null; }); };
  arm();
}
// Waits for the minute in progress and for each plugin's detached work (its optional stop hook), at most 10 seconds each
function stopClock() {
  clockStopped = true; clearTimeout(clockT); clockT = null; let ps = []; try { ps = [...plugins().values()].filter((p) => p.stop); } catch (e) { ps = []; }
  return Promise.all([clockRun || Promise.resolve()].concat(ps.map((p) => capped(Promise.resolve().then(() => p.stop()), 10000, 'stop ' + p.name).catch((e) => console.error('[discord] stop ' + p.name, e.message)))));
}

// The plugins' retention hooks (privacy policy periods), once a day from privacy.daily (automations), run even when the bot is not
// set up or switched off, so the promised deletions never stop. Returns { n, failed: [plugin names] }.
async function retention() {
  const out = { n: 0, failed: [] };
  for (const p of plugins().values()) { if (!p.retention) continue; try { out.n += Number(await p.retention()) || 0; } catch (e) { out.failed.push(p.name); console.error('[discord] retention ' + p.name, e.message); } }
  return out;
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
  // The slash commands, again when a deploy changed them; then each plugin's own 15-minute work
  await step('discordCommands', () => autoCommands(c));
  for (const p of plugins().values()) if (p.tick) await step('dc_' + p.name, () => p.tick(c));
  return out;
}

// Shared helpers for the plugins: call, send, dm, embed, cut, K, BLUE, ET, etDay, etHour, etParts, tstamp, conf, bot, stored, chan, role,
// postOnce, idKey, since, REAL_USER, optedIn, optedMap, appUrl, siteUrl, settingsUrl, abs, failed, retryable, DiscordError, reply,
// deferred, finish, EPH, D (claims), capped
module.exports = { BLUE, ET, K, cut, etDay, etHour, etParts, utcParts, tstamp, conf, bot, stored, chan, role, embed, dm, since, REAL_USER, optedIn, appUrl, siteUrl, settingsUrl, abs, failed, reply, deferred, finish, ANSWERED, EPH, capped,
  plugins, action, xGuard, MAIL_KEYS, dispatch, onMail, forget, clock, startClock, stopClock, commandList, commandHash, autoCommands, MODS, _use, _reset,
  optedMap, postComps, leaderboardMessage, resultsMessage, authentic, idKey, lastStatus, call, send, verify, decide, makeState, checkState, payoutMessage, fundedMessage, ruleDiff, postOnce, retryable, DiscordError, handle, interactions,
  start, callback, unlink, pastIds, forgetAudit, forgetRoles, dropRoles, safePath, setShare, forTrader, callbackUrl, setupUrls, syncUser, syncSoon, syncAll, postPayout, postFunded, payoutSoon, HAND_SENT, fundedSoon, postAnnouncements, rulesChanged, postCampaigns, postComps, compsSoon,
  inDm, fit, _timing: timing, MANAGED, ROLE_SQL, roleKeys, markSince, syncAllBackground, postStatus, postPanel, registerCommands, guildLists, test, tick, retention, PANELS, COMMANDS, D, _q: { HI, LO, hold }, _idle };

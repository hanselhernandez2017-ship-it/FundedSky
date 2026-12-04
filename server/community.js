// The home page's community section (web/landing2/HeroT.dc.html, section.cm3) and GET /api/community: { invite, socials }.
// Public data only: the Discord invite address and the FundedSky social links. No member counts, names or messages.
// Cached for 10 minutes (stale copy served while a new one is built); a social links or Discord settings save clears it.
//
// The invite is a permanent one Sky Bot makes in the Welcome channel (Discord settings ch_welcome, server/integrations.js):
//   POST /channels/<welcome>/invites { max_age: 0, max_uses: 0, unique: false }
// It is kept in kv discord.invite ({ code, ch, guild, at, checked }) and checked at most once an hour with GET /invites/<code>.
// Discord answering 404 (the invite or the channel was deleted), or an invite that now expires or points elsewhere, makes a new one.
// Discord not answering keeps the saved one. No bot set up, or no Welcome channel, means the fixed fallback invite.
'use strict';
const db = require('./db');

const FALLBACK = 'https://discord.gg/UU7EjU85n';
const TTL = 10 * 60 * 1000; const CHECK = 60 * 60 * 1000; const WAIT = 2500;
const CODE = /^[A-Za-z0-9-]{2,32}$/;
// Overridable in tests: the clock and how long a page waits for Discord
const D = { now: () => Date.now(), wait: WAIT };
const DC = () => require('./discord');
const link = (code) => 'https://discord.gg/' + code;
const kvGet = async () => ((await db.one("SELECT v FROM kv WHERE k='discord.invite'")) || {}).v || null;
const kvSet = (v) => db.q("INSERT INTO kv(k,v) VALUES('discord.invite',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(v)]);
const logErr = (what, e) => console.error('[community]', what + ':', e && e.status ? 'Discord said ' + (e.message || e.status) : (e && e.message) || 'no answer');

// The saved invite when it belongs to this server's Welcome channel
const savedFor = (st, c, ch) => (st && CODE.test(String(st.code || '')) && st.ch === ch && String(st.guild) === String(c.guildId) ? st : null);

async function resolve() {
  const dc = DC(); const c = await dc.bot(); const ch = c ? dc.chan(c, 'welcome') : '';
  if (!ch) return { url: FALLBACK, src: 'fallback' };
  const mine = savedFor(await kvGet(), c, ch);
  if (mine && D.now() - Number(mine.checked || 0) < CHECK) return { url: link(mine.code), src: 'saved' };
  if (mine) {
    try {
      const r = await dc.call('GET', `/invites/${mine.code}?with_expiration=true`);
      const ok = r && r.code === mine.code && !r.expires_at && (!r.guild || String(r.guild.id) === String(c.guildId)) && (!r.channel || String(r.channel.id) === ch);
      if (ok) { await kvSet(Object.assign({}, mine, { checked: D.now() })); return { url: link(mine.code), src: 'checked' }; }
    } catch (e) {
      // Discord down or rate limited: keep the saved invite and check again on the next build
      if (e.status !== 404) { logErr('Invite check', e); return { url: link(mine.code), src: 'saved' }; }
    }
  }
  try {
    const r = await dc.call('POST', `/channels/${ch}/invites`, { json: { max_age: 0, max_uses: 0, unique: false }, reason: 'FundedSky website: Join the Discord' });
    const code = String((r && r.code) || ''); if (!CODE.test(code)) throw new Error('Discord returned no invite code');
    await kvSet({ code, ch, guild: String(c.guildId), at: new Date(D.now()).toISOString(), checked: D.now() });
    await require('./core').audit(null, 'discord.invite', 'discord', { code, channel: ch, replaced: mine ? mine.code : null });
    return { url: link(code), src: 'created' };
  } catch (e) {
    logErr('Invite create', e);
    return { url: FALLBACK, src: 'fallback' };
  }
}
// One resolve at a time (two page builds at once never make two invites)
let flight = null;
function invite() { if (!flight) flight = resolve().finally(() => { flight = null; }); return flight; }

// Discord slower than D.wait: the saved invite (or the fallback) now, a fresh look a minute later
async function quickInvite() {
  let t; const slow = new Promise((r) => { t = setTimeout(() => r(null), D.wait); if (t.unref) t.unref(); });
  const got = await Promise.race([invite().catch((e) => { logErr('Invite', e); return { url: FALLBACK, src: 'fallback' }; }), slow]); clearTimeout(t);
  if (got) return { v: got.url, ttl: TTL };
  const st = await kvGet().catch(() => null);
  return { v: st && CODE.test(String(st.code || '')) ? link(st.code) : FALLBACK, ttl: 60 * 1000 };
}

let cache = null; let building = null; let gen = 0;
async function build() {
  const g = gen;
  const socials = await require('./integrations').socialPublic().catch((e) => { console.error('[community] socials', e.message); return []; });
  const inv = await quickInvite();
  const v = { invite: inv.v, socials };
  if (g === gen) cache = { v, at: D.now(), ttl: inv.ttl };
  return v;
}
async function data() {
  if (cache && D.now() - cache.at < cache.ttl) return cache.v;
  if (!building) building = build().finally(() => { building = null; });
  if (cache) { building.catch((e) => console.error('[community] rebuild', e.message)); return cache.v; }
  return building;
}
function clear() { gen++; cache = null; }

module.exports = { data, clear, invite, FALLBACK, D, _reset: () => { cache = null; flight = null; building = null; gen++; } };

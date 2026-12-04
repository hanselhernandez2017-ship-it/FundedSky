// Discord bot plugin (dc_safety): Scam protection (table discord_flags). FLAG ONLY: it never kicks, bans or DMs anyone; every flag goes
// to the Mod Log with a Dismiss button for the Moderator and Admin roles.
//   1. Impersonation. Every 5 minutes (the 1-minute clock, throttled by kv dc.safety.run) it pages through List Guild Members (REST,
//      1000 a page, at most 10 pages a run; a big server carries on next run from the cursor in kv dc.safety.cursor). The username,
//      global name and server nickname of each member are folded (lowercase, accents off, lookalikes mapped: 0 o, 1 l I, rn m,
//      Cyrillic and Greek lookalikes, separators removed) and compared with the staff names (linked users with role admin, support,
//      risk or finance, and members holding the Moderator or Admin Discord role) and with the brand: "FundedSky" / "Funded Sky" in
//      any form, and "Support", "Admin", "Moderator", "Staff" as the whole name. Real staff and the bot are skipped. One row per
//      member and kind (unique kind + dkey, dkey = idKey of the Discord id); posted once; after a dismissal it is raised again only
//      when the names change (detail.sig is a hash of them).
//   2. Banned traders. Every Discord account a user with status banned linked is flagged once (kind banned_link): the current link,
//      and those linked before (discord.pastIds: never an account another user holds now or linked later). The dkey is kept when the
//      data is deleted, so the account still matches a member afterwards (forget keeps the dkey, nulls the id and name).
//   3. Needs the Server Members privileged intent ON in the Developer Portal. A 403 from List Guild Members is not a crash: one Mod
//      Log note a day.
// Back office: /api/admin/discord/x/safety/list (GET), /dismiss and /action (POST {id, note}); admin and support.
const db = require('./db');
const DC = () => require('./discord');
const { clean, bad } = require('./util');

// Retention (the owner may change these). A name (Discord id, username, detail.name) is kept NAME_DAYS after a flag is resolved, or after
// an open flag was last seen; the dkey and detail.sig stay. Banned-trader rows are deleted BANNED_DAYS after the ban was flagged.
const NAME_DAYS = 90;
const BANNED_DAYS = 730;
const STAFF_ROLES = ['admin', 'support', 'risk', 'finance'];
const PAGE = 1000, MAX_PAGES = 10, EVERY_MS = 290000;
const SNOWFLAKE = /^\d{17,20}$/;

// ---------- confusable folding ----------
// Lookalikes to the letter they imitate. 1, l, I and i all fold to l so Il1| and friends meet.
const LOOK = {
  '0': 'o', '1': 'l', '|': 'l', '!': 'l', 'i': 'l', '3': 'e', '4': 'a', '5': 's', '@': 'a', '$': 's', '7': 't',
  // Cyrillic
  'а': 'a', 'в': 'b', 'с': 'c', 'ԁ': 'd', 'е': 'e', 'ё': 'e', 'һ': 'h', 'н': 'h', 'і': 'l', 'ї': 'l', 'ј': 'j', 'к': 'k', 'м': 'm', 'о': 'o', 'р': 'p', 'ѕ': 's', 'т': 't', 'у': 'y', 'х': 'x', 'ү': 'y', 'ѡ': 'w', 'ԛ': 'q', 'ɡ': 'g', 'ӏ': 'l', 'п': 'n', 'и': 'n',
  // Greek
  'α': 'a', 'β': 'b', 'γ': 'y', 'ε': 'e', 'ζ': 'z', 'η': 'n', 'ι': 'l', 'κ': 'k', 'μ': 'u', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'σ': 'o', 'τ': 't', 'υ': 'u', 'χ': 'x', 'ω': 'w', 'ϲ': 'c', 'ϳ': 'j',
  // Other lookalike letters
  'ь': 'b', 'ѵ': 'v', 'ԍ': 'g', 'ԝ': 'w', 'ғ': 'f', 'ө': 'o', 'ѳ': 'o', 'ҽ': 'e', 'ҝ': 'k', 'ԃ': 'd', 'ϵ': 'e', 'ϒ': 'y', 'ϰ': 'k', 'ϱ': 'p',
  'ɑ': 'a', 'ᴄ': 'c', 'ɗ': 'd', 'ɖ': 'd', 'ɛ': 'e', 'ǝ': 'e', 'ɢ': 'g', 'ɠ': 'g', 'ɦ': 'h', 'ʜ': 'h', 'ɪ': 'l', 'ɨ': 'l', 'ɫ': 'l', 'ƚ': 'l', 'ǀ': 'l', '∣': 'l', 'ʝ': 'j', 'ᴊ': 'j', 'ĸ': 'k', 'ᴋ': 'k', 'ƙ': 'k', 'ɱ': 'm', 'ɲ': 'n', 'ɳ': 'n', 'ƥ': 'p', 'ɋ': 'q', 'ʠ': 'q', 'ɾ': 'r', 'ʂ': 's', 'ʈ': 't', 'ƭ': 't', 'ʉ': 'u', 'ʋ': 'v', 'ᴠ': 'v', 'ᴡ': 'w', 'ƴ': 'y', 'ʐ': 'z', 'ƶ': 'z', 'ᴢ': 'z', 'ɓ': 'b', 'ƈ': 'c',
  'ı': 'l', 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ð': 'd', 'ß': 'b', 'æ': 'ae', 'œ': 'oe', 'þ': 'p', 'ƒ': 'f', 'ʟ': 'l', 'ɴ': 'n', 'ᴀ': 'a', 'ʙ': 'b', 'ᴅ': 'd', 'ᴇ': 'e', 'ᴍ': 'm', 'ᴏ': 'o', 'ᴘ': 'p', 'ᴛ': 't', 'ᴜ': 'u', 'ꜰ': 'f', 'ꜱ': 's', 'ʀ': 'r', 'ʏ': 'y'
};
function fold(s) {
  let t = String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ​-‏⁠﻿­]/g, '').toLowerCase();
  // rn looks like m (done before the single-letter map so r and n are still themselves)
  t = t.replace(/rn/g, 'm').replace(/vv/g, 'w');
  let out = ''; for (const ch of t) out += LOOK[ch] != null ? LOOK[ch] : ch;
  return out.replace(/[^a-z0-9]/g, '');
}
const BRAND = fold('FundedSky');
const WORDS = ['support', 'admin', 'moderator', 'staff'].map(fold);
// Words members add to dress up a staff name ("Alex Official", "FundedSky Mod"); taken off before the staff comparison
const DECOR = ['official', 'real', 'team', 'staff', 'support', 'admin', 'moderator', 'mod', 'helper', 'help'].map(fold).sort((a, b) => b.length - a.length);
const bare = (f) => { let g = f; for (let i = 0; i < 3; i++) for (const w of DECOR) { if (g.length > w.length + 3 && g.startsWith(w)) g = g.slice(w.length); else if (g.length > w.length + 3 && g.endsWith(w)) g = g.slice(0, -w.length); } return g; };
// A name made only of title and dressing-up words with at least one title in it: "Support Team", "Official Support", "The Real Admin"
const FILL = ['the', 'our', 'your', 'my', 'of', 'for', 'and', 'at', 'a'].map(fold);
// "mod" is a decoration word for staff names but a title only by itself or next to team, official, staff or support (not Moda, Amod, Modat)
const NEXT_TO = ['team', 'official', 'staff', 'support'].map(fold).join('|');
const MOD_TITLE = new RegExp('^(?:' + NEXT_TO + ')*mod(?:' + NEXT_TO + ')*$');
const TOKENS = [...new Set(DECOR.concat(WORDS, FILL))].filter((t) => t !== 'mod');
// Word-break by a plain loop (no regex backtracking), on at most 64 characters
function isTitle(f) {
  if (f.length > 64) return false;
  if (MOD_TITLE.test(f)) return true;
  if (!WORDS.some((w) => f.includes(w))) return false;
  const ok = new Array(f.length + 1).fill(false); ok[0] = true;
  for (let i = 0; i < f.length; i++) if (ok[i]) for (const t of TOKENS) if (f.startsWith(t, i)) ok[i + t.length] = true;
  return ok[f.length];
}

// The names a member shows, raw: username, global name, server nickname
const namesOf = (m) => { const u = (m && m.user) || {}; return [u.username, u.global_name, m && m.nick].map((x) => (x == null ? '' : String(x))).filter(Boolean); };
// staff: [{ id, names: [folded...] }]. Returns { reason, kind of match } or null
function suspect(names, staff, selfId) {
  for (const raw of names) {
    const f = fold(raw); if (!f) continue;
    if (f.includes(BRAND)) return { reason: 'Name contains the FundedSky brand', raw, folded: f };
    if (isTitle(f)) return { reason: 'Name is a staff title', raw, folded: f };
    const b = bare(f);
    for (const s of staff) { if (s.id === selfId) continue; for (const sn of s.names) if (sn.length >= 5 && (f === sn || b === sn)) return { reason: 'Name looks like a staff member', raw, folded: f, staff: sn }; }
  }
  return null;
}

// ---------- shared pieces ----------
const kvGet = async (k) => ((await db.one('SELECT v FROM kv WHERE k=$1', [k])) || {}).v || null;
const kvSet = (k, v) => db.q("INSERT INTO kv(k,v) VALUES($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now()", [k, JSON.stringify(v)]);
const sigOf = (names) => require('./integrations').mac('dcsig|' + names.join('|')).slice(0, 16);
const modRole = (c) => { const D = DC(); return [D.role(c, 'moderator'), SNOWFLAKE.test(String((c && c.role_admin) || '')) ? String(c.role_admin) : ''].filter(Boolean); };
// Markdown in a name never formats the Mod Log embed
const esc = (t) => String(t == null ? '' : t).replace(/([\\\[\]()*_~|>`])/g, '\\$1');
// The last status the back office set on a trader (audit entries user.update that carry a status), with when. The audit log is the
// source of truth for a ban: anonymize sets status banned itself, without such an entry.
const LAST = "LEFT JOIN LATERAL (SELECT a.meta->>'status' AS s, a.created_at AS at FROM audit a WHERE a.action='user.update' AND a.target=u.tid AND a.meta ? 'status' ORDER BY a.id DESC LIMIT 1) l ON true";

// The Mod Log message of one flag
function flagMessage(f, c) {
  const D = DC(); const d = f.detail || {}; const banned = f.kind === 'banned_link';
  const who = f.discord_id ? `<@${f.discord_id}>` : 'a Discord account';
  const fields = [{ name: 'Reason', value: D.cut(esc(d.reason || (banned ? 'Linked to a banned trader' : 'Suspicious name')), 1000) }];
  if (d.name) fields.push({ name: 'Name', value: D.cut(esc(d.name), 1000) });
  if (d.staff) fields.push({ name: 'Looks Like', value: D.cut(esc(d.staff), 200) });
  fields.push({ name: 'Action', value: 'Flag only: nobody was kicked, banned or messaged. Review and act in Discord.' });
  return { embeds: [D.embed({ title: banned ? 'Banned Trader Joined' : 'Possible Impersonation', description: `${who}\nFlag #${f.id}`, fields })], components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Dismiss', custom_id: 'safety:dismiss:' + f.id }] }] };
}
// Claims the post (posted_at) and sends it; gives the claim back when Discord could not be reached so the next run tries again
async function postFlag(c, f) {
  const D = DC(); const ch = D.chan(c, 'mod_log'); if (!ch) return false;
  const got = await db.one('UPDATE discord_flags SET posted_at=now() WHERE id=$1 AND posted_at IS NULL AND status=$2 RETURNING id', [f.id, 'open']); if (!got) return false;
  try { await D.send(ch, flagMessage(f, c)); return true; }
  catch (e) { if (D.retryable(e)) await db.q('UPDATE discord_flags SET posted_at=NULL WHERE id=$1', [f.id]).catch(() => {}); D.failed('Safety flag', e); return false; }
}

// ---------- retention ----------
async function sweep() {
  await db.q(`UPDATE discord_flags SET discord_id=NULL, username=NULL, detail = detail - 'name' WHERE (discord_id IS NOT NULL OR username IS NOT NULL OR detail ? 'name')
    AND ((status <> 'open' AND resolved_at < now() - ($1::int * interval '1 day')) OR (status = 'open' AND seen_at < now() - ($1::int * interval '1 day')))`, [NAME_DAYS]);
  await db.q("DELETE FROM discord_flags WHERE kind='banned_link' AND COALESCE((detail->>'banned_at')::timestamptz, created_at) < now() - ($1::int * interval '1 day')", [BANNED_DAYS]);
}

// ---------- staff ----------
// Staff by account (users whose role is staff now: someone no longer staff drops out) with the names they show in the server (read
// one by one, there are few; kept in kv dc.safety.names with the time read), and the Moderator and Admin role holders seen while
// paging. Role holders are rebuilt on each full pass: kv dc.safety.staff = { prev (the last full pass), next (this pass so far) }.
async function staffList(c, roleHolders) {
  const D = DC(); const cache = (await kvGet('dc.safety.names')) || {}; const out = {}; const keep = {}; let dirty = false;
  const rows = await db.all('SELECT discord_id, discord_username FROM users WHERE role = ANY($1) AND discord_id IS NOT NULL', [STAFF_ROLES]);
  for (const r of rows) {
    const e = keep[r.discord_id] = cache[r.discord_id] || { names: [], at: 0 };
    if (!e.at || Date.now() - e.at > 6 * 3600e3) { dirty = true; try { const m = await D.call('GET', `/guilds/${c.guildId}/members/${r.discord_id}`, { token: c.botToken }); e.names = namesOf(m); e.at = Date.now(); } catch (x) { e.at = Date.now() - 5.5 * 3600e3; } }
    out[r.discord_id] = { names: e.names.concat(r.discord_username ? [r.discord_username] : []) };
  }
  if (dirty || Object.keys(cache).length !== Object.keys(keep).length) await kvSet('dc.safety.names', keep);
  for (const [id, names] of Object.entries(roleHolders)) out[id] = { names: (out[id] ? out[id].names : []).concat(names) };
  return out;
}
const staffOut = (map) => Object.entries(map).map(([id, e]) => ({ id, names: e.names.map(fold).filter((x) => x.length >= 5) }));

// ---------- the scan ----------
// One run. opt.force skips the 5-minute throttle. Returns the number of flags raised.
async function scan(c, opt = {}) {
  if (!opt.force) { const got = await db.one("INSERT INTO kv(k,v) VALUES('dc.safety.run', jsonb_build_object('at', now()::text)) ON CONFLICT (k) DO UPDATE SET v=EXCLUDED.v, updated_at=now() WHERE (kv.v->>'at')::timestamptz < now() - ($1 || ' milliseconds')::interval RETURNING k", [String(EVERY_MS)]); if (!got) return 0; }
  let n = await bannedLinks();
  n += await impersonation(c);
  return n;
}

// One-off: traders banned before the audit entries carried a status (no entry at all) and linked to Discord are flagged now, so an
// account of theirs is still caught. Marked detail.legacy so a later deletion keeps the flag.
async function backfill() {
  const D = DC(); if (!(await D.D.claim('dc:safety:backfill:1'))) return 0; let n = 0;
  try {
  const rows = await db.all(`SELECT u.id, u.discord_id, u.discord_username FROM users u ${LAST} WHERE u.status='banned' AND u.discord_id IS NOT NULL AND l.s IS NULL`);
  for (const u of rows) {
    const r = await db.q("INSERT INTO discord_flags(kind, dkey, discord_id, username, user_id, detail) VALUES('banned_link',$1,$2,$3,$4,$5::jsonb) ON CONFLICT (kind, dkey) DO NOTHING", [DC().idKey(u.discord_id), u.discord_id, u.discord_username || null, u.id, JSON.stringify({ reason: 'Linked Discord account of a banned trader', name: u.discord_username || '', in: false, legacy: true, banned_at: new Date().toISOString() })]);
    n += r.rowCount || 0;
  }
  } catch (e) { await D.D.release('dc:safety:backfill:1').catch(() => {}); throw e; }
  return n;
}

// The ban flag of one Discord account of a banned trader: made, or opened again after a lifted ban (dismissed with the note Ban
// lifted). Returns the row id when it did either. The scan takes a lifted row over for the trader banned now (user_id), so the old
// owner's lifted ban does not close it again on the next run. mine (a deletion): only a lifted row already this trader's is opened
// again, so a deletion never takes over or blanks another user's row.
const BAN_REASON = 'Linked Discord account of a banned trader'; const PAST_REASON = 'Discord account a banned trader linked before';
function banFlag(dkey, discordId, username, uid, detail, mine) {
  return db.one(`INSERT INTO discord_flags(kind, dkey, discord_id, username, user_id, detail) VALUES('banned_link',$1,$2,$3,$4,$5::jsonb)
    ON CONFLICT (kind, dkey) DO UPDATE SET status='open', resolved_at=NULL, resolved_by=NULL, posted_at=NULL, note='', seen_at=now(), discord_id=EXCLUDED.discord_id, username=EXCLUDED.username, user_id=EXCLUDED.user_id, detail=EXCLUDED.detail
    WHERE discord_flags.status='dismissed' AND discord_flags.note='Ban lifted' AND (NOT $6::boolean OR discord_flags.user_id IS NOT DISTINCT FROM EXCLUDED.user_id) RETURNING id`,
    [dkey, discordId || null, username || null, uid || null, JSON.stringify(detail), !!mine]);
}

// Flags the Discord accounts of really banned traders (quietly: the Mod Log post comes when the account is in the server) and
// closes the open flags of anyone whose ban was lifted. The current link on every run. The accounts linked before
// (discord.pastIds, which reads the audit log) once per ban and again each day, so a row the 2-year retention removed while the ban
// stands comes back as the current link's does: kv dc.safety.past = { <user id>: { at: the ban time, ran: when last tried, failed } }.
// At most PAST_PER_RUN traders' past accounts are read per run (the first run after an upgrade spreads over several), and a failed
// read is tried again the next day, not every run.
const PAST_PER_RUN = 25;
async function bannedLinks() {
  let n = 0; await backfill(); const D = DC();
  const rows = await db.all(`SELECT u.id, u.tid, u.discord_id, u.discord_username, l.at FROM users u ${LAST} WHERE u.status='banned' AND l.s='banned'
    AND (u.discord_id IS NOT NULL OR EXISTS (SELECT 1 FROM audit a WHERE a.target=u.tid AND a.action IN ('discord.link','discord.unlink','discord.roles'))) ORDER BY u.id`);
  const done = (await kvGet('dc.safety.past')) || {}; const keep = {}; let checks = 0;
  for (const u of rows) {
    const at = new Date(u.at).toISOString(); const det = (name, past) => Object.assign({ reason: past ? PAST_REASON : BAN_REASON, name: name || '', in: false, banned_at: at }, past ? { past: true } : {});
    if (u.discord_id && await banFlag(D.idKey(u.discord_id), u.discord_id, u.discord_username, u.id, det(u.discord_username))) n++;
    const prev = done[u.id]; if (prev && prev.at === at && Date.now() - Date.parse(prev.ran) < 864e5) { keep[u.id] = prev; continue; }
    if (checks >= PAST_PER_RUN) { if (prev) keep[u.id] = prev; continue; }
    checks++; keep[u.id] = { at, ran: new Date().toISOString() };
    try {
      const ids = await D.pastIds(u.id, u.tid);
      // The name each account had when they last linked it (their own discord.link entries)
      const names = ids.length ? new Map((await db.all("SELECT DISTINCT ON (meta->>'discord') meta->>'discord' AS d, meta->>'username' AS n FROM audit WHERE target=$1 AND action='discord.link' AND meta->>'discord' = ANY($2::text[]) ORDER BY meta->>'discord', id DESC", [u.tid, ids])).map((r) => [r.d, r.n])) : new Map();
      for (const x of ids) if (await banFlag(D.idKey(x), x, names.get(x), u.id, det(names.get(x), true))) n++;
    } catch (e) { keep[u.id].failed = true; console.error('[discord] safety past links', e.message); }
  }
  if (JSON.stringify(keep) !== JSON.stringify(done)) await kvSet('dc.safety.past', keep);
  await db.q(`UPDATE discord_flags f SET status='dismissed', resolved_at=now(), note='Ban lifted' FROM users u ${LAST} WHERE f.kind='banned_link' AND f.status='open' AND u.id=f.user_id AND (u.status <> 'banned' OR COALESCE(l.s, 'banned') <> 'banned')`);
  return n;
}

async function impersonation(c) {
  const D = DC(); let n = 0; const mods = modRole(c); const self = String(c.clientId || '');
  const st = (await kvGet('dc.safety.staff')) || {}; const prev = st.prev || {}; const next = st.next || {};
  let after = String(((await kvGet('dc.safety.cursor')) || {}).after || '0'); if (!/^\d{1,20}$/.test(after)) after = '0';
  // A new pass: remember when it began (banned accounts not seen since are marked as gone) and start the role holder list again
  if (after === '0') { const t = (await db.one('SELECT now()::text AS t')).t; await kvSet('dc.safety.pass', { start: t }); for (const k of Object.keys(next)) delete next[k]; }
  const passStart = ((await kvGet('dc.safety.pass')) || {}).start || null;
  const staffMap = await staffList(c, Object.assign({}, prev, next));
  const banned = new Map((await db.all("SELECT * FROM discord_flags WHERE kind='banned_link'")).map((r) => [r.dkey, r]));
  let pages = 0, done = false, last = after;
  while (pages < MAX_PAGES && !stopping) {
    let list;
    try { list = await D.call('GET', `/guilds/${c.guildId}/members?limit=${PAGE}&after=${after}`, { token: c.botToken }); }
    catch (e) {
      if (e && e.status === 403) { const ch = D.chan(c, 'mod_log'); if (ch) await D.postOnce('dc:safety:intent:' + D.etDay(), 'Safety note', () => D.send(ch, { embeds: [D.embed({ title: 'Scam Protection Cannot Read Members', description: 'Discord refused the member list. Turn on the Server Members privileged intent for the bot in the Discord Developer Portal (Bot > Privileged Gateway Intents). Name checks start working at the next run.' })] })).catch(() => {}); return n; }
      D.failed('Safety member list', e); return n;
    }
    list = Array.isArray(list) ? list : []; pages++;
    // Role holders first, so a lookalike earlier on the page is compared with the staff names of this page too
    for (const m of list) { const id = m.user && String(m.user.id || ''); if (!id || !Array.isArray(m.roles) || !mods.some((r) => m.roles.includes(r))) continue; next[id] = namesOf(m); staffMap[id] = { names: next[id].concat((staffMap[id] || { names: [] }).names) }; }
    const staff = staffOut(staffMap); const staffIds = new Set(Object.keys(staffMap));
    for (const m of list) {
      const u = m.user || {}; const id = String(u.id || ''); if (!SNOWFLAKE.test(id)) continue; last = id;
      if (staffIds.has(id) || (self && id === self)) continue;
      const names = namesOf(m); const dkey = D.idKey(id);
      // A banned trader's account (known by its dkey even after the data was deleted): flagged when it is in the server, again on a rejoin
      // Not after the ban was lifted (closed with the note Ban lifted): that account is no longer a banned trader's
      const b = banned.get(dkey); const lifted = b && b.status === 'dismissed' && b.note === 'Ban lifted';
      if (b && b.status !== 'actioned' && !lifted) {
        if (!(b.detail || {}).in) { const re = await db.one("UPDATE discord_flags SET status='open', detail=jsonb_set(detail,'{in}','true'), posted_at=NULL, resolved_at=NULL, resolved_by=NULL, seen_at=now() WHERE id=$1 AND COALESCE(detail->>'in','') <> 'true' RETURNING *", [b.id]); if (re) { n++; await postFlag(c, Object.assign({}, re, { discord_id: re.discord_id || id })); } }
        else await db.q('UPDATE discord_flags SET seen_at=now() WHERE id=$1', [b.id]);
      }
      const s = suspect(names, staff, id); if (!s) continue;
      const sig = sigOf(names); const detail = { reason: s.reason, name: names.join(' / '), sig }; if (s.staff) detail.staff = 'a staff name';
      const linked = await db.one('SELECT id FROM users WHERE discord_id=$1', [id]);
      const ins = await db.one("INSERT INTO discord_flags(kind, dkey, discord_id, username, user_id, detail) VALUES('impersonation',$1,$2,$3,$4,$5::jsonb) ON CONFLICT (kind, dkey) DO NOTHING RETURNING *", [dkey, id, u.username || null, linked ? linked.id : null, JSON.stringify(detail)]);
      if (ins) { n++; await postFlag(c, ins); continue; }
      const cur = await db.one("SELECT * FROM discord_flags WHERE kind='impersonation' AND dkey=$1", [dkey]); if (!cur) continue;
      if (cur.status === 'dismissed' && (cur.detail || {}).sig !== sig) {
        const re = await db.one("UPDATE discord_flags SET status='open', detail=$2::jsonb, username=$3, discord_id=$4, seen_at=now(), posted_at=NULL, resolved_at=NULL, resolved_by=NULL WHERE id=$1 AND status='dismissed' RETURNING *", [cur.id, JSON.stringify(detail), u.username || null, id]);
        if (re) { n++; await postFlag(c, re); }
      } else if (cur.status === 'open' && !cur.posted_at) await postFlag(c, Object.assign({}, cur, { discord_id: cur.discord_id || id }));
      else await db.q('UPDATE discord_flags SET seen_at=now() WHERE id=$1', [cur.id]);
    }
    if (list.length < PAGE) { done = true; break; }
    after = last;
  }
  await kvSet('dc.safety.cursor', { after: done ? '0' : last });
  if (done) {
    // A full pass: the role holders found become the list, and banned accounts not seen in it have left (a rejoin flags them again)
    await kvSet('dc.safety.staff', { prev: next, next: {} });
    if (passStart) await db.q("UPDATE discord_flags SET detail=jsonb_set(detail,'{in}','false') WHERE kind='banned_link' AND COALESCE(detail->>'in','') = 'true' AND seen_at < $1::timestamptz", [passStart]);
  } else await kvSet('dc.safety.staff', { prev, next });
  return n;
}

// ---------- Dismiss button ----------
async function dismissButton(ctx) {
  const D = DC(); const id = parseInt(ctx.args, 10); const c = ctx.c;
  const ok = ctx.roles.some((r) => modRole(c).includes(r)) || (Number(BigInt((ctx.member && ctx.member.permissions) || '0') & 8n) === 8);
  if (!ok) return { now: D.reply('Only a Moderator or Admin can dismiss a flag.') };
  const f = Number.isInteger(id) ? await db.one("UPDATE discord_flags SET status='dismissed', resolved_at=now(), note=CASE WHEN note='' THEN 'Dismissed in Discord' ELSE note END WHERE id=$1 AND status='open' RETURNING id, kind", [id]) : null;
  if (f) { try { await require('./core').audit(null, 'discord.safety_dismiss', 'flag:' + id, { kind: f.kind, discord: String(ctx.uid || '') }); } catch (e) { console.error('[discord] safety audit', e.message); } await sweep().catch(() => {}); }
  const m = (ctx.it && ctx.it.message) || {}; const e0 = (m.embeds && m.embeds[0]) || {};
  const emb = Object.assign({}, e0, { footer: { text: f ? 'Dismissed' : 'Already handled' } });
  return { now: { type: 7, data: { embeds: [emb], components: [] } } };
}

// ---------- back office ----------
const ROW = (r) => ({ id: r.id, kind: r.kind, status: r.status, discord_id: r.discord_id, username: r.username, user_id: r.user_id, detail: r.detail, note: r.note, created_at: r.created_at, seen_at: r.seen_at, posted_at: r.posted_at, resolved_at: r.resolved_at });
async function resolve(staff, input, status) {
  const id = parseInt(input && input.id, 10); if (!Number.isInteger(id) || id < 1) bad('Choose a flag.');
  const note = clean(input && input.note, 500);
  const r = await db.one("UPDATE discord_flags SET status=$2, note=$3, resolved_at=now(), resolved_by=$4 WHERE id=$1 AND status='open' RETURNING *", [id, status, note, staff.id]);
  if (!r) { const ex = await db.one('SELECT status FROM discord_flags WHERE id=$1', [id]); bad(ex ? 'That flag is already ' + ex.status + '.' : 'No such flag.', ex ? 409 : 404); }
  await require('./core').audit(staff.id, 'discord.safety_' + (status === 'dismissed' ? 'dismiss' : 'action'), 'flag:' + id, { kind: r.kind, note });
  await sweep().catch((e) => console.error('[discord] safety sweep', e.message));
  return { ok: true, flag: ROW(r) };
}

// The 5-minute scan runs detached (one at a time in this process) so the shared minute clock is never held up
let running = null, stopping = false;
function clock(c) {
  if (running) return 0; stopping = false;
  running = scan(c).catch((e) => console.error('[discord] safety scan', e.message)).finally(() => { running = null; });
  return 0;
}

module.exports = {
  clock,
  stop: async () => { stopping = true; await (running || Promise.resolve()); },
  // Retention (90-day flag names, 2-year ban fingerprints): once a day from privacy.daily, whether or not the bot is set up
  retention: async () => { await sweep(); return 0; },
  components: { 'safety:dismiss:': dismissButton },
  adminActions: {
    list: { roles: ['support'], readOnly: true, method: 'GET', run: async (staff, q) => {
      const st = ['open', 'dismissed', 'actioned'].includes(q && q.status) ? q.status : null;
      const rows = await db.all('SELECT * FROM discord_flags WHERE ($1::text IS NULL OR status=$1) ORDER BY (status=\'open\') DESC, created_at DESC LIMIT 200', [st]);
      return { flags: rows.map(ROW), open: Number((await db.one("SELECT count(*)::int AS n FROM discord_flags WHERE status='open'")).n) };
    } },
    dismiss: { roles: ['support'], method: 'POST', run: (staff, input) => resolve(staff, input, 'dismissed') },
    action: { roles: ['support'], method: 'POST', run: (staff, input) => resolve(staff, input, 'actioned') }
  },
  // Personal data deleted (opts.wasBanned: the trader was really banned BEFORE the deletion began: anonymize bans everyone as its
  // first step, so the status in the database no longer says). A banned trader's flag stays with its dkey (so the account still
  // matches) but loses the id and names; anyone else's flags of every kind are deleted.
  // Another user's ban flag (banned_link with a different user_id) is never deleted or blanked here, even when it carries this
  // Discord account (a banned trader's account later linked by someone else): that fingerprint is theirs.
  // opts.pastIds (Discord accounts they linked before; discord.pastIds leaves out any another user holds now or linked later): treated
  // like the current one. A banned trader's old accounts get the ban flag too (dkey only), and one they already have keeps its dkey
  // and loses the id and name.
  forget: async (uid, discordId, opts) => {
    const key = discordId ? DC().idKey(discordId) : null;
    const past = ((opts && opts.pastIds) || []).map(String).filter((x) => SNOWFLAKE.test(x) && x !== String(discordId || ''));
    let ban = !!(opts && opts.wasBanned);
    // A trader banned before the audit log carried statuses has a flag made by the one-off backfill: kept too
    // The backfilled flag counts only while the ban stands: not closed as lifted, the user still banned, and the last audit status not active
    if (!ban && uid) {
      const lg = await db.one("SELECT u.tid FROM discord_flags f JOIN users u ON u.id=f.user_id WHERE f.kind='banned_link' AND f.user_id=$1 AND f.detail->>'legacy'='true' AND NOT (f.status='dismissed' AND f.note='Ban lifted') AND u.status='banned'", [uid]);
      ban = !!lg && (await DC().lastStatus(lg.tid)) !== 'active';
    }
    if (ban) {
      const det = { reason: BAN_REASON, in: false, banned_at: new Date().toISOString() };
      if (key) await banFlag(key, null, null, uid, det, true);
      for (const x of past) await banFlag(DC().idKey(x), null, null, uid, Object.assign({}, det, { reason: PAST_REASON, past: true }), true);
      await db.q("DELETE FROM discord_flags WHERE kind <> 'banned_link' AND (($1::int IS NOT NULL AND user_id=$1::int) OR ($2::text IS NOT NULL AND (discord_id=$2::text OR dkey=$3::text)))", [uid || null, discordId || null, key]);
      await db.q("UPDATE discord_flags SET discord_id=NULL, username=NULL, detail = detail - 'name' WHERE kind='banned_link' AND (($1::int IS NOT NULL AND user_id=$1::int) OR ($2::text IS NOT NULL AND discord_id=$2::text)) AND (user_id IS NULL OR user_id=$1::int)", [uid || null, discordId || null]);
    } else {
      await db.q("DELETE FROM discord_flags WHERE (($1::int IS NOT NULL AND user_id=$1::int) OR ($2::text IS NOT NULL AND (discord_id=$2::text OR dkey=$3::text))) AND NOT (kind='banned_link' AND user_id IS NOT NULL AND user_id IS DISTINCT FROM $1::int)", [uid || null, discordId || null, key]);
    }
    if (past.length) {
      const pk = past.map((x) => DC().idKey(x));
      await db.q("DELETE FROM discord_flags WHERE (discord_id = ANY($1::text[]) OR dkey = ANY($2::text[])) AND NOT (kind='banned_link' AND ($3::boolean OR (user_id IS NOT NULL AND user_id IS DISTINCT FROM $4::int)))", [past, pk, ban, uid || null]);
      await db.q("UPDATE discord_flags SET discord_id=NULL, username=NULL, detail = detail - 'name' WHERE kind='banned_link' AND discord_id = ANY($1::text[]) AND (user_id IS NULL OR user_id=$2::int)", [past, uid || null]);
    }
  },
  _t: { PAST_PER_RUN, fold, suspect, namesOf, scan, bannedLinks, impersonation, flagMessage, dismissButton, resolve, sweep, esc, backfill, isTitle, idle: () => running || Promise.resolve(), consts: { NAME_DAYS, BANNED_DAYS } }
};

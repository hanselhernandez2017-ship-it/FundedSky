// Discord bot plugin (dc_giveaway): giveaways in the Giveaways channel (tables discord_giveaways and discord_giveaway_entries).
// Owner's rules (Dec 3, docs/plans/discord-phase2.md):
// - Admins only create, cancel, draw early and redraw (every write action checks the role again here, not only the route).
// - Prize: one free evaluation (coupon kind free_eval) of $50K or less, for a plan and size that are on sale in the catalog.
// - 1 to 3 winners. At most 2 giveaways scheduled or live at once. At most 6 codes a month (Eastern Time), redraws included.
//   A new giveaway reserves its winners in the month it ends; the draw and each redraw check the real count again (codes minted
//   this month, kept in meta.mints so a deleted coupon still counts).
// - Entry: the Enter Giveaway button on the post (custom_id give:enter:<id>). Linked, active, real (no mock or test), non-staff
//   traders with a paid order (total above zero, not refunded) only, checked again at the draw; one entry per FundedSky
//   account (the primary key). The private reply says you're in, or why not.
// - Draw at ends_at (the 1-minute clock, and the 15-minute tick as a catch-up), or early by an admin: entrants still eligible at the
//   draw, sorted by user id, picked with crypto.randomInt. One transaction holds the row lock, the claim (auto_sent
//   dc:gw:draw:<id>), the coupons (single use, bound to the winner's account, 30 days), the entry updates, the dashboard
//   notifications and the audit entries (entry count and SHA-256 of the sorted entry ids). A second draw finds the claim and does
//   nothing.
// - After the draw: the post is edited to Ended with the entry count, the winners are announced (an @mention only with Share My
//   Wins on, otherwise "Winner #<place>"; codes are never posted publicly), and each winner gets their code by DM. A refused DM
//   is recorded (meta.dmFailed) and the code stays in Rewards in the dashboard. Each step is claimed once and caught up by tick.
// - Redraw: by hand only, by an admin, one place at a time. The old winner's unused code stops working at once.
// - Cancel before the draw edits the post to Cancelled; no codes are minted.
// Hashes: entries_sha256 = SHA-256 (hex) of the entrants' user ids, ascending, joined with ','. The audit entry also carries the
// same for the drawn-from list (entrants still eligible at the draw).
'use strict';
const crypto = require('crypto');
const db = require('./db');
const DC = require('./discord');
const { clean, bad } = require('./util');

const MAX_SIZE = 50000, MAX_WINNERS = 3, MAX_LIVE = 2, MAX_CODES = 6, CODE_DAYS = 30, MAX_DAYS = 60, MIN_MINUTES = 10;
const NS = 'give:enter:';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('dc:gw:limits'))";
// Overridable in tests: the random pick (crypto.randomInt)
const T = { rand: (n) => crypto.randomInt(n) };

// ---------- helpers ----------
const ord = (p) => ['1st', '2nd', '3rd'][p - 1] || p + 'th';
const etMonth = (d = new Date()) => DC.etParts(d).day.slice(0, 7);
const monthName = (m) => new Date(m + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const hashIds = (ids) => crypto.createHash('sha256').update(ids.map(Number).sort((a, b) => a - b).join(',')).digest('hex');
const isAdmin = (u) => !!u && u.role === 'admin';
const adminOnly = (u) => { if (!isAdmin(u)) bad('Only admins can do this.', 403); };
const idOf = (v) => { const s = String(v == null ? '' : v); if (!/^\d{1,9}$/.test(s)) bad('Pick a giveaway.'); return Number(s); };
// Owner (Dec 3): only traders who have bought something: one paid order with a total above zero that was not refunded,
// and has no chargeback on it
const BOUGHT = "EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='paid' AND o.total > 0 AND o.refunded_at IS NULL AND NOT (o.meta ? 'chargeback'))";
// Entrants who may still win: linked, active, real, not staff, and have bought (checked on Enter and again at the draw)
const ELIGIBLE = `u.discord_id IS NOT NULL AND u.role='trader' AND u.status='active' AND ${DC.REAL_USER} AND ${BOUGHT}`;
const aud = (t, actor, action, target, meta) => t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, action, target || '', meta || {}]);
const audit = (actor, action, target, meta) => require('./core').audit(actor, action, target, meta);
const setMeta = (id, obj) => db.q('UPDATE discord_giveaways SET meta = meta || $2::jsonb WHERE id=$1', [id, JSON.stringify(obj)]);
// Audit entries are seen by support: a code is recorded by its last 4 characters only (the full code is in coupons and, for admins, list)
const tail = (code) => (code ? '…' + String(code).slice(-4) : null);
const rewardsOn = async () => ((((await db.one("SELECT v FROM kv WHERE k='settings.flags'")) || {}).v || {}).rewards) !== false;
const errText = (e) => (e && e.status ? 'Discord said ' + (e.message || e.status) : 'Discord did not answer');

// The fair pick: n distinct entries from the pool in ascending id order, each with crypto.randomInt over what is left
function pick(pool, n, rand = T.rand) {
  const left = pool.slice().sort((a, b) => a - b); const out = [];
  while (out.length < n && left.length) out.push(left.splice(rand(left.length), 1)[0]);
  return out;
}
// An Eastern Time wall clock ('2026-12-10T20:00' or '2026-12-10 20:00') as a moment, daylight saving included
function etWall(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(s || '')); if (!m) return null;
  const want = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]); let t = want;
  for (let i = 0; i < 3; i++) { const p = DC.etParts(new Date(t)); t += want - Date.UTC(+p.day.slice(0, 4), +p.day.slice(5, 7) - 1, +p.day.slice(8, 10), p.hour, p.min); }
  const back = DC.etParts(new Date(t)); return back.day === `${m[1]}-${m[2]}-${m[3]}` && back.hm === `${m[4]}:${m[5]}` ? new Date(t) : null;
}
// A time from the back office: an ISO moment with a zone (Z or +hh:mm), or an Eastern Time wall clock
function when(v, what) {
  const s = clean(v, 40); if (!s) return null;
  const d = /(Z|[+-]\d{2}:?\d{2})$/.test(s) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) ? new Date(s) : etWall(s);
  if (!d || isNaN(d)) bad(`Give the ${what} as a date and time.`); return d;
}
// The prize: a plan that is on sale and is an evaluation (never Instant or funded), and one of its sizes of $50K or less
function prizeOf(cat, planId, size) {
  const p = (cat.plans || []).find((x) => x.id === planId && x.active !== false);
  if (!p || p.kind === 'funded' || p.id === 'instant') bad('Pick an evaluation plan that is on sale.');
  if (!Number.isInteger(size) || size <= 0) bad('Pick an account size.');
  if (size > MAX_SIZE) bad('The prize can be a free evaluation of $50K or less.');
  if (!(p.sizes || []).some((z) => Number(z.size) === size && z.active !== false)) bad(`${p.short || p.name} has no ${DC.K(size)} size on sale.`);
  const short = p.short || p.name;
  return { plan: p.id, size, planName: short, name: `Free ${DC.K(size)} ${short} Evaluation` };
}
const prizeName = (g) => (g.meta && g.meta.prize) || `Free ${DC.K(g.prize_size)} Evaluation`;
// Codes minted in an ET month, from every giveaway's meta.mints (redraws included)
const minted = async (t, month) => (await t.one("SELECT count(*)::int n FROM discord_giveaways g, jsonb_array_elements(COALESCE(g.meta->'mints','[]'::jsonb)) m WHERE to_char(((m->>'at')::timestamptz) AT TIME ZONE 'America/New_York','YYYY-MM')=$1", [month])).n;
// Winners held for giveaways not drawn yet that end in that ET month
const reserved = async (t, month, notId) => (await t.one("SELECT COALESCE(sum(winners),0)::int n FROM discord_giveaways WHERE status IN ('scheduled','live') AND to_char(ends_at AT TIME ZONE 'America/New_York','YYYY-MM')=$1 AND id<>$2", [month, notId || 0])).n;

// A single-use free evaluation code bound to the winner, valid 30 days. In the caller's transaction.
async function mint(t, uid, g, place) {
  const label = `Giveaway: ${prizeName(g)}`.slice(0, 80); const meta = { giveaway: g.id, place, plan: g.prize_plan, size: g.prize_size };
  for (let i = 0; i < 6; i++) {
    const code = 'GW-' + Array.from({ length: 10 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('');
    const r = await t.one("INSERT INTO coupons(code,user_id,pct,label,kind,source,meta,size,expires_at) VALUES($1,$2,0,$3,'free_eval','giveaway',$4,$5, now() + make_interval(days => $6)) ON CONFLICT (code) DO NOTHING RETURNING code, expires_at", [code, uid, label, JSON.stringify(meta), g.prize_size, CODE_DAYS]);
    if (r) return r;
  }
  throw new Error('Could not make a unique code');
}
// rw: Rewards switched on (the page with Your Reward Codes); when off, the code is only typed at checkout
const wonNote = (t, uid, g, code, exp, rw) => require('./core').notify(t, uid, 'You Won a Giveaway', `You won a ${prizeName(g)} in "${g.title}". Your code ${code} ${rw ? 'is in Rewards and works' : 'works'} once (type it at checkout), until ${new Date(exp).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: DC.ET })}.`, 'rewards');

// ---------- messages (pure: tests call them) ----------
// rw: Rewards switched on (the posts point winners to it, as the DM and bell do); when off, the code is typed at checkout
function postMessage(g, state, rw = true) {
  const fields = [{ name: 'Prize', value: prizeName(g), inline: true }, { name: 'Winners', value: String(g.winners), inline: true }];
  const btn = (label, disabled) => [{ type: 1, components: [Object.assign({ type: 2, style: disabled ? 2 : 1, label, custom_id: NS + g.id }, disabled ? { disabled: true } : {})] }];
  if (state === 'ended') { const n = Number(g.entry_count) || 0; const m = g.meta || {}; const won = m.mints ? m.mints.length : m.eligible != null ? m.eligible : n;
    const after = !n ? 'No one entered, so there are no winners.' : !won ? 'No eligible entries, so there are no winners.' : 'The winners are announced below.';
    return { embeds: [DC.embed({ title: 'Ended: ' + g.title, description: `This giveaway has ended with **${n} ${n === 1 ? 'entry' : 'entries'}**. ${after}`, fields })], components: btn('Ended', true) }; }
  if (state === 'cancelled') return { embeds: [DC.embed({ title: 'Cancelled: ' + g.title, description: 'This giveaway was cancelled. No winners were drawn.', fields })], components: btn('Cancelled', true) };
  const ends = DC.tstamp(g.ends_at, 'F');
  return { embeds: [DC.embed({ title: 'Giveaway: ' + g.title,
    description: (g.body ? g.body + '\n\n' : '') + `Click **Enter Giveaway** to enter. Open to FundedSky traders who linked Discord in their dashboard, one entry per account. The draw is ${ends} (${DC.tstamp(g.ends_at, 'R')}).\n\nWinners get their code in a DM from this bot${rw ? ' and in Rewards in their dashboard' : ', and type it at checkout'}. No one from FundedSky will ever ask for your password or card details.`,
    fields: fields.concat([{ name: 'Ends', value: ends, inline: true }]) })], components: btn('Enter Giveaway', false) };
}
// W: the current winners [{ place, user_id }]; opted: DC.optedMap() (linked, Share My Wins on, not banned)
function winnersMessage(g, W, opted, rw = true) {
  const n = Number(g.entry_count) || 0; const who = (w) => (opted.has(w.user_id) ? `<@${opted.get(w.user_id)}>` : `Winner #${w.place}`);
  const lines = W.map((w) => `**${ord(w.place)} Place:** ${who(w)}`).join('\n');
  return { mentions: W.filter((w) => opted.has(w.user_id)).map((w) => opted.get(w.user_id)), json: { embeds: [DC.embed({ title: 'Giveaway Winners',
    description: `**${g.title}** has ended with ${n} ${n === 1 ? 'entry' : 'entries'}.\n\n${lines}\n\nEach winner gets a ${prizeName(g)}. Winners: your code is in your DMs from this bot${rw ? ' and in Rewards in your FundedSky dashboard' : '. Type it at checkout'}.` })] } };
}
function redrawMessage(g, w, opted) {
  const who = opted.has(w.user_id) ? `<@${opted.get(w.user_id)}>` : `Winner #${w.place}`;
  return { mentions: opted.has(w.user_id) ? [opted.get(w.user_id)] : [], json: { embeds: [DC.embed({ title: 'Giveaway Update', description: `**${g.title}**: the ${ord(w.place)} place was drawn again. The new winner is ${who}.` })] } };
}
function dmMessage(g, w, rw = true) {
  return { embeds: [DC.embed({ title: 'You Won a FundedSky Giveaway', url: DC.appUrl('/rewards'),
    description: `You won the ${ord(w.place)} place in **${g.title}**: a ${prizeName(g)}.\n\nYour code: **\`${w.coupon_code}\`**\n\nIt works once, on your own FundedSky account only, until ${DC.tstamp(w.expires_at, 'D')}. Add a ${DC.K(g.prize_size)} ${(g.meta && g.meta.planName) || ''} evaluation to your cart and enter the code at checkout.${rw ? ' It is also in Rewards in your dashboard.' : ''}\n\nNo one from FundedSky will ever ask for your password or card details.`.replace(/ {2}/g, ' ') })] };
}

// ---------- the post ----------
const editPost = (g, state) => DC.call('PATCH', `/channels/${g.channel_id}/messages/${g.message_id}`, { json: Object.assign(postMessage(g, state), { allowed_mentions: { parse: [] } }), reason: 'FundedSky giveaway' });
// Ended or Cancelled, once (dc:gw:end:<id>)
async function closePost(id) {
  const g = await db.one('SELECT * FROM discord_giveaways WHERE id=$1', [id]); if (!g || !g.message_id || !g.channel_id || !['drawn', 'cancelled'].includes(g.status)) return 'skip';
  return DC.postOnce('dc:gw:end:' + id, 'Giveaway post', () => editPost(g, g.status === 'drawn' ? 'ended' : 'cancelled'));
}
// Posts a scheduled giveaway with its Enter button (once: dc:gw:post:<id>). strict (the create action): a refusal is thrown.
async function post(c, id, strict) {
  const g = await db.one('SELECT * FROM discord_giveaways WHERE id=$1', [id]); if (!g || g.status !== 'scheduled' || g.message_id) return 'skip';
  const ch = DC.chan(c, 'giveaways'); if (!ch) { if (strict) bad('Pick the Giveaways channel in Settings › Integrations › Discord.'); return 'skip'; }
  const key = 'dc:gw:post:' + id; if (!(await DC.D.claim(key))) return 'dup';
  let m;
  try { m = await DC.send(ch, postMessage(g, 'live', await rewardsOn())); }
  catch (e) { if (DC.retryable(e)) await DC.D.release(key).catch(() => {}); DC.failed('Giveaway post', e); await setMeta(id, { postError: errText(e) }).catch(() => {}); if (strict) throw e; return 'failed'; }
  const up = await db.one("UPDATE discord_giveaways SET status='live', message_id=$2, channel_id=$3, meta = meta - 'postError' WHERE id=$1 AND status='scheduled' RETURNING id", [id, m.id, ch]);
  // Cancelled while the post was on its way: keep the message id so the post is edited to Cancelled
  if (!up) { await db.q('UPDATE discord_giveaways SET message_id=$2, channel_id=$3 WHERE id=$1', [id, m.id, ch]); await closePost(id); return 'cancelled'; }
  await audit(null, 'discord.giveaway.post', 'giveaway:' + id, { channel: ch, message: m.id }).catch((e) => console.error('[discord] giveaway audit', e.message));
  return 'posted';
}

// ---------- entering ----------
// The private answer to the Enter Giveaway button for one Discord account (a string)
async function enterFor(id, discordId) {
  const g = await db.one('SELECT id, title, status, ends_at, ends_at > now() AS open FROM discord_giveaways WHERE id=$1', [id]);
  if (!g) return 'This giveaway is no longer running.';
  if (g.status === 'cancelled') return 'This giveaway was cancelled.';
  if (g.status === 'drawn' || !g.open) return 'This giveaway has ended. Watch this channel for the next one.';
  if (g.status !== 'live') return 'This giveaway has not started yet.';
  const u = await db.one(`SELECT u.id, u.tid, u.role, u.status, (${DC.REAL_USER}) AS real, ${BOUGHT} AS bought FROM users u WHERE u.discord_id=$1`, [String(discordId || '')]);
  if (!u) return `Link your Discord to your FundedSky account first, then click **Enter Giveaway** again: ${DC.settingsUrl()}`;
  if (u.role !== 'trader') return 'FundedSky staff can\'t enter giveaways.';
  if (!u.real) return 'Test accounts can\'t enter giveaways.';
  if (u.status !== 'active') return 'Your FundedSky account can\'t enter giveaways right now. Contact support if you think this is wrong.';
  if (!u.bought) return 'Giveaways are open to traders who have made a purchase.';
  // FOR SHARE waits for a draw or a cancel holding the row, so no entry lands after the entrants were read
  const r = await db.tx(async (t) => {
    const x = await t.one('SELECT status, ends_at > now() AS open FROM discord_giveaways WHERE id=$1 FOR SHARE', [id]);
    if (!x || x.status !== 'live' || !x.open) return 'ended';
    return (await t.one('INSERT INTO discord_giveaway_entries(giveaway_id, user_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING user_id', [id, u.id])) ? 'in' : 'dup';
  });
  if (r === 'ended') return 'This giveaway has ended. Watch this channel for the next one.';
  if (r === 'dup') return `You're already entered in **${g.title}**. It's one entry per FundedSky account. The draw is ${DC.tstamp(g.ends_at, 'R')}.`;
  return `You're in! Your entry for **${g.title}** is saved. The draw is ${DC.tstamp(g.ends_at, 'F')} (${DC.tstamp(g.ends_at, 'R')}). Good luck.`;
}
async function enter(ctx) {
  if (!/^\d{1,9}$/.test(ctx.args)) return { now: ctx.reply('That button is no longer in use.') };
  const id = Number(ctx.args); const uid = String(ctx.uid || '');
  return ctx.deferred(() => enterFor(id, uid), 'Giveaway entry');
}

// ---------- the draw ----------
// Draws one giveaway. actor: the admin (Draw Now) or null (the clock at ends_at). Returns { drawn, entries, winners } or
// { already }, { skip }, { held } (over the monthly cap), { cancelled } (never posted). Idempotent: dc:gw:draw:<id>.
async function draw(id, actor) {
  const rw = await rewardsOn();
  return db.tx(async (t) => {
    await t.q(LOCK);
    const g = await t.one('SELECT * FROM discord_giveaways WHERE id=$1 FOR UPDATE', [id]);
    if (!g) bad('There is no such giveaway.', 404);
    if (g.status === 'drawn') return { already: true };
    if (g.status === 'cancelled') { if (actor) bad('This giveaway was cancelled.'); return { skip: 'cancelled' }; }
    const ended = (await t.one('SELECT $1::timestamptz <= now() AS e', [g.ends_at])).e;
    if (!actor && !ended) return { skip: 'early' };
    // Never posted (Discord refused it): no one could enter, so it is cancelled rather than drawn
    if (!g.message_id) {
      if (actor) bad('This giveaway was never posted, so no one could enter. Cancel it instead.');
      await t.q("UPDATE discord_giveaways SET status='cancelled', cancelled_at=now(), meta = meta || '{\"cancelReason\":\"The post never went out\"}'::jsonb WHERE id=$1", [id]);
      await aud(t, null, 'discord.giveaway.cancel', 'giveaway:' + id, { auto: true, reason: 'The post never went out' });
      return { cancelled: true };
    }
    const all = (await t.all('SELECT user_id FROM discord_giveaway_entries WHERE giveaway_id=$1 ORDER BY user_id', [id])).map((r) => r.user_id);
    const pool = (await t.all(`SELECT e.user_id FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE e.giveaway_id=$1 AND ${ELIGIBLE} ORDER BY e.user_id`, [id])).map((r) => r.user_id);
    const n = Math.min(g.winners, pool.length); const month = etMonth(); const used = await minted(t, month);
    if (used + n > MAX_CODES) { if (actor) bad(`Drawing ${n} ${n === 1 ? 'winner' : 'winners'} would go over ${MAX_CODES} giveaway codes in ${monthName(month)} (${used} so far).`, 409); return { held: true, month, used, n }; }
    if (!(await t.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT (key) DO NOTHING RETURNING key', ['dc:gw:draw:' + id]))) return { already: true };
    const win = pick(pool, n); const at = new Date().toISOString(); const mints = []; const out = [];
    const tids = new Map((await t.all('SELECT id, tid FROM users WHERE id = ANY($1)', [win])).map((r) => [r.id, r.tid]));
    for (let i = 0; i < win.length; i++) {
      const place = i + 1; const uid = win[i]; const cp = await mint(t, uid, g, place);
      await t.q('UPDATE discord_giveaway_entries SET place=$3, coupon_code=$4 WHERE giveaway_id=$1 AND user_id=$2', [id, uid, place, cp.code]);
      await wonNote(t, uid, g, cp.code, cp.expires_at, rw);
      await aud(t, actor, 'discord.giveaway.won', tids.get(uid), { giveaway: id, place, codeEnd: tail(cp.code), prize: prizeName(g), expires: cp.expires_at });
      mints.push({ place, at }); out.push({ place, tid: tids.get(uid), codeEnd: tail(cp.code) });
    }
    const sha = hashIds(all); const poolSha = hashIds(pool);
    await t.q("UPDATE discord_giveaways SET status='drawn', drawn_at=now(), drawn_by=$2, entry_count=$3, entries_sha256=$4, meta = meta || jsonb_build_object('mints', COALESCE(meta->'mints','[]'::jsonb) || $5::jsonb, 'eligible', $6::int, 'eligibleSha256', $7::text) WHERE id=$1", [id, actor || null, all.length, sha, JSON.stringify(mints), pool.length, poolSha]);
    await aud(t, actor, 'discord.giveaway.draw', 'giveaway:' + id, { entries: all.length, sha256: sha, drawnFrom: pool.length, drawnFromSha256: poolSha, method: 'crypto.randomInt over entries sorted by user id', winners: out, early: !ended || undefined });
    return { drawn: true, entries: all.length, eligible: pool.length, winners: out.length };
  });
}
// Over the monthly cap at ends_at: the giveaway waits (the clock tries again each minute, so it is drawn once the month allows);
// admins are told once a month in the audit log and the Mod Log
async function held(c, id, r) {
  if (!(await DC.D.claim(`dc:gw:held:${id}:${r.month}`))) return;
  await audit(null, 'discord.giveaway.held', 'giveaway:' + id, { month: r.month, codes: r.used, wanted: r.n, cap: MAX_CODES });
  const ml = DC.chan(c, 'mod_log'); if (ml) await DC.send(ml, { content: `Giveaway #${id} was not drawn: ${r.n} more ${r.n === 1 ? 'code' : 'codes'} would go over ${MAX_CODES} in ${monthName(r.month)}. It will be drawn when the month allows, or an admin can cancel it.` }).catch((e) => DC.failed('Mod Log', e));
}

// ---------- after the draw ----------
const WIN_SQL = `SELECT e.giveaway_id, e.user_id, e.place, e.coupon_code, e.dm_at, u.tid, u.discord_id, c.expires_at, c.used FROM discord_giveaway_entries e
  JOIN users u ON u.id=e.user_id LEFT JOIN coupons c ON c.code=e.coupon_code WHERE e.giveaway_id=$1 AND e.place IS NOT NULL ORDER BY e.place`;
// One winner's DM with the code, once per place and winner (dc:gw:dm:<id>:<place>:<user>). A refusal (DMs closed: 50007, or no
// Discord account any more) is recorded and not tried again: the code is in Rewards. Only Discord being down is tried again.
async function dmWinner(g, w) {
  if (w.dm_at || !w.coupon_code) return 'skip';
  const key = `dc:gw:dm:${g.id}:${w.place}:${w.user_id}`; if (!(await DC.D.claim(key))) return 'dup';
  const fail = async (why) => { await db.q("UPDATE discord_giveaways SET meta = jsonb_set(meta, '{dmFailed}', COALESCE(meta->'dmFailed','{}'::jsonb) || jsonb_build_object($2::text, $3::text)) WHERE id=$1", [g.id, String(w.place), why]); await audit(null, 'discord.giveaway.dm', w.tid, { giveaway: g.id, place: w.place, sent: false, why }); return 'failed'; };
  if (!w.discord_id) return fail('Not linked to Discord');
  try { await DC.dm(w.discord_id, dmMessage(g, w, await rewardsOn())); }
  catch (e) {
    if (DC.retryable(e)) { await DC.D.release(key).catch(() => {}); DC.failed('Giveaway DM', e); return 'retry'; }
    console.error('[discord] giveaway DM refused', e.status, e.code);
    return fail(e.code === 50007 ? 'Their DMs are closed' : errText(e));
  }
  await db.q('UPDATE discord_giveaway_entries SET dm_at=now() WHERE giveaway_id=$1 AND user_id=$2', [g.id, w.user_id]);
  await audit(null, 'discord.giveaway.dm', w.tid, { giveaway: g.id, place: w.place, sent: true });
  return 'sent';
}
// Everything after a draw or a redraw, each part once: the post edited to Ended, the winners post, one post per redraw, the DMs
async function deliver(c, id) {
  const g = await db.one('SELECT * FROM discord_giveaways WHERE id=$1', [id]); if (!g || g.status !== 'drawn') return 0;
  let n = 0; const ch = g.channel_id;
  if ((await closePost(id)) === 'posted') n++;
  const W = await db.all(WIN_SQL, [id]); const rd = (g.meta && g.meta.redraws) || [];
  if (ch && W.length) {
    // The winners post names the current winners. A redraw made after it went out gets its own post (redraws[k].post).
    const m = winnersMessage(g, W, await DC.optedMap(W.map((w) => w.user_id)), await rewardsOn());
    if ((await DC.postOnce('dc:gw:ann:' + id, 'Giveaway winners post', () => DC.send(ch, m.json, null, m.mentions))) === 'posted') n++;
    for (let k = 0; k < rd.length; k++) {
      if (!rd[k].post) continue;
      const w = { place: rd[k].place, user_id: rd[k].to };
      const m2 = redrawMessage(g, w, await DC.optedMap([w.user_id]));
      if ((await DC.postOnce(`dc:gw:ann:${id}:r${k}`, 'Giveaway redraw post', () => DC.send(ch, m2.json, null, m2.mentions))) === 'posted') n++;
    }
  }
  for (const w of W) if ((await dmWinner(g, w)) === 'sent') n++;
  return n;
}

// ---------- every minute and every 15 minutes ----------
async function due(c) {
  let n = 0;
  for (const g of await db.all("SELECT id FROM discord_giveaways WHERE status='scheduled' AND message_id IS NULL AND starts_at <= now() AND ends_at > now() ORDER BY id")) {
    try { if ((await post(c, g.id)) === 'posted') n++; } catch (e) { console.error('[discord] giveaway post', e.message); }
  }
  for (const g of await db.all("SELECT id FROM discord_giveaways WHERE status IN ('scheduled','live') AND ends_at <= now() ORDER BY ends_at, id")) {
    try { const r = await draw(g.id, null); if (r.drawn) { n++; await deliver(c, g.id); } else if (r.held) await held(c, g.id, r); else if (r.cancelled) await closePost(g.id); }
    catch (e) { console.error('[discord] giveaway draw', g.id, e.message); }
  }
  return n;
}
async function clock(c) { return due(c); }
// Catch-up: anything a restart or Discord being down left undone in the last 7 days (each part is claimed, so nothing repeats)
async function tick(c) {
  let n = await due(c);
  for (const g of await db.all("SELECT id FROM discord_giveaways WHERE (status='drawn' AND drawn_at > now() - interval '7 days') OR (status='cancelled' AND message_id IS NOT NULL AND cancelled_at > now() - interval '7 days') ORDER BY id")) {
    try { n += await deliver(c, g.id); if ((await closePost(g.id)) === 'posted') n++; } catch (e) { console.error('[discord] giveaway catch-up', g.id, e.message); }
  }
  return n;
}

// ---------- back office (dc-admin-ui calls these: /api/admin/discord/x/giveaway/<act>) ----------
// list (GET; admins, support read-only): the limits, the prizes on offer, and the last 50 giveaways with their winners. Codes are
// shown to admins only.
async function list(u) {
  const cat = await require('./core').catalog(); const c = await DC.bot(); const month = etMonth();
  const [live, codes, resv] = await Promise.all([db.one("SELECT count(*)::int n FROM discord_giveaways WHERE status IN ('scheduled','live')"), minted(db, month), reserved(db, month)]);
  const prizes = (cat.plans || []).filter((p) => p.active !== false && p.kind !== 'funded' && p.id !== 'instant').map((p) => ({ plan: p.id, name: p.short || p.name, sizes: (p.sizes || []).filter((z) => z.active !== false && Number(z.size) <= MAX_SIZE).map((z) => Number(z.size)) })).filter((p) => p.sizes.length);
  const G = await db.all(`SELECT g.*, (SELECT count(*)::int FROM discord_giveaway_entries e WHERE e.giveaway_id=g.id) n, cb.first cb_first, cb.last cb_last FROM discord_giveaways g LEFT JOIN users cb ON cb.id=g.created_by ORDER BY g.id DESC LIMIT 50`);
  const ids = G.map((g) => g.id);
  const W = ids.length ? await db.all(`SELECT e.giveaway_id, e.user_id, e.place, e.coupon_code, e.dm_at, u.tid, u.first, u.last, u.discord_id IS NOT NULL AND u.discord_share_wins AND u.status <> 'banned' AS named, c.used, c.expires_at FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id LEFT JOIN coupons c ON c.code=e.coupon_code WHERE e.giveaway_id = ANY($1) AND e.coupon_code IS NOT NULL ORDER BY e.place NULLS LAST`, [ids]) : [];
  const admin = isAdmin(u); const tidOf = new Map(W.map((w) => [w.user_id, w.tid]));
  const link = (g) => (c && g.channel_id && g.message_id ? `https://discord.com/channels/${c.guildId}/${g.channel_id}/${g.message_id}` : null);
  return { limits: { live: live.n, maxLive: MAX_LIVE, month, codes, reserved: resv, maxCodes: MAX_CODES, maxWinners: MAX_WINNERS, maxSize: MAX_SIZE, codeDays: CODE_DAYS }, channel: !!DC.chan(c, 'giveaways'), canEdit: admin, prizes,
    giveaways: G.map((g) => { const m = g.meta || {}; const fails = m.dmFailed || {};
      const places = W.filter((w) => w.giveaway_id === g.id && w.place != null).map((w) => ({ place: w.place, tid: w.tid, name: [w.first, w.last].filter(Boolean).join(' '), named: !!w.named, code: admin ? w.coupon_code : undefined, used: !!w.used, expiresAt: w.expires_at, dm: w.dm_at ? 'sent' : fails[String(w.place)] ? 'failed' : 'pending', dmWhy: fails[String(w.place)] || undefined }));
      return { id: g.id, title: g.title, body: g.body, status: g.status, prize: prizeName(g), plan: g.prize_plan, size: g.prize_size, winners: g.winners, startsAt: g.starts_at, endsAt: g.ends_at, createdAt: g.created_at, createdBy: [g.cb_first, g.cb_last].filter(Boolean).join(' ') || null,
        entries: g.status === 'drawn' ? g.entry_count : g.n, entriesSha256: g.entries_sha256 || null, eligible: m.eligible != null ? m.eligible : null, drawnAt: g.drawn_at, drawnBy: g.drawn_at ? (g.drawn_by ? 'admin' : 'clock') : null,
        cancelledAt: g.cancelled_at, cancelReason: m.cancelReason || null, postError: m.postError || null, link: link(g), places,
        replaced: (m.replaced || []).map((r) => ({ place: r.place, tid: tidOf.get(r.user_id) || null, at: r.at, reason: r.reason || '' })) }; }) };
}
// create (POST; admins): { title, body, plan, size, winners (1-3), startsAt (optional, default now), endsAt }. Times: ISO with a
// zone, or an Eastern Time wall clock 'YYYY-MM-DDTHH:MM'. Starting now posts at once (a refusal cancels it and says why);
// a later start is posted by the clock.
async function create(u, b) {
  adminOnly(u); b = b || {};
  const title = clean(b.title, 100); if (!title) bad('Give the giveaway a title.'); const body = clean(b.body, 1500);
  const winners = b.winners == null || b.winners === '' ? 1 : Number(b.winners);
  if (!Number.isInteger(winners) || winners < 1 || winners > MAX_WINNERS) bad('Pick 1, 2 or 3 winners.');
  const pz = prizeOf(await require('./core').catalog(), clean(b.plan, 40), Number(b.size));
  const now = Date.now(); let starts = when(b.startsAt, 'start') || new Date(now); const ends = when(b.endsAt, 'end');
  if (starts.getTime() < now - 5 * 60000) bad('The start time has passed.'); if (starts.getTime() < now) starts = new Date(now);
  if (!ends) bad('Pick when the giveaway ends.');
  if (ends.getTime() - starts.getTime() < MIN_MINUTES * 60000) bad(`The giveaway must run at least ${MIN_MINUTES} minutes.`);
  if (ends.getTime() > now + MAX_DAYS * 86400000) bad(`Pick an end within ${MAX_DAYS} days.`);
  const c = await DC.bot(); if (!c) bad('Set up the Discord bot first (Bot Token and Server ID).');
  if (!DC.chan(c, 'giveaways')) bad('Pick the Giveaways channel in Settings › Integrations › Discord.');
  const month = etMonth(ends);
  const g = await db.tx(async (t) => {
    await t.q(LOCK);
    const live = (await t.one("SELECT count(*)::int n FROM discord_giveaways WHERE status IN ('scheduled','live')")).n;
    if (live >= MAX_LIVE) bad(`There are already ${MAX_LIVE} giveaways scheduled or running. Wait for one to end, or cancel one.`, 409);
    const used = await minted(t, month); const held = await reserved(t, month);
    if (used + held + winners > MAX_CODES) bad(`${monthName(month)} has room for ${Math.max(0, MAX_CODES - used - held)} more giveaway ${MAX_CODES - used - held === 1 ? 'code' : 'codes'} (${used} given, ${held} held for giveaways still running). The limit is ${MAX_CODES} a month, redraws included.`, 409);
    const r = await t.one('INSERT INTO discord_giveaways(title, body, prize_kind, prize_plan, prize_size, winners, status, channel_id, starts_at, ends_at, created_by, meta) VALUES($1,$2,\'free_eval\',$3,$4,$5,\'scheduled\',$6,$7,$8,$9,$10) RETURNING *',
      [title, body, pz.plan, pz.size, winners, DC.chan(c, 'giveaways'), starts, ends, u.id, JSON.stringify({ prize: pz.name, planName: pz.planName })]);
    await aud(t, u.id, 'discord.giveaway.create', 'giveaway:' + r.id, { title, prize: pz.name, plan: pz.plan, size: pz.size, winners, startsAt: starts.toISOString(), endsAt: ends.toISOString() });
    return r;
  });
  if (starts.getTime() > Date.now() + 30000) return { ok: true, id: g.id, status: 'scheduled' };
  // Not posted: it is cancelled (it holds no entries and no codes) so it does not count as running, and the admin is told why
  try { const r = await post(c, g.id, true); if (!['posted', 'dup', 'cancelled'].includes(r)) throw new Error('not posted (' + r + ')'); }
  catch (e) {
    const discord = e instanceof DC.DiscordError || !e.status;
    await db.q("UPDATE discord_giveaways SET status='cancelled', cancelled_at=now(), cancelled_by=$2, meta = meta || jsonb_build_object('cancelReason', 'The post did not go out') WHERE id=$1 AND status='scheduled'", [g.id, u.id]);
    await audit(u.id, 'discord.giveaway.cancel', 'giveaway:' + g.id, { auto: true, reason: 'The post did not go out: ' + (discord ? errText(e) : e.message) });
    if (!discord) throw e;
    bad(`Discord did not take the post (${errText(e)}). Nothing was started. Check the bot can post in the Giveaways channel.`, 502);
  }
  // 'dup': another server claimed the post first and is sending it, so it shows as live within a moment
  return { ok: true, id: g.id, status: (await db.one('SELECT status FROM discord_giveaways WHERE id=$1', [g.id])).status };
}
// cancel (POST; admins): { id, reason }. Only before the draw. No codes are minted; the post is edited to Cancelled.
async function cancel(u, b) {
  adminOnly(u); b = b || {}; const id = idOf(b.id); const reason = clean(b.reason, 300);
  await db.tx(async (t) => {
    const g = await t.one('SELECT status FROM discord_giveaways WHERE id=$1 FOR UPDATE', [id]); if (!g) bad('There is no such giveaway.', 404);
    if (g.status === 'cancelled') bad('This giveaway is already cancelled.', 409);
    if (g.status === 'drawn' || (await t.one('SELECT 1 FROM auto_sent WHERE key=$1', ['dc:gw:draw:' + id]))) bad('This giveaway was already drawn, so it can\'t be cancelled.', 409);
    await t.q("UPDATE discord_giveaways SET status='cancelled', cancelled_at=now(), cancelled_by=$2, meta = meta || jsonb_build_object('cancelReason', $3::text) WHERE id=$1", [id, u.id, reason]);
    await aud(t, u.id, 'discord.giveaway.cancel', 'giveaway:' + id, { reason });
  });
  const edited = await closePost(id).catch(() => 'failed');
  return { ok: true, id, post: edited === 'posted' ? 'edited' : edited };
}
// draw (POST; admins): { id }. Draws now, before ends_at if need be. Idempotent: a second call answers already: true.
async function drawNow(u, b) {
  adminOnly(u); b = b || {}; const id = idOf(b.id);
  const r = await draw(id, u.id); if (r.already) return { ok: true, id, already: true };
  const c = await DC.bot(); if (c) await DC.capped(deliver(c, id), 20000, 'giveaway delivery').catch((e) => console.error('[discord] giveaway delivery', e.message));
  return { ok: true, id, entries: r.entries, eligible: r.eligible, winners: r.winners };
}
// redraw (POST; admins): { id, place, winner (the current winner's trader id, from list), reason }. One place, by hand only. The
// current winner's code must be unused (and not in an unpaid order); it stops working at once. The new winner is drawn from the
// entrants still eligible who have not won or been replaced in this giveaway. Counts toward the monthly cap.
async function redraw(u, b) {
  adminOnly(u); b = b || {}; const id = idOf(b.id); const place = Number(b.place); const reason = clean(b.reason, 300); const was = clean(b.winner, 40);
  if (!reason) bad('Say why this place is being drawn again.');
  const rw = await rewardsOn();
  const r = await db.tx(async (t) => {
    await t.q(LOCK);
    const g = await t.one('SELECT * FROM discord_giveaways WHERE id=$1 FOR UPDATE', [id]); if (!g) bad('There is no such giveaway.', 404);
    if (g.status !== 'drawn') bad('Only a drawn giveaway can have a place drawn again.', 409);
    if (!Number.isInteger(place) || place < 1 || place > g.winners) bad('Pick a place to draw again.');
    const cur = await t.one('SELECT e.user_id, e.coupon_code, u.tid FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE e.giveaway_id=$1 AND e.place=$2', [id, place]);
    if (!cur) bad('No one holds that place: there were fewer entries than winners.', 409);
    if (!was || was !== cur.tid) bad('That place has a different winner now. Refresh and try again.', 409);
    const cp = cur.coupon_code ? await t.one('SELECT used, order_id FROM coupons WHERE code=$1 FOR UPDATE', [cur.coupon_code]) : null;
    if (cp && cp.used) bad('That winner already used their code, so the place can\'t be drawn again.', 409);
    // Only a real unpaid order holding the code blocks it; a hold left by an abandoned checkout is cleared below (order_id=NULL)
    if (cp && cp.order_id && (await t.one("SELECT 1 FROM orders WHERE id=$1 AND status='pending' AND meta->>'coupon'=$2", [cp.order_id, cur.coupon_code]))) bad('That winner\'s code is in an order waiting for payment. Try again later.', 409);
    const month = etMonth(); const used = await minted(t, month); const held = await reserved(t, month);
    if (used + held + 1 > MAX_CODES) bad(`A new code would go over ${MAX_CODES} giveaway codes in ${monthName(month)} (${used} given, ${held} held for giveaways still running).`, 409);
    const out = new Set(((g.meta || {}).replaced || []).map((x) => Number(x.user_id))); out.add(cur.user_id);
    const pool = (await t.all(`SELECT e.user_id FROM discord_giveaway_entries e JOIN users u ON u.id=e.user_id WHERE e.giveaway_id=$1 AND e.place IS NULL AND ${ELIGIBLE} ORDER BY e.user_id`, [id])).map((x) => x.user_id).filter((x) => !out.has(x));
    if (!pool.length) bad('There is no one left to draw: every other entrant has won, was replaced, or can no longer enter.', 409);
    const [uid] = pick(pool, 1); const at = new Date().toISOString();
    if (cur.coupon_code) await t.q("UPDATE coupons SET expires_at=now(), order_id=NULL, meta = meta || jsonb_build_object('revoked', now()::text, 'revokedWhy', 'Giveaway place drawn again') WHERE code=$1 AND used=false", [cur.coupon_code]);
    await t.q('UPDATE discord_giveaway_entries SET place=NULL WHERE giveaway_id=$1 AND user_id=$2', [id, cur.user_id]);
    // Their bell said the code was in Rewards: say it no longer works (the reason stays in the audit log for staff)
    await require('./core').notify(t, cur.user_id, 'Giveaway Code Withdrawn', `Your code from "${g.title}" no longer works, and the place was drawn again. Contact support if you have questions.`, 'support');
    const nc = await mint(t, uid, g, place);
    await t.q('UPDATE discord_giveaway_entries SET place=$3, coupon_code=$4 WHERE giveaway_id=$1 AND user_id=$2', [id, uid, place, nc.code]);
    await wonNote(t, uid, g, nc.code, nc.expires_at, rw);
    const tid = (await t.one('SELECT tid FROM users WHERE id=$1', [uid])).tid;
    const announced = !!(await t.one('SELECT 1 FROM auto_sent WHERE key=$1', ['dc:gw:ann:' + id]));
    const add = { replaced: [{ user_id: cur.user_id, place, at, by: u.id, reason }], redraws: [{ place, at, from: cur.user_id, to: uid, post: announced }], mints: [{ place, at, redraw: true }] };
    await t.q("UPDATE discord_giveaways SET meta = meta || jsonb_build_object('replaced', COALESCE(meta->'replaced','[]'::jsonb) || $2::jsonb, 'redraws', COALESCE(meta->'redraws','[]'::jsonb) || $3::jsonb, 'mints', COALESCE(meta->'mints','[]'::jsonb) || $4::jsonb) WHERE id=$1", [id, JSON.stringify(add.replaced), JSON.stringify(add.redraws), JSON.stringify(add.mints)]);
    await aud(t, u.id, 'discord.giveaway.revoked', cur.tid, { giveaway: id, place, codeEnd: tail(cur.coupon_code), reason });
    await aud(t, u.id, 'discord.giveaway.won', tid, { giveaway: id, place, codeEnd: tail(nc.code), prize: prizeName(g), expires: nc.expires_at, redraw: true });
    await aud(t, u.id, 'discord.giveaway.redraw', 'giveaway:' + id, { place, from: cur.tid, to: tid, reason, oldCodeEnd: tail(cur.coupon_code), newCodeEnd: tail(nc.code), drawnFrom: pool.length, drawnFromSha256: hashIds(pool), method: 'crypto.randomInt over entries sorted by user id' });
    return { tid };
  });
  const c = await DC.bot(); if (c) await DC.capped(deliver(c, id), 20000, 'giveaway delivery').catch((e) => console.error('[discord] giveaway delivery', e.message));
  return { ok: true, id, place, winner: r.tid };
}

// Personal data deleted: their entries in giveaways not drawn yet go. Drawn giveaways keep the entry (the draw's record and the
// code's owner; the user id is all it holds).
async function forget(uid) {
  if (!uid) return;
  await db.q("DELETE FROM discord_giveaway_entries e USING discord_giveaways g WHERE g.id=e.giveaway_id AND e.user_id=$1 AND g.status IN ('scheduled','live')", [uid]);
}

module.exports = {
  components: { [NS]: enter },
  clock, tick, forget,
  adminActions: {
    list: { roles: ['support'], readOnly: true, run: (u) => list(u) },
    create: { method: 'POST', run: (u, b) => create(u, b) },
    cancel: { method: 'POST', run: (u, b) => cancel(u, b) },
    draw: { method: 'POST', run: (u, b) => drawNow(u, b) },
    redraw: { method: 'POST', run: (u, b) => redraw(u, b) }
  },
  // Tests only (tools/qa/dc_giveaway.test.js)
  _t: { T, pick, hashIds, etWall, etMonth, prizeOf, postMessage, winnersMessage, redrawMessage, dmMessage, enterFor, draw, deliver, due, post, list, create, cancel, drawNow, redraw, forget, LIMITS: { MAX_SIZE, MAX_WINNERS, MAX_LIVE, MAX_CODES, CODE_DAYS } }
};

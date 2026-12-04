// Discord bot plugin (dc_ops): ticket transcripts and status alerts. Built in lane dc-ops; the plugin interface is at the top of server/discord.js.
//
// 1. Ticket transcripts. The Close Ticket button (custom_id tk:close, on the first message of each ticket thread) and /close, used
//    inside a ticket thread by a Moderator (the moderator role), a server Administrator, or the person who opened the ticket. Closing
//    pages the thread's messages (100 at a time, oldest first, at most 2,000), keeping only author id, username, time, content and
//    attachment file names, saves them to discord_tickets (transcript = { messages, meta }, msg_count, truncated, closed_at,
//    closed_by, status closed), posts a short closing note, then archives and locks the thread. If the thread cannot be read the
//    ticket stays open. Without the Message Content intent, other people's messages come back with empty content: the transcript is
//    saved anyway, meta.note says so, and the Mod Log gets one reminder a day. retention() (daily, bot or not) deletes transcripts closed over a year ago.
//    Needs Read Message History and Manage Threads. Admin actions (admin and support): transcripts (list) and transcript (one).
// 2. Status alerts (clock, every minute). Checks reuse what the site already records, no new probes: healthWarnings (admin.js),
//    the payment integrations' status, the error log (500s since the previous check on checkout and sign-in routes) and the trade feed's
//    job log (same test as the System Health uptime bars). After 2 failed checks in a row for checkout, trading or sign-in, "Investigating:
//    <Service>" goes to the status channel and the Mod Log; when healthy again "Resolved: <Service>". Every other warning goes to the
//    Mod Log only (and "Cleared" when it goes). State is in kv discord.status and each post is claimed once, so one incident never
//    posts twice.
const db = require('./db');
const { clean, bad } = require('./util');
const DC = () => require('./discord');

const CAP = 2000;
const NOTE_INTENT = 'Message Content intent is off: message text was empty. Turn it on in the Developer Portal (Bot > Privileged Gateway Intents).';

// ---------- transcripts ----------
const ADMIN_BIT = 0x8n;
const isAdmin = (m) => { try { return !!(m && m.permissions && (BigInt(m.permissions) & ADMIN_BIT)); } catch (e) { return false; } };
const keep = (m) => ({ author_id: String((m.author && m.author.id) || ''), username: clean((m.author && (m.author.global_name || m.author.username)) || '', 80), bot: !!(m.author && m.author.bot), at: m.timestamp || null, content: clean(m.content, 4000), files: (m.attachments || []).map((a) => clean(a.filename, 200)) });
// Pages the thread oldest first: { messages (at most CAP), truncated }
async function readThread(c, th) {
  const D = DC(); const all = []; let cursor = '0'; let truncated = false;
  for (let i = 0; i < 25 && all.length < CAP; i++) {
    const page = await D.call('GET', `/channels/${th}/messages?limit=100&after=${cursor}`, { token: c.botToken, first: true });
    const list = (Array.isArray(page) ? page : []).slice().sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    if (!list.length) break;
    const take = list.slice(0, CAP - all.length); all.push(...take); cursor = take[take.length - 1].id;
    if (take.length < list.length) { truncated = true; break; }
    if (list.length < 100) break;
  }
  if (!truncated && all.length >= CAP) { const more = await D.call('GET', `/channels/${th}/messages?limit=1&after=${cursor}`, { token: c.botToken, first: true }); truncated = Array.isArray(more) && more.length > 0; }
  return { messages: all.map(keep), truncated };
}
// True when other people's messages all came back with no text at all (the Message Content intent is off)
const intentOff = (msgs) => { const o = msgs.filter((m) => !m.bot); return o.length > 0 && o.every((m) => !m.content && !m.files.length); };

// The person who opened an old ticket (no row): the first mention in the bot's opening message, else the first person other than the closer
function openerOf(msgs, closer) {
  for (const m of msgs) if (m.bot) { const x = /<@!?(\d{17,20})>/.exec(m.content || ''); if (x) return x[1]; }
  const f = msgs.find((m) => !m.bot && m.author_id && m.author_id !== closer); return f ? f.author_id : '';
}
async function canClose(c, ctx, row) {
  const D = DC(); const mod = D.role(c, 'moderator');
  return (mod && (ctx.roles || []).includes(mod)) || isAdmin(ctx.member) || (row && row.discord_id && row.discord_id === ctx.uid);
}
async function closeTicket(ctx) {
  const D = DC(); const c = ctx.c; const th = String(ctx.channelId || '');
  let row = /^\d{17,20}$/.test(th) ? await db.one('SELECT * FROM discord_tickets WHERE thread_id=$1', [th]) : null;
  if (!row) {
    const parent = ctx.it && ctx.it.channel && ctx.it.channel.parent_id; const staff = await canClose(c, ctx, null);
    if (!(staff && parent && parent === D.chan(c, 'support'))) return { now: D.reply('Use this inside a ticket thread.') };
    row = { thread_id: th, channel_id: parent, discord_id: '', name: String((ctx.it.channel && ctx.it.channel.name) || ''), status: 'open', legacy: true };
  }
  if (row.status === 'closed') return { now: D.reply('This ticket is already closed.') };
  if (!(await canClose(c, ctx, row))) return { now: D.reply('Only a moderator or the person who opened this ticket can close it.') };
  return ctx.deferred(async () => {
    const key = 'dc:tkclosing:' + th;
    if (!(await D.D.claim(key))) return 'This ticket is already being closed.';
    let ok = false;
    try { return await finishClose(ctx, c, th, row, key, (v) => { ok = v; }, (msg) => D.finish(ctx.it, msg)); } finally { if (!ok) await D.D.release(key).catch(() => {}); }
  }, 'Close Ticket');
}
// say(text): edits the private reply now. It is used before the thread is archived and locked: the reply lives in this thread, and
// Discord no longer takes an edit to it once the thread is locked (the Dec 4 Unknown Webhook). Returns D.ANSWERED when the reply
// is final, so deferred() does not edit it again.
async function finishClose(ctx, c, th, row, key, mark, say) {
  const D = DC();
  {
    let read; try { read = await readThread(c, th); } catch (e) { if (e instanceof D.DiscordError) { D.failed('Close Ticket', e); return 'Discord would not let the bot read this thread, so it was left open. The bot needs View Channel and Read Message History. A moderator will close it.'; } throw e; }
    const note = intentOff(read.messages) ? NOTE_INTENT : '';
    const transcript = { v: 1, messages: read.messages, meta: note ? { note, intent: false } : {} };
    if (row.legacy) row.discord_id = openerOf(read.messages, ctx.uid);
    const done = await db.one(row.legacy
      ? "INSERT INTO discord_tickets(thread_id, channel_id, discord_id, user_id, name, status, closed_at, closed_by, transcript, msg_count, truncated) VALUES($1,$2,$3::text,(SELECT id FROM users WHERE discord_id=$3::text),$4,'closed',now(),$5,$6,$7,$8) ON CONFLICT (thread_id) DO NOTHING RETURNING thread_id"
      : "UPDATE discord_tickets SET status='closed', closed_at=now(), closed_by=$2, transcript=$3, msg_count=$4, truncated=$5 WHERE thread_id=$1 AND status='open' RETURNING thread_id",
      row.legacy ? [th, row.channel_id, row.discord_id, row.name, ctx.uid, JSON.stringify(transcript), read.messages.length, read.truncated] : [th, ctx.uid, JSON.stringify(transcript), read.messages.length, read.truncated]);
    mark(true);
    if (!done) return 'This ticket is already closed.';
    const ml = D.chan(c, 'mod_log');
    if (note && ml) D.postOnce('dc:tk:intent:' + D.etDay(), 'Ticket transcript note', () => D.send(ml, { embeds: [D.embed({ title: 'Message Content Intent Is Off', description: 'A ticket transcript came back with no message text. ' + NOTE_INTENT + ' Transcripts are saved with file names and times only until then.' })] })).catch(() => {});
    let tail = '';
    try { await D.send(th, { content: `Ticket closed by <@${ctx.uid}>. A transcript was saved for staff.` }); } catch (e) { D.failed('Close Ticket', e); }
    if (ml) D.send(ml, { content: `<@${ctx.uid}> closed <#${th}>${row.discord_id ? ` (opened by <@${row.discord_id}>)` : ''}: ${read.messages.length} messages saved${read.truncated ? `, first ${CAP} only` : ''}.` }).catch((e) => D.failed('Close Ticket', e));
    if (say) { try { await say('Ticket closed.'); } catch (e) { D.failed('Close Ticket', e); } }
    try { await D.call('PATCH', `/channels/${th}`, { token: c.botToken, json: { archived: true, locked: true }, reason: 'Ticket closed' }); } catch (e) { D.failed('Close Ticket', e); tail = ' The thread could not be archived: the bot needs Manage Threads.'; }
    // Archived and locked: the reply is final. Not archived: the thread is still open, so the reply can still be edited with the note.
    return say && !tail ? D.ANSWERED : 'Ticket closed.' + tail;
  }
}

const listRow = (r) => ({ id: r.thread_id, name: r.name, discordId: r.discord_id, userId: r.user_id, status: r.status, openedAt: r.opened_at, closedAt: r.closed_at, closedBy: r.closed_by, messages: r.msg_count, truncated: r.truncated, note: r.note || '' });
const adminActions = {
  transcripts: { roles: ['support'], method: 'GET', readOnly: true, run: async (u, q) => {
    q = q || {}; const st = ['open', 'closed'].includes(q.status) ? q.status : null; const n = Math.min(200, Math.max(1, parseInt(q.limit, 10) || 50)); const off = Math.max(0, parseInt(q.offset, 10) || 0);
    const rows = await db.all("SELECT thread_id, name, discord_id, user_id, status, opened_at, closed_at, closed_by, msg_count, truncated, transcript->'meta'->>'note' note FROM discord_tickets WHERE ($1::text IS NULL OR status=$1) ORDER BY COALESCE(closed_at, opened_at) DESC LIMIT $2 OFFSET $3", [st, n, off]);
    let satisfaction = null; try { satisfaction = await require('./dc_help').satisfaction(); } catch (e) { satisfaction = null; }
    return { tickets: rows.map(listRow), limit: n, offset: off, satisfaction };
  } },
  transcript: { roles: ['support'], method: 'GET', readOnly: true, run: async (u, q) => {
    const id = String((q || {}).id || ''); if (!/^\d{17,20}$/.test(id)) bad('Pick a ticket.');
    const r = await db.one("SELECT *, transcript->'meta'->>'note' note FROM discord_tickets WHERE thread_id=$1", [id]); if (!r) bad('No such ticket.', 404);
    const t = r.transcript || {};
    await require('./core').audit(u.id, 'discord.transcript.view', id, { messages: r.msg_count });
    return Object.assign(listRow(r), { messages: Array.isArray(t.messages) ? t.messages : [], meta: t.meta || {} });
  } }
};

// ---------- status alerts ----------
const SERVICES = { checkout: 'Checkout', trading: 'Trading', signin: 'Sign-In' };
const PAYMENT_IDS = ['tailoredpay', 'stripe', 'confirmo'];
// The probe: overridable in tests. probe(st) returns { checkout, trading, signin: why | '' | '=' ('=': no new evidence, leave the count
// alone), other: [{ key, text }] }. st is the saved state; the probe keeps its own marks in it (errAt, feedId).
// "Not set up" (no payment processor connected yet, test payments off) is a setup note for the Mod Log, never a Checkout incident.
const X = { probe: probe };
async function errorCount(re, since) { return ((await db.one('SELECT count(*)::int n FROM error_log WHERE created_at > $2 AND path ~ $1', [re, since]).catch(() => null)) || {}).n || 0; }
async function probe(st) {
  st = st || {}; const out = { checkout: '', trading: '', signin: '', other: [] };
  const nowDb = (await db.one('SELECT now() t')).t; const since = st.errAt ? new Date(st.errAt) : new Date(nowDb.getTime() - 60000); st.errAt = new Date(nowDb.getTime() + 1).toISOString();
  let warns = []; try { warns = require('./admin').healthWarnings() || []; } catch (e) { warns = []; }
  for (const w of warns) out.other.push({ key: 'warn:' + hash(String(w).replace(/\d+/g, '#')), text: (/refuses every payment/.test(w) ? 'Setup: ' : '') + String(w) });
  try {
    const list = (await require('./integrations').list()).filter((x) => x.enabled && x.id !== 'discord');
    const pays = list.filter((x) => PAYMENT_IDS.includes(x.id)); if (pays.length && pays.every((x) => x.status === 'error')) out.checkout = 'Every connected payment processor is failing: ' + pays.map((x) => x.name).join(', ') + '.';
    for (const x of list) if (x.status === 'error' && !PAYMENT_IDS.includes(x.id)) out.other.push({ key: 'int:' + x.id, text: `${x.name} is failing. Open Settings › Integrations for details.` });
  } catch (e) { /* integrations unreadable: nothing to add */ }
  if (!out.checkout && (await errorCount('^[A-Z]+ (/api)?/(orders|checkout)', since)) >= 3) out.checkout = '3 or more server errors on checkout since the last check.';
  if ((await errorCount('^[A-Z]+ (/api)?/auth/(login|mfa|signup|google)', since)) >= 3) out.signin = '3 or more server errors on sign-in since the last check.';
  try {
    const last = await db.one("SELECT id, created_at, ok FROM jobs_log WHERE job='feed.tick' ORDER BY id DESC LIMIT 1");
    if (last) {
      const fresh = !st.feedId || Number(last.id) > Number(st.feedId); st.feedId = Number(last.id);
      if (process.env.SIM_FEED !== 'off' && require('./sim').marketOpen()) {
        if (Date.now() - new Date(last.created_at).getTime() > 5 * 60000) out.trading = 'The trade feed has not ticked for over 5 minutes.';
        else if (!last.ok) out.trading = fresh ? 'The trade feed is failing.' : '=';
      }
    }
  } catch (e) { /* market state unreadable: trading is not judged */ }
  return out;
}
const getState = async () => { const r = await db.one("SELECT v FROM kv WHERE k='discord.status'"); return (r && r.v && typeof r.v === 'object' ? r.v : {}) || {}; };
const putState = (v) => db.q("INSERT INTO kv(k,v) VALUES('discord.status',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(v)]);
function hash(s) { return require('crypto').createHash('sha256').update(String(s)).digest('hex').slice(0, 12); }

async function status(c, at) {
  const D = DC(); const pub = D.chan(c, 'status'); const ml = D.chan(c, 'mod_log'); let n = 0;
  const st = await getState(); const res = await X.probe(st);
  const both = (title, description, key, what, mlText, publicToo) => D.postOnce(key, what, async () => {
    if (pub && publicToo) await D.send(pub, { embeds: [D.embed({ title, description })] });
    if (ml) { try { await D.send(ml, { embeds: [D.embed({ title, description: mlText || description })] }); } catch (err) { if (!(pub && publicToo)) throw err; D.failed(what, err); } }
  });
  for (const k of Object.keys(SERVICES)) {
    const s = st[k] = st[k] || { fails: 0, open: null }; const why = res[k] || ''; const name = SERVICES[k];
    if (why === '=') continue;
    if (why) {
      s.fails = (s.fails || 0) + 1;
      if (s.fails >= 2 && !s.open) {
        const id = at.minute;
        const r = await both('Investigating: ' + name, `We are looking into a problem with ${name.toLowerCase()}. We will post here when it is resolved.\n\nFirst seen ${D.tstamp(at.now, 't')}.`, `dc:status:${k}:${id}:open`, 'Status post', `${name} check failed twice in a row: ${why}`, true);
        if (r !== 'failed') { s.open = { id, at: at.now.toISOString(), pub: !!pub }; n++; }
      }
    } else {
      s.fails = 0;
      if (s.open) {
        const r = await both('Resolved: ' + name, `${name} is working again. Thank you for your patience.\n\nIt started ${D.tstamp(s.open.at, 't')} and cleared ${D.tstamp(at.now, 't')}.`, `dc:status:${k}:${s.open.id}:res`, 'Status post', null, !!s.open.pub);
        if (r !== 'failed') { s.open = null; n++; }
      }
    }
  }
  // Everything else: Mod Log only, once per item (keyed by the integration or warning, never by error text), "Cleared" when it goes
  const seen = st.other = st.other && typeof st.other === 'object' ? st.other : {}; const now = new Set();
  for (const it of (res.other || []).slice(0, 20)) {
    const item = typeof it === 'string' ? { key: 'warn:' + hash(it), text: it } : it; const h = hash(item.key); now.add(h);
    if (!seen[h] && ml) { const r = await D.postOnce(`dc:status:other:${h}:${at.minute}`, 'Health alert', () => D.send(ml, { embeds: [D.embed({ title: /^Setup:/.test(item.text) ? 'Setup Note' : 'Health Warning', description: String(item.text).slice(0, 1000) })] })); if (r !== 'failed') { seen[h] = { text: String(item.text).slice(0, 300), at: at.now.toISOString() }; n++; } }
  }
  for (const h of Object.keys(seen)) if (!now.has(h)) { const t = seen[h]; if (ml) { const r = await D.postOnce(`dc:status:otherok:${h}:${at.minute}`, 'Health alert', () => D.send(ml, { embeds: [D.embed({ title: 'Health Warning Cleared', description: String((t && t.text) || '').slice(0, 1000) })] })); if (r === 'failed') continue; } delete seen[h]; n++; }
  await putState(st);
  return n;
}

// Personal data deleted: every transcript their Discord accounts wrote in goes, the current link and those linked before
// (opts.pastIds). The core already removes the tickets they opened.
async function forget(uid, discordId, opts) {
  const ids = [discordId].concat((opts && opts.pastIds) || []).map((x) => String(x || '')).filter((x) => /^\d{17,20}$/.test(x));
  for (const id of new Set(ids)) await db.q("DELETE FROM discord_tickets WHERE transcript->'messages' @> jsonb_build_array(jsonb_build_object('author_id', $1::text))", [id]);
}

// Retention (privacy policy: transcripts 1 year after the ticket closes). Run once a day by privacy.daily through discord.retention,
// whether or not the bot is set up; database only, no Discord call.
async function retention() {
  const r = await db.q("DELETE FROM discord_tickets WHERE closed_at IS NOT NULL AND closed_at < now() - interval '1 year'");
  return (r && r.rowCount) || 0;
}

module.exports = {
  commands: { close: { def: { description: 'Close this ticket and save a transcript' }, run: closeTicket } },
  components: { 'tk:close': closeTicket },
  clock: status, retention, forget, adminActions,
  _t: { readThread, intentOff, keep, isAdmin, status, probe, X, CAP, NOTE_INTENT }
};

// Personal data: what Delete Personal Data (admin.js, POST /users/:id/anonymize) clears beyond the users row, and the daily
// retention job that keeps the promises in server/legal/privacy.txt ("How long we keep it").
// Rows that finance or legal must keep stay: orders, payouts, tax forms, the ticket rows and the audit rows. Only the personal
// fields in them are blanked. Nothing here calls a third-party service.
const db = require('./db');

const GONE = '[Deleted at the trader\'s request]';
const RETIRED = '[Removed after 3 years]';
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A staff reply on a deleted trader's ticket keeps its text, with their name, email, phone and Discord username replaced by
// [removed]. Whole words only; names as written or capitalised (a greeting), the email and username in any letter case.
function redact(text, who) {
  let t = String(text == null ? '' : text);
  const words = (list) => [...new Set(list.map((x) => String(x || '').trim()).filter((x) => x.length >= 2))].sort((a, b) => b.length - a.length);
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  const sub = (w, flags) => { t = t.replace(new RegExp('(?<![\\p{L}\\p{N}@._-])' + reEsc(w) + '(?![\\p{L}\\p{N}])', flags), '[removed]'); };
  for (const w of words(who.exact || [])) { sub(w, 'gu'); if (cap(w) !== w) sub(cap(w), 'gu'); }
  for (const w of words(who.any || [])) sub(w, 'giu');
  return t;
}

// The personal data of trader u (their users row as it was before the deletion) in the other tables, inside the anonymize
// transaction c. newEmail: the deleted-<id>@deleted.fundedsky.invalid address. Returns counts for the audit entry.
async function scrub(c, u, newEmail) {
  const id = u.id; const old = String(u.email || ''); const out = {};
  // The email list: their row goes, so no campaign or welcome email can reach the address (campaigns.js audience)
  await require('./maillist').init();
  out.newsletter = (await c.q('DELETE FROM newsletter WHERE user_id=$1 OR lower(email)=lower($2) OR lower(email)=lower($3)', [id, old, newEmail])).rowCount;
  // One-time links and codes (an email-change link holds the new address)
  out.tokens = (await c.q('DELETE FROM tokens WHERE user_id=$1', [id])).rowCount;
  // Sent emails: the row stays (template, status, time) with the address replaced and the subject and text blanked
  out.outbox = (await c.q("UPDATE outbox SET to_email=$2, subject=$4, body='', retry=NULL, retry_at=NULL WHERE user_id=$1 OR lower(to_email)=lower($3) OR lower(to_email)=lower($2)", [id, newEmail, old, GONE])).rowCount;
  // Support: their tickets, and chats they started as a visitor with the same address. The ticket rows stay (dates, category,
  // rating); the subject, the visitor's name and address and every message they wrote are blanked, their files deleted, and
  // staff replies keep their text without the trader's name, email, phone or Discord username.
  const tks = await c.all('SELECT id, guest_name, guest_email FROM tickets WHERE user_id=$1 OR (user_id IS NULL AND guest_email IS NOT NULL AND lower(guest_email)=lower($2))', [id, old]);
  const tids = tks.map((t) => t.id);
  await c.q('UPDATE ticket_msgs SET body=$3 WHERE (author_id=$1 OR (ticket_id = ANY($2::int[]) AND NOT staff)) AND body <> $3', [id, tids, GONE]);
  if (tids.length) {
    const who = { exact: [u.first, u.last, `${u.first || ''} ${u.last || ''}`.trim()].concat(tks.map((t) => t.guest_name)), any: [old, u.phone, u.discord_username].concat(tks.map((t) => t.guest_email)) };
    for (const m of await c.all('SELECT id, body FROM ticket_msgs WHERE ticket_id = ANY($1::int[]) AND staff', [tids])) { const b = redact(m.body, who); if (b !== m.body) await c.q('UPDATE ticket_msgs SET body=$2 WHERE id=$1', [m.id, b]); }
    await c.q('DELETE FROM ticket_files WHERE ticket_id = ANY($1::int[])', [tids]);
    await c.q('UPDATE tickets SET subject=$2, guest_name=NULL, guest_email=NULL WHERE id = ANY($1::int[])', [tids, GONE]);
  }
  out.tickets = tids.length;
  // Device lists: browsers they signed in with (auth.js) and device fingerprints (affiliates.js)
  out.devices = (await c.q('DELETE FROM kv WHERE k = ANY($1)', [['devices.' + id, 'did.' + id]])).rowCount;
  // Their audit entries keep everything but the address and device: sign-ins and entries about them (target = their trader id or
  // user id) and their own actions (actor), found through the target and actor indexes; then the payment decline caps, which name
  // them in meta.user only (one action, so the log is never read in full inside this request)
  out.audit = (await c.q(`UPDATE audit SET meta = meta - 'ip' - 'device' WHERE (target = $2 OR target = $1::int::text OR actor_id = $1::int)
    AND jsonb_typeof(meta)='object' AND (meta ? 'ip' OR meta ? 'device')`, [id, String(u.tid || '')])).rowCount;
  out.audit += (await c.q(`UPDATE audit SET meta = meta - 'ip' - 'device' WHERE action = 'payment.decline_cap' AND meta->>'user' = $1::int::text
    AND jsonb_typeof(meta)='object' AND (meta ? 'ip' OR meta ? 'device')`, [id])).rowCount;
  // The users row: the Google account id and the Stripe customer go, marketing is off. kyc_ref stays: the identity check at Sumsub
  // is kept 5 years (privacy policy) and there is no Sumsub delete call in this app yet, so kyc_delete_pending marks it for the owner.
  await c.q(`UPDATE users SET stripe_customer=NULL, settings = (COALESCE(settings,'{}'::jsonb) - 'googleSub') || jsonb_build_object('nMkt', false, 'nNews', false)
    || CASE WHEN kyc_ref IS NOT NULL THEN jsonb_build_object('kyc_delete_pending', COALESCE(settings->>'kyc_delete_pending', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) ELSE '{}'::jsonb END WHERE id=$1`, [id]);
  out.kycDeletePending = !!u.kyc_ref;
  return out;
}

// ---------- retention (once a day, from automations housekeeping) ----------
// Support tickets and chats: 3 years after they were solved, their messages and files go and the subject and visitor details are
// blanked (the ticket row stays for the support numbers). Device and usage data, 2 years: the address and device in audit entries,
// the device lists, the email list's sign-up address and the address saved on orders at payment. Rows stay; the fields go.
// Discord's own periods (transcripts 1 year, flag names 90 days, ban fingerprints 2 years) run here too, whether or not the bot is set up.
const BATCH = 2000; const ROUNDS = 25;
async function batched(fn) { let n = 0; for (let i = 0; i < ROUNDS; i++) { const k = await fn(); n += k; if (k < BATCH) break; } return n; }
const STEPS = {
  tickets: () => batched(async () => {
    const ids = (await db.all("SELECT id FROM tickets WHERE status='solved' AND solved_at < now() - interval '3 years' AND subject <> $1 ORDER BY id LIMIT $2", [RETIRED, BATCH])).map((r) => r.id);
    if (!ids.length) return 0;
    await db.tx(async (c) => {
      await c.q('DELETE FROM ticket_files WHERE ticket_id = ANY($1::int[])', [ids]);
      await c.q('DELETE FROM ticket_msgs WHERE ticket_id = ANY($1::int[])', [ids]);
      await c.q("UPDATE tickets SET subject=$2, guest_name=NULL, guest_email=NULL WHERE id = ANY($1::int[]) AND status='solved'", [ids, RETIRED]);
    });
    return ids.length;
  }),
  auditIp: () => batched(async () => (await db.q(`UPDATE audit SET meta = meta - 'ip' - 'device' WHERE id IN (SELECT id FROM audit WHERE (meta ? 'ip' OR meta ? 'device')
    AND created_at < now() - interval '2 years' AND jsonb_typeof(meta)='object' LIMIT $1)`, [BATCH])).rowCount),
  devices: async () => (await db.q("DELETE FROM kv WHERE k ~ '^(devices|did)\\.[0-9]+$' AND updated_at < now() - interval '2 years'")).rowCount,
  newsletterIp: async () => { await require('./maillist').init(); return (await db.q("UPDATE newsletter SET ip=NULL WHERE ip IS NOT NULL AND created_at < now() - interval '2 years'")).rowCount; },
  orderIp: () => batched(async () => (await db.q(`UPDATE orders SET meta = meta - 'payIp' WHERE id IN (SELECT id FROM orders WHERE created_at < now() - interval '2 years'
    AND jsonb_typeof(meta)='object' AND meta ? 'payIp' LIMIT $1)`, [BATCH])).rowCount),
  discord: async () => { const r = await require('./discord').retention(); if (r.failed.length) throw new Error('discord ' + r.failed.join(', ')); return r.n; }
};
// Every step on its own: one failure does not stop the rest. Returns { counts, failed }.
async function retention() {
  const counts = {}; const failed = [];
  for (const [name, fn] of Object.entries(STEPS)) { try { const n = await fn(); if (n) counts[name] = n; } catch (e) { failed.push(name); console.error('[retention] ' + name, require('./util').errLine(e)); } }
  return { counts, failed };
}
// Once a day (Eastern Time). The automations lock (automations.js) keeps two servers from running it at once, and the day's claim
// (auto_sent retention:<day>) from running it twice. A run with a failed step tries again later that day, at most once an hour:
// the claim is given back only when the hour's claim (retention:retry:<day>T<hour>) is free, so the 15-minute runs don't repeat it.
async function daily(now = new Date()) {
  const day = now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); const key = 'retention:' + day;
  const hour = key + ':retry:' + now.toLocaleString('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' });
  const claim = async (k) => !!(await db.one('INSERT INTO auto_sent(key) VALUES($1) ON CONFLICT DO NOTHING RETURNING key', [k]));
  if (!(await claim(key))) { if (!(await db.one('SELECT 1 FROM auto_sent WHERE key=$1', [key + ':failed'])) || !(await claim(hour))) return 0; }
  const r = await retention();
  if (r.failed.length) { await claim(key + ':failed'); await claim(hour); } else await db.q('DELETE FROM auto_sent WHERE key=$1', [key + ':failed']);
  const n = Object.values(r.counts).reduce((a, b) => a + b, 0);
  if (n || r.failed.length) await db.q('INSERT INTO jobs_log(job, ok, detail) VALUES($1,$2,$3)', ['retention', !r.failed.length, JSON.stringify(Object.assign({}, r.counts, r.failed.length ? { failed: r.failed } : {}))]).catch(() => {});
  return n;
}

module.exports = { scrub, redact, retention, daily, GONE, RETIRED, STEPS };

// The email list (Back Office › Emails › Email List). People join from the home page popup (with the welcome offer) or the
// footer form. Kept in the newsletter table, one row per address.
//
// The welcome offer: a one-time code for a first evaluation (WELCOME-XXXXXX, % off, expires after N days) shown in the popup
// and emailed, and a free pack once the same address creates an account and confirms it (so throwaway addresses get nothing).
// The code is priced in core.priceCart like a promo code; it works once, on a first order, for evaluations only.
const crypto = require('crypto');
const db = require('./db');
const { bad } = require('./util');

const DEF = { on: true, pct: 10, pack: 'takeoff', days: 30, delay: 8, title: 'Your First Evaluation, {pct}% Off', text: 'Join the FundedSky list and get {pct}% off your first evaluation, plus a free {pack} when you create your account.', button: 'Get My Code' };

let ready = null;
const init = () => ready || (ready = db.q(`
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS id serial;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS code text;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS pct int;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS pack text;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS code_expires timestamptz;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS user_id int;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS pack_at timestamptz;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS consent_at timestamptz;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS ip text;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE newsletter ADD COLUMN IF NOT EXISTS sent_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS newsletter_code ON newsletter (upper(code)) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS newsletter_created ON newsletter (created_at DESC);`).catch((e) => { ready = null; throw e; }));

async function settings() { const v = ((await db.one("SELECT v FROM kv WHERE k='settings.emailList'")) || {}).v || {}; return Object.assign({}, DEF, v); }
const packOf = async (id) => { try { const P = require('./packs'); if (!(await P.enabled())) return null; const cfg = await P.config(); return cfg.packs.find((p) => p.id === id) || null; } catch (e) { return null; } };

// What the home page popup needs. Nothing for someone who is logged in.
async function publicCfg(req) {
  const s = await settings(); if (!s.on || req.user) return { on: false };
  const p = s.pack ? await packOf(s.pack) : null;
  // {pct} and {pack} in the headline and text are the offer itself, so changing the offer never leaves old numbers in the copy
  const fill = (t) => String(t || '').replace(/\{pct\}/g, String(s.pct)).replace(/\{pack\}/g, () => (p ? p.name : 'pack'));
  return { on: true, pct: s.pct, days: s.days, delay: s.delay, title: fill(s.title), text: fill(s.text), button: s.button, pack: p ? { id: p.id, name: p.name, short: p.short, badge: (p.odds.findIndex((x) => x > 0) > 0 ? `${require('./packs').RN[p.odds.findIndex((x) => x > 0)]} or Better` : '') } : null };
}

const newCode = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; const b = crypto.randomBytes(6); for (const x of b) s += A[x % A.length]; return 'WELCOME-' + s; };
const okEmail = (e) => /^[^\s@<>()",;:]{1,64}@[^\s@<>()",;:]+\.[a-z]{2,24}$/i.test(e) && e.length <= 160;

// Join from the popup (src 'popup', with the offer), the footer (src 'home', no offer) or the blog's signup (src 'blog', no offer)
async function subscribe(req, body, src) {
  await init(); body = body || {};
  if (body.website) return { ok: true }; // the hidden field only bots fill in
  const email = String(body.email || '').trim().toLowerCase();
  if (!okEmail(email)) bad('Enter a valid email address.');
  if (src === 'popup' && body.consent !== true) bad('Tick the box to agree to emails from FundedSky.');
  const s = await settings(); const offer = src === 'popup' && s.on;
  const ip = String(req.ip || '').slice(0, 64); const ctry = String(req.get('cf-ipcountry') || '').slice(0, 2).toLowerCase() || null;
  const ex = await db.one('SELECT * FROM newsletter WHERE email=$1', [email]);
  // someone already on the list with a code: the code is not shown again here (anyone can type an address), it is emailed again, at most once an hour
  if (ex && ex.code) {
    await db.q('UPDATE newsletter SET unsub_at=NULL, consent_at=COALESCE(consent_at, now()) WHERE email=$1', [email]);
    if (!ex.sent_at || new Date(ex.sent_at) < new Date(Date.now() - 3600e3)) await sendWelcome(Object.assign({}, ex, { unsub_at: null }));
    return { ok: true, again: true };
  }
  let row;
  for (let i = 0; i < 5 && !row; i++) {
    const code = offer ? newCode() : null;
    try {
      row = await db.one(`INSERT INTO newsletter(email, src, code, pct, pack, code_expires, consent_at, ip, country) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (email) DO UPDATE SET unsub_at=NULL, src=CASE WHEN EXCLUDED.code IS NOT NULL THEN EXCLUDED.src ELSE newsletter.src END, code=COALESCE(newsletter.code, EXCLUDED.code), pct=COALESCE(newsletter.pct, EXCLUDED.pct),
          pack=COALESCE(newsletter.pack, EXCLUDED.pack), code_expires=COALESCE(newsletter.code_expires, EXCLUDED.code_expires), consent_at=COALESCE(newsletter.consent_at, EXCLUDED.consent_at) RETURNING *`,
      [email, src, code, offer ? s.pct : null, offer ? s.pack || null : null, offer ? new Date(Date.now() + s.days * 864e5) : null, src === 'popup' ? new Date() : null, ip, ctry]);
    } catch (e) { if (e.code !== '23505') throw e; } // the code was taken: try another
  }
  // someone who already has an account and agreed here: their marketing setting follows
  if (row.consent_at) await db.q("UPDATE users SET settings = settings || '{\"nMkt\":true}'::jsonb WHERE lower(email)=$1", [email]);
  if (row.code) await sendWelcome(row);
  const p = row.pack ? await packOf(row.pack) : null;
  return { ok: true, code: row.code || null, pct: row.pct || null, expires: row.code_expires, pack: p ? p.name : null };
}

// Signed one-click unsubscribe for list members who may have no account (the account link is mail.unsubLink)
async function secret() { return require('./mail').unsubSecret ? require('./mail').unsubSecret() : 'x'; }
const sig = async (id) => crypto.createHmac('sha256', String(await secret())).update('list:' + id).digest('hex').slice(0, 32);
async function unsubLink(id) { return `${require('./auth').BASE()}/unsubscribe?s=${id}&t=${await sig(id)}`; }
async function unsubCheck(id, t) { const want = await sig(id); return typeof t === 'string' && t.length === want.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(want)); }
async function unsubscribe(email) { await init(); await db.q('UPDATE newsletter SET unsub_at=now() WHERE email=$1 AND unsub_at IS NULL', [String(email || '').toLowerCase()]); }

async function sendWelcome(row) {
  if (!row.code || row.unsub_at) return;
  const M = require('./mail'); const base = require('./auth').BASE(); const p = row.pack ? await packOf(row.pack) : null;
  const exp = row.code_expires ? new Date(row.code_expires).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : '';
  const u = await db.one('SELECT id, first FROM users WHERE lower(email)=$1', [row.email]);
  await M.sendT('listwelcome', row.email, { first_name: (u && u.first) || 'there', code: row.code, pct: String(row.pct || 10), expires: exp, pack: p ? 'a free ' + p.name : 'a free pack',
    url: base + '/checkout?promo=' + encodeURIComponent(row.code), unsub: await unsubLink(row.id), prefs: u ? base + '/app#settings?tab=notif' : '' }, u ? { uid: u.id } : {});
  await db.q('UPDATE newsletter SET sent_at=now() WHERE email=$1', [row.email]);
}

// The welcome code at checkout (core.priceCart): a promo for the first evaluation order, once, until it expires
async function codeFor(code) {
  if (!/^WELCOME-[A-Z0-9]{6}$/i.test(String(code || '').trim())) return null; await init();
  const r = await db.one('SELECT email, code, pct, code_expires FROM newsletter WHERE upper(code)=upper($1)', [String(code).trim()]);
  if (!r) return null;
  if (r.code_expires && new Date(r.code_expires) < new Date()) bad('That welcome code has expired.');
  const used = await db.one("SELECT 1 FROM orders WHERE upper(promo)=upper($1) AND status IN ('paid','refunded') LIMIT 1", [r.code]);
  if (used) bad('That welcome code has already been used.');
  return { code: r.code.toUpperCase(), pct: Number(r.pct) || 10 };
}

// The free pack: when the address on the list creates an account and confirms it (auth.verifyEmail), once per address
async function onVerified(uid, email) {
  await init(); const e = String(email || '').toLowerCase();
  const r = await db.one('SELECT * FROM newsletter WHERE email=$1', [e]); if (!r) return;
  await db.q('UPDATE newsletter SET user_id=$2 WHERE email=$1', [e, uid]);
  if (r.consent_at && !r.unsub_at) await db.q("UPDATE users SET settings = settings || '{\"nMkt\":true}'::jsonb WHERE id=$1", [uid]);
  if (!r.pack || r.pack_at) return;
  const P = require('./packs'); const p = await packOf(r.pack); if (!p) return;
  await db.tx(async (c) => {
    const won = await c.one('UPDATE newsletter SET pack_at=now() WHERE email=$1 AND pack_at IS NULL RETURNING email', [e]); if (!won) return; // two confirmations at once grant one pack
    await c.q("INSERT INTO user_packs(user_id,pack,name,odds,source,note) VALUES($1,$2,$3,$4,'grant',$5)", [uid, p.id, p.name, JSON.stringify(p.odds), 'Welcome offer from the email list']);
    await c.q('INSERT INTO points_log(user_id,label,delta,kind) VALUES($1,$2,0,$3)', [uid, `Welcome gift: ${p.short || p.name} Pack`, 'reward']);
    await require('./core').notify(c, uid, 'Your welcome pack is here', `A free ${p.name} for joining the FundedSky list. Open it on the Packs page.`, 'packs');
  });
  void P;
}

// ---------- back office ----------
async function adminList(q = {}) {
  await init();
  const per = Math.min(100, Math.max(10, parseInt(q.per, 10) || 50)); const page = Math.max(0, parseInt(q.page, 10) || 0); // pages count from 0, as F.paged asks
  const term = String(q.q || '').trim().toLowerCase().slice(0, 100); const f = String(q.f || 'all');
  const W = []; const A = [];
  if (term) { A.push('%' + term.replace(/[%_\\]/g, (c) => '\\' + c) + '%'); W.push(`(n.email LIKE $${A.length} OR upper(coalesce(n.code,'')) LIKE upper($${A.length}))`); }
  if (f === 'sub') W.push('n.unsub_at IS NULL'); else if (f === 'unsub') W.push('n.unsub_at IS NOT NULL');
  else if (f === 'acct') W.push('u.id IS NOT NULL'); else if (f === 'used') W.push("EXISTS (SELECT 1 FROM orders o WHERE upper(o.promo)=upper(n.code) AND o.status='paid')");
  const where = W.length ? 'WHERE ' + W.join(' AND ') : '';
  const base = `FROM newsletter n LEFT JOIN users u ON u.id = n.user_id OR (n.user_id IS NULL AND lower(u.email) = n.email)`;
  const total = (await db.one(`SELECT count(*)::int n ${base} ${where}`, A)).n;
  const rows = await db.all(`SELECT n.id, n.email, n.src, n.code, n.pct, n.code_expires, n.created_at, n.unsub_at, n.pack, n.pack_at, n.country, u.id uid, u.first, u.last,
      (SELECT o.code FROM orders o WHERE upper(o.promo)=upper(n.code) AND o.status='paid' ORDER BY o.id LIMIT 1) used_order,
      (SELECT o.total FROM orders o WHERE upper(o.promo)=upper(n.code) AND o.status='paid' ORDER BY o.id LIMIT 1) used_total
    ${base} ${where} ORDER BY n.created_at DESC LIMIT ${per} OFFSET ${page * per}`, A);
  const st = await db.one(`SELECT count(*)::int total, count(*) FILTER (WHERE n.unsub_at IS NULL)::int subscribed, count(*) FILTER (WHERE n.created_at > now() - interval '7 days')::int week,
      count(*) FILTER (WHERE n.src='popup')::int popup, count(u.id)::int accounts, count(*) FILTER (WHERE n.pack_at IS NOT NULL)::int packs ${base}`);
  const used = await db.one(`SELECT count(DISTINCT upper(o.promo))::int n, COALESCE(sum(o.total),0)::float rev FROM orders o JOIN newsletter n ON upper(o.promo)=upper(n.code) WHERE o.status='paid'`);
  return { settings: await settings(), packs: await packList(), stats: Object.assign(st, { used: used.n, revenue: used.rev }), rows, total, page, per };
}
async function packList() { try { const P = require('./packs'); const cfg = await P.config(); return cfg.packs.map((p) => ({ id: p.id, name: p.name })); } catch (e) { return []; } }
async function saveSettings(body) {
  const s = await settings(); const b = body || {}; const t = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
  const out = { on: b.on !== undefined ? !!b.on : s.on, pct: b.pct !== undefined ? Math.round(+b.pct) : s.pct, pack: b.pack !== undefined ? String(b.pack || '') : s.pack, days: b.days !== undefined ? Math.round(+b.days) : s.days,
    delay: b.delay !== undefined ? Math.round(+b.delay) : s.delay, title: b.title !== undefined ? t(b.title, 80) : s.title, text: b.text !== undefined ? t(b.text, 240) : s.text, button: b.button !== undefined ? t(b.button, 30) : s.button };
  if (!(out.pct >= 0 && out.pct <= 50)) bad('The discount can be 0% to 50%.');
  if (!(out.days >= 1 && out.days <= 365)) bad('The code can last 1 to 365 days.');
  if (!(out.delay >= 0 && out.delay <= 120)) bad('The popup delay can be 0 to 120 seconds.');
  if (!out.title || !out.button) bad('Add a headline and a button label.');
  if (out.pack && !(await packList()).some((p) => p.id === out.pack)) bad('Pick a pack, or none.');
  if (!out.pct && !out.pack) bad('Give the offer a discount, a pack, or both.');
  await db.q("INSERT INTO kv(k,v) VALUES('settings.emailList',$1) ON CONFLICT (k) DO UPDATE SET v=$1, updated_at=now()", [JSON.stringify(out)]);
  return out;
}
async function adminUnsub(id) { await init(); const r = await db.one('UPDATE newsletter SET unsub_at=COALESCE(unsub_at, now()) WHERE id=$1 RETURNING email', [parseInt(id, 10) || 0]); if (!r) bad('Not found', 404);
  await db.q("UPDATE users SET settings = settings || '{\"nMkt\":false}'::jsonb WHERE lower(email)=$1", [r.email]); return { ok: true }; }
async function csv() { await init(); const rows = await db.all('SELECT email, src, code, pct, created_at, unsub_at, pack_at, country FROM newsletter ORDER BY created_at DESC');
  const q = (v) => { const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v); return /[",\n]|^[=+\-@]/.test(s) ? '"' + s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"' : s; };
  return ['Email,Source,Code,Percent,Joined,Unsubscribed,Pack Given,Country'].concat(rows.map((r) => [r.email, r.src, r.code, r.pct, r.created_at, r.unsub_at, r.pack_at, r.country].map(q).join(','))).join('\n'); }

module.exports = { DEF, init, settings, publicCfg, subscribe, unsubLink, unsubCheck, unsubscribe, codeFor, onVerified, adminList, saveSettings, adminUnsub, csv };

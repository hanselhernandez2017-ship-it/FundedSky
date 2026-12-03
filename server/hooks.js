// Shared pieces for incoming webhooks (/api/hooks/* and /api/stripe/webhook), from security review B (Dec 3):
// - raw(provider, limit): the raw body (signatures are checked on the exact bytes), at most 256 KB unless a route says otherwise
// - ipLimit: requests per address per minute. There is deliberately no lockout for refused requests: providers send from shared
//   addresses, so anyone could point their own test account's webhooks at us and get the real deliveries locked out.
// - stored(id): an integration's saved settings even while it is switched off. Money can arrive after someone turns a processor
//   off (a Confirmo invoice paid late, a Stripe retry): the event must still be checked and recorded, not refused as unverifiable.
// - same(): constant-time comparison; fresh(): a timestamp inside its window (a missing or non-numeric one is refused)
// - once(provider, eventId, fn): each provider event is handled once (table webhook_events). The id is claimed before handling,
//   marked done after it, and given back if handling fails, so the provider's retry is handled instead of being dropped as a repeat.
//   A claim more than 10 minutes old that never finished (the server stopped in between) can be taken again.
//   A repeat of an event already done is answered 200 (busy() is not used); a repeat that arrives while the first delivery is still
//   being handled gets { busy: true }, answered with busy(): 503 and Retry-After, never a 2xx or 4xx. Providers take a 2xx as delivered
//   and many take a 4xx as final, so either would lose the event if the first attempt then failed.
// - busy(res, provider, id): the retryable answer for an event still in progress
// - refused(): a refused request is logged at most once a minute per provider, so a flood cannot fill webhook_log
// - log(): ids and event types only, never names, emails or secrets
const crypto = require('crypto');
const express = require('express');
const db = require('./db');

const PROD = process.env.NODE_ENV === 'production' || !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
const MAX_BODY = '256kb';
const PER_MIN = 1200; // requests a minute from one address (providers send from a few addresses, in bursts during a campaign)

async function log(provider, event, ok, detail) {
  await db.q('INSERT INTO webhook_log(provider,event,ok,detail) VALUES($1,$2,$3,$4)', [provider, String(event || '').slice(0, 80), ok, String(detail || '').slice(0, 500)]).catch(() => {});
}

// ---------- refused requests and the per-address limit ----------
const hits = new Map(); const lastLog = {}; const quiet = {};
const ipOf = (req) => String((req && req.ip) || '');
function refused(provider, req, why) {
  const now = Date.now();
  if (now - (lastLog[provider] || 0) < 60000) { quiet[provider] = (quiet[provider] || 0) + 1; return Promise.resolve(); }
  lastLog[provider] = now; const more = quiet[provider] || 0; quiet[provider] = 0;
  return log(provider, why || 'refused', false, more ? `${more} more refused in the minute before` : '');
}
function ipLimit(req, res, next) {
  const ip = ipOf(req); const now = Date.now();
  let h = hits.get(ip); if (!h || now - h.at >= 60000) { h = { n: 0, at: now }; hits.set(ip, h); } h.n++;
  if (h.n > PER_MIN) { res.set('Retry-After', '60'); return res.status(429).end(); }
  next();
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (now - v.at >= 60000) hits.delete(k); }, 60000).unref();

// ---------- body ----------
const parsers = {};
const raw = (provider, limit) => (req, res, next) => (parsers[limit || MAX_BODY] || (parsers[limit || MAX_BODY] = express.raw({ type: () => true, limit: limit || MAX_BODY })))(req, res, (err) => {
  if (!err) { if (!Buffer.isBuffer(req.body)) req.body = Buffer.alloc(0); return next(); }
  const big = err.status === 413 || err.type === 'entity.too.large';
  refused(provider, req, big ? 'body too large' : 'unreadable body').then(() => res.status(big ? 413 : 400).end());
});

// ---------- secrets and checks ----------
// The integration's saved settings (secrets decrypted) whether it is on or off; null when it was never saved
async function stored(id) {
  const I = require('./integrations'); const p = I.PROVIDERS[id]; if (!p) return null;
  const r = await db.one('SELECT config, enabled FROM integrations WHERE id=$1', [id]); if (!r) return null;
  const conf = r.config || {}; const out = {};
  for (const [k, , type, def] of p.fields) { const v = conf[k]; out[k] = type === 'secret' ? I.dec(v) || '' : (v == null || v === '' ? def || '' : v); }
  return out;
}
const sha = (x) => crypto.createHash('sha256').update(Buffer.isBuffer(x) ? x : Buffer.from(String(x == null ? '' : x), 'utf8')).digest();
// Equal, in constant time and without telling the length (both sides are hashed first). Empty never matches.
function same(a, b) { if (a == null || b == null || !String(a).length || !String(b).length) return false; return crypto.timingSafeEqual(sha(a), sha(b)); }
const hmac = (alg, key, data, enc) => crypto.createHmac(alg, key).update(data).digest(enc || 'hex');
// A Unix time in seconds within windowSec of now; anything missing or not a number is refused
function fresh(ts, windowSec) { if (ts == null || !/^\d{1,12}$/.test(String(ts).trim())) return false; const n = Number(ts); return Number.isFinite(n) && Math.abs(Date.now() / 1000 - n) <= windowSec; }

// ---------- each event once ----------
const STALE = "interval '10 minutes'";
const key = (id) => String(id).slice(0, 200);
// 'new': this request handles it; 'done': already handled; 'busy': another request is handling it (or a claim under 10 minutes old
// whose server stopped). A claim given back between the two statements reads as busy, so the provider simply retries.
async function claim(provider, id) { if (!id) return 'new';
  const got = await db.one(`INSERT INTO webhook_events(provider,event_id) VALUES($1,$2) ON CONFLICT (provider, event_id) DO UPDATE SET created_at=now()
    WHERE NOT webhook_events.done AND webhook_events.created_at < now() - ${STALE} RETURNING id`, [provider, key(id)]);
  if (got) return 'new';
  const row = await db.one('SELECT done FROM webhook_events WHERE provider=$1 AND event_id=$2', [provider, key(id)]);
  return row && row.done ? 'done' : 'busy'; }
async function done(provider, id) { if (id) await db.q('UPDATE webhook_events SET done=true WHERE provider=$1 AND event_id=$2', [provider, key(id)]); }
async function release(provider, id) { if (id) await db.q('DELETE FROM webhook_events WHERE provider=$1 AND event_id=$2', [provider, key(id)]).catch((e) => console.error('webhook release', provider, e.message)); }
// Runs fn once per (provider, id). Returns { repeat: true } for an event already handled, { busy: true } for one being handled right
// now (answer it with busy()); a failure gives the id back and rethrows.
async function once(provider, id, fn) {
  const c = await claim(provider, id);
  if (c === 'done') return { repeat: true };
  if (c === 'busy') return { busy: true };
  let out; try { out = await fn(); } catch (e) { await release(provider, id); throw e; }
  // handled and committed: a failure to mark it done is only logged (the claim then counts as in progress for 10 minutes)
  await done(provider, id).catch((e) => console.error('webhook done', provider, e.message)); return { out };
}
// The answer for { busy: true }: 503 with Retry-After, so the provider sends it again (a 2xx would count as delivered, a 4xx as final)
const RETRY_AFTER = 60;
async function busy(res, provider, id) {
  await log(provider, 'in progress, retry asked', true, JSON.stringify({ event: String(id || '').slice(0, 60) }));
  res.set('Retry-After', String(RETRY_AFTER)); return res.status(503).json({ ok: false, retry: true, error: 'This event is still being handled. Send it again later.' });
}

module.exports = { PROD, MAX_BODY, RETRY_AFTER, raw, ipLimit, refused, log, stored, same, hmac, fresh, claim, release, once, busy };

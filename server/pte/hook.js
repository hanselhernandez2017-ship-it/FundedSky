// Paper Trading Engine webhooks: POST /api/hooks/pte (server/index.js, hooks.raw('pte'), before the JSON parser).
// Plan section 1.4 and the engine guide section 6. The webhook is a fast trigger and a backup, never a second writer:
//   1. verify X-PTE-Signature on the raw bytes: "t=<unix s>,v1=<hex>[,v1=<hex>]", v1 = HMAC-SHA256(secret, t + "." + body).
//      Exactly one t (digits, at most 12), |now - t| <= 300 s, any v1 equal in constant time (hooks.same). Two v1 values arrive during
//      a secret rotation (POST /v1/webhook/rotate-secret with overlap): the new secret we saved matches one of them.
//   2. after the signature only: parse JSON, header X-PTE-Event-Id == body.eventId, then the tenant (tenantOf below):
//      - same tenant (trimmed, any case) -> saved.
//      - no tenant (missing, null or blank): saved. The signature already proves the engine sent it with our secret; production
//        sent general TRADING_MODE_SET items like this (Dec 28). The ingester decides, and never touches an account that isn't ours.
//      - another tenant: 200 { ok: true, ignored: 'tenant' }, nothing saved or processed (a 4xx only made the engine retry forever).
//      The tenant's shape (missing / null / blank / non-string / N chars mismatch), never its value, goes to webhook_log once a minute.
//   3. save it durably in pte_inbox (event_id unique). A repeat is answered 200 and adds no row. A failed save is 500 (the engine retries).
//   4. answer 200, then kick the ingester for that account (server/pte/ingest.js, lane 10), after the answer and outside it.
//      Journal events are applied only by the ingester in sequence; sequence-0 items (general TRADING_MODE_SET, RISK_FLAG,
//      DAILY_REPORT, PING) are handled from the inbox by the ingester as well. Nothing here changes an account.
// Not set up (no webhook secret or no tenant id) is 503: the engine retries and dead deliveries can be redriven from Back Office.
// Refusals go to webhook_log through hooks.refused (rate limited); saves log ids and event types only, never the body.
'use strict';
const H = require('../hooks');
const db = require('../db');

const PROVIDER = 'pte';
const TOLERANCE = 300;
const MAX_ID = 200;

// The saved secret(s) and tenant id, read even while the integration is switched off (a delivery can still arrive).
// webhookSecret is written by the server from PUT /v1/webhook or rotate-secret (lane 6 / 14), never typed. Replaceable in tests.
async function conf() {
  const c = await H.stored(PROVIDER);
  if (!c) return { secrets: [], tenantId: '' };
  return { secrets: [c.webhookSecret].filter((s) => typeof s === 'string' && s.length), tenantId: String(c.tenantId || '').trim() };
}

// The guide's verify(), on the exact bytes. Returns '' when it passes, otherwise the reason (for webhook_log, never sent back).
function verify(secrets, header, body, nowSec) {
  if (!secrets || !secrets.length) return 'not configured';
  if (typeof header !== 'string' || !header || !/^[\x00-\x7f]*$/.test(header)) return 'no signature';
  const fields = header.split(',').map((p) => { const s = p.trim(); const i = s.indexOf('='); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; });
  const times = fields.filter((f) => f[0] === 't').map((f) => f[1]);
  if (times.length !== 1 || !/^\d{1,12}$/.test(times[0])) return 'bad timestamp';
  const now = nowSec == null ? Date.now() / 1000 : nowSec;
  if (Math.abs(now - Number(times[0])) > TOLERANCE) return 'old timestamp';
  const signed = Buffer.concat([Buffer.from(times[0] + '.', 'utf8'), Buffer.isBuffer(body) ? body : Buffer.alloc(0)]);
  const sigs = fields.filter((f) => f[0] === 'v1').map((f) => f[1]);
  if (!sigs.length) return 'no signature';
  for (const secret of secrets) {
    const expected = H.hmac('sha256', secret, signed);
    for (const v of sigs) if (H.same(v, expected)) return '';
  }
  return 'bad signature';
}

// The tenant in a signed body -> { use: 'ours' | 'none' | 'other', shape }. The spec field is top-level tenantId; tenant_id and
// tenant are read only when tenantId is absent. shape describes the field for the log and never holds its value.
const TENANT_KEYS = ['tenantId', 'tenant_id', 'tenant'];
function tenantOf(ev, want) {
  const key = TENANT_KEYS.find((k) => Object.prototype.hasOwnProperty.call(ev, k));
  const v = key ? ev[key] : undefined;
  const where = key && key !== 'tenantId' ? key + ' ' : '';
  if (v === undefined) return { use: 'none', shape: 'missing' };
  if (v === null) return { use: 'none', shape: where + 'null' };
  if (typeof v === 'number' && Number.isFinite(v)) return String(v) === want ? { use: 'ours', shape: where + 'number' } : { use: 'other', shape: where + 'number mismatch' };
  if (typeof v !== 'string') return { use: 'other', shape: where + 'non-string (' + (Array.isArray(v) ? 'array' : typeof v) + ')' };
  const t = v.trim();
  if (!t) return { use: 'none', shape: where + 'blank, ' + v.length + ' chars' };
  if (t === want || t.toLowerCase() === want.toLowerCase()) return { use: 'ours', shape: where + t.length + ' chars' + (t === v ? '' : ', spaces trimmed') + (t === want ? '' : ', case differs') };
  return { use: 'other', shape: where + 'present, ' + t.length + ' chars, mismatch (ours ' + want.length + ')' };
}

// webhook_log notes about the tenant, at most one a minute per kind, with a count of the ones held back
const notes = {};
function note(kind, ok, detail) {
  const now = Date.now(); const n = notes[kind] || (notes[kind] = { at: 0, quiet: 0 });
  if (now - n.at < 60000) { n.quiet++; return Promise.resolve(); }
  const more = n.quiet; n.at = now; n.quiet = 0;
  return H.log(PROVIDER, kind, ok, detail + (more ? '; ' + more + ' more in the minute before' : '')).catch(() => {});
}

// Called after the 200 has gone out. The ingester (lane 10) exports kick({ accountId, eventId, type, sequence }); until it exists
// this does nothing (the inbox row waits for the ingester's own sweep). Replaceable in tests.
function kick(ev) {
  let I; try { I = require('./ingest'); } catch (e) { return; }
  if (I && typeof I.kick === 'function') return I.kick(ev);
}

async function hook(req, res) {
  const c = await module.exports.conf();
  if (!c.secrets.length || !c.tenantId) { await H.refused(PROVIDER, req, 'not configured'); return res.status(503).json({ ok: false, error: 'not configured' }); }
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const why = verify(c.secrets, req.headers['x-pte-signature'], raw);
  if (why) { await H.refused(PROVIDER, req, why); return res.status(400).json({ ok: false, error: 'bad signature' }); }
  let ev; try { ev = JSON.parse(raw.toString('utf8')); } catch (e) { ev = null; }
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) { await H.refused(PROVIDER, req, 'not json'); return res.status(400).json({ ok: false, error: 'not json' }); }
  const eventId = typeof ev.eventId === 'string' ? ev.eventId : '';
  const hdrId = String(req.headers['x-pte-event-id'] || '');
  if (!eventId || eventId.length > MAX_ID || hdrId !== eventId) { await H.refused(PROVIDER, req, 'event id mismatch'); return res.status(400).json({ ok: false, error: 'event id' }); }
  const type = typeof ev.type === 'string' ? ev.type.slice(0, 60) : '';
  const accountId = typeof ev.accountId === 'string' ? ev.accountId.slice(0, 100) : '';
  const seq = Number.isSafeInteger(ev.sequence) && ev.sequence >= 0 ? ev.sequence : null;
  const ten = tenantOf(ev, c.tenantId);
  const what = 'tenantId ' + ten.shape + '; type ' + (type || '?') + ', seq ' + (seq == null ? '?' : seq) + ', account ' + (accountId ? 'set' : 'empty');
  if (ten.use === 'other') { await note('tenant ignored', false, what + '; event ' + eventId.slice(0, 80)); return res.status(200).json({ ok: true, ignored: 'tenant' }); }
  if (ten.use === 'none') await note('tenant missing, saved', true, what);
  else if (/trimmed|case differs/.test(ten.shape)) await note('tenant normalised, saved', true, what);
  let row;
  try {
    row = await db.one('INSERT INTO pte_inbox(event_id, type, account_id, seq, body) VALUES($1,$2,$3,$4,$5) ON CONFLICT (event_id) DO NOTHING RETURNING id', [eventId, type, accountId, seq, JSON.stringify(ev)]);
  } catch (e) {
    console.error('pte hook save', type, (e && e.code) || (e && e.message));
    await H.log(PROVIDER, type || 'event', false, 'not saved: ' + String((e && e.code) || 'error').slice(0, 40) + ' ' + eventId.slice(0, 80));
    return res.status(500).json({ ok: false, error: 'not saved' });
  }
  if (!row) { await H.log(PROVIDER, 'repeat ignored', true, JSON.stringify({ event: eventId.slice(0, 80), type })); return res.status(200).json({ ok: true, repeat: true }); }
  res.status(200).json({ ok: true });
  H.log(PROVIDER, type || 'event', true, JSON.stringify({ event: eventId.slice(0, 80), account: accountId, seq })).catch(() => {});
  setImmediate(() => { try { Promise.resolve(module.exports.kick({ accountId, eventId, type, sequence: seq })).catch((e) => console.error('pte hook kick', e && e.message)); } catch (e) { console.error('pte hook kick', e && e.message); } });
}

module.exports = { hook, verify, conf, kick, tenantOf, TOLERANCE, _notes: notes };

// One person behind several sign-ups. Used by the per-trader caps (payments.checkCaps / checkLimits), the identity check approval
// (admin.js: a duplicate needs a second person; flows.js: a Sumsub pass that matches another sign-up waits for staff), the risk scan
// (riskscan.js: duplicate identity, hedging across linked accounts) and the payout review's evidence panel.
//
// Identity keys come from what the identity check read (users.kyc: name, dob, country, idType, idLast4), never from what the trader
// typed at sign-up:
//   n: the legal name, normalised (accents dropped, case and punctuation ignored, word order ignored) + date of birth
//   d: date of birth + the last 4 of the document number + document country (catches a respelled name on the same document)
// Two sign-ups share an identity when any key matches. A rejected identity check links nobody (its details were not accepted).
const db = require('./db');

const normName = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1).sort().join(' ');
const DOB = /^\d{4}-\d{2}-\d{2}$/;
function keysOf(k) {
  if (!k || typeof k !== 'object' || !DOB.test(String(k.dob || ''))) return [];
  const out = []; const n = normName(k.name); if (n && n.includes(' ')) out.push('n:' + n + '|' + k.dob);
  const l4 = String(k.idLast4 || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); const c = String(k.country || '').trim().toLowerCase();
  if (l4.length === 4 && c) out.push('d:' + k.dob + '|' + l4 + '|' + c);
  return out;
}
const WHY = { n: 'Same legal name and date of birth', d: 'Same document number (last 4), date of birth and country' };
const LINKS = ['submitted', 'verified'];
// The other sign-ups that share this user's identity: [{ id, tid, first, last, kyc_status, why: [..] }]. kyc: the details to match
// (defaults to the user's own). q: a transaction client.
async function matchesFor(userId, kyc, q) {
  q = q || db; if (!kyc) { const u = await q.one('SELECT kyc, kyc_status FROM users WHERE id=$1', [userId]); if (!u || u.kyc_status === 'rejected') return []; kyc = u.kyc; }
  const mine = keysOf(kyc); if (!mine.length) return [];
  const rows = await q.all("SELECT id, tid, first, last, kyc, kyc_status FROM users WHERE id <> $1 AND role = 'trader' AND kyc->>'dob' = $2 AND kyc_status = ANY($3)", [userId, kyc.dob, LINKS]);
  return rows.map((r) => { const ks = keysOf(r.kyc); const why = [...new Set(mine.filter((k) => ks.includes(k)).map((k) => WHY[k[0]]))]; return why.length ? { id: r.id, tid: r.tid, first: r.first, last: r.last, kyc_status: r.kyc_status, why } : null; }).filter(Boolean);
}
// This user and every sign-up that shares their identity (for caps counted per person)
async function personIds(userId, q) { const m = await matchesFor(userId, null, q).catch(() => []); return [+userId].concat(m.map((x) => x.id)); }
// The same sign-ups as personIds, for many users in two queries, and without hiding a failed query (the monthly payout limit fails
// closed): { uid: [uid, ...the sign-ups that share their identity] }. q: a transaction client.
async function personMap(userIds, q) {
  q = q || db; const ids = [...new Set((userIds || []).map(Number).filter((x) => Number.isInteger(x) && x > 0))]; const out = {}; ids.forEach((i) => { out[i] = [i]; });
  if (!ids.length) return out;
  const me = (await q.all('SELECT id, kyc, kyc_status FROM users WHERE id = ANY($1::int[])', [ids])).filter((u) => u.kyc_status !== 'rejected').map((u) => ({ id: u.id, ks: keysOf(u.kyc), dob: u.kyc && u.kyc.dob })).filter((u) => u.ks.length);
  if (!me.length) return out;
  const rows = (await q.all("SELECT id, kyc FROM users WHERE role = 'trader' AND kyc->>'dob' = ANY($1::text[]) AND kyc_status = ANY($2)", [[...new Set(me.map((u) => u.dob))], LINKS])).map((r) => ({ id: r.id, ks: keysOf(r.kyc) }));
  me.forEach((u) => rows.forEach((r) => { if (r.id !== u.id && u.ks.some((k) => r.ks.includes(k))) out[u.id].push(r.id); }));
  return out;
}

// Union-find over every trader's identity keys: { of: uid -> cluster id, members: cluster id -> [uid], why: cluster id -> Set } (scan)
function clusters(users) {
  const parent = {}; const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const owner = {}; const keyOf = {};
  users.forEach((u) => { if (!u || !u.kyc || u.kyc_status === 'rejected' || (u.kyc_status && !LINKS.includes(u.kyc_status))) return;
    const ks = keysOf(u.kyc); if (!ks.length) return; parent[u.id] = parent[u.id] || u.id; keyOf[u.id] = ks;
    ks.forEach((k) => { if (owner[k] === undefined) { owner[k] = u.id; return; } const a = find(owner[k]), b = find(u.id); if (a !== b) parent[b] = a; }); });
  const of = {}, members = {}; Object.keys(parent).forEach((x) => { const r = find(+x); of[x] = r; (members[r] = members[r] || []).push(+x); });
  // why two sign-ups of one cluster are linked directly (empty when only through a third sign-up)
  const reason = (a, b) => [...new Set((keyOf[a] || []).filter((k) => (keyOf[b] || []).includes(k)).map((k) => WHY[k[0]]))];
  return { of, members, reason };
}

// Every other trader tied to this one, and how: identity, device (fs_did), internet address (sign-ins, 90 days), card (processor
// fingerprint), payout wallet (keyed hash). [{ id, tid, first, last, why: [..] }]. For the payout review's evidence panel.
async function linksOf(userId) {
  const uid = +userId; const by = {}; const add = (id, why) => { if (!id || +id === uid) return; (by[id] = by[id] || new Set()).add(why); };
  (await matchesFor(uid).catch(() => [])).forEach((m) => m.why.forEach((w) => add(m.id, w)));
  const dids = ((await db.one('SELECT v FROM kv WHERE k=$1', ['did.' + uid])) || {}).v || [];
  if (Array.isArray(dids) && dids.length) (await db.all("SELECT substr(k, 5)::int id FROM kv WHERE k LIKE 'did.%' AND k <> $1 AND jsonb_typeof(v) = 'array' AND v ?| $2::text[]", ['did.' + uid, dids.map(String)])).forEach((r) => add(r.id, 'Same device'));
  (await db.all("SELECT DISTINCT s2.user_id id FROM sessions s1 JOIN sessions s2 ON s2.ip = s1.ip AND s2.user_id <> s1.user_id WHERE s1.user_id=$1 AND COALESCE(s1.ip,'') <> '' AND s1.ip !~ '^(127\\.|::1$|::ffff:127\\.)' AND s1.created_at > now() - interval '90 days' AND s2.created_at > now() - interval '90 days' LIMIT 50", [uid])).forEach((r) => add(r.id, 'Same internet address'));
  (await db.all("SELECT DISTINCT o2.user_id id FROM orders o1 JOIN orders o2 ON o2.meta->>'cardFp' = o1.meta->>'cardFp' AND o2.user_id <> o1.user_id WHERE o1.user_id=$1 AND o1.meta ? 'cardFp' LIMIT 50", [uid])).forEach((r) => add(r.id, 'Same card'));
  (await db.all('SELECT DISTINCT m2.user_id id FROM payout_methods m1 JOIN payout_methods m2 ON m2.dest_hash = m1.dest_hash AND m2.user_id <> m1.user_id WHERE m1.user_id=$1 AND m1.dest_hash IS NOT NULL LIMIT 50', [uid])).forEach((r) => add(r.id, 'Same payout wallet'));
  const ids = Object.keys(by).map(Number); if (!ids.length) return [];
  const us = await db.all('SELECT id, tid, first, last, role FROM users WHERE id = ANY($1::int[])', [ids]);
  return us.filter((u) => u.role === 'trader').map((u) => ({ id: u.id, tid: u.tid, first: u.first, last: u.last, why: [...by[u.id]] }));
}

module.exports = { normName, keysOf, matchesFor, personIds, personMap, clusters, linksOf, WHY };

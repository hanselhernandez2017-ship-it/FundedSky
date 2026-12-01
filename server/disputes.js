// Chargebacks: the evidence pack built on the server when a dispute opens, and the blocklist entries made after a lost or accepted one.
// Both follow Disputes > Settings (kv store.disputes.settings): autoEv (Build Evidence Packs Automatically) and cbBlock (Block the Card),
// on unless switched off.
const db = require('./db');
const core = require('./core');

const settings = async () => ((await db.one("SELECT v FROM kv WHERE k='store.disputes.settings'")) || {}).v || {};
const utc = (d) => (d ? new Date(d).toUTCString() : 'not recorded');
const money2 = (v) => '$' + Number(v || 0).toFixed(2);

// The evidence a processor asks for, from the order, the trader and what they used: terms accepted, identity check, logins after the
// purchase, trading on the accounts the order bought, and emails delivered. ev holds the five checks the drawer shows; text is the pack.
async function buildPack(d) {
  const o = d.order ? await db.one('SELECT * FROM orders WHERE code=$1', [d.order]) : null;
  const u = await db.one('SELECT id, tid, first, last, email, country, created_at, last_login, kyc_status, kyc, agreements FROM users WHERE id=$1', [d.user || (o && o.user_id)]);
  if (!u) return null;
  const since = o ? o.paid_at || o.created_at : null;
  const accts = o ? await core.accountsForOrder(o) : [];
  const ids = accts.map((a) => a.id);
  const acc = ids.length ? await db.all("SELECT a.id, a.kind, a.phase, a.balance::float balance, a.plan, a.size, (SELECT count(*)::int FROM trades t WHERE t.account_id=a.id) trades, (SELECT count(*)::int FROM days x WHERE x.account_id=a.id) days FROM accounts a WHERE a.id = ANY($1) ORDER BY a.created_at", [ids]) : [];
  const logins = since ? await db.all('SELECT created_at, ua FROM sessions WHERE user_id=$1 AND created_at > $2 ORDER BY created_at DESC LIMIT 20', [u.id, since]) : [];
  const emails = await db.all("SELECT created_at, subject, status FROM outbox WHERE lower(to_email)=lower($1) ORDER BY created_at DESC LIMIT 30", [u.email]);
  const sent = emails.filter((m) => m.status === 'sent');
  const ag = u.agreements || {}; const kyc = u.kyc || {};
  const ev = { terms: !!ag.terms, kyc: u.kyc_status === 'verified', logins: logins.length > 0 || !!(since && u.last_login && new Date(u.last_login) > new Date(since)), trades: acc.some((a) => a.trades > 0 || a.days > 0), emails: sent.length > 0 };
  const text = `Evidence for ${d.id}\nOrder ${d.order || 'not linked'}, ${money2(d.amount)}${o ? ', paid ' + utc(o.paid_at) + ' with ' + (o.pay_method || o.provider || 'unknown method') : ''}\n`
    + `Customer: ${u.first} ${u.last} <${u.email}> (${u.tid}), signed up ${utc(u.created_at)} from ${u.country || 'unknown country'}\n\n`
    + `Terms accepted: ${ag.terms ? utc(ag.terms) : 'not recorded'}${ag.refund ? '; Refund Policy accepted ' + utc(ag.refund) : ''}\n`
    + `Identity check: ${u.kyc_status || 'none'}${kyc.name ? ', ' + kyc.name : ''}${kyc.at ? ', ' + utc(kyc.at) : ''}\n`
    + `Logins after purchase: ${logins.length}${logins.length ? ', latest ' + utc(logins[0].created_at) : ''}${u.last_login ? '. Last login ' + utc(u.last_login) : ''}\n${logins.slice(0, 10).map((l) => `  ${utc(l.created_at)} ${String(l.ua || '').slice(0, 80)}`).join('\n')}\n\n`
    + `What was delivered:\n${acc.map((a) => `  ${a.id}: ${a.kind}, ${a.days} trading days, ${a.trades} trades, balance ${money2(a.balance)}, status ${a.phase}`).join('\n') || '  No account'}\n\n`
    + `Emails delivered:\n${sent.slice(0, 20).map((m) => `  ${utc(m.created_at)} ${m.subject}`).join('\n') || '  None recorded as delivered'}\n`;
  return { at: new Date().toISOString(), ev, text };
}
// Save a fresh pack on the dispute (kv dispute.<id>). The five checks only fill in what staff have not ticked or unticked themselves.
async function savePack(id, actorId) {
  const row = await db.one('SELECT v FROM kv WHERE k=$1', ['dispute.' + id]); if (!row) return null;
  const pack = await buildPack(row.v); if (!pack) return null;
  await db.q("UPDATE kv SET v = v || jsonb_build_object('pack', $2::jsonb), updated_at=now() WHERE k=$1", ['dispute.' + id, JSON.stringify(pack)]);
  await core.audit(actorId || null, 'dispute.pack', id, { auto: !actorId });
  return pack;
}
// On a new dispute: with Build Evidence Packs Automatically on, the pack is built and saved straight away
async function onOpened(id) {
  if ((await settings()).autoEv === false) return null;
  return savePack(id, null).catch((e) => { console.error('evidence pack', e.message); return null; });
}

const isPublicIp = (ip) => { const x = String(ip || '').replace(/^::ffff:/, ''); return !!x && !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|fc|fd|fe80)/i.test(x); };
// After a lost or accepted chargeback, with Block the Card on: the card (by the processor's fingerprint kept on the order, with its brand
// and last 4 for people to read) and the trader's email (no new sign-ups or purchases) go on the Blocklist (kv list.blocklist).
// The public IP of their latest sign-in is only flagged for review (type 'watch', kind 'ip'): an IP is often shared (an office, a
// mobile carrier, a VPN), so it never refuses anyone. The login itself is not banned: a ban needs two people (Users). Returns what was added.
async function blockAfter(d, actorId) {
  if ((await settings()).cbBlock === false) return { off: true };
  const o = d.order ? await db.one('SELECT id, code, user_id, pay_method, meta FROM orders WHERE code=$1', [d.order]) : null;
  const u = await db.one('SELECT id, email FROM users WHERE id=$1', [d.user || (o && o.user_id)]);
  if (!u) return { none: true };
  const ip = ((await db.one('SELECT ip FROM sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [u.id])) || {}).ip;
  const at = new Date().toISOString(); const why = `Chargeback ${d.id}${d.order ? ' on ' + d.order : ''}`; const by = 'Disputes (automatic)';
  const want = [];
  const fp = o && o.meta && o.meta.cardFp;
  if (fp) want.push({ type: 'card', value: o.pay_method || 'Card', fp, why, by, at });
  want.push({ type: 'email', value: String(u.email).toLowerCase(), why, by, at });
  if (isPublicIp(ip)) want.push({ type: 'watch', kind: 'ip', value: String(ip).replace(/^::ffff:/, ''), why, by, at });
  // one statement, under the row lock, so a list saved by someone else at the same moment is not overwritten
  const added = await db.tx(async (c) => {
    await c.q("INSERT INTO kv(k,v) VALUES('list.blocklist','[]'::jsonb) ON CONFLICT (k) DO NOTHING");
    const cur = ((await c.one("SELECT v FROM kv WHERE k='list.blocklist' FOR UPDATE")) || {}).v || [];
    const has = (x) => cur.some((y) => y && y.type === x.type && (x.fp ? y.fp === x.fp : String(y.value).toLowerCase() === String(x.value).toLowerCase()));
    const add = want.filter((x) => !has(x));
    if (add.length) await c.q("UPDATE kv SET v=$1, updated_at=now() WHERE k='list.blocklist'", [JSON.stringify(cur.concat(add))]);
    return add;
  });
  const res = { card: fp ? (o.pay_method || 'Card') : null, noCard: !fp, email: u.email, ip: isPublicIp(ip) ? String(ip).replace(/^::ffff:/, '') : null, added: added.length };
  await core.audit(actorId || null, 'list.blocklist', d.id, { auto: true, dispute: d.id, card: res.card, noCard: res.noCard, email: true, ipWatch: !!res.ip });
  return res;
}
// Is this card (hashed fingerprint) on the Blocklist? Used when a payment settles (payments.settle holds the order for review).
async function cardBlocked(c, fp) {
  if (!fp) return null;
  const bl = ((await (c || db).one("SELECT v FROM kv WHERE k='list.blocklist'")) || {}).v || [];
  return bl.find((x) => x && x.type === 'card' && x.fp && x.fp === fp) || null;
}

module.exports = { buildPack, savePack, onOpened, blockAfter, cardBlocked };

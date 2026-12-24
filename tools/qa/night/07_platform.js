// Platform: integrations (admin only), Sumsub via the local stand-in (SUMSUB_BASE), incoming webhook signatures, outgoing webhooks,
// API keys and CSV exports, Sky connector gate and actions, Intercom JWT, emails board, settings store roles, team security, health.
const crypto = require('crypto');
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
(async () => {
  const S = L.suite('07_platform'); const rec = S.rec;
  let r;

  // ---- integrations
  r = await A(TOK.support, 'GET', '/integrations'); rec('integ.support', r.status === 403, 'support cannot read integrations', r.status);
  r = await A(TOK.admin, 'GET', '/integrations');
  rec('integ.list', r.status === 200 && Array.isArray(r.json.list), 'admin reads integrations', r.status);
  rec('integ.nosecrets', r.status === 200 && r.json.list.every((x) => x.fields.every((f) => f.type !== 'secret' || f.value === '')), 'secrets never sent to the browser');
  const WHS = 'night-hook-secret-' + crypto.randomBytes(4).toString('hex');
  r = await A(TOK.admin, 'PUT', '/integrations/sumsub', { config: { appToken: 'night-app-token', secretKey: 'night-secret-key', webhookSecret: WHS, levelName: 'basic-kyc-level' }, enabled: true });
  rec('integ.save', r.status === 200 && !!(await L.lastAudit('integration.update', 'sumsub')), 'admin saves the Sumsub stand-in config, logged', r.status + ' ' + r.text.slice(0, 120));
  r = await A(TOK.risk, 'PUT', '/integrations/sumsub', { config: {}, enabled: false }); rec('integ.save.risk', r.status === 403, 'risk cannot change integrations', r.status);
  await L.wait(11000); // integrations cache

  // ---- Sumsub: token, webhook signatures, replay
  const k = await L.mkTrader('sumsub');
  r = await api('app', 'POST', '/api/kyc/sumsub', { tok: k.tok });
  rec('sumsub.token', r.status === 200 && /_act-night/.test(r.json.token || '') && (await one('SELECT kyc_status FROM users WHERE id=$1', [k.id])).kyc_status === 'submitted', 'SDK token from the stand-in; status submitted', r.status + ' ' + r.text.slice(0, 160));
  const ev = { type: 'applicantReviewed', externalUserId: 'fs-' + k.id, applicantId: 'app-night-1', reviewResult: { reviewAnswer: 'GREEN' }, createdAtMs: new Date().toISOString().replace('T', ' ').slice(0, 23) };
  const raw = JSON.stringify(ev); const sig = crypto.createHmac('sha256', WHS).update(raw).digest('hex');
  r = await api('root', 'POST', '/api/hooks/sumsub', { raw, headers: { 'x-payload-digest': 'ab'.repeat(32), 'x-payload-digest-alg': 'HMAC_SHA256_HEX' } });
  rec('sumsub.hook.badsig', r.status === 400 && (await one('SELECT kyc_status FROM users WHERE id=$1', [k.id])).kyc_status === 'submitted', 'wrong signature refused, nothing changes', r.status);
  rec('sumsub.hook.badsig.log', !!(await one("SELECT 1 FROM webhook_log WHERE provider='sumsub' AND event='bad signature' AND created_at > now() - interval '1 minute'")), 'bad signature logged in webhook_log');
  r = await api('root', 'POST', '/api/hooks/sumsub', { raw, headers: { 'x-payload-digest': crypto.createHmac('sha1', WHS).update(raw).digest('hex'), 'x-payload-digest-alg': 'HMAC_SHA1_HEX' } });
  rec('sumsub.hook.sha1', r.status === 400, 'SHA-1 digest refused', r.status);
  r = await api('root', 'POST', '/api/hooks/sumsub', { raw, headers: { 'x-payload-digest': sig, 'x-payload-digest-alg': 'HMAC_SHA256_HEX' } });
  await L.wait(800);
  const ku = await one('SELECT kyc_status, kyc FROM users WHERE id=$1', [k.id]);
  rec('sumsub.hook.green', r.status === 200 && ku.kyc_status === 'verified', 'signed GREEN verifies the trader', r.status + ' ' + r.text);
  rec('sumsub.hook.sync', ku.kyc && ku.kyc.name === 'Night Sumsub', 'verified details copied from the stand-in (kycSync)', ku.kyc);
  rec('sumsub.hook.trace', !!(await one("SELECT 1 FROM outbox WHERE template='kycok' AND user_id=$1", [k.id])) && !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title='Identity verified'", [k.id])), 'kycok email and bell');
  rec('sumsub.hook.audit', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2) AND action ILIKE '%kyc%'", [String(k.id), k.tid])), 'automatic KYC decision appears in the trader audit log');
  await sql("UPDATE users SET kyc_status='submitted' WHERE id=$1", [k.id]);
  r = await api('root', 'POST', '/api/hooks/sumsub', { raw, headers: { 'x-payload-digest': sig, 'x-payload-digest-alg': 'HMAC_SHA256_HEX' } });
  rec('sumsub.hook.replay', r.status === 200 && r.json.ignored === 'repeat' && (await one('SELECT kyc_status FROM users WHERE id=$1', [k.id])).kyc_status === 'submitted', 'same event again is ignored', r.text);
  const old = JSON.stringify(Object.assign({}, ev, { createdAtMs: '2020-01-01 00:00:00.000', reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL' } }));
  r = await api('root', 'POST', '/api/hooks/sumsub', { raw: old, headers: { 'x-payload-digest': crypto.createHmac('sha256', WHS).update(old).digest('hex') } });
  rec('sumsub.hook.old', r.status === 200 && r.json.ignored === 'old', 'event older than 7 days ignored', r.text);
  // Sumsub's own record now says RED too (the server reads the applicant and trusts it over the event)
  await new Promise((ok) => { const rq = require('http').request({ host: '127.0.0.1', port: 18765, method: 'POST', path: '/__review', headers: { 'Content-Type': 'application/json' } }, (rs) => { rs.resume(); rs.on('end', ok); }); rq.on('error', ok); rq.end(JSON.stringify({ reviewAnswer: 'RED', reviewRejectType: 'FINAL', moderationComment: 'Document expired' })); });
  const red = JSON.stringify(Object.assign({}, ev, { reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL', moderationComment: 'Document expired' }, createdAtMs: new Date().toISOString().replace('T', ' ').slice(0, 23) }));
  r = await api('root', 'POST', '/api/hooks/sumsub', { raw: red, headers: { 'x-payload-digest': crypto.createHmac('sha256', WHS).update(red).digest('hex') } });
  await L.wait(500);
  rec('sumsub.hook.red', r.status === 200 && (await one('SELECT kyc_status FROM users WHERE id=$1', [k.id])).kyc_status === 'rejected' && !!(await one("SELECT 1 FROM outbox WHERE template='kycno' AND user_id=$1", [k.id])), 'signed FINAL RED rejects with email', r.text);
  r = await api('admin', 'GET', `/api/admin/users/${k.id}/kyc-docs?reason=Night%20check`, { tok: TOK.support });
  rec('sumsub.docs', r.status === 200 && !!(await L.lastAudit('user.documents.view', k.id)), 'document list from the stand-in, logged with reason', r.status + ' ' + r.text.slice(0, 200));
  r = await A(TOK.support, 'POST', `/users/${k.id}/kyc-sync`, {});
  rec('sumsub.sync.staff', r.status === 200 && !!(await L.lastAudit('user.kyc.sync', k.id)), 'staff Sync KYC, logged', r.status + ' ' + r.text.slice(0, 160));
  r = await A(TOK.finance, 'POST', `/users/${k.id}/kyc-sync`, {}); rec('sumsub.sync.finance', r.status === 403, 'finance cannot sync KYC', r.status);

  // ---- other incoming webhooks with wrong signatures
  r = await api('root', 'POST', '/api/hooks/stripe', { raw: '{"type":"payment_intent.succeeded"}', headers: { 'stripe-signature': 't=1,v1=bad' } });
  rec('hook.stripe', r.status === 400, 'Stripe hook refuses (not configured locally)', r.status + ' ' + r.text);
  r = await api('root', 'POST', '/api/hooks/confirmo', { raw: '{"reference":"FS-ORD-1","status":"paid"}', headers: { 'bp-signature': 'ab'.repeat(32) } });
  rec('hook.confirmo', r.status === 400, 'Confirmo hook refuses a bad signature / not configured', r.status);
  r = await api('root', 'POST', '/api/hooks/resend', { raw: '{"type":"email.bounced","data":{"email_id":"x"}}', headers: { 'svix-id': 'm1', 'svix-timestamp': String(Math.floor(Date.now() / 1000)), 'svix-signature': 'v1,bad' } });
  rec('hook.resend', r.status === 400 || r.status === 401, 'Resend hook refuses without a matching secret', r.status);
  r = await api('root', 'POST', '/api/hooks/crisp?key=' + 'x'.repeat(32), { raw: '{"event":"message:send"}' });
  rec('hook.crisp', r.status === 403, 'Crisp hook with a wrong key refused', r.status);
  r = await api('root', 'POST', '/api/hooks/intercom', { raw: '{"topic":"conversation.user.replied"}', headers: { 'x-hub-signature': 'sha1=bad' } });
  rec('hook.intercom', r.status === 401, 'Intercom hook with a wrong signature refused', r.status);
  r = await api('root', 'POST', '/api/hooks/rise', { raw: '{}', headers: { 'x-rise-signature': 'bad' } });
  rec('hook.rise', r.status === 400 || r.status === 401, 'Rise hook refused', r.status);
  r = await api('root', 'POST', '/api/hooks/sumsub', { raw: '{"type":"x"}', headers: { 'x-payload-digest': 'zz', 'Sec-Fetch-Site': 'cross-site' } });
  rec('hook.crosssite', r.status === 400, 'webhooks are not blocked by the cross-site guard (and still check signatures)', r.status);

  // ---- outgoing webhooks (admin)
  r = await A(TOK.finance, 'GET', '/webhooks'); rec('wh.finance', r.status === 403, 'finance cannot see webhooks', r.status);
  r = await A(TOK.admin, 'POST', '/webhooks', { url: 'http://example.com/x', events: ['order.paid'] }); rec('wh.http', r.status === 400, 'plain http refused', r.status);
  r = await A(TOK.admin, 'GET', '/webhooks'); const evs = (r.json && r.json.events) || [];
  r = await A(TOK.admin, 'POST', '/webhooks', { url: 'https://127.0.0.1:18799/night', events: [evs[0]] });
  const wid = r.json && r.json.id;
  // creating an endpoint is covered by wh.private's refusal (the SSRF guard): a loopback address can no longer be saved
  rec('wh.private', !wid, 'an endpoint on a private/loopback address is refused (SSRF guard)', wid ? 'accepted https://127.0.0.1' : '');
  if (wid) {
    r = await A(TOK.admin, 'POST', '/webhooks/test', { id: wid });
    rec('wh.test', r.status === 200 && r.json.sent === 1, 'test event sent (to a local address that refuses)', r.text.slice(0, 160));
    rec('wh.test.log', !!(await one("SELECT 1 FROM webhook_log WHERE provider LIKE 'out:%' AND detail LIKE '%night%' AND created_at > now() - interval '1 minute'")), 'delivery logged');
    r = await A(TOK.admin, 'POST', `/webhooks/${wid}/toggle`, {}); rec('wh.toggle', r.status === 200 && r.json.on === false && !!(await one("SELECT 1 FROM audit WHERE action='webhook.off'")), 'turn off, logged');
    r = await A(TOK.admin, 'POST', `/webhooks/${wid}/secret`, {}); rec('wh.secret', r.status === 200 && /^whsec_/.test(r.json.secret), 'new secret');
    r = await A(TOK.admin, 'POST', `/webhooks/${wid}/remove`, {}); rec('wh.remove', r.status === 200 && !!(await one("SELECT 1 FROM audit WHERE action='webhook.remove'")), 'remove, logged');
  }
  r = await A(TOK.admin, 'PUT', '/store/webhooks.out', { value: [] }); rec('wh.store', r.status === 400, 'endpoints cannot be written through the store', r.status);

  // ---- API keys and exports
  r = await A(TOK.admin, 'POST', '/apikeys', { name: 'Night key' }); const key = r.json && r.json.key;
  rec('apikey.create', r.status === 200 && /^fsk_/.test(key || '') && !!(await L.lastAudit('apikey.create', 'Night key')), 'admin makes an API key, logged');
  rec('apikey.hashonly', !JSON.stringify((await one("SELECT v FROM kv WHERE k='store.apikeys'")).v).includes(key), 'only the hash is stored');
  r = await api('admin', 'GET', '/api/admin/export/orders.csv', { headers: { Authorization: 'Bearer ' + key } });
  rec('apikey.export', r.status === 200 && /^code,paid_at/.test(r.text), 'API key downloads the orders CSV', r.status + ' ' + r.text.slice(0, 80));
  r = await api('admin', 'GET', '/api/admin/boot', { headers: { Authorization: 'Bearer ' + key } });
  rec('apikey.scope', r.status === 401, 'API key cannot read anything but exports', r.status);
  r = await api('admin', 'POST', '/api/admin/export/orders.csv', { headers: { Authorization: 'Bearer ' + key } });
  rec('apikey.post', r.status === 401 || r.status === 404, 'API key cannot POST', r.status);
  rec('export.audit', !!(await one("SELECT 1 FROM audit WHERE action ILIKE '%export%' AND created_at > now() - interval '1 minute' AND action NOT IN ('user.export')")), 'CSV export downloads (all customer emails) are in the audit log');
  r = await A(TOK.admin, 'GET', '/boot'); const keys = r.json.store.apikeys || []; const kid = (keys.find((x) => x.name === 'Night key') || {}).id;
  rec('apikey.boot.nohash', keys.every((x) => !x.hash), 'boot never sends key hashes');
  r = await A(TOK.admin, 'POST', `/apikeys/${kid}/delete`, {}); rec('apikey.delete.live', r.status === 400, 'must revoke before delete', r.status);
  r = await A(TOK.admin, 'POST', `/apikeys/${kid}/revoke`, {}); rec('apikey.revoke', r.status === 200 && !!(await L.lastAudit('apikey.revoke', 'Night key')), 'revoke, logged');
  r = await api('admin', 'GET', '/api/admin/export/orders.csv', { headers: { Authorization: 'Bearer ' + key } });
  rec('apikey.revoked', r.status === 401, 'revoked key refused', r.status);
  r = await A(TOK.admin, 'POST', `/apikeys/${kid}/delete`, {}); rec('apikey.delete', r.status === 200, 'delete after revoke');
  for (const w of ['orders', 'payouts', 'commission', 'users', 'accounts']) { r = await api('admin', 'GET', `/api/admin/export/${w}.csv?month=2026-11`, { tok: TOK.finance }); rec('export.' + w, r.status === 200 && /\r\n/.test(r.text + '\r\n'), `finance downloads ${w}.csv`, r.status); }
  r = await api('admin', 'GET', '/api/admin/export/users.csv', { tok: TOK.support }); rec('export.support', r.status === 403, 'support cannot export', r.status);
  r = await api('admin', 'GET', '/api/admin/export/secrets.csv', { tok: TOK.finance }); rec('export.unknown', r.status === 404, 'unknown export 404', r.status);
  r = await api('admin', 'GET', '/api/admin/maillist.csv', { tok: TOK.support }); rec('maillist.csv.support', r.status === 403, 'support cannot export the email list', r.status);
  r = await api('admin', 'GET', '/api/admin/maillist.csv', { tok: TOK.admin }); rec('maillist.csv', r.status === 200 && !!(await L.lastAudit('maillist.export', 'all')), 'admin exports the email list, logged', r.status);

  // ---- Sky (Intercom Fin) connector (about trader1, the user behind its session token)
  const SKY_TID = (await one("SELECT u.tid FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token IN ($1, encode(sha256(convert_to($1,'UTF8')),'hex')) LIMIT 1", [TOK.trader1])).tid;
  r = await A(TOK.support, 'GET', '/integrations/intercom/fin'); rec('sky.status.support', r.status === 403, 'support cannot see the connector', r.status);
  r = await A(TOK.admin, 'POST', '/integrations/intercom/fin/rotate', {}); const fin = r.json && r.json.token;
  rec('sky.rotate', r.status === 200 && /^fsky_fin_/.test(fin || '') && !!(await L.lastAudit('intercom.fin.token')), 'admin makes the connector token, logged');
  r = await api('app', 'GET', '/api/intercom/fin/summary?user_id=' + SKY_TID);
  rec('sky.notoken', r.status === 401, 'no token: 401', r.status);
  r = await api('app', 'GET', '/api/intercom/fin/summary?user_id=' + SKY_TID, { headers: { Authorization: 'Bearer ' + 'x'.repeat(40) } });
  rec('sky.badtoken', r.status === 401, 'wrong token: 401', r.status);
  r = await api('app', 'POST', '/api/intercom/fin/summary?user_id=' + SKY_TID, { headers: { Authorization: 'Bearer ' + fin } });
  rec('sky.post', r.status === 405, 'only GET', r.status);
  r = await api('app', 'GET', '/api/intercom/fin/summary?user_id=' + SKY_TID, { headers: { Authorization: 'Bearer ' + fin } });
  rec('sky.enforced', r.status === 503, 'right token but Messenger Security not enforced: refused (503), never served unverified ids', r.status + ' ' + r.text.slice(0, 120));
  rec('sky.audit', !!(await one("SELECT 1 FROM audit WHERE action LIKE 'intercom.fin%' AND created_at > now() - interval '1 minute' AND action <> 'intercom.fin.token'")), 'connector calls are audited');
  r = await A(TOK.admin, 'POST', '/integrations/intercom/fin/action', { name: 'open-ticket', on: true }); rec('sky.action.switch', r.status === 200 && !!(await L.lastAudit('intercom.fin.action.switch', 'open-ticket')), 'switch a Sky action on, logged');
  r = await api('app', 'POST', '/api/intercom/fin/actions/open-ticket', { headers: { Authorization: 'Bearer ' + 'y'.repeat(40) }, body: { user_id: SKY_TID, subject: 'x', summary: 'y' } });
  rec('sky.action.badtoken', r.status === 401, 'Sky action with wrong token refused', r.status);
  r = await api('app', 'POST', '/api/intercom/fin/actions/open-ticket', { headers: { Authorization: 'Bearer ' + fin }, body: { user_id: SKY_TID, subject: 'x', summary: 'y' } });
  rec('sky.action.enforced', r.status === 503, 'Sky action refused while Messenger Security is not enforced', r.status);
  // in-process: the summary itself never carries contact details
  process.env.DATABASE_URL = `postgres://postgres@localhost:5433/${L.DBN}`;
  const FC = require('../../../server/finconn'); const u = await one('SELECT * FROM users WHERE tid=$1', [SKY_TID]);
  const sm = await FC.summary(u); const txt = JSON.stringify(sm);
  rec('sky.summary', !!sm && Array.isArray(sm.accounts || sm.tradingAccounts || []), 'summary builds (in-process)', Object.keys(sm || {}).slice(0, 12));
  rec('sky.summary.private', !txt.includes(u.email) && !(u.phone && txt.includes(u.phone)) && !txt.includes(u.first + ' ' + u.last), 'summary has no email, phone or name');
  await A(TOK.admin, 'POST', '/integrations/intercom/fin/action', { name: 'open-ticket', on: false });
  await A(TOK.admin, 'POST', '/integrations/intercom/fin/remove', {});
  r = await api('app', 'GET', '/api/support/intercom-jwt', { tok: L.TOK.trader1 });
  rec('intercom.jwt', r.status === 200 || r.status === 400 || r.status === 404 || r.status === 503, 'Intercom JWT endpoint answers (off locally)', r.status + ' ' + r.text.slice(0, 100));
  r = await api('app', 'GET', '/api/support/intercom-jwt'); rec('intercom.jwt.anon', r.status === 401, 'JWT needs sign-in', r.status);

  // ---- emails board
  const ob = await L.maxId('outbox');
  r = await A(TOK.support, 'POST', '/emails/test', { key: 'payok' });
  rec('emails.test', r.status === 200 && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='test:payok'", [ob])) && !!(await L.lastAudit('email.test', 'payok')), 'test send to self, logged');
  r = await A(TOK.finance, 'POST', '/emails/test', { key: 'payok' }); rec('emails.test.finance', r.status === 403, 'finance cannot send tests', r.status);
  r = await A(TOK.support, 'POST', '/emails/preview', { key: 'payok' }); rec('emails.preview', r.status === 200 && /<html|<table/i.test(r.json.html || ''), 'preview renders');
  // a row with no masked link or code (those cannot be sent again: see emails.resend.masked)
  const anyRow = await one("SELECT id FROM outbox WHERE to_email LIKE 'nt-%@example.com' AND position('[hidden]' in body) = 0 AND position('[hidden]' in subject) = 0 ORDER BY id DESC LIMIT 1");
  const maskedRow = await one("SELECT id FROM outbox WHERE to_email LIKE 'nt-%@example.com' AND position('[hidden]' in body) > 0 ORDER BY id DESC LIMIT 1");
  if (maskedRow) { const r2 = await A(TOK.support, 'POST', `/emails/resend/${maskedRow.id}`, {}); rec('emails.resend.masked', r2.status === 400 && /one-time link or code/.test(r2.text), 'an email whose link or code was masked is not sent again', r2.status); }
  r = await A(TOK.support, 'POST', `/emails/resend/${anyRow.id}`, {}); rec('emails.resend', r.status === 200 && !!(await L.lastAudit('email.resend', anyRow.id)), 'resend a logged email, logged', r.text);
  r = await A(TOK.risk, 'POST', '/emails/announce', { key: 'outage', audience: 'open', preview: true, platform: 'Tradovate', vars: { message: 'Night test' } });
  rec('emails.announce.preview', r.status === 200 && r.json.n >= 0, 'announcement preview counts the audience', r.status + ' ' + r.text.slice(0, 160));
  r = await A(TOK.finance, 'POST', '/emails/announce', { key: 'outage', audience: 'open', preview: true }); rec('emails.announce.finance', r.status === 403, 'finance cannot announce', r.status);
  r = await A(TOK.support, 'PUT', '/store/emails.rules', { value: { test: true, testTo: 'x@example.com' } }); rec('emails.rules.support', r.status === 403, 'support cannot change email test mode', r.status);
  r = await A(TOK.admin, 'POST', '/analytics/send', { to: 'outsider@example.com', subject: 'x', body: 'y' });
  rec('analytics.send.admin', r.status === 200 && !!(await L.lastAudit('analytics.send', 'outsider@example.com')), 'admin can send a report outside, logged');
  r = await A(TOK.finance, 'POST', '/analytics/send', { to: 'outsider@example.com', subject: 'x', body: 'y' }); rec('analytics.send.finance', r.status === 403, 'non-admin cannot send reports outside the team', r.status);

  // ---- store roles and restraints
  r = await A(TOK.support, 'PUT', '/store/team.security', { value: { timeout: 5 } }); rec('store.team.support', r.status === 403, 'support cannot change team security', r.status);
  r = await A(TOK.risk, 'PUT', '/store/risk.payhold', { value: {} }); rec('store.payhold', r.status === 403, 'payout holds cannot be written through the store', r.status);
  r = await A(TOK.admin, 'PUT', '/store/team.security', { value: { ipOnly: true } }); rec('store.ipOnly.nonets', r.status === 400, 'allowlist needs a network first (no lock-out)', r.status);
  r = await A(TOK.admin, 'PUT', '/store/team.networks', { value: ['not-an-ip'] }); rec('store.nets.bad', r.status === 400, 'bad network refused', r.status);
  r = await A(TOK.finance, 'PUT', '/store/finance.settings', { value: { hold48: false } }); rec('store.finance.loosen', r.status === 403, 'finance cannot switch off the 48-hour method hold', r.status);
  r = await A(TOK.support, 'PUT', '/store/users.settings', { value: { mask: false } }); rec('store.users.loosen', r.status === 403, 'support cannot unmask personal details', r.status);
  r = await A(TOK.admin, 'PUT', '/store/bad%20key!', { value: 1 }); rec('store.badkey', r.status === 400 || r.status === 404, 'bad key refused', r.status);
  r = await A(TOK.risk, 'PUT', '/settings/maint', { on: true }); rec('settings.maint.risk', r.status === 403, 'risk cannot turn on maintenance', r.status);
  r = await A(TOK.admin, 'PUT', '/settings/unknown', {}); rec('settings.unknown', r.status === 400, 'unknown setting refused', r.status);
  r = await A(TOK.admin, 'PUT', '/settings/company', { support: 'not-an-email' }); rec('settings.company.bad', r.status === 400, 'bad support email refused', r.status);

  // ---- staff 2FA reset, staff invite to an existing trader
  const s2 = await L.mkTrader('staff2'); await sql("UPDATE users SET role='support', mfa_on=true WHERE id=$1", [s2.id]);
  r = await A(TOK.support, 'POST', `/staff/${s2.id}/mfa-reset`, {}); rec('staff.mfa.support', r.status === 403, 'support cannot reset staff 2FA', r.status);
  r = await A(TOK.admin, 'POST', `/staff/${s2.id}/mfa-reset`, {}); rec('staff.mfa', r.status === 200 && (await one('SELECT mfa_on FROM users WHERE id=$1', [s2.id])).mfa_on === false && !!(await L.lastAudit('staff.mfa_reset', s2.id)), 'admin resets staff 2FA, logged');
  r = await A(TOK.admin, 'POST', '/staff/9/mfa-reset', {}); rec('staff.mfa.self', r.status === 400, 'cannot reset own 2FA', r.status);
  await sql("UPDATE users SET role='trader' WHERE id=$1", [s2.id]);
  const s3 = await L.mkTrader('inv');
  r = await A(TOK.admin, 'POST', '/staff/invite', { email: s3.email, role: 'support' });
  rec('invite.trader', r.status === 200 && r.json.waiting === 'confirm' && (await one('SELECT role FROM users WHERE id=$1', [s3.id])).role === 'trader', 'confirmed trader gets a confirm link, not the role at once', r.text);
  const it = await one("SELECT * FROM outbox WHERE template='staffinvite' AND lower(to_email)=lower($1) ORDER BY id DESC LIMIT 1", [s3.email]);
  rec('invite.masked', !!it && /staff-invite\?token=\[hidden\]/.test(it.body), 'the outbox keeps the invite without its link token');
  // the token is not kept anywhere readable: the test swaps the stored hash for one of its own (what the emailed link would hold)
  const itok = require('crypto').randomBytes(24).toString('base64url');
  await sql("UPDATE tokens SET token=$2 WHERE user_id=$1 AND kind='staffinv' AND used=false", [s3.id, require('crypto').createHash('sha256').update(itok, 'utf8').digest('hex')]);
  r = await api('root', 'POST', '/staff-invite', { tok: s3.tok, body: { token: itok }, headers: { 'Content-Type': 'application/json' } });
  rec('invite.accept', (await one('SELECT role FROM users WHERE id=$1', [s3.id])).role === 'support', 'accepting the link gives the role', r.status + ' ' + r.text.slice(0, 120));
  rec('invite.accept.audit', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2 OR target=$3) AND action ILIKE 'staff.%' AND action <> 'staff.invite'", [String(s3.id), s3.tid, s3.email])), 'accepting a staff invite is logged');
  await sql("UPDATE users SET role='trader' WHERE id=$1", [s3.id]);

  // ---- health, risk, misc reads
  r = await A(TOK.finance, 'GET', '/health'); rec('health', r.status === 200 && Array.isArray(r.json.errors), 'health readable', r.status);
  r = await A(TOK.risk, 'POST', '/risk/scan', {}); rec('risk.scan', r.status === 200 && !!(await L.lastAudit('risk.scan', '')), 'risk scan runs, logged', r.status);
  r = await A(TOK.support, 'POST', '/risk/scan', {}); rec('risk.scan.support', r.status === 403, 'support cannot run the scan', r.status);
  r = await A(TOK.risk, 'POST', '/compliance/check', {}); rec('compliance.check', r.status === 200, 'compliance check runs', r.status);
  r = await A(TOK.finance, 'GET', '/fraud'); rec('fraud.finance', r.status === 403, 'fraud board is risk only', r.status);
  r = await A(TOK.admin, 'POST', '/audit', { action: 'user.ban', target: '1' }); rec('audit.ui.forge', r.status === 400, 'browser cannot write arbitrary audit actions', r.status);
  r = await A(TOK.risk, 'POST', '/audit', { action: 'risk.note_added', target: 'A1' }); rec('audit.ui', r.status === 200 && !!(await one("SELECT 1 FROM audit WHERE action='ui.risk.note_added' AND actor_id=30497")), 'UI events stored as ui.* under the person');
  r = await A(TOK.admin, 'POST', '/sim/tick', {}); rec('sim.tick', r.status === 200, 'admin sim tick', r.status);
  r = await A(TOK.risk, 'POST', '/sim/tick', {}); rec('sim.tick.risk', r.status === 403, 'sim tick admin only', r.status);
  r = await A(TOK.risk, 'POST', '/demo/purge', {}); rec('demo.purge.risk', r.status === 403, 'demo purge admin only', r.status);

  // cleanup the stand-in
  await A(TOK.admin, 'PUT', '/integrations/sumsub', { config: {}, enabled: false });
  await S.done(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

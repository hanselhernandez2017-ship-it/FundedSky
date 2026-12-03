// Back office › Users: notes, lock/unlock, ban/unban (two people), KYC, credits, details, sign-out, reset link, notice, tax,
// 2FA reset, reveal, export, anonymize, roles, invites, coupons, broadcast. Each: did it happen, and is it in the trail staff read.
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
(async () => {
  const S = L.suite('02_users'); const rec = S.rec;
  const extraAudit = async (uid, action) => { const r = await A(TOK.admin, 'GET', `/users/${uid}/extra`); return { r, hit: r.json && (r.json.audit || []).find((x) => x.action === action) }; };

  const t = await L.mkTrader('users');
  const b = await L.buy(t.tok, [{ plan: 'essential', size: 50000, platform: 'Tradovate', addons: [], qty: 1 }]);
  const acct = b.accounts[0];
  rec('users.setup', !!acct, 'test trader with one evaluation', b.err || b.code);

  // ---- notes
  let r = await A(TOK.support, 'POST', `/users/${t.id}/note`, { body: 'Night test note: called the trader.' });
  const notes = (await one('SELECT v FROM kv WHERE k=$1', ['note.user.' + t.id])) || { v: [] };
  rec('users.note.add', r.status === 200 && notes.v.some((n) => /Night test note/.test(n.body)), 'support adds a staff note', r.status + ' ' + r.text);
  let ea = await extraAudit(t.id, 'user.note');
  rec('users.note.audit.visible', !!ea.hit && (ea.r.json.notes || []).some((n) => /Night test note/.test(n.body)), 'note and its audit entry show on the profile (GET /users/:id/extra)');
  const at = notes.v[notes.v.length - 1].at;
  r = await api('admin', 'DELETE', `/api/admin/users/${t.id}/note`, { tok: TOK.risk, body: { at } });
  rec('users.note.delete.other', r.status === 403, 'someone else cannot delete the note', r.status);
  r = await api('admin', 'DELETE', `/api/admin/users/${t.id}/note`, { tok: TOK.support, body: { at } });
  rec('users.note.delete', r.status === 200 && !(await one('SELECT 1 FROM kv WHERE k=$1', ['note.user.' + t.id])) && !!(await L.lastAudit('user.note.delete', t.id)), 'author deletes the note, logged');
  r = await A(TOK.support, 'POST', '/users/999999999/note', { body: 'ghost' });
  rec('users.note.nouser', r.status === 404, 'a note on a user that does not exist is refused', r.status + ' ' + r.text);
  await sql("DELETE FROM kv WHERE k='note.user.999999999'");

  // ---- lock (suspend) / unlock
  const ob = await L.maxId('outbox'); const nb = await L.maxId('notifications');
  r = await A(TOK.support, 'POST', `/users/${t.id}`, { status: 'suspended', reason: 'Night test lock' });
  let u = await one('SELECT status FROM users WHERE id=$1', [t.id]);
  rec('users.lock', r.status === 200 && u.status === 'suspended', 'support locks a trader', r.status + ' ' + r.text);
  rec('users.lock.sessions', !(await one('SELECT 1 FROM sessions WHERE user_id=$1', [t.id])), 'lock ends the trader sessions');
  await L.wait(500);
  rec('users.lock.email', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='suspended'", [ob, t.id])), 'lock email written');
  rec('users.lock.note', ((await one('SELECT v FROM kv WHERE k=$1', ['note.user.' + t.id])) || { v: [] }).v.some((n) => /Locked: Night test lock/.test(n.body)), 'lock reason saved as staff note');
  ea = await extraAudit(t.id, 'user.update'); rec('users.lock.audit', !!ea.hit && ea.hit.meta.status === 'suspended', 'lock is in the profile audit');
  const tokS = await L.mkSession(t.id);
  r = await api('app', 'POST', '/api/orders', { tok: tokS, body: { items: [{ plan: 'essential', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }] } });
  rec('users.lock.nobuy', r.status === 403, 'locked trader cannot buy', r.status);
  r = await api('app', 'GET', '/api/trader/boot', { tok: tokS });
  rec('users.lock.read', r.status === 200, 'locked trader can still read the dashboard (as designed)', r.status);
  r = await A(TOK.finance, 'POST', `/users/${t.id}`, { status: 'active' });
  rec('users.unlock.finance', r.status === 403, 'finance cannot unlock', r.status);
  r = await A(TOK.support, 'POST', `/users/${t.id}`, { status: 'active', reason: 'review done' });
  u = await one('SELECT status FROM users WHERE id=$1', [t.id]);
  await L.wait(500);
  rec('users.unlock', r.status === 200 && u.status === 'active' && !!(await one("SELECT 1 FROM notifications WHERE id>$1 AND user_id=$2 AND title ILIKE '%unlocked%'", [nb, t.id])) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='unlocked'", [ob, t.id])), 'unlock: status, bell and email');

  // ---- ban (second person)
  const pend0 = await one("SELECT v FROM kv WHERE k='approvals.pending'");
  r = await A(TOK.support, 'POST', `/users/${t.id}`, { status: 'banned', reason: 'Night test ban' });
  u = await one('SELECT status FROM users WHERE id=$1', [t.id]);
  rec('users.ban.request', r.status === 200 && r.json && r.json.second === true && u.status === 'active', 'ban waits for a second person', r.text);
  rec('users.ban.request.audit', !!(await L.lastAudit('approval.request', 'ban:' + t.id)), 'approval request logged');
  ea = await extraAudit(t.id, 'approval.request'); rec('users.ban.request.visible', !!ea.hit, 'waiting ban shows on the profile log');
  r = await A(TOK.support, 'POST', `/approvals/${encodeURIComponent('ban:' + t.id)}/approve`, {});
  rec('users.ban.self', r.status === 400, 'the asker cannot approve their own ban', r.status);
  r = await A(TOK.finance, 'POST', `/approvals/${encodeURIComponent('ban:' + t.id)}/approve`, {});
  rec('users.ban.finance', r.status === 403, 'finance cannot approve a ban', r.status);
  const ob2 = await L.maxId('outbox');
  r = await A(TOK.risk, 'POST', `/approvals/${encodeURIComponent('ban:' + t.id)}/approve`, {});
  u = await one('SELECT status FROM users WHERE id=$1', [t.id]); const ac = await one('SELECT phase, breach_reason FROM accounts WHERE id=$1', [acct]);
  rec('users.ban', r.status === 200 && u.status === 'banned', 'risk approves: trader banned', r.status + ' ' + r.text);
  rec('users.ban.accounts', ac.phase === 'closed', 'ban closes open accounts', ac);
  await L.wait(500);
  rec('users.ban.email', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='banned'", [ob2, t.id])), 'ban email written');
  rec('users.ban.note', ((await one('SELECT v FROM kv WHERE k=$1', ['note.user.' + t.id])) || { v: [] }).v.some((n) => /Banned: Night test ban/.test(n.body)), 'ban note keeps the first person reason');
  rec('users.ban.audit', !!(await L.lastAudit('approval.approve', 'ban:' + t.id)) && !!(await one("SELECT 1 FROM audit WHERE action='user.update' AND target=$1 AND meta->>'status'='banned'", [t.tid])), 'ban and approval both logged');
  rec('users.ban.queue', !((await one("SELECT v FROM kv WHERE k='approvals.pending'")) || { v: {} }).v['ban:' + t.id], 'request left the queue');
  r = await A(TOK.support, 'POST', `/users/${t.id}`, { status: 'active', reason: 'mistake' });
  rec('users.unban.request', r.json && r.json.second === true, 'unban also waits for a second person', r.text);
  r = await A(TOK.risk, 'POST', `/approvals/${encodeURIComponent('unban:' + t.id)}/reject`, {});
  rec('users.unban.reject', r.status === 200 && !!(await L.lastAudit('approval.reject', 'unban:' + t.id)) && (await one('SELECT status FROM users WHERE id=$1', [t.id])).status === 'banned', 'second person declines: nothing changes, logged');

  // ban with an open payout on a funded account: what happens to the payout
  const f = await L.mkTrader('banpay', { kyc: 'verified' });
  const fb = await L.buy(f.tok, [{ plan: 'instant', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }]); const fa = fb.accounts[0];
  await sql("UPDATE accounts SET balance=start_bal+3000, cycle_win_days=10, days_traded=10, cycle_best=400 WHERE id=$1", [fa]);
  await sql("UPDATE users SET tax_status='on_file' WHERE id=$1", [f.id]);
  await sql("INSERT INTO payout_methods(user_id,rail,label,is_default,unlock_at) VALUES($1,'Rise','Rise · ni•••@example.com',true,now()-interval '1 day')", [f.id]);
  const pm = await one('SELECT id FROM payout_methods WHERE user_id=$1', [f.id]);
  r = await api('app', 'POST', '/api/payouts', { tok: f.tok, body: { account: fa, method: pm.id } });
  const pcode = r.json && r.json.code;
  rec('users.banpay.setup', !!pcode, 'funded trader with a requested payout', r.text);
  if (pcode) {
    await A(TOK.support, 'POST', `/users/${f.id}`, { status: 'banned', reason: 'Night ban with payout' });
    await A(TOK.risk, 'POST', `/approvals/${encodeURIComponent('ban:' + f.id)}/approve`, {});
    const po = await one('SELECT status FROM payouts WHERE code=$1', [pcode]);
    rec('users.ban.payout', po.status !== 'requested', 'ban settles (denies) the open payout on the accounts it closes', po);
  }

  // ---- KYC
  const k = await L.mkTrader('kyc');
  r = await api('app', 'POST', '/api/kyc', { tok: k.tok, body: { name: 'Night Kyc', dob: '1990-02-03', country: 'United States', idType: 'Passport', idNumber: 'X1234567' } });
  rec('kyc.submit', r.status === 200 && (await one('SELECT kyc_status FROM users WHERE id=$1', [k.id])).kyc_status === 'submitted', 'trader submits identity details', r.status + ' ' + r.text);
  rec('kyc.submit.trace', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2) AND action ILIKE '%kyc%'", [String(k.id), k.tid])), 'identity submission leaves an audit/trace entry');
  r = await api('app', 'POST', '/api/kyc', { tok: k.tok, body: { name: 'Night Kyc', dob: '1990-02-03', country: 'United States', idType: 'Passport', idNumber: 'X1234567' } });
  rec('kyc.submit.twice', r.status === 400, 'second submission while in review refused', r.status);
  r = await A(TOK.finance, 'POST', `/users/${k.id}`, { kyc_status: 'verified' });
  rec('kyc.approve.finance', r.status === 403, 'finance cannot approve KYC', r.status);
  r = await A(TOK.support, 'POST', `/users/${k.id}`, { kyc_status: 'verified' });
  rec('kyc.approve.request', r.json && r.json.second === true, 'manual KYC approval waits for a second person', r.text);
  const ob3 = await L.maxId('outbox');
  r = await A(TOK.risk, 'POST', `/approvals/${encodeURIComponent('kycok:' + k.id)}/approve`, {});
  await L.wait(500);
  rec('kyc.approve', r.status === 200 && (await one('SELECT kyc_status FROM users WHERE id=$1', [k.id])).kyc_status === 'verified', 'second person approves: verified', r.text);
  rec('kyc.approve.email', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='kycok'", [ob3, k.id])), 'kycok email');
  rec('kyc.approve.bell', !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title='Identity verified'", [k.id])), 'identity verified bell');
  ea = await extraAudit(k.id, 'user.update'); rec('kyc.approve.audit', !!ea.hit && ea.hit.meta.kyc_status === 'verified', 'KYC approval in profile audit');
  const k2 = await L.mkTrader('kycno');
  await api('app', 'POST', '/api/kyc', { tok: k2.tok, body: { name: 'Night Kycno', dob: '1991-02-03', country: 'Canada', idType: 'Passport', idNumber: 'Z7654321' } });
  r = await A(TOK.support, 'POST', `/users/${k2.id}`, { kyc_status: 'rejected' });
  rec('kyc.reject.noreason', r.status === 400, 'rejection without reason refused', r.status);
  r = await A(TOK.support, 'POST', `/users/${k2.id}`, { kyc_status: 'rejected', reason: 'ID photo blurry' });
  const ob4 = await L.maxId('outbox');
  r = await A(TOK.risk, 'POST', `/approvals/${encodeURIComponent('kyc:' + k2.id)}/approve`, {});
  await L.wait(500);
  const k2r = await one('SELECT kyc_status, kyc FROM users WHERE id=$1', [k2.id]);
  rec('kyc.reject', r.status === 200 && k2r.kyc_status === 'rejected' && k2r.kyc.rejectNote === 'ID photo blurry', 'rejection applied with staff reason kept', { st: r.status, t: r.text, k: k2r.kyc_status, note: k2r.kyc.rejectNote });
  rec('kyc.reject.email', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='kycno' AND body NOT ILIKE '%blurry%'", [ob4, k2.id])), 'kycno email without the internal reason');
  r = await api('app', 'POST', '/api/kyc', { tok: k2.tok, body: { name: 'Night Kycno', dob: '1991-02-03', country: 'Canada', idType: 'Passport', idNumber: 'Z7654321' } });
  rec('kyc.resubmit', r.status === 200, 'rejected trader can submit again', r.status);
  r = await A(TOK.support, 'POST', `/users/${k2.id}/kyc-sync`, {});
  rec('kyc.sync.nosumsub', r.status === 400 || r.status === 200, 'Sync KYC without Sumsub answers plainly', r.status + ' ' + r.text.slice(0, 200));
  r = await api('admin', 'GET', `/api/admin/users/${k.id}/kyc-docs`, { tok: TOK.support });
  rec('kyc.docs.noreason', r.status === 400, 'documents need a reason', r.status + ' ' + r.text.slice(0, 120));

  // ---- reveal / export
  r = await A(TOK.support, 'POST', `/users/${k.id}/reveal`, {});
  rec('users.reveal.noreason', r.status === 400, 'reveal needs a reason', r.status);
  r = await A(TOK.support, 'POST', `/users/${k.id}/reveal`, { reason: 'Identity call' });
  rec('users.reveal', r.status === 200 && r.json.dob === '1990-02-03' && !!(await L.lastAudit('user.details.view', k.id)), 'reveal returns details and is logged', r.text);
  r = await A(TOK.finance, 'POST', `/users/${k.id}/reveal`, { reason: 'x' });
  rec('users.reveal.finance', r.status === 403, 'finance cannot reveal', r.status);
  r = await A(TOK.support, 'POST', `/users/${k.id}/export`, { reason: 'x' });
  rec('users.export.support', r.status === 403, 'support cannot download all data', r.status);
  r = await A(TOK.admin, 'POST', `/users/${k.id}/export`, { reason: 'Night test export' });
  rec('users.export', r.status === 200 && /"user"|"profile"|"email"/.test(r.text) && !!(await L.lastAudit('user.export', k.id)), 'admin export downloads and is logged', r.status);

  // ---- credits
  const p0 = (await one('SELECT points FROM users WHERE id=$1', [k.id])).points;
  r = await A(TOK.support, 'POST', `/users/${k.id}`, { points: 500, reason: 'Night goodwill' });
  const p1 = (await one('SELECT points FROM users WHERE id=$1', [k.id])).points;
  rec('users.points.add', r.status === 200 && p1 === p0 + 500, 'support adds credits', { st: r.status, p0, p1 });
  rec('users.points.trace', !!(await one("SELECT 1 FROM points_log WHERE user_id=$1 AND delta=500 AND label ILIKE '%Night goodwill%'", [k.id])) && !!(await L.lastAudit('user.points', k.id)) && !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title ILIKE '500 credits added'", [k.id])), 'ledger line, audit and bell');
  r = await A(TOK.support, 'POST', `/users/${k.id}`, { points: -(p1 + 1), reason: 'too much' });
  rec('users.points.belowzero', r.status === 400, 'cannot take below zero', r.status);
  r = await A(TOK.support, 'POST', `/users/${k.id}`, { points: 500 });
  rec('users.points.noreason', r.status === 400, 'reason required', r.status);
  r = await A(TOK.risk, 'POST', `/users/${k.id}`, { points: 5, reason: 'x' });
  rec('users.points.risk', r.status === 403, 'risk cannot adjust credits', r.status);

  // ---- details and email change
  r = await A(TOK.support, 'PUT', `/users/${k.id}/details`, { first: 'Nightly', last: 'Kyc', email: k.email, phone: '', country: 'United States' });
  rec('users.details', r.status === 200 && (await one('SELECT first FROM users WHERE id=$1', [k.id])).first === 'Nightly' && !!(await L.lastAudit('user.details', k.tid)), 'name change saved and logged', r.status + ' ' + r.text);
  const newEmail = 'nt-moved-' + Date.now() + '@example.com';
  r = await A(TOK.support, 'PUT', `/users/${k.id}/details`, { first: 'Nightly', last: 'Kyc', email: newEmail });
  rec('users.email.request', r.json && r.json.second === true && (await one('SELECT email FROM users WHERE id=$1', [k.id])).email === k.email, 'sign-in email change waits for a second person', r.text);
  const ob5 = await L.maxId('outbox');
  r = await A(TOK.admin, 'POST', `/approvals/${encodeURIComponent('email:' + k.id)}/approve`, {});
  const ke = await one('SELECT email, verified FROM users WHERE id=$1', [k.id]);
  rec('users.email.change', r.status === 200 && ke.email === newEmail, 'approved email change applied', r.status + ' ' + r.text);
  rec('users.email.notifyold', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='emailchg' AND lower(to_email)=lower($2)", [ob5, k.email])), 'old address told about the change');
  rec('users.email.sessions', !(await one('SELECT 1 FROM sessions WHERE user_id=$1', [k.id])), 'email change ends sessions');
  rec('users.email.reverify', ke.verified === false, 'new sign-in email must be confirmed again (verified reset)', ke);

  // ---- sign-out, reset link, notice, tax, 2FA reset
  await L.mkSession(k.id);
  r = await A(TOK.support, 'POST', `/users/${k.id}/signout`, {});
  rec('users.signout', r.status === 200 && !(await one('SELECT 1 FROM sessions WHERE user_id=$1', [k.id])) && !!(await extraAudit(k.id, 'user.signout')).hit, 'sign out everywhere, logged on profile');
  const s1 = await L.mkSession(k.id); const sid = (await one("SELECT substr(md5(token),1,16) s FROM sessions WHERE token=$1", [L.tokHash(s1)])).s;
  r = await A(TOK.risk, 'POST', `/users/${k.id}/sessions/${sid}/end`, {});
  rec('users.session.end', r.status === 200 && !(await one('SELECT 1 FROM sessions WHERE token=$1', [L.tokHash(s1)])), 'end one session', r.text);
  r = await A(TOK.support, 'POST', `/users/${t.id === k.id ? 0 : 9}/signout`, {});
  rec('users.signout.staff', r.status === 403, 'support cannot sign out an admin', r.status);
  const ob6 = await L.maxId('outbox');
  r = await A(TOK.support, 'POST', `/users/${k.id}/reset-password`, {});
  await L.wait(800); // the reset email is sent after the answer since the secauth merge
  rec('users.resetlink', r.status === 200 && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='pwreset' AND user_id=$2", [ob6, k.id])) && !!(await extraAudit(k.id, 'user.reset_password')).hit, 'reset link emailed, logged');
  r = await A(TOK.finance, 'POST', `/users/${k.id}/notify`, { title: 'Night notice', body: 'Hello from the night test' });
  rec('users.notify', r.status === 200 && !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title='Night notice'", [k.id])) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='notice' AND user_id=$2", [ob6, k.id])) && !!(await extraAudit(k.id, 'user.notify')).hit, 'notice: bell, email, log', r.text);
  r = await A(TOK.finance, 'POST', `/users/${k.id}/tax`, {});
  await L.wait(400);
  rec('users.tax.request', r.status === 200 && (await one('SELECT tax_status FROM users WHERE id=$1', [k.id])).tax_status === 'requested' && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='taxform' AND user_id=$2", [ob6, k.id])) && !!(await extraAudit(k.id, 'user.tax')).hit, 'tax form request: status, email, log', r.text);
  r = await A(TOK.finance, 'POST', `/users/${k.id}/tax`, { status: 'on_file' });
  rec('users.tax.onfile', r.status === 200 && (await one('SELECT tax_status FROM users WHERE id=$1', [k.id])).tax_status === 'on_file', 'mark tax form on file');
  r = await A(TOK.support, 'POST', `/users/${k.id}/mfa-reset`, { reason: 'lost phone' });
  rec('users.mfa.reset.off', r.status === 400, '2FA reset refused when 2FA is off', r.status);
  await sql('UPDATE users SET mfa_on=true WHERE id=$1', [k.id]); await L.mkSession(k.id);
  r = await A(TOK.support, 'POST', `/users/${k.id}/mfa-reset`, { reason: 'lost phone' });
  await L.wait(400);
  rec('users.mfa.reset', r.status === 200 && (await one('SELECT mfa_on FROM users WHERE id=$1', [k.id])).mfa_on === false && !(await one('SELECT 1 FROM sessions WHERE user_id=$1', [k.id])) && !!(await extraAudit(k.id, 'user.mfa_reset')).hit, '2FA reset: off, signed out, logged');
  rec('users.mfa.reset.email', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='twofaoff'", [ob6])), '2FA-off email written (to the trader address)');

  // ---- coupons
  r = await A(TOK.support, 'POST', '/coupons', { user: k.id, kind: 'discount', pct: 20, label: 'Night 20%' });
  const cc = r.json && r.json.code;
  rec('coupons.issue', !!cc && !!(await one('SELECT 1 FROM coupons WHERE code=$1 AND user_id=$2', [cc, k.id])) && !!(await L.lastAudit('coupon.issue', cc)) && !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title='You have a new reward'", [k.id])), 'support issues a code: row, log, bell', r.text);
  r = await A(TOK.support, 'POST', '/coupons', { user: k.id, kind: 'discount', pct: 90 });
  rec('coupons.cap', r.status === 403, 'support over the promo cap refused', r.status);
  r = await A(TOK.support, 'POST', '/coupons', { user: k.id, kind: 'discount', pct: 10, code: cc });
  rec('coupons.dup', r.status === 400, 'duplicate code refused', r.status);
  r = await A(TOK.finance, 'POST', '/coupons', { user: k.id, kind: 'discount', pct: 10 });
  rec('coupons.finance', r.status === 403, 'finance cannot issue codes', r.status);
  rec('coupons.profile', !!(await extraAudit(k.id, 'coupon.issue')).hit, 'issued code shows in the trader profile log');

  // ---- broadcast
  r = await A(TOK.support, 'POST', '/broadcast', { audience: 'open', preview: true });
  rec('broadcast.preview', r.status === 200 && r.json.n > 0, 'broadcast preview counts', r.text);
  r = await A(TOK.finance, 'POST', '/broadcast', { audience: 'open', title: 'x' });
  rec('broadcast.finance', r.status === 403, 'finance cannot broadcast', r.status);

  // ---- roles and invites
  const s = await L.mkTrader('role');
  r = await A(TOK.support, 'POST', `/staff/${s.id}/role`, { role: 'support' });
  rec('roles.support', r.status === 403, 'support cannot change roles', r.status);
  r = await A(TOK.admin, 'POST', `/staff/${s.id}/role`, { role: 'support' });
  rec('roles.admin', r.status === 200 && (await one('SELECT role FROM users WHERE id=$1', [s.id])).role === 'support' && !!(await L.lastAudit('staff.role', s.id)), 'admin changes a role, logged');
  rec('roles.sessions', !(await one('SELECT 1 FROM sessions WHERE user_id=$1', [s.id])), 'changing a trader to staff ends their trader sessions');
  await A(TOK.admin, 'POST', `/staff/${s.id}/role`, { role: 'trader' });
  r = await A(TOK.admin, 'POST', '/staff/9/role', { role: 'trader' });
  rec('roles.self', r.status === 400, 'admin cannot change own role', r.status);
  r = await A(TOK.admin, 'POST', '/staff/999999999/role', { role: 'admin' });
  rec('roles.nouser', r.status === 404, 'role change for a user that does not exist is refused', r.status + ' ' + r.text);
  const inv = 'nt-invite-' + Date.now() + '@example.com';
  r = await A(TOK.admin, 'POST', '/staff/invite', { email: inv, role: 'finance' });
  rec('invite.create', r.status === 200 && r.json.waiting === 'signup' && !!(await L.lastAudit('staff.invite', inv)), 'invite for a new address waits for sign-up, logged', r.text);
  const iu = await api('app', 'POST', '/api/auth/signup', { body: { email: inv, password: 'NightInv12345', first: 'Night', last: 'Invite', country: 'United States', consent: true, phone: '2025550199', phoneIso: 'US' } });
  const iuRow = await one('SELECT * FROM users WHERE email=$1', [inv]);
  rec('invite.signup.trader', iuRow && iuRow.role === 'trader', 'role not given before the email is confirmed');
  const vt = await one("SELECT token FROM tokens WHERE user_id=$1 AND kind='verify' AND used=false ORDER BY created_at DESC LIMIT 1", [iuRow.id]);
  const itok = (/fs_sess=([^;]*)/.exec([].concat(iu.headers['set-cookie']).join(';')) || [])[1];
  await api('app', 'POST', '/api/auth/verify', { tok: itok, body: { code: vt.token.split(':')[1] } });
  rec('invite.verified.role', (await one('SELECT role FROM users WHERE id=$1', [iuRow.id])).role === 'finance', 'confirming the invited email gives the role');
  rec('invite.verified.audit', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2 OR target=$3) AND action IN ('staff.role','staff.join','staff.accept','staff.invite.accept','user.staff_role')", [String(iuRow.id), iuRow.tid, inv])), 'the moment a staff role is granted by invite is logged');
  await sql("UPDATE users SET role='trader' WHERE id=$1", [iuRow.id]);

  // ---- anonymize
  const d = await L.mkTrader('anon');
  const db2 = await L.buy(d.tok, [{ plan: 'essential', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }]);
  r = await api('app', 'POST', '/api/privacy-request', { tok: d.tok, body: { type: 'delete' } });
  const drid = r.json && r.json.id;
  rec('privacy.delete.request', r.status === 200 && !!drid && !!(await L.lastAudit('privacy.request', drid)), 'trader asks to delete their account', r.text);
  rec('privacy.delete.request.profile', !!(await extraAudit(d.id, 'privacy.request')).hit, 'deletion request visible on the profile log');
  r = await A(TOK.support, 'POST', `/datareq/${drid}/done`, {});
  rec('privacy.delete.done.support', r.status === 403 || r.status === 400, 'support cannot close a deletion', r.status + ' ' + r.text);
  r = await A(TOK.support, 'POST', `/users/${d.id}/anonymize`, {});
  rec('anon.support', r.status === 403, 'support cannot anonymize', r.status);
  r = await A(TOK.admin, 'POST', `/users/${d.id}/anonymize`, {});
  const dr = await one('SELECT email, first, status, phone, kyc FROM users WHERE id=$1', [d.id]);
  rec('anon', r.status === 200 && /@deleted\.fundedsky\.invalid$/.test(dr.email) && dr.first === 'Deleted' && dr.status === 'banned', 'admin anonymizes', dr);
  rec('anon.audit', !!(await L.lastAudit('user.anonymize', d.tid)), 'anonymize logged');
  rec('anon.outbox', !(await one('SELECT 1 FROM outbox WHERE lower(to_email)=lower($1)', [d.email])), 'old address removed from the outbox');
  const dacc = await one('SELECT phase FROM accounts WHERE id=$1', [db2.accounts[0]]);
  rec('anon.accounts', dacc.phase !== 'active', 'anonymized (banned) trader has no account left trading', dacc);
  r = await A(TOK.admin, 'POST', `/datareq/${drid}/done`, {});
  rec('privacy.delete.done', r.status === 200 && !!(await L.lastAudit('privacy.done', drid)), 'admin closes the deletion request after anonymizing', r.text);

  await S.done();
})().catch((e) => { console.error(e); process.exit(1); });

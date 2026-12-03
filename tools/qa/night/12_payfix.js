// Lane payfix (Dec 3): Mark Sent for a banned trader's approved payout, and Two-Step for Payouts (settings.mfaPay) enforced.
// - Ban: closeTrader leaves an approved payout for Finance. Finance can Mark Sent it (audited with closedAccount), the account stays
//   closed and no credits are given. Approving, retrying, batches and new requests stay refused; Risk still cannot mark sent.
// - Two-Step for Payouts: a trader with Two-Step Login on must enter a code from the app (or a backup code) to request a payout or
//   to switch the setting off. Wrong codes are refused and logged and count toward the lockout; a used code cannot be replayed.
//   Two-Step Login off, or the switch off: no code asked.
//   node tools/qa/night/12_payfix.js   (lane server running with QA_NO_LIMIT=1)
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const { rec, done } = L.suite('12_payfix');
const TX = '0x' + 'ef'.repeat(32);
const st = async (code) => (await one('SELECT status FROM payouts WHERE code=$1', [code])).status;

// A KYC-verified trader with n funded accounts ready for a payout and a USDC wallet past its hold
async function funded(tag, n) {
  const t = await L.mkTrader(tag, { kyc: 'verified' });
  const b = await L.buy(t.tok, [{ plan: 'instant', size: 25000, platform: 'Tradovate', addons: [], qty: n }]);
  await sql("UPDATE users SET tax_status='on_file' WHERE id=$1", [t.id]);
  await sql("INSERT INTO payout_methods(user_id,rail,label,dest,is_default,unlock_at) VALUES($1,'USDC',$2,$2,true,now()-interval '1 day')", [t.id, '0x' + 'ab'.repeat(20)]);
  const pm = await one('SELECT id FROM payout_methods WHERE user_id=$1', [t.id]);
  for (const a of b.accounts) await sql('UPDATE accounts SET balance=start_bal+3000, cycle_win_days=10, days_traded=10, cycle_best=400, cycle_profit_start=start_bal WHERE id=$1', [a]);
  return Object.assign(t, { accounts: b.accounts, pm: pm.id });
}
const ask = (t, acct, extra) => api('app', 'POST', '/api/payouts', { tok: t.tok, body: Object.assign({ account: acct, method: t.pm, amount: 500 }, extra || {}) });

(async () => {
  // ================= 1. Mark Sent after a ban =================
  const b = await funded('banpay', 3);
  const [A1, A2, A3] = b.accounts;
  let r = await ask(b, A1); const P1 = r.json && r.json.code;
  r = await ask(b, A2); const P2 = r.json && r.json.code;
  r = await ask(b, A3); const P3 = r.json && r.json.code;
  rec('ban.setup', !!(P1 && P2 && P3), 'three requested payouts', [P1, P2, P3]);
  for (const c of [P1, P3]) await A(TOK.risk, 'POST', `/payouts/${c}/approve`, { note: 'night' });
  // P3 fails after approval and has no provider reference: closeTrader denies it; P1 stays approved
  await A(TOK.finance, 'POST', `/payouts/${P3}/fail`, { note: 'Wallet rejected' });
  rec('ban.setup.approved', (await st(P1)) === 'approved' && (await st(P3)) === 'failed', 'P1 approved, P3 failed');
  r = await A(TOK.support, 'POST', `/users/${b.id}`, { status: 'banned', reason: 'Night payfix ban' });
  r = await A(TOK.risk, 'POST', `/approvals/${encodeURIComponent('ban:' + b.id)}/approve`, {});
  rec('ban.done', (await one('SELECT status FROM users WHERE id=$1', [b.id])).status === 'banned', 'trader banned', r.status + ' ' + r.text);
  rec('ban.left', (await st(P1)) === 'approved' && (await st(P2)) === 'denied' && (await st(P3)) === 'denied', 'approved payout left for Finance; requested and failed ones denied', [await st(P1), await st(P2), await st(P3)]);
  const acc1 = await one('SELECT phase, breach_reason, payout_count FROM accounts WHERE id=$1', [A1]);
  rec('ban.closed', acc1.phase === 'closed' && acc1.breach_reason === 'Account closed by FundedSky', 'account closed by the ban', acc1);

  // refused: who may not, and what may not
  r = await A(TOK.risk, 'POST', `/payouts/${P1}/pay`, { tx: TX });
  rec('ban.pay.risk', r.status === 403, 'Risk still cannot mark sent', r.status);
  r = await A(TOK.support, 'POST', `/payouts/${P1}/pay`, { tx: TX });
  rec('ban.pay.support', r.status === 403, 'Support cannot mark sent', r.status);
  r = await A(TOK.finance, 'POST', `/payouts/${P1}/pay`, { tx: '0x12' });
  rec('ban.pay.badtx', r.status === 400 && (await st(P1)) === 'approved', 'a bad hash is still refused', r.status);
  r = await A(TOK.finance, 'POST', '/batches', { codes: [P1] });
  const bt = r.json || {};
  rec('ban.batch.held', (await st(P1)) === 'approved', 'a batch does not send it on its own', r.status + ' ' + r.text.slice(0, 200));
  await sql("INSERT INTO kv(k,v) VALUES('store.compliance.holds',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([b.id])]);
  r = await A(TOK.finance, 'POST', `/payouts/${P1}/pay`, { tx: TX });
  rec('ban.pay.compliance', r.status === 400 && /Compliance/.test(r.text), 'a Compliance hold still stops Mark Sent', r.text);
  await sql("UPDATE kv SET v='[]' WHERE k='store.compliance.holds'");
  await A(TOK.admin, 'PUT', '/store/risk.switches', { value: { payouts: true } });
  r = await A(TOK.finance, 'POST', `/payouts/${P1}/pay`, { tx: TX });
  rec('ban.pay.paused', r.status === 400 && /paused/i.test(r.text), 'Pause Payouts still stops Mark Sent', r.text);
  await A(TOK.admin, 'PUT', '/store/risk.switches', { value: {} });

  // allowed: Finance marks it sent
  const pts0 = (await one('SELECT points FROM users WHERE id=$1', [b.id])).points;
  r = await A(TOK.finance, 'POST', `/payouts/${P1}/pay`, { tx: TX });
  await L.wait(400);
  const p1 = await one('SELECT status, tx_hash FROM payouts WHERE code=$1', [P1]);
  rec('ban.pay', r.status === 200 && p1.status === 'paid' && p1.tx_hash === TX, 'Finance marks the approved payout sent after the ban', r.status + ' ' + r.text);
  const au = await L.lastAudit('payout.pay', P1);
  rec('ban.pay.audit', !!au && au.meta.closedAccount === 'Account closed by FundedSky' && au.meta.tx === TX, 'payout.pay logged with the hash and that the account was closed', au && au.meta);
  const acc1b = await one('SELECT phase, payout_count FROM accounts WHERE id=$1', [A1]);
  rec('ban.pay.account', acc1b.phase === 'closed' && acc1b.payout_count === acc1.payout_count + 1, 'account stays closed, payout counted', acc1b);
  rec('ban.pay.nocredits', (await one('SELECT points FROM users WHERE id=$1', [b.id])).points === pts0, 'no credits for a banned trader');
  rec('ban.pay.batch', !bt.id || ((await one("SELECT v FROM kv WHERE k='store.batches'")).v.find((x) => x.id === bt.id) || {}).status === 'sent', 'its batch is marked sent');
  r = await A(TOK.finance, 'POST', `/payouts/${P1}/pay`, { tx: TX });
  rec('ban.pay.twice', r.status === 400, 'second Mark Sent refused', r.status);

  // other blocks on the banned trader stay
  r = await ask(b, A2);
  rec('ban.request', r.status === 401 || r.status === 403 || r.status === 404 || r.status === 400, 'the banned trader cannot request a payout', r.status + ' ' + r.text);
  const s2 = await L.mkSession(b.id);
  r = await ask(Object.assign({}, b, { tok: s2 }), A2);
  rec('ban.request.session', r.status >= 400 && !(await one("SELECT 1 FROM payouts WHERE account_id=$1 AND status='requested'", [A2])), 'even with a session, no new payout on a closed account', r.status + ' ' + r.text);
  // a payout put back to requested (as if left over) cannot be approved on the closed account
  await sql("INSERT INTO payouts(code,account_id,user_id,number,gross,split,amount,method,rail,dest) VALUES('PO-NIGHTBAN'||$2,$1,$3,1,600,80,480,'night','USDC','x')", [A2, Date.now() % 1e6, b.id]);
  const PX = (await one("SELECT code FROM payouts WHERE account_id=$1 AND status='requested'", [A2])).code;
  r = await A(TOK.risk, 'POST', `/payouts/${PX}/approve`, {});
  rec('ban.approve', r.status === 400 && /closed/i.test(r.text), 'approving a payout on the closed account is refused', r.status + ' ' + r.text);
  await sql("UPDATE payouts SET status='approved' WHERE code=$1", [PX]);
  r = await A(TOK.finance, 'POST', `/payouts/${PX}/fail`, { note: 'night' });
  r = await A(TOK.finance, 'POST', `/payouts/${PX}/retry`, {});
  rec('ban.retry', r.status === 400 && (await st(PX)) === 'failed', 'retrying a failed payout on the closed account is refused', r.status + ' ' + r.text);
  r = await A(TOK.finance, 'POST', `/payouts/${PX}/deny`, { note: 'night cleanup' });
  rec('ban.deny', r.status === 200, 'it can still be denied', r.status);

  // a breached account (not closed by a ban) still refuses Mark Sent
  const c = await funded('breachpay', 1);
  r = await ask(c, c.accounts[0]); const PB = r.json && r.json.code;
  await A(TOK.risk, 'POST', `/payouts/${PB}/approve`, {});
  await sql("UPDATE accounts SET phase='breached', breached_at=now(), breach_reason='Max loss' WHERE id=$1", [c.accounts[0]]);
  r = await A(TOK.finance, 'POST', `/payouts/${PB}/pay`, { tx: TX });
  rec('breach.pay', r.status === 400 && (await st(PB)) === 'approved', 'Mark Sent on a breached account is still refused', r.status + ' ' + r.text);
  // a closure for another reason (refund) is not the ban exemption either
  await sql("UPDATE accounts SET phase='closed', breach_reason='Order refunded' WHERE id=$1", [c.accounts[0]]);
  r = await A(TOK.finance, 'POST', `/payouts/${PB}/pay`, { tx: TX });
  rec('refund.pay', r.status === 400 && (await st(PB)) === 'approved', 'Mark Sent on an account closed by a refund is still refused', r.status + ' ' + r.text);
  await A(TOK.finance, 'POST', `/payouts/${PB}/deny`, { note: 'night cleanup' });

  // ================= 2. Two-Step for Payouts =================
  const t = await funded('mfapay', 3);
  const [M1, M2, M3] = t.accounts;
  // Two-Step Login off: no code asked even though mfaPay is on (the sign-up default)
  rec('mfa.default', (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.mfaPay === true, 'mfaPay on at sign-up');
  r = await ask(t, M1);
  rec('mfa.off.nocode', r.status === 200 && !!r.json.code, 'Two-Step Login off: payout requested without a code', r.text);
  if (r.json && r.json.code) await api('app', 'POST', `/api/payouts/${r.json.code}/cancel`, { tok: t.tok });

  // turn Two-Step Login on through the real endpoints
  r = await api('app', 'GET', '/api/auth/2fa/setup', { tok: t.tok });
  const secret = r.json && String(r.json.secret || '').replace(/\s/g, '');
  r = await api('app', 'POST', '/api/auth/2fa/enable', { tok: t.tok, body: { password: t.pw, code: L.totp(secret) } });
  const backups = (r.json && r.json.codes) || [];
  rec('mfa.on', r.status === 200 && backups.length === 10, 'Two-Step Login turned on', r.status + ' ' + r.text.slice(0, 200));
  await L.wait(31000); // the code used to turn it on cannot be used again; wait for the next step

  const n0 = (await one('SELECT count(*)::int n FROM payouts WHERE user_id=$1', [t.id])).n;
  r = await ask(t, M1);
  rec('mfa.nocode', r.status === 403 && /authenticator app/i.test(r.text), 'no code: refused with a clear message', r.status + ' ' + r.text);
  const a0 = await L.maxId('audit');
  r = await ask(t, M1, { code: '000000' });
  rec('mfa.wrong', r.status === 400 && /not right/i.test(r.text), 'wrong code refused', r.status + ' ' + r.text);
  rec('mfa.wrong.audit', !!(await L.auditSince(a0, 'payout.mfa_fail', t.tid)) && (await one('SELECT mfa_fails FROM users WHERE id=$1', [t.id])).mfa_fails >= 1, 'wrong code logged and counted toward the lockout');
  rec('mfa.none.created', (await one('SELECT count(*)::int n FROM payouts WHERE user_id=$1', [t.id])).n === n0, 'no payout created by refused requests');
  // a request refused for another reason does not use up the code
  const good = L.totp(secret);
  r = await ask(t, M1, { amount: 10, code: good });
  rec('mfa.otherfail.keepscode', r.status === 400 && /minimum/i.test(r.text), 'below the minimum: refused for that, before the code is checked', r.text);
  r = await ask(t, M1, { code: good });
  rec('mfa.ok', r.status === 200 && !!r.json.code, 'right code: payout requested', r.status + ' ' + r.text);
  const Q1 = r.json && r.json.code;
  const qa = Q1 && await L.lastAudit('payout.request', Q1);
  rec('mfa.ok.audit', !!qa && qa.meta.twoStep === 'app code', 'payout.request notes the app code', qa && qa.meta);
  rec('mfa.ok.clears', (await one('SELECT mfa_fails FROM users WHERE id=$1', [t.id])).mfa_fails === 0, 'a right code clears the wrong-code count');
  r = await ask(t, M2, { code: good });
  rec('mfa.replay', r.status === 400 && !(await one("SELECT 1 FROM payouts WHERE account_id=$1 AND status='requested'", [M2])), 'the same code cannot be used twice', r.status + ' ' + r.text);
  r = await ask(t, M2, { code: backups[0] });
  const Q2 = r.json && r.json.code; const qb = Q2 && await L.lastAudit('payout.request', Q2);
  rec('mfa.backup', r.status === 200 && !!qb && qb.meta.twoStep === 'backup code', 'a backup code works once', r.status + ' ' + r.text);
  r = await ask(t, M3, { code: backups[0] });
  rec('mfa.backup.once', r.status === 400, 'the same backup code is refused the second time', r.status);

  // switching it off needs a code too, then no code is asked
  r = await api('app', 'POST', '/api/settings', { tok: t.tok, body: { mfaPay: false } });
  rec('mfa.switchoff.nocode', r.status === 403 && (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.mfaPay === true, 'cannot switch it off without a code', r.status + ' ' + r.text);
  r = await api('app', 'POST', '/api/settings', { tok: t.tok, body: { mfaPay: false, code: backups[1] } });
  rec('mfa.switchoff', r.status === 200 && (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.mfaPay === false && !!(await one("SELECT 1 FROM audit WHERE action='trader.settings' AND target=$1 AND meta->'changes' ? 'mfaPay'", [t.tid])), 'switched off with a code, logged', r.status + ' ' + r.text);
  r = await ask(t, M3);
  rec('mfa.switchedoff.nocode', r.status === 200, 'switch off: no code asked', r.status + ' ' + r.text);
  r = await api('app', 'POST', '/api/settings', { tok: t.tok, body: { mfaPay: true } });
  rec('mfa.switchon', r.status === 200 && (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.mfaPay === true, 'switching it back on needs no code', r.status);
  // a trader without the setting saved at all (older account) is treated as on
  await sql("UPDATE users SET settings = settings - 'mfaPay' WHERE id=$1", [t.id]);
  for (const c2 of [Q1, Q2]) if (c2) await api('app', 'POST', `/api/payouts/${c2}/cancel`, { tok: t.tok });
  r = await ask(t, M1);
  rec('mfa.unset', r.status === 403, 'setting not saved yet: treated as on', r.status + ' ' + r.text);
  // lockout: 10 wrong codes lock the code step for payouts too
  await sql('UPDATE users SET mfa_fails=9 WHERE id=$1', [t.id]);
  r = await ask(t, M1, { code: '111111' });
  rec('mfa.lock', r.status === 429 && !!(await one('SELECT 1 FROM users WHERE id=$1 AND mfa_locked_until > now()', [t.id])), 'the 10th wrong code locks it', r.status + ' ' + r.text);
  r = await ask(t, M1, { code: L.totp(secret) });
  rec('mfa.locked', r.status === 429, 'while locked, even a right code is refused', r.status + ' ' + r.text);
  await sql('UPDATE users SET mfa_fails=0, mfa_locked_until=NULL WHERE id=$1', [t.id]);
  // the boot data the payout form reads
  r = await api('app', 'GET', '/api/trader/boot', { tok: t.tok });
  rec('mfa.boot', r.status === 200 && r.json.ME && r.json.ME.mfa === true, 'dashboard knows Two-Step Login is on', r.status);
  await done();
})().catch((e) => { console.error(e); process.exit(1); });

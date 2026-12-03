// Reviewer follow-ups on lane befix (Dec 3): what a ban and a personal-data deletion do to payouts, and a staff-changed email.
// - Ban: a requested payout is denied (its hold and first-approval entries cleared); an approved one is left for Finance, with a
//   staff note and the user.accounts_closed audit row naming it.
// - Anonymize: refused (409, nothing changed) while a payout is approved or has a provider reference; runs once they are settled.
// - Email: a trader whose address staff changed cannot point it somewhere else before confirming (same address: code sent again).
//   node tools/qa/night/10_befix.js   (lane server running with QA_NO_LIMIT=1)
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const { rec, done } = L.suite('10_befix');

// A KYC-verified trader with n funded accounts, each with a requested payout
async function withPayouts(tag, n) {
  const t = await L.mkTrader(tag, { kyc: 'verified' });
  const b = await L.buy(t.tok, [{ plan: 'instant', size: 25000, platform: 'Tradovate', addons: [], qty: n }]);
  await sql("UPDATE users SET tax_status='on_file' WHERE id=$1", [t.id]);
  await sql("INSERT INTO payout_methods(user_id,rail,label,is_default,unlock_at) VALUES($1,'Rise','Rise · ni•••@example.com',true,now()-interval '1 day')", [t.id]);
  const pm = await one('SELECT id FROM payout_methods WHERE user_id=$1', [t.id]); const codes = [];
  for (const a of b.accounts) { await sql('UPDATE accounts SET balance=start_bal+3000, cycle_win_days=10, days_traded=10, cycle_best=400 WHERE id=$1', [a]);
    const r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: a, method: pm.id } }); if (r.json && r.json.code) codes.push(r.json.code); else console.log('payout setup', r.text); }
  return Object.assign(t, { accounts: b.accounts, codes });
}
const kvHas = async (k, code) => !!(await one('SELECT 1 FROM kv WHERE k=$1 AND v ? $2', [k, code]));

(async () => {
  // ---- ban: requested denied, approved left for Finance
  const b = await withPayouts('banleft', 2);
  rec('ban.setup', b.codes.length === 2, 'two funded accounts with a requested payout each', b.codes);
  const [reqd, appr] = b.codes;
  await sql("UPDATE payouts SET status='approved', approved_at=now() WHERE code=$1", [appr]);
  await sql("INSERT INTO kv(k,v) VALUES('store.risk.payhold','{}'::jsonb) ON CONFLICT (k) DO NOTHING"); await sql("UPDATE kv SET v = v || jsonb_build_object($1::text, '{\"n\":\"night\"}'::jsonb) WHERE k='store.risk.payhold'", [reqd]);
  await sql("INSERT INTO kv(k,v) VALUES('payout.firstok','{}'::jsonb) ON CONFLICT (k) DO NOTHING"); await sql("UPDATE kv SET v = v || jsonb_build_object($1::text, '{\"id\":1}'::jsonb) WHERE k='payout.firstok'", [reqd]);
  await A(TOK.support, 'POST', `/users/${b.id}`, { status: 'banned', reason: 'Night ban, approved payout left' });
  const ap = await A(TOK.risk, 'POST', `/approvals/${encodeURIComponent('ban:' + b.id)}/approve`, {});
  rec('ban.done', ap.status === 200 && (await one('SELECT status FROM users WHERE id=$1', [b.id])).status === 'banned', 'ban approved', ap.text);
  const p1 = await one('SELECT status FROM payouts WHERE code=$1', [reqd]); const p2 = await one('SELECT status FROM payouts WHERE code=$1', [appr]);
  rec('ban.requested.denied', p1.status === 'denied', 'the requested payout is denied', p1);
  rec('ban.approved.left', p2.status === 'approved', 'the approved payout is left for Finance', p2);
  rec('ban.kv.cleared', !(await kvHas('store.risk.payhold', reqd)) && !(await kvHas('payout.firstok', reqd)), 'hold and first-approval entries cleared for the denied payout');
  const ac = await one("SELECT meta FROM audit WHERE action='user.accounts_closed' AND target=$1 ORDER BY id DESC LIMIT 1", [b.tid]);
  rec('ban.audit.left', !!ac && (ac.meta.denied || []).includes(reqd) && (ac.meta.left || []).includes(appr), 'audit names what was denied and what was left', ac && ac.meta);
  rec('ban.note.left', ((await one('SELECT v FROM kv WHERE k=$1', ['note.user.' + b.id])) || { v: [] }).v.some((x) => x.body.includes(appr)), 'staff note names the payout left for Finance');
  rec('ban.accounts', (await one("SELECT count(*)::int n FROM accounts WHERE user_id=$1 AND phase<>'closed'", [b.id])).n === 0, 'every account closed');

  // ---- anonymize: refused while a payout is approved or with the provider, then runs
  const d = await withPayouts('anonbusy', 2);
  rec('anon.setup', d.codes.length === 2, 'two requested payouts', d.codes);
  const [dq, da] = d.codes;
  await sql("UPDATE payouts SET status='approved', approved_at=now() WHERE code=$1", [da]);
  await sql("UPDATE payouts SET provider_ref='rise-night-1' WHERE code=$1", [dq]);
  let r = await A(TOK.admin, 'POST', `/users/${d.id}/anonymize`, {});
  const u1 = await one('SELECT status, email FROM users WHERE id=$1', [d.id]);
  rec('anon.refused', r.status === 409 && r.text.includes(da) && r.text.includes(dq), 'refused, naming the approved payout and the one with a provider reference', r.status + ' ' + r.text);
  rec('anon.refused.nochange', u1.status === 'active' && u1.email === d.email, 'nothing changed: not banned, data kept', u1);
  r = await A(TOK.support, 'POST', `/users/${d.id}/anonymize`, {}); rec('anon.roles', r.status === 403, 'support cannot delete personal data', r.status);
  // Finance settles them: the approved one is denied by hand, the one with a provider reference too
  for (const c of [da, dq]) await A(TOK.risk, 'POST', `/payouts/${c}/deny`, { note: 'Night: settled before deletion' });
  r = await A(TOK.admin, 'POST', `/users/${d.id}/anonymize`, {});
  const u2 = await one('SELECT status, email FROM users WHERE id=$1', [d.id]);
  rec('anon.runs', r.status === 200 && u2.status === 'banned' && /@deleted\.fundedsky\.invalid$/.test(u2.email), 'runs once the payouts are settled', r.status + ' ' + r.text);
  rec('anon.sessions', (await one('SELECT count(*)::int n FROM sessions WHERE user_id=$1', [d.id])).n === 0, 'sessions ended');
  rec('anon.accounts', (await one("SELECT count(*)::int n FROM accounts WHERE user_id=$1 AND phase<>'closed'", [d.id])).n === 0, 'accounts closed');
  const an = await one("SELECT meta FROM audit WHERE action='user.anonymize' AND target=$1", [d.tid]);
  rec('anon.audit', !!an, 'user.anonymize logged', an);

  // A requested payout alone is denied by the deletion itself
  const e = await withPayouts('anonreq', 1);
  r = await A(TOK.admin, 'POST', `/users/${e.id}/anonymize`, {});
  rec('anon.requested.denied', r.status === 200 && (await one('SELECT status FROM payouts WHERE code=$1', [e.codes[0]])).status === 'denied', 'a requested payout is denied and the deletion runs', r.status + ' ' + r.text);

  // ---- a staff-changed email cannot be re-pointed by the trader before it is confirmed
  const m = await L.mkTrader('reconf');
  await sql("UPDATE users SET verified=false, settings = settings || jsonb_build_object('reconfirm', now()::text) WHERE id=$1", [m.id]);
  r = await api('app', 'POST', '/api/auth/email', { tok: m.tok, body: { email: 'nt-elsewhere-' + Date.now() + '@example.com' } });
  rec('email.reconfirm.refused', r.status === 400 && /Our team changed your email/.test(r.text) && (await one('SELECT email FROM users WHERE id=$1', [m.id])).email === m.email, 'trader cannot point a staff-changed address elsewhere', r.status + ' ' + r.text);
  const ob = await L.maxId('outbox');
  r = await api('app', 'POST', '/api/auth/email', { tok: m.tok, body: { email: m.email } });
  await L.wait(500);
  rec('email.reconfirm.resend', r.status === 200 && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='confirm' AND lower(to_email)=lower($2)", [ob, m.email])), 'same address: the code is sent again', r.status + ' ' + r.text);
  const n = await L.mkTrader('plainfix'); await sql('UPDATE users SET verified=false WHERE id=$1', [n.id]);
  r = await api('app', 'POST', '/api/auth/email', { tok: n.tok, body: { email: 'nt-fixed-' + Date.now() + '@example.com' } });
  rec('email.fix.unchanged', r.status === 200, 'an ordinary unconfirmed sign-up can still fix a typo', r.status + ' ' + r.text);
  await done();
})().catch(async (e) => { console.error(e); await L.pool.end(); process.exit(1); });

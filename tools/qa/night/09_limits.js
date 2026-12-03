// Rate limits and lockouts (run with the lane started WITHOUT QA_NO_LIMIT)
const L = require('./lib');
const { api, one, sql } = L;
(async () => {
  const S = L.suite('09_limits'); const rec = S.rec; let r;
  const t = await L.mkTrader('lim');
  // wrong passwords: lock after 10 per email and address
  const codes = []; for (let i = 0; i < 11; i++) { r = await api('app', 'POST', '/api/auth/login', { body: { email: t.email, password: 'Wrong' + i } }); codes.push(r.status); }
  rec('limit.login', codes.indexOf(429) > 0 && codes.slice(codes.indexOf(429)).every((c) => c === 429), 'wrong passwords lock the email after the Users > Settings limit (lockAfter)', codes);
  r = await api('app', 'POST', '/api/auth/login', { body: { email: t.email, password: t.pw } });
  rec('limit.login.lock', r.status === 429, 'right password also waits while locked', r.status);
  // forgot: 5 a minute per address
  const f = []; for (let i = 0; i < 6; i++) { r = await api('root', 'POST', '/api/auth/forgot', { body: { email: 'nobody' + i + '@example.com' } }); f.push(r.status); }
  rec('limit.forgot', f[5] === 429, 'forgot limited to 5 a minute', f);
  rec('limit.forgot.email', (await one("SELECT count(*)::int n FROM outbox WHERE template='pwreset' AND user_id=$1 AND created_at > now() - interval '1 minute'", [t.id])).n === 0, 'no reset emails for unknown addresses');
  // tickets: 5 per 10 minutes
  const tk = []; const topic = ((await api('app', 'GET', '/api/trader/boot', { tok: t.tok })).json.TOPICS || [])[0];
  for (let i = 0; i < 6; i++) { r = await api('app', 'POST', '/api/tickets', { tok: t.tok, body: { subject: 'Limit ' + i, body: 'Testing the ticket limit please ignore', category: typeof topic === 'string' ? topic : topic && (topic.n || topic.name) } }); tk.push(r.status); }
  rec('limit.tickets', tk[5] === 429, 'six tickets in a row: the sixth is refused', tk);
  // 2FA lockout: 10 wrong codes lock for 15 minutes
  const t9 = await L.mkTrader('limmfa'); Object.assign(t, { id: t9.id, email: t9.email, pw: t9.pw });
  await sql('UPDATE users SET mfa_on=true, mfa_secret=NULL WHERE id=$1', [t.id]);
  await L.wait(61000); // per-route login limiter window (10 a minute per address)
  const lr = await api('app', 'POST', '/api/auth/login', { body: { email: t.email, password: t.pw } });
  rec('limit.mfa.ticket', lr.status === 200 && lr.json.mfa === true, 'login with 2FA gives a ticket', lr.status + ' ' + lr.text.slice(0, 100));
  const mc = []; let tick = lr.json && lr.json.ticket;
  for (let i = 0; i < 10; i++) { r = await api('app', 'POST', '/api/auth/mfa', { body: { ticket: tick, code: String(100000 + i) } }); mc.push(r.status); if (r.status === 401 && i < 9) { const l2 = await api('app', 'POST', '/api/auth/login', { body: { email: t.email, password: t.pw } }); tick = l2.json && l2.json.ticket; } }
  const lk = await one('SELECT mfa_locked_until FROM users WHERE id=$1', [t.id]);
  rec('limit.mfa.lock', lk.mfa_locked_until && new Date(lk.mfa_locked_until) > new Date(), '10 wrong 2FA codes lock two-step login', mc);
  rec('limit.mfa.notice', !!(await one("SELECT 1 FROM outbox WHERE template='twofalock' AND lower(to_email)=lower($1)", [t.email])) && !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE 'Two-step login locked%'", [t.id])), 'owner told by email and bell');
  await S.done();
})().catch((e) => { console.error(e); process.exit(1); });

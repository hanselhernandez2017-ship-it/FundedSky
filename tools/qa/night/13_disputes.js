// Closing a chargeback dispute (admin.js PUT /disputes/:id), Pay All Due (affiliates.payAll) and the inactivity rule while a
// dispute pauses accounts (automations.js). Lane only (lib.js refuses anything else); test card only; emails only reach the outbox.
//   node tools/qa/night/13_disputes.js        (with the lane server up: bash tools/dev/lane.sh up <lane>)
// Covers:
//   - a lost chargeback takes back exactly meta.earned credits (not the order total), once, and reverses the referrer's reward
//   - two "lost" requests at the same moment: one settles, the other is refused; one clawback, one Blocklist run, one audit entry
//   - Support can add notes and move a dispute to submitted, but cannot close it as won, lost or accepted (Finance and admins can)
//   - a lost chargeback counts toward the affiliate's refund-rate pause
//   - Pay All Due skips banned and suspended affiliates (listed with the reason)
//   - the inactivity rule skips accounts paused for a dispute, and closing the dispute restarts the clock (reinstated_at)
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const it = (size = 25000) => ({ plan: 'essential', size, platform: 'Tradovate', addons: [], qty: 1 });
// A trader who signed up with someone's referral or affiliate code, on another internet address than the referrer (no self-referral)
async function referred(tag, code) {
  const email = `nt-${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}@example.com`;
  const r = await api('app', 'POST', '/api/auth/signup', { body: { email, password: 'NightRef12345', first: 'Night', last: 'Referred', country: 'United States', consent: true, phone: '2025551' + String(Math.floor(Math.random() * 900) + 100), phoneIso: 'US', ref: code } });
  if (r.status !== 200) throw new Error('signup ' + r.status + ' ' + r.text);
  const u = await one('SELECT * FROM users WHERE email=$1', [email]); await sql('UPDATE users SET verified=true WHERE id=$1', [u.id]);
  const tok = await L.mkSession(u.id); await sql("UPDATE sessions SET ip='203.0.113.' || (10 + floor(random() * 200))::int WHERE user_id=$1", [u.id]);
  return Object.assign(u, { tok });
}
const pts = async (uid) => (await one('SELECT points FROM users WHERE id=$1', [uid])).points;
const backdate = (ids) => sql("UPDATE accounts SET created_at=now()-interval '40 days', last_trade_at=now()-interval '40 days', reset_at=NULL, reinstated_at=NULL, today_date=NULL WHERE id = ANY($1)", [ids]);

(async () => {
  const S = L.suite('13_disputes'); const rec = S.rec;

  // ---- 1. Lost chargeback: exact clawback, referral reversed, once under two requests at once
  const R = await L.mkTrader('cbref'); await sql("UPDATE sessions SET ip='198.51.100.21' WHERE user_id=$1", [R.id]);
  const B = await referred('cbbuy', R.ref_code);
  rec('cb.setup.ref', B.referred_by === R.id, 'buyer signed up with the referrer\'s link', B.referred_by);
  const o1 = await L.buy(B.tok, [it(50000)]); const o2 = await L.buy(B.tok, [it()]);
  const ord1 = await one('SELECT * FROM orders WHERE code=$1', [o1.code]);
  const earned = Number((ord1.meta || {}).earned); const rw = (ord1.meta || {}).refReward;
  rec('cb.setup.earned', earned > 0 && earned !== Math.floor(Number(ord1.total)), 'the order earned credits other than 1 per $1 (meta.earned)', { earned, total: ord1.total });
  rec('cb.setup.reward', rw && rw.to === R.id && rw.pts > 0, 'the referrer got the referral reward', rw);
  let r = await A(TOK.finance, 'POST', '/disputes', { order: o1.code, reason: 'fraudulent' }); const did = r.json && r.json.id;
  rec('cb.open', r.status === 200 && !!did, 'Finance records the dispute', r.text);
  const acc2 = o2.accounts[0]; let a2 = await one('SELECT sim FROM accounts WHERE id=$1', [acc2]);
  rec('cb.open.pauseall', a2.sim && a2.sim.pausedFor === did, 'the trader\'s other account is paused too', a2.sim);

  r = await A(TOK.support, 'PUT', `/disputes/${did}`, { status: 'lost' });
  let d = (await one('SELECT v FROM kv WHERE k=$1', ['dispute.' + did])).v; let o1b = await one('SELECT meta FROM orders WHERE code=$1', [o1.code]);
  rec('cb.support.lost', r.status === 403 && d.status === 'open' && o1b.meta.chargeback === 'open', 'Support cannot close a dispute as lost; nothing changes', { st: r.status, text: r.text, status: d.status });
  r = await A(TOK.support, 'PUT', `/disputes/${did}`, { status: 'accepted' }); rec('cb.support.accepted', r.status === 403, 'Support cannot accept a dispute', r.status);
  r = await A(TOK.support, 'PUT', `/disputes/${did}`, { evidence: 'Night note from Support' });
  d = (await one('SELECT v FROM kv WHERE k=$1', ['dispute.' + did])).v;
  rec('cb.support.note', r.status === 200 && (d.evidence || []).some((e) => e.text === 'Night note from Support'), 'Support can still add a note', r.text);
  r = await A(TOK.support, 'PUT', `/disputes/${did}`, { status: 'submitted' });
  rec('cb.support.submitted', r.status === 200 && (await one('SELECT v FROM kv WHERE k=$1', ['dispute.' + did])).v.status === 'submitted', 'Support can still mark evidence submitted', r.text);

  const bBefore = await pts(B.id); const rBefore = await pts(R.id); const aud0 = await L.maxId('audit');
  const [x1, x2] = await Promise.all([A(TOK.finance, 'PUT', `/disputes/${did}`, { status: 'lost' }), A(TOK.admin, 'PUT', `/disputes/${did}`, { status: 'lost' })]);
  const sts = [x1.status, x2.status].sort();
  rec('cb.race', sts[0] === 200 && sts[1] === 400, 'two lost requests at once: one closes it, the other is refused', { a: x1.status + ' ' + x1.text.slice(0, 120), b: x2.status + ' ' + x2.text.slice(0, 120) });
  await L.wait(500);
  const cbRows = await sql("SELECT delta FROM points_log WHERE user_id=$1 AND label=$2", [B.id, 'Chargeback ' + o1.code]);
  const want = Math.min(earned, Math.max(0, bBefore));
  rec('cb.clawback.exact', cbRows.length === 1 && -cbRows[0].delta === want, `exactly meta.earned (${earned}) credits taken back, once`, { rows: cbRows, want, bBefore });
  const upd = await sql("SELECT meta FROM audit WHERE id>$1 AND action='dispute.update' AND target=$2", [aud0, did]);
  rec('cb.audit.once', upd.length === 1 && upd[0].meta.status === 'lost' && upd[0].meta.closed && upd[0].meta.credits >= want, 'one dispute.update entry, with the accounts closed and credits taken back', upd.map((x) => x.meta));
  const bl = await sql("SELECT 1 FROM audit WHERE id>$1 AND action='list.blocklist' AND target=$2", [aud0, did]);
  rec('cb.blocklist.once', bl.length === 1, 'the Blocklist runs once', bl.length);
  const o1c = await one('SELECT meta FROM orders WHERE code=$1', [o1.code]); const rAfter = await pts(R.id);
  rec('cb.referral.back', o1c.meta.refReward && o1c.meta.refReward.back === Math.min(rw.pts, Math.max(0, rBefore)) && rBefore - rAfter === o1c.meta.refReward.back, 'the referrer\'s reward is taken back (affiliates.onRefund)', { rw: o1c.meta.refReward, rBefore, rAfter });
  rec('cb.referral.bell', !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title='A referred order was charged back'", [R.id])), 'the referrer is told it was charged back');
  rec('cb.order.mark', o1c.meta.chargeback === 'lost', 'the order is marked lost', o1c.meta.chargeback);
  const a1 = await one('SELECT phase, breach_reason FROM accounts WHERE id=$1', [o1.accounts[0]]); a2 = await one('SELECT phase, sim, reinstated_at FROM accounts WHERE id=$1', [acc2]);
  rec('cb.accounts', a1.phase === 'closed' && a1.breach_reason === 'Chargeback' && a2.phase === 'active' && !(a2.sim || {}).pausedFor && !!a2.reinstated_at, 'the order\'s account closes; the other opens again with reinstated_at set', { a1, a2 });
  d = (await one('SELECT v FROM kv WHERE k=$1', ['dispute.' + did])).v;
  rec('cb.kv', d.status === 'lost' && !!d.closed && d.blocked && !d.blocked.failed && (d.evidence || []).length === 1, 'the dispute is saved as lost, with the Blocklist result and the note kept', d);
  r = await A(TOK.finance, 'PUT', `/disputes/${did}`, { status: 'won' }); rec('cb.final', r.status === 400, 'a decided dispute cannot be changed', r.status);
  r = await A(TOK.finance, 'PUT', `/disputes/NOPE${Date.now()}`, { status: 'lost' }); rec('cb.404', r.status === 404, 'unknown dispute', r.status);
  r = await A(TOK.finance, 'PUT', `/disputes/${did}`, { status: 'bogus' }); rec('cb.badstatus', r.status === 400, 'unknown status refused', r.status);
  r = await api('app', 'PUT', `/api/admin/disputes/${did}`, { tok: B.tok, body: { status: 'won' } }); rec('cb.trader', r.status === 403 || r.status === 401, 'a trader cannot touch disputes', r.status);
  // clean the Blocklist entries this test made
  const blv = (await one("SELECT v FROM kv WHERE k='list.blocklist'")) || { v: [] };
  await sql("UPDATE kv SET v=$1 WHERE k='list.blocklist'", [JSON.stringify((blv.v || []).filter((x) => !(x && String(x.why || '').includes(did))))]);

  // ---- 2. Won: Support refused, Finance closes it, accounts open again with the inactivity clock restarted
  const W = await L.mkTrader('cbwon'); const w1 = await L.buy(W.tok, [it()]); const w2 = await L.buy(W.tok, [it()]);
  const W1 = w1.accounts[0]; const W2 = w2.accounts[0]; const C0 = await L.mkTrader('cbctl'); const c1 = await L.buy(C0.tok, [it()]);
  r = await A(TOK.support, 'POST', '/disputes', { order: w1.code, reason: 'unrecognized' }); const did2 = r.json && r.json.id;
  rec('won.open.support', r.status === 200 && !!did2, 'Support can still record a dispute', r.text);
  // inactivity while paused: both paused accounts and a control account have had no trade for 40 days
  await backdate([W1, W2, c1.accounts[0]]);
  r = await A(TOK.admin, 'POST', '/automations/run', {});
  let p1 = await one('SELECT phase, sim FROM accounts WHERE id=$1', [W1]); let p2 = await one('SELECT phase FROM accounts WHERE id=$1', [W2]); const pc = await one('SELECT phase, breach_reason FROM accounts WHERE id=$1', [c1.accounts[0]]);
  rec('idle.paused.skip', r.status === 200 && p1.phase === 'active' && p2.phase === 'active' && p1.sim.pausedFor === did2, 'accounts paused for a dispute are not closed for inactivity', { st: r.status, p1, p2, out: r.text.slice(0, 200) });
  rec('idle.control', pc.phase === 'breached' && /inactivity/i.test(pc.breach_reason || ''), 'an idle account that is not paused still closes (control)', pc);
  rec('idle.paused.nowarn', !(await one("SELECT 1 FROM auto_sent WHERE key LIKE $1", ['idlewarn:' + W1 + ':%'])), 'no inactivity warning while paused');
  r = await A(TOK.support, 'PUT', `/disputes/${did2}`, { status: 'won' });
  rec('won.support', r.status === 403 && (await one('SELECT v FROM kv WHERE k=$1', ['dispute.' + did2])).v.status === 'open', 'Support cannot close a dispute as won', r.status + ' ' + r.text);
  r = await A(TOK.finance, 'PUT', `/disputes/${did2}`, { status: 'won' });
  p1 = await one('SELECT phase, sim, reinstated_at FROM accounts WHERE id=$1', [W1]); p2 = await one('SELECT phase, sim, reinstated_at FROM accounts WHERE id=$1', [W2]);
  rec('won.finance', r.status === 200 && p1.phase === 'active' && !(p1.sim || {}).paused && !!p1.reinstated_at && !!p2.reinstated_at, 'Finance closes it as won: accounts open again with reinstated_at set', { st: r.status, p1, p2 });
  rec('won.nocb', !(await one("SELECT 1 FROM points_log WHERE user_id=$1 AND label LIKE 'Chargeback%'", [W.id])), 'a won dispute takes nothing back');
  r = await A(TOK.admin, 'POST', '/automations/run', {});
  p1 = await one('SELECT phase FROM accounts WHERE id=$1', [W1]);
  rec('idle.restart', p1.phase === 'active', 'after the dispute closes, the inactivity clock starts again from reinstated_at', p1);

  // ---- 3. Affiliate: a lost chargeback counts toward the refund-rate pause
  const X = await L.mkTrader('cbaff', { kyc: 'verified' }); await sql("UPDATE sessions SET ip='198.51.100.33' WHERE user_id=$1", [X.id]);
  const code = 'NCB' + Date.now().toString(36).slice(-6).toUpperCase();
  r = await A(TOK.admin, 'POST', '/affiliates/act', { user: X.id, op: 'add', code });
  rec('aff.add', r.status === 200, 'affiliate added', r.text);
  const st = await one("SELECT v FROM kv WHERE k='store.affiliates.settings'"); const lim = Number(((st && st.v) || {}).maxRefund == null ? 8 : st.v.maxRefund);
  const XB = await referred('cbaffbuy', code); const xo = [];
  for (let i = 0; i < 5; i++) xo.push(await L.buy(XB.tok, [it()]));
  const comm = await sql("SELECT code, meta->'comm' c FROM orders WHERE code = ANY($1)", [xo.map((x) => x.code)]);
  rec('aff.orders', comm.length === 5 && comm.every((x) => x.c && Number(x.c.aff) === X.id), 'five orders earned the affiliate commission', comm);
  r = await A(TOK.finance, 'POST', '/disputes', { order: xo[0].code, reason: 'fraudulent' }); const did3 = r.json && r.json.id;
  r = await A(TOK.finance, 'PUT', `/disputes/${did3}`, { status: 'lost' }); await L.wait(500);
  const xa = ((await one("SELECT v FROM kv WHERE k='list.affiliates'")).v || []).find((y) => y && y.user === X.id) || {};
  rec('aff.cb.pause', r.status === 200 && (lim > 0 ? xa.status === 'paused' && /Refund rate 20%/.test(xa.pausedWhy || '') : true), `1 chargeback in 5 orders (20%, limit ${lim}%) pauses the affiliate`, { st: r.status, xa });
  rec('aff.cb.audit', lim > 0 ? !!(await L.lastAudit('affiliate.autopause', X.id)) : true, 'the automatic pause is in the audit log');
  rec('aff.cb.bell', !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE '%commission taken back' AND body LIKE '%was charged back%'", [X.id])), 'the affiliate is told the commission was taken back after a chargeback');
  const blv3 = (await one("SELECT v FROM kv WHERE k='list.blocklist'")) || { v: [] };
  await sql("UPDATE kv SET v=$1 WHERE k='list.blocklist'", [JSON.stringify((blv3.v || []).filter((x) => !(x && String(x.why || '').includes(did3))))]);

  // ---- 4. Pay All Due skips banned and suspended affiliates (the commission is past the 30-day hold)
  await sql("UPDATE orders SET paid_at = now() - interval '40 days' WHERE code = ANY($1)", [xo.map((x) => x.code)]);
  const skipWhy = async () => { const q = await A(TOK.finance, 'POST', '/affiliates/pay-all', { dry: true }); return { st: q.status, paid: (q.json && q.json.paid || []).some((p) => p.user === X.id), skip: ((q.json && q.json.skipped) || []).find((k) => k.user === X.id) }; };
  let s0 = await skipWhy();
  rec('pay.active', s0.st === 200 && !s0.paid && s0.skip && !/banned|suspended/.test(s0.skip.why), 'an affiliate in good standing is judged on the usual checks', s0);
  for (const stt of ['banned', 'suspended']) {
    await sql('UPDATE users SET status=$2 WHERE id=$1', [X.id, stt]); s0 = await skipWhy();
    rec('pay.' + stt, s0.st === 200 && !s0.paid && s0.skip && s0.skip.why === 'Account ' + stt && s0.skip.amount > 0, `a ${stt} affiliate is skipped and listed`, s0);
  }
  // with no minimum, a banned affiliate is still not paid (the status check comes before every other one)
  const stv = (st && st.v) || null; await sql("INSERT INTO kv(k,v) VALUES('store.affiliates.settings',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify(Object.assign({}, stv || {}, { minPayout: 0 }))]);
  await sql("UPDATE users SET status='banned' WHERE id=$1", [X.id]); s0 = await skipWhy();
  rec('pay.banned.nomin', !s0.paid && s0.skip && s0.skip.why === 'Account banned', 'banned is checked before the minimum', s0);
  if (stv) await sql("UPDATE kv SET v=$1 WHERE k='store.affiliates.settings'", [JSON.stringify(stv)]); else await sql("DELETE FROM kv WHERE k='store.affiliates.settings'");
  await sql("UPDATE users SET status='active' WHERE id=$1", [X.id]);
  r = await A(TOK.support, 'POST', '/affiliates/pay-all', { dry: true }); rec('pay.support', r.status === 403, 'Support cannot run Pay All Due', r.status);

  // ---- 5. A step after the commit fails: the others still run, and the audit entry lists what failed
  // Two open payouts on the order's account; a trigger (lane database only, dropped below) makes denying the first one fail.
  const F5 = await L.mkTrader('cbfail'); const f1 = await L.buy(F5.tok, [it(50000)]); const FA = f1.accounts[0]; const pc1 = 'PO-NTF' + Date.now().toString(36).toUpperCase(); const pc2 = pc1 + 'B';
  for (const pcd of [pc1, pc2]) await sql("INSERT INTO payouts(code, account_id, user_id, number, gross, split, amount, method, rail, status) VALUES($1,$2,$3,1,100,80,80,'Test','test','requested')", [pcd, FA, F5.id]);
  await sql(`CREATE OR REPLACE FUNCTION nt_fail_deny() RETURNS trigger AS $$ BEGIN IF NEW.code = '${pc1}' AND NEW.status = 'denied' THEN RAISE EXCEPTION 'night test: deny refused'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await sql('DROP TRIGGER IF EXISTS nt_fail_deny ON payouts'); await sql('CREATE TRIGGER nt_fail_deny BEFORE UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION nt_fail_deny()');
  try {
    const fb = await pts(F5.id); const fo = await one('SELECT meta FROM orders WHERE code=$1', [f1.code]); const fe = Number(fo.meta.earned);
    r = await A(TOK.finance, 'POST', '/disputes', { order: f1.code, reason: 'fraudulent' }); const did5 = r.json && r.json.id; const aud5 = await L.maxId('audit');
    r = await A(TOK.finance, 'PUT', `/disputes/${did5}`, { status: 'lost' }); await L.wait(400);
    const au = await one("SELECT meta FROM audit WHERE id>$1 AND action='dispute.update' AND target=$2", [aud5, did5]);
    const ps = await sql('SELECT code, status FROM payouts WHERE code = ANY($1) ORDER BY code', [[pc1, pc2]]);
    rec('fail.200', r.status === 200 && (r.json.settleErrors || []).includes('deny payout ' + pc1), 'the close still answers, naming the failed step', r.text.slice(0, 300));
    rec('fail.audit', au && (au.meta.settleErrors || []).includes('deny payout ' + pc1) && JSON.stringify(au.meta.payoutsNotDenied) === JSON.stringify([pc1]), 'the audit entry lists settleErrors and payoutsNotDenied', au && au.meta);
    rec('fail.others', ps.find((x) => x.code === pc1).status === 'requested' && ps.find((x) => x.code === pc2).status === 'denied', 'the next payout is still denied', ps);
    rec('fail.rest', fb - (await pts(F5.id)) === Math.min(fe, Math.max(0, fb)) && !!(await one("SELECT 1 FROM audit WHERE id>$1 AND action='list.blocklist' AND target=$2", [aud5, did5])) && (await one('SELECT phase FROM accounts WHERE id=$1', [FA])).phase === 'closed', 'credits, account closure and the Blocklist still happen', { fb, fe });
    // the failed step is logged by the server (the I.alert('dispute') next to it goes to Slack, which is off locally)
    const logf = `/tmp/lane-${require('path').basename(require('path').resolve(__dirname, '../../..'))}-srv.log`; const logTxt = require('fs').existsSync(logf) ? require('fs').readFileSync(logf, 'utf8') : '';
    rec('fail.log', logTxt.includes(`dispute ${did5} deny payout ${pc1}`), 'the failed step is in the server log', logf);
    const blv5 = (await one("SELECT v FROM kv WHERE k='list.blocklist'")) || { v: [] };
    await sql("UPDATE kv SET v=$1 WHERE k='list.blocklist'", [JSON.stringify((blv5.v || []).filter((x) => !(x && String(x.why || '').includes(did5))))]);
  } finally { await sql('DROP TRIGGER IF EXISTS nt_fail_deny ON payouts'); await sql('DROP FUNCTION IF EXISTS nt_fail_deny()'); }

  await S.done();
})().catch(async (e) => { console.error(e); process.exitCode = 1; try { await L.pool.end(); } catch (e2) { /* closed */ } });

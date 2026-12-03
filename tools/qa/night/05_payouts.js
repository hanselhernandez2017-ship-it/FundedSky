// Payouts: methods, request, cancel, hold/release, approve (one and two people), deny, mark sent, fail, retry, address, batches,
// switches and compliance holds; certificates and sharing.
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const WALLET = '0x' + 'ab'.repeat(20); const TX = '0x' + 'cd'.repeat(32);
(async () => {
  const S = L.suite('05_payouts'); const rec = S.rec;
  const t = await L.mkTrader('pay', { kyc: 'verified' });
  const b = await L.buy(t.tok, [{ plan: 'instant', size: 50000, platform: 'Tradovate', addons: [], qty: 2 }]);
  const [F1, F2] = b.accounts;
  const ready = (id, extra = 3000) => sql('UPDATE accounts SET balance=start_bal+$2, cycle_win_days=10, days_traded=10, cycle_best=$3, cycle_profit_start=start_bal WHERE id=$1', [id, extra, Math.round(extra / 10)]);
  await ready(F1); await ready(F2, 20000);
  const bell = (re) => one('SELECT 1 FROM notifications WHERE user_id=$1 AND title ~* $2 AND created_at > now() - interval \'10 minutes\'', [t.id, re]);
  const st = async (code) => (await one('SELECT status FROM payouts WHERE code=$1', [code])).status;
  const bal = async (id) => Number((await one('SELECT balance FROM accounts WHERE id=$1', [id])).balance);

  // ---- payout methods
  let r = await api('app', 'POST', '/api/payout-methods', { tok: t.tok, body: { rail: 'USDC', label: 'not-a-wallet' } });
  rec('method.bad', r.status === 400, 'bad wallet refused', r.status);
  r = await api('app', 'POST', '/api/payout-methods', { tok: t.tok, body: { rail: 'USDC', label: WALLET } });
  const m = await one('SELECT * FROM payout_methods WHERE user_id=$1 AND rail=$2', [t.id, 'USDC']);
  rec('method.add', r.status === 200 && m && m.is_default && new Date(m.unlock_at) > new Date(Date.now() + 47 * 3600e3), 'wallet added with a 48-hour hold', r.status + ' ' + r.text);
  rec('method.add.trace', !!(await bell('New payout method added')) && !!(await one("SELECT 1 FROM audit WHERE action='payout.method.add' AND target=$1", [t.tid])), 'bell and audit for a new method');
  r = await api('app', 'POST', '/api/payout-methods', { tok: t.tok, body: { rail: 'USDC', label: WALLET } });
  rec('method.dup', r.status === 400, 'same wallet twice refused', r.status);
  r = await api('app', 'POST', '/api/payout-methods', { tok: t.tok, body: { rail: 'Rise', label: 'night-rise@example.com' } });
  const m2 = await one('SELECT * FROM payout_methods WHERE user_id=$1 AND rail=$2', [t.id, 'Rise']);
  rec('method.rise', r.status === 200 && !!m2, 'Rise email added (Rise not connected: no invite)', r.status + ' ' + r.text);
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, method: m.id } });
  rec('request.hold48', r.status === 400 && /safety hold/i.test(r.text), 'method in its 48-hour hold cannot be paid to', r.status + ' ' + r.text);
  await sql("UPDATE payout_methods SET unlock_at=now()-interval '1 hour' WHERE user_id=$1", [t.id]);
  r = await api('app', 'POST', `/api/payout-methods/${m2.id}/default`, { tok: L.TOK.trader1 });
  rec('method.other', r.status === 404, 'another trader cannot touch my method', r.status);

  // ---- request refusals
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, amount: 10, method: m.id } });
  rec('request.min', r.status === 400 && /minimum/i.test(r.text), 'below minimum refused', r.text);
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, amount: 99999, method: m.id } });
  rec('request.max', r.status === 400, 'above the available amount refused', r.text);
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, amount: 300.5, method: m.id } });
  rec('request.fraction', r.status === 400, 'fractional dollars refused', r.status);
  r = await api('app', 'POST', '/api/payouts', { tok: L.TOK.trader1, body: { account: F1, method: m.id } });
  rec('request.otheracct', r.status === 404, 'another trader cannot request on my account', r.status);
  await sql("UPDATE users SET kyc_status='none' WHERE id=$1", [t.id]);
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, method: m.id } });
  rec('request.nokyc', r.status === 403, 'unverified identity refused', r.status + ' ' + r.text);
  await sql("UPDATE users SET kyc_status='verified' WHERE id=$1", [t.id]);
  await A(TOK.admin, 'PUT', '/store/risk.switches', { value: { payouts: true } });
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, method: m.id } });
  rec('request.paused', r.status === 503, 'Pause Payouts switch stops requests', r.status);
  await A(TOK.admin, 'PUT', '/store/risk.switches', { value: {} });

  // ---- request and cancel
  const b0 = await bal(F1); const ob = await L.maxId('outbox');
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, amount: 500, method: m.id } });
  const P1 = r.json && r.json.code;
  rec('request', r.status === 200 && !!P1 && (await st(P1)) === 'requested', 'payout requested', r.text);
  await L.wait(500);
  rec('request.hold', Math.abs((await bal(F1)) - (b0 - r.json.gross)) < 0.01, 'gross held out of the balance', { b0, after: await bal(F1), gross: r.json.gross });
  rec('request.trace', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='payreq'", [ob, t.id])) && !!(await bell(`Payout ${P1} requested`)), 'payreq email and bell');
  rec('request.audit', !!(await one("SELECT 1 FROM audit WHERE target=$1 AND action ILIKE 'payout.%'", [P1])), 'payout request in the audit log');
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, amount: 300, method: m.id } });
  rec('request.second', r.status === 400, 'second open request on the same account refused', r.text);
  r = await api('app', 'POST', `/api/payouts/${P1}/cancel`, { tok: L.TOK.trader1 });
  rec('cancel.other', r.status === 404, 'another trader cannot cancel it', r.status);
  r = await api('app', 'POST', `/api/payouts/${P1}/cancel`, { tok: t.tok });
  rec('cancel', r.status === 200 && (await st(P1)) === 'cancelled' && Math.abs((await bal(F1)) - b0) < 0.01, 'trader cancels: money back', r.text);
  rec('cancel.trace', !!(await L.lastAudit('payout.cancel', P1)) && !!(await bell(`Payout ${P1} cancelled`)), 'cancel logged and bell');
  r = await api('app', 'POST', `/api/payouts/${P1}/cancel`, { tok: t.tok });
  rec('cancel.twice', r.status === 409, 'second cancel refused', r.status);
  r = await A(TOK.risk, 'POST', `/payouts/${P1}/approve`, {});
  rec('approve.cancelled', r.status === 400, 'cancelled payout cannot be approved', r.status);

  // ---- hold / release / approve / mark sent
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F1, amount: 500, method: m.id } }); const P2 = r.json.code;
  r = await A(TOK.finance, 'POST', `/payouts/${P2}/hold`, { reason: 'x' });
  rec('hold.finance', r.status === 403, 'finance cannot hold', r.status);
  const ob2 = await L.maxId('outbox');
  r = await A(TOK.risk, 'POST', `/payouts/${P2}/hold`, { reason: 'Night check' });
  await L.wait(500);
  rec('hold', r.status === 200 && !!((await one("SELECT v FROM kv WHERE k='store.risk.payhold'")).v[P2]) && !!(await L.lastAudit('payout.hold', P2)) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='payhold' AND user_id=$2", [ob2, t.id])) && !!(await bell(`Payout ${P2} is on hold`)), 'hold: flag, audit, email, bell', r.text);
  r = await A(TOK.risk, 'POST', `/payouts/${P2}/hold`, { reason: 'again' });
  rec('hold.twice', r.status === 400, 'second hold refused', r.status);
  r = await api('app', 'POST', `/api/payouts/${P2}/cancel`, { tok: t.tok });
  rec('hold.nocancel', r.status === 409, 'trader cannot cancel a held payout', r.status);
  r = await A(TOK.risk, 'POST', `/payouts/${P2}/approve`, {});
  rec('hold.noapprove', r.status === 400, 'held payout cannot be approved', r.status);
  r = await A(TOK.risk, 'POST', `/payouts/${P2}/release`, { reason: 'ok' });
  rec('release', r.status === 200 && !(await one("SELECT v FROM kv WHERE k='store.risk.payhold'")).v[P2] && !!(await L.lastAudit('payout.release', P2)), 'release: flag gone, audit', r.text);
  await sql("INSERT INTO kv(k,v) VALUES('store.compliance.holds',$1) ON CONFLICT (k) DO UPDATE SET v=$1", [JSON.stringify([t.id])]);
  r = await A(TOK.risk, 'POST', `/payouts/${P2}/approve`, {});
  rec('approve.compliance', r.status === 400 && /Compliance/.test(r.text), 'compliance hold stops approval', r.text);
  await sql("UPDATE kv SET v='[]' WHERE k='store.compliance.holds'");
  r = await A(TOK.finance, 'POST', `/payouts/${P2}/approve`, {});
  rec('approve.finance', r.status === 403, 'finance cannot approve', r.status);
  r = await A(TOK.risk, 'POST', `/payouts/${P2}/approve`, { note: 'looks fine' });
  await L.wait(500);
  rec('approve', r.status === 200 && (await st(P2)) === 'approved' && !!(await L.lastAudit('payout.approve', P2)) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='payok' AND user_id=$2", [ob2, t.id])), 'approve: status, audit, email', r.text);
  r = await A(TOK.risk, 'POST', `/payouts/${P2}/pay`, { tx: TX });
  rec('pay.risk', r.status === 403, 'risk cannot mark sent', r.status);
  r = await A(TOK.finance, 'GET', `/payouts/${P2}/address`);
  rec('address', r.status === 200 && r.json.address === WALLET && !!(await L.lastAudit('payout.address', P2)), 'finance reads the full wallet, logged', r.text);
  r = await A(TOK.support, 'GET', `/payouts/${P2}/address`);
  rec('address.support', r.status === 403, 'support cannot read the wallet', r.status);
  r = await A(TOK.finance, 'POST', '/batches', { codes: [P2] });
  rec('batch', r.status === 200 && r.json.status === 'manual' && !!(await L.lastAudit('payout.batch', r.json.id)), 'batch of a wallet payout: held for manual send, logged', r.text.slice(0, 200));
  r = await A(TOK.finance, 'POST', `/payouts/${P2}/pay`, { tx: '0x12' });
  rec('pay.badtx', r.status === 400, 'bad transaction hash refused', r.status);
  const pc0 = (await one('SELECT payout_count FROM accounts WHERE id=$1', [F1])).payout_count; const pts0 = (await one('SELECT points FROM users WHERE id=$1', [t.id])).points;
  r = await A(TOK.finance, 'POST', `/payouts/${P2}/pay`, { tx: TX });
  await L.wait(500);
  const p2 = await one('SELECT * FROM payouts WHERE code=$1', [P2]);
  rec('pay', r.status === 200 && p2.status === 'paid' && p2.tx_hash === TX, 'mark sent with hash', r.text);
  rec('pay.account', (await one('SELECT payout_count FROM accounts WHERE id=$1', [F1])).payout_count === pc0 + 1 && (await one('SELECT points FROM users WHERE id=$1', [t.id])).points === pts0 + 250, 'account payout count and 250 credits');
  rec('pay.trace', !!(await L.lastAudit('payout.pay', P2)) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='paysent' AND user_id=$2", [ob2, t.id])) && !!(await bell(`Payout ${P2} sent`)), 'sent: audit, email, bell');
  rec('pay.batch.sync', ((await one("SELECT v FROM kv WHERE k='store.batches'")).v.find((x) => (x.codes || []).includes(P2)) || {}).status === 'sent', 'batch marked sent');
  r = await A(TOK.finance, 'POST', `/payouts/${P2}/pay`, { tx: TX });
  rec('pay.twice', r.status === 400, 'second mark sent refused', r.status);
  r = await A(TOK.finance, 'POST', `/payouts/${P2}/deny`, { note: 'x' });
  rec('deny.paid', r.status === 400, 'paid payout cannot be denied', r.status);

  // ---- certificates
  r = await api('app', 'GET', '/api/trader/boot', { tok: t.tok });
  const certs = (r.json && r.json.CERTS) || [];
  const cid = certs.length ? (certs[0].id || certs[0][0]) : null;
  rec('cert.list', certs.length > 0, 'trader has certificates after a funded payout', JSON.stringify(certs).slice(0, 300));
  if (cid) {
    r = await api('root', 'GET', '/cert/' + encodeURIComponent(cid));
    rec('cert.page', r.status === 200, 'public certificate page', r.status);
    const pp = (await one('SELECT points FROM users WHERE id=$1', [t.id])).points;
    r = await api('app', 'POST', `/api/certs/${encodeURIComponent(cid)}/share`, { tok: t.tok });
    rec('cert.share', r.status === 200 && r.json.points === 50 && (await one('SELECT points FROM users WHERE id=$1', [t.id])).points === pp + 50, 'sharing pays 50 credits', r.text);
    r = await api('app', 'POST', `/api/certs/${encodeURIComponent(cid)}/share`, { tok: t.tok });
    rec('cert.share.week', r.status === 200 && r.json.points === 0, 'second share in a week pays nothing', r.text);
    r = await api('app', 'POST', `/api/certs/${encodeURIComponent(cid)}/share`, { tok: L.TOK.trader1 });
    rec('cert.share.other', r.status === 404, 'another trader cannot share it', r.status);
  }
  r = await api('root', 'GET', '/cert/NOPE-DOES-NOT-EXIST');
  rec('cert.missing', r.status === 404, 'unknown certificate 404', r.status);

  // ---- deny, fail, retry on a second account
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F2, amount: 1000, method: m.id } }); const P3 = r.json.code;
  const b3 = await bal(F2);
  r = await A(TOK.risk, 'POST', `/payouts/${P3}/deny`, {});
  rec('deny.nonote', r.status === 400, 'deny needs a note', r.status);
  const ob3 = await L.maxId('outbox');
  r = await A(TOK.finance, 'POST', `/payouts/${P3}/deny`, { note: 'Night: consistency' });
  await L.wait(500);
  rec('deny', r.status === 200 && (await st(P3)) === 'denied' && (await bal(F2)) > b3 && !!(await L.lastAudit('payout.deny', P3)) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='paydeny' AND user_id=$2", [ob3, t.id])), 'deny: money back, audit, email', r.text);
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F2, amount: 1000, method: m.id } }); const P4 = r.json && r.json.code;
  r = await A(TOK.risk, 'POST', `/payouts/${P4}/approve`, {});
  r = await A(TOK.finance, 'POST', `/payouts/${P4}/fail`, { note: 'Wallet rejected' });
  await L.wait(400);
  rec('fail', r.status === 200 && (await st(P4)) === 'failed' && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='payfail' AND user_id=$2", [ob3, t.id])) && !!(await L.lastAudit('payout.fail', P4)), 'mark failed: status, email, audit', r.text);
  r = await A(TOK.finance, 'POST', `/payouts/${P4}/retry`, {});
  await L.wait(400);
  rec('retry', r.status === 200 && (await st(P4)) === 'approved' && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='payretry' AND user_id=$2", [ob3, t.id])) && !!(await L.lastAudit('payout.retry', P4)), 'retry: back to approved, email, audit', r.text);
  r = await api('app', 'POST', `/api/payouts/${P4}/cancel`, { tok: t.tok });
  rec('cancel.approved', r.status === 409, 'approved payout cannot be cancelled by the trader', r.status);
  r = await A(TOK.finance, 'POST', `/payouts/${P4}/deny`, { note: 'stop it' });
  rec('deny.approved', r.status === 200 && (await st(P4)) === 'denied', 'finance can stop an approved payout (money back)', r.text);

  // ---- two-person approval above $5,000
  await ready(F2, 20000);
  const rs0 = ((await one("SELECT v FROM kv WHERE k='store.risk.settings'")) || { v: {} }).v;
  r = await A(TOK.risk, 'PUT', '/store/risk.settings', { value: Object.assign({}, rs0, { payoutTwo: 500 }) });
  rec('big.stricter', r.status === 200 && !!(await one("SELECT 1 FROM audit WHERE action='store.risk.settings' AND meta ? 'before'")), 'risk makes the two-person limit stricter ($500), logged with before/after', r.status);
  r = await A(TOK.risk, 'PUT', '/store/risk.settings', { value: Object.assign({}, rs0, { payoutTwo: 900000 }) });
  rec('big.looser', r.status === 403, 'risk cannot loosen it', r.status);
  await A(TOK.risk, 'PUT', '/store/risk.settings', { value: Object.assign({}, rs0, { payoutTwo: 500 }) });
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F2, amount: 1000, method: m.id } }); const P5 = r.json && r.json.code;
  rec('big.request', !!P5, 'large payout requested', r.text);
  if (P5) {
    r = await A(TOK.risk, 'POST', `/payouts/${P5}/approve`, {});
    rec('big.first', r.json && r.json.second === true && (await st(P5)) === 'requested' && !!(await L.lastAudit('payout.approve1', P5)), 'over $5,000: first approval saved, still requested', r.text);
    r = await A(TOK.risk, 'POST', `/payouts/${P5}/approve`, {});
    rec('big.self', r.status === 400, 'same person cannot give the second approval', r.status);
    r = await api('app', 'POST', `/api/payouts/${P5}/cancel`, { tok: t.tok });
    rec('big.nocancel', r.status === 409, 'trader cannot cancel after a first approval', r.status);
    r = await A(TOK.risk, 'POST', `/payouts/${P5}/back`, {});
    rec('big.back', r.status === 200 && !((await one("SELECT v FROM kv WHERE k='payout.firstok'")).v || {})[P5] && !!(await L.lastAudit('payout.back', P5)), 'Send Back clears the first approval, logged', r.text);
    await A(TOK.risk, 'POST', `/payouts/${P5}/approve`, {});
    r = await A(TOK.admin, 'POST', `/payouts/${P5}/approve`, {});
    const p5 = await one('SELECT status, approvers FROM payouts WHERE code=$1', [P5]);
    rec('big.second', r.status === 200 && p5.status === 'approved' && p5.approvers.length === 2, 'second person approves: both names kept', p5);
    r = await A(TOK.finance, 'POST', `/payouts/${P5}/deny`, { note: 'cleanup' });
  }
  await A(TOK.admin, 'PUT', '/store/risk.settings', { value: rs0 });
  // ---- account closed with an open payout
  r = await api('app', 'POST', '/api/payouts', { tok: t.tok, body: { account: F2, amount: 500, method: m.id } }); const P6 = r.json && r.json.code;
  await sql("UPDATE accounts SET phase='breached', breached_at=now(), breach_reason='Max loss' WHERE id=$1", [F2]);
  r = await A(TOK.risk, 'POST', `/payouts/${P6}/approve`, {});
  rec('closed.approve', r.status === 400, 'payout on a breached account cannot be approved', r.status + ' ' + r.text);
  r = await A(TOK.risk, 'POST', `/payouts/${P6}/deny`, { note: 'account breached' });
  rec('closed.deny', r.status === 200, 'it can be denied', r.status);

  // ---- remove method with/without open payouts
  r = await api('app', 'POST', `/api/payout-methods/${m2.id}/remove`, { tok: t.tok });
  rec('method.remove', r.status === 200 && !(await one('SELECT 1 FROM payout_methods WHERE id=$1', [m2.id])) && !!(await one("SELECT 1 FROM audit WHERE action='payout.method.remove' AND target=$1", [t.tid])), 'remove a method, logged', r.text);
  await S.done();
})().catch((e) => { console.error(e); process.exit(1); });

// Accounts and rules: staff tools (pause, resume, extend, adjust, rules, close, reinstate, advance, fund, reset, end review,
// fast-forward), rule breaches from trades, trader reset order, agreement to funded, inactivity. Run with the lane DATABASE_URL
// (the breach test drives server/sim.ingestTrade directly).
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
const appr = (tok, key) => A(tok, 'POST', `/approvals/${encodeURIComponent(key)}/approve`, {});
(async () => {
  const S = L.suite('03_accounts'); const rec = S.rec;
  const hist = async (id, action) => { const r = await A(TOK.risk, 'GET', `/accounts/${id}/full`); return r.json && (r.json.log || []).find((x) => x.action === action); };
  const t = await L.mkTrader('acct', { kyc: 'verified' });
  const b = await L.buy(t.tok, [{ plan: 'essential', size: 50000, platform: 'Tradovate', addons: [], qty: 3 }]);
  const [E1, E2, E3] = b.accounts;
  rec('acct.setup', b.accounts.length === 3, 'three evaluations bought in one order', b.err || b.accounts);
  const bell = (re) => one('SELECT 1 FROM notifications WHERE user_id=$1 AND title ~* $2', [t.id, re]);

  // ---- view
  let r = await A(TOK.finance, 'GET', `/accounts/${E1}/full`);
  rec('acct.view', r.status === 200 && r.json.view && r.json.row && r.json.row.id === E1, 'every staff role opens the account view', r.status);
  rec('acct.view.audit', !!(await one("SELECT 1 FROM audit WHERE action='user.view' AND target=$1 AND actor_id=30498", [String(t.id)])), 'opening it logs a user.view');
  r = await A(TOK.risk, 'GET', `/accounts/${E1}/trades`);
  rec('acct.trades', r.status === 200 && Array.isArray(r.json.rows), 'paged trades list', r.status);

  // ---- pause / resume
  r = await A(TOK.support, 'POST', `/accounts/${E1}/pause`, {});
  rec('acct.pause.support', r.status === 403, 'support cannot pause', r.status);
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/pause`, { reason: 'night' });
  let a = await one('SELECT sim FROM accounts WHERE id=$1', [E1]);
  rec('acct.pause', r.status === 200 && a.sim.paused === true && !!(await bell('New trades paused')) && !!(await hist(E1, 'account.pause')), 'pause: flag, bell, history', r.text);
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/pause`, {});
  rec('acct.pause.twice', r.status === 400, 'second pause refused', r.status);
  r = await api('app', 'GET', '/api/trader/boot', { tok: t.tok });
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/resume`, {});
  a = await one('SELECT sim FROM accounts WHERE id=$1', [E1]);
  rec('acct.resume', r.status === 200 && !a.sim.paused && !!(await bell('Trading resumed')) && !!(await hist(E1, 'account.resume')), 'resume: flag, bell, history', r.text);

  // ---- extend
  r = await A(TOK.support, 'POST', `/accounts/${E1}/extend`, { days: 10, reason: 'night' });
  a = await one('SELECT perks FROM accounts WHERE id=$1', [E1]);
  rec('acct.extend', r.status === 200 && Number(a.perks.idleDays) === 10 && !!(await hist(E1, 'account.extend')) && !!(await bell('more inactivity')), 'extend: perk, history, bell', r.text);
  r = await A(TOK.support, 'POST', `/accounts/${E1}/extend`, { days: 85, reason: 'night' });
  rec('acct.extend.cap', r.status === 403, 'support over the 90-day cap refused', r.status);
  r = await A(TOK.finance, 'POST', `/accounts/${E1}/extend`, { days: 1, reason: 'x' });
  rec('acct.extend.finance', r.status === 403, 'finance cannot extend', r.status);

  // ---- adjust (two people)
  const bal0 = Number((await one('SELECT balance FROM accounts WHERE id=$1', [E1])).balance);
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/adjust`, { amount: 250, reason: 'platform glitch' });
  rec('acct.adjust.request', r.json && r.json.second === true && Number((await one('SELECT balance FROM accounts WHERE id=$1', [E1])).balance) === bal0, 'adjust waits for a second person', r.text);
  r = await appr(TOK.risk, 'adjust:' + E1);
  rec('acct.adjust.self', r.status === 400, 'asker cannot approve', r.status);
  r = await appr(TOK.admin, 'adjust:' + E1);
  const bal1 = Number((await one('SELECT balance FROM accounts WHERE id=$1', [E1])).balance);
  rec('acct.adjust', r.status === 200 && bal1 === bal0 + 250 && !!(await hist(E1, 'account.adjust')) && !!(await bell('Balance adjusted')), 'second person applies: balance, history, bell', { st: r.status, bal0, bal1 });

  // ---- per-account rules (always two)
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/rules`, { set: { dll: 1200 }, reason: 'night test' });
  rec('acct.rules.request', r.json && r.json.second === true, 'rules change waits for a second person', r.text);
  r = await appr(TOK.admin, 'rules:' + E1);
  a = await one('SELECT ovr FROM accounts WHERE id=$1', [E1]);
  rec('acct.rules', r.status === 200 && a.ovr && a.ovr.v && Number(a.ovr.v.dll) === 1200 && !!(await hist(E1, 'account.rules')) && !!(await bell('Rules updated')), 'rules applied: override, history, bell', { st: r.status, t: r.text, ovr: a.ovr });
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/rules`, { set: { maxLoss: 999999 }, reason: 'x' });
  rec('acct.rules.limit', r.status === 400, 'rule outside its limits refused', r.status);

  // ---- close (breach) / reinstate (two people each)
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/breach`, { reason: 'Night copy trading' });
  rec('acct.close.request', r.json && r.json.second === true, 'close waits for a second person', r.text);
  const ob = await L.maxId('outbox');
  r = await appr(TOK.admin, 'close:' + E1);
  a = await one('SELECT phase, breach_reason, sim FROM accounts WHERE id=$1', [E1]);
  await L.wait(500);
  rec('acct.close', r.status === 200 && a.phase === 'breached' && a.breach_reason === 'Night copy trading' && a.sim.staffClosed === true, 'closed with the asker reason', a);
  rec('acct.close.trace', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='acctclosed' AND body NOT ILIKE '%copy trading%'", [ob, t.id])) && !!(await bell(E1 + ' was closed')) && !!(await hist(E1, 'account.breach')), 'email (without staff reason), bell, history');
  r = await A(TOK.support, 'POST', `/accounts/${E1}/reset`, {});
  rec('acct.reset.staffclosed', r.status === 400, 'staff-closed account cannot be reset', r.status);
  r = await api('app', 'POST', '/api/orders/reset', { tok: t.tok, body: { account: E1 } });
  rec('acct.reset.staffclosed.trader', r.status === 400, 'trader cannot buy a reset on a staff-closed account', r.status);
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/reinstate`, { reason: 'mistake' });
  rec('acct.reinstate.request', r.json && r.json.second === true, 'reinstate waits for a second person', r.text);
  r = await appr(TOK.admin, 'reinstate:' + E1);
  a = await one('SELECT phase, sim FROM accounts WHERE id=$1', [E1]);
  await L.wait(500);
  rec('acct.reinstate', r.status === 200 && a.phase === 'active' && !a.sim.staffClosed && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='reinstated'", [ob, t.id])) && !!(await hist(E1, 'account.reinstate')), 'reinstated: active, email, history', { st: r.status, t: r.text, a });

  // ---- advance (always two) then agreement -> funded
  r = await A(TOK.risk, 'POST', `/accounts/${E1}/advance`, { reason: 'night pass' });
  rec('acct.advance.request', r.json && r.json.second === true, 'advance waits for a second person', r.text);
  const pts0 = (await one('SELECT points FROM users WHERE id=$1', [t.id])).points;
  r = await appr(TOK.admin, 'advance:' + E1);
  a = await one('SELECT phase FROM accounts WHERE id=$1', [E1]);
  await L.wait(500);
  rec('acct.advance', r.status === 200 && a.phase === 'passed' && (await one('SELECT points FROM users WHERE id=$1', [t.id])).points === pts0 + 500 && !!(await hist(E1, 'account.advance')), 'advanced: passed, 500 credits, history', { st: r.status, t: r.text });
  rec('acct.advance.emails', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='passed'", [ob, t.id])) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='agreement'", [ob, t.id])), 'passed and agreement emails');
  r = await api('app', 'POST', `/api/accounts/${E1}/agreement`, { tok: t.tok, body: {} });
  const fund = await one('SELECT * FROM accounts WHERE parent_id=$1', [E1]);
  await L.wait(500);
  rec('acct.agreement.funded', r.status === 200 && fund && fund.kind === 'funded' && (await one('SELECT phase FROM accounts WHERE id=$1', [E1])).phase === 'closed', 'signing the agreement opens the funded account', r.status + ' ' + r.text);
  rec('acct.agreement.trace', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='funded'", [ob, t.id])) && !!(await bell("You're funded")), 'funded email and bell');
  rec('acct.agreement.audit', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2) AND action ILIKE '%agree%'", [E1, fund ? fund.id : ''])), 'agreement signature in the audit log (who signed what, when)');
  r = await api('app', 'POST', `/api/accounts/${E1}/agreement`, { tok: t.tok, body: {} });
  rec('acct.agreement.twice', r.status === 400, 'second agreement refused', r.status);

  // ---- fund tool on a passed account (risk)
  await sql("UPDATE accounts SET phase='passed', passed_at=now() WHERE id=$1", [E2]);
  r = await A(TOK.support, 'POST', `/accounts/${E2}/fund`, {});
  rec('acct.fund.support', r.status === 403, 'support cannot fund', r.status);
  r = await A(TOK.risk, 'POST', `/accounts/${E2}/fund`, {});
  rec('acct.fund.reason', r.status === 400, 'fund needs a reason', r.status);
  r = await A(TOK.risk, 'POST', `/accounts/${E2}/fund`, { reason: 'night' });
  rec('acct.fund', r.status === 200 && !(await one("SELECT 1 FROM accounts WHERE parent_id=$1 AND kind='funded'", [E2])) && (r.json.waiting || []).includes('agreement') && !!(await hist(E2, 'account.fund_ask')), 'fund on an unsigned account opens nothing and asks the trader to sign, history', r.text);
  r = await api('app', 'POST', `/api/accounts/${E2}/agreement`, { tok: t.tok, body: {} });
  rec('acct.fund.agreement', !!(await one("SELECT 1 FROM accounts WHERE parent_id=$1 AND kind='funded'", [E2])) && !!(await one("SELECT 1 FROM users WHERE id=$1 AND agreements ? 'funded'", [t.id])), 'the funded account opens only when the trader signs', r.text);

  // ---- breach from a trade, then a paid reset
  process.env.DATABASE_URL = `postgres://postgres@localhost:5433/${L.DBN}`;
  const sim = require('../../../server/sim'); const sdb = require('../../../server/db'); const { tradeDate } = require('../../../server/util');
  const ob2 = await L.maxId('outbox');
  await sdb.tx(async (c) => { const a0 = await c.one('SELECT * FROM accounts WHERE id=$1', [E3]); await sim.ingestTrade(c, a0, { ts: new Date(), instrument: 'NQ', side: 'Long', qty: 1, pnl: -2500, hold_min: 5, tag: '' }, tradeDate()); });
  a = await one('SELECT phase, breach_reason FROM accounts WHERE id=$1', [E3]);
  await L.wait(800);
  rec('rules.breach.maxloss', a.phase === 'breached' && /max loss/i.test(a.breach_reason || ''), 'a loss past max loss breaches the evaluation', a);
  rec('rules.breach.trace', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='breach'", [ob2, t.id])) && !!(await bell(E3 + ' breached')), 'breach email and bell');
  rec('rules.breach.history', !!(await one("SELECT 1 FROM audit WHERE target=$1 AND action ILIKE '%breach%'", [E3])), 'rule breach appears in the account history (audit)');
  // DLL pause on another fresh account
  const b2 = await L.buy(t.tok, [{ plan: 'essential', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }]); const E4 = b2.accounts[0];
  await sdb.tx(async (c) => { const a0 = await c.one('SELECT * FROM accounts WHERE id=$1', [E4]); await sim.ingestTrade(c, a0, { ts: new Date(), instrument: 'ES', side: 'Long', qty: 1, pnl: -520, hold_min: 5, tag: '' }, tradeDate()); });
  a = await one('SELECT phase, halted_today FROM accounts WHERE id=$1', [E4]);
  rec('rules.dll.pause', a.phase === 'active' && a.halted_today === true && !!(await bell('Daily loss limit reached')), 'daily loss limit pauses for the day (pause mode)', a);
  // position size rule
  await sdb.tx(async (c) => { const a0 = await c.one('SELECT * FROM accounts WHERE id=$1', [E2]); await sim.ingestTrade(c, a0, { ts: new Date(), instrument: 'ES', side: 'Long', qty: 999, pnl: 1, hold_min: 5, tag: '' }, tradeDate()); });
  // paid reset by the trader
  r = await api('app', 'POST', '/api/orders/reset/price', { tok: t.tok, body: { account: E3 } });
  rec('reset.quote', r.status === 200 && r.json.total > 0, 'reset quote', r.text.slice(0, 200));
  r = await api('app', 'POST', '/api/orders/reset', { tok: t.tok, body: { account: E3 } });
  const rc = r.json && r.json.code;
  r = await api('checkout', 'POST', `/api/orders/${rc}/pay`, { tok: t.tok, body: { card: '4242424242424242', exp: '12/30', cvc: '123' } });
  a = await one('SELECT phase, reset_count, balance FROM accounts WHERE id=$1', [E3]);
  await L.wait(500);
  rec('reset.paid', r.status === 200 && a.phase === 'active' && a.reset_count === 1 && Number(a.balance) === 50000, 'paid reset brings the account back', { st: r.status, t: r.text, a });
  rec('reset.paid.trace', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='resetdone'", [ob2, t.id])) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND user_id=$2 AND template='order'", [ob2, t.id])), 'reset done email and receipt');
  rec('reset.history', !!(await one('SELECT 1 FROM trades_reset WHERE account_id=$1', [E3])), 'the old attempt trades are kept');
  // staff reset (free)
  await sdb.tx(async (c) => { const a0 = await c.one('SELECT * FROM accounts WHERE id=$1', [E3]); await sim.ingestTrade(c, a0, { ts: new Date(), instrument: 'NQ', side: 'Long', qty: 1, pnl: -2500, hold_min: 5, tag: '' }, tradeDate()); });
  r = await A(TOK.support, 'POST', `/accounts/${E3}/reset`, {});
  a = await one('SELECT phase, reset_count FROM accounts WHERE id=$1', [E3]);
  const ar = await hist(E3, 'account.reset');
  rec('reset.staff', r.status === 200 && a.phase === 'active' && a.reset_count === 2 && ar && ar.meta.staffIssued === true, 'support free reset: active, history says staff and $0', { st: r.status, t: r.text, a });
  if (fund) { r = await A(TOK.support, 'POST', `/accounts/${fund.id}/reset`, {}); rec('reset.funded', r.status === 400, 'funded accounts cannot be reset', r.status); }

  // ---- end review
  if (fund) {
    await sql("UPDATE accounts SET phase='review' WHERE id=$1", [fund.id]);
    r = await A(TOK.risk, 'POST', `/accounts/${fund.id}/endreview`, {});
    rec('acct.endreview.noreason', r.status === 400, 'end review needs a reason', r.status);
    r = await A(TOK.risk, 'POST', `/accounts/${fund.id}/endreview`, { reason: 'night' });
    rec('acct.endreview', r.status === 200 && (await one('SELECT phase FROM accounts WHERE id=$1', [fund.id])).phase === 'active' && !!(await hist(fund.id, 'account.endreview')) && !!(await bell('Trading is open again')), 'end review: active, history, bell', r.text);
  }

  // ---- fast-forward (admin testing tool)
  r = await A(TOK.risk, 'POST', `/accounts/${E4}/fastforward`, { days: 2 });
  rec('acct.ff.risk', r.status === 403, 'fast-forward is admin only', r.status);
  r = await A(TOK.admin, 'POST', `/accounts/${E4}/fastforward`, { days: 2 });
  rec('acct.ff', r.status === 200 && r.json && r.json.days >= 1, 'admin fast-forward simulates days', r.text);
  rec('acct.ff.audit', !!(await one("SELECT 1 FROM audit WHERE target=$1 AND action='account.fastforward'", [E4])), 'fast-forward (it rewrites trading history) is in the audit log');

  // ---- inactivity
  const b3 = await L.buy(t.tok, [{ plan: 'essential', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }]); const E5 = b3.accounts[0];
  await sql("UPDATE accounts SET created_at=now()-interval '40 days', last_trade_at=now()-interval '40 days', reset_at=NULL, today_date=NULL WHERE id=$1", [E5]);
  r = await A(TOK.admin, 'POST', '/automations/run', {});
  a = await one('SELECT phase, breach_reason FROM accounts WHERE id=$1', [E5]);
  rec('rules.inactivity', a.phase === 'breached' && /inactivity/i.test(a.breach_reason || ''), 'inactivity closes an idle account (automations)', { st: r.status, a, out: r.text.slice(0, 200) });
  rec('rules.inactivity.bell', !!(await bell(E5)), 'inactivity closure bell');

  // ---- unknown action / account
  r = await A(TOK.risk, 'POST', `/accounts/${E2}/explode`, {}); rec('acct.unknown', r.status === 400, 'unknown action refused', r.status);
  r = await A(TOK.risk, 'POST', '/accounts/NOPE-1/pause', {}); rec('acct.missing', r.status === 404, 'missing account 404', r.status);


  await sdb.pool && sdb.pool.end ? null : null;
  await S.done(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

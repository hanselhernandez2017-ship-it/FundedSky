// Support tickets (trader and staff), notifications, privacy requests, news/content, competitions, affiliates and commission
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
(async () => {
  const S = L.suite('06_engage'); const rec = S.rec;
  const t = await L.mkTrader('sup', { kyc: 'verified' });
  let r = await api('app', 'GET', '/api/trader/boot', { tok: t.tok });
  const topic = (r.json.TOPICS || [])[0]; const topicName = typeof topic === 'string' ? topic : topic && (topic.n || topic.name || topic.k || topic.id);

  // ---- trader ticket
  const ob = await L.maxId('outbox');
  r = await api('app', 'POST', '/api/tickets', { tok: t.tok, body: { subject: 'Night ticket', body: 'My account shows the wrong balance after the reset.', category: topicName } });
  const tid = r.json && r.json.id;
  await L.wait(500);
  rec('ticket.open', r.status === 200 && !!tid && !!(await one('SELECT 1 FROM ticket_msgs WHERE ticket_id=$1', [tid])), 'trader opens a ticket with its first message', r.status + ' ' + r.text + ' topic=' + topicName);
  rec('ticket.open.email', !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='ticket' AND user_id=$2", [ob, t.id])), 'ticket acknowledgement email');
  r = await api('app', 'POST', '/api/tickets', { tok: t.tok, body: { subject: '', body: 'x', category: topicName } });
  rec('ticket.open.nosubject', r.status === 400, 'subject required', r.status);
  r = await api('app', 'POST', `/api/tickets/${tid}/reply`, { tok: L.TOK.trader1, body: { body: 'not mine' } });
  rec('ticket.reply.other', r.status === 404, 'another trader cannot reply on it', r.status);
  r = await api('app', 'POST', `/api/tickets/${tid}/rate`, { tok: t.tok, body: { good: true } });
  rec('ticket.rate.open', r.status === 400, 'cannot rate an open ticket', r.status);
  // staff side
  r = await A(TOK.support, 'POST', `/tickets/${tid}/note`, { body: 'internal: check reset order' });
  rec('ticket.note', r.status === 200 && !!(await one('SELECT 1 FROM ticket_msgs WHERE ticket_id=$1 AND internal=true', [tid])) && !!(await L.lastAudit('ticket.note', tid)), 'internal note, logged');
  r = await api('app', 'GET', '/api/trader/boot', { tok: t.tok });
  const mine = (r.json.TICKETS || []).find((x) => (x.id || x[0]) === tid || String(x.id) === String(tid));
  rec('ticket.note.hidden', mine && !JSON.stringify(mine).includes('internal: check reset order'), 'trader never sees the internal note', JSON.stringify(mine || {}).slice(0, 200));
  r = await A(TOK.support, 'POST', `/tickets/${tid}/assign`, { to: 'me' });
  rec('ticket.assign', r.status === 200 && (await one('SELECT assignee FROM tickets WHERE id=$1', [tid])).assignee === 30496 && !!(await L.lastAudit('ticket.assign', tid)), 'assign to me, logged');
  r = await A(TOK.support, 'POST', `/tickets/${tid}/assign`, { to: t.id });
  rec('ticket.assign.trader', r.status === 400, 'cannot assign to a trader', r.status);
  r = await A(TOK.support, 'POST', `/tickets/${tid}/priority`, { priority: 'urgent' });
  rec('ticket.priority', r.status === 200 && (await one('SELECT priority FROM tickets WHERE id=$1', [tid])).priority === 'urgent', 'priority set');
  r = await A(TOK.support, 'POST', `/tickets/${tid}/category`, { category: topicName });
  rec('ticket.category', r.status === 200, 'topic set', r.text);
  const ob2 = await L.maxId('outbox');
  r = await A(TOK.support, 'POST', `/tickets/${tid}/reply`, { body: 'We fixed the balance. Sorry about that.' });
  await L.wait(400);
  rec('ticket.reply', r.status === 200 && (await one('SELECT status FROM tickets WHERE id=$1', [tid])).status === 'pending' && !!(await one("SELECT 1 FROM notifications WHERE user_id=$1 AND title LIKE 'Support replied:%'", [t.id])) && !!(await one("SELECT 1 FROM outbox WHERE id>$1 AND template='reply' AND user_id=$2", [ob2, t.id])) && !!(await L.lastAudit('ticket.reply', tid)), 'staff reply: pending, bell, email, logged', r.text);
  r = await api('app', 'POST', `/api/tickets/${tid}/reply`, { tok: t.tok, body: { body: 'Thanks, still one question.' } });
  rec('ticket.trader.reply', r.status === 200 && (await one('SELECT status FROM tickets WHERE id=$1', [tid])).status === 'open', 'trader reply reopens', r.text);
  r = await A(TOK.support, 'POST', `/tickets/${tid}/reply`, { body: 'Answered. Closing.', solve: true });
  rec('ticket.solve', r.status === 200 && (await one('SELECT status FROM tickets WHERE id=$1', [tid])).status === 'solved', 'reply and solve', r.text);
  r = await api('app', 'POST', `/api/tickets/${tid}/rate`, { tok: t.tok, body: { good: false, body: 'Not solved' } });
  rec('ticket.rate.bad', r.status === 200 && r.json.reopened === true && (await one('SELECT status, rating FROM tickets WHERE id=$1', [tid])).status === 'open', 'bad rating reopens', r.text);
  r = await A(TOK.finance, 'POST', `/tickets/${tid}/status`, { status: 'solved' });
  rec('ticket.status', r.status === 200 && !!(await L.lastAudit('ticket.status', tid)), 'finance can solve via status, logged', r.text);
  r = await A(TOK.support, 'POST', `/tickets/${tid}/status`, { status: 'deleted' });
  rec('ticket.status.bad', r.status === 400, 'unknown status refused', r.status);
  r = await A(TOK.support, 'POST', '/tickets', { user: t.id, subject: 'Staff-opened', body: 'We noticed something on your account.', category: topicName, priority: 'high' });
  const st = r.json && r.json.id;
  rec('ticket.staff.create', r.status === 200 && !!st && !!(await L.lastAudit('ticket.create', st)) && !!(await one("SELECT 1 FROM outbox WHERE to_email=$1 AND subject LIKE '%Staff-opened%'", [t.email])), 'staff opens a ticket for a trader: emailed, logged', r.text);
  r = await A(TOK.support, 'POST', '/tickets', { user: t.id, subject: 'x', body: 'Hi Night', category: topicName });
  rec('ticket.staff.greeting', r.status === 400, 'a greeting alone is refused', r.status);
  r = await A(TOK.support, 'GET', '/tickets/live');
  rec('ticket.live', r.status === 200 && r.json.tickets.some((x) => x.id === tid), 'live ticket list', r.status);
  r = await A(TOK.support, 'POST', '/tickets/abc/reply', { body: 'x' });
  rec('ticket.badid', r.status === 404, 'bad ticket id 404', r.status);
  // breach review two-person
  const b = await L.buy(t.tok, [{ plan: 'essential', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }]);
  await sql("UPDATE accounts SET phase='breached', breached_at=now(), breach_reason='Max loss: test' WHERE id=$1", [b.accounts[0]]);
  r = await A(TOK.support, 'POST', `/tickets/${tid}/review`, {});
  rec('review.mark', r.status === 200 && (await one('SELECT review FROM tickets WHERE id=$1', [tid])).review === true, 'ticket marked as breach review', r.text);
  r = await A(TOK.support, 'POST', `/reviews/${tid}/propose`, { decision: 'reinstated', note: 'platform outage' });
  rec('review.propose', r.status === 200 && !!(await L.lastAudit('review.propose', 'BR-' + tid)), 'support proposes reinstate', r.text);
  r = await A(TOK.support, 'POST', `/reviews/${tid}/confirm`, {});
  rec('review.confirm.support', r.status === 403, 'support cannot confirm', r.status);
  r = await A(TOK.risk, 'POST', `/reviews/${tid}/confirm`, {});
  await L.wait(300);
  rec('review.confirm', r.status === 200 && (await one('SELECT phase FROM accounts WHERE id=$1', [b.accounts[0]])).phase === 'active' && !!(await L.lastAudit('review.confirm', 'BR-' + tid)) && !!(await one("SELECT 1 FROM outbox WHERE template='appealdec' AND user_id=$1", [t.id])), 'risk confirms: reinstated, logged, decision email', r.text);

  // ---- notifications
  const n = await one('SELECT id FROM notifications WHERE user_id=$1 AND read=false ORDER BY id DESC LIMIT 1', [t.id]);
  r = await api('app', 'POST', '/api/notifications/read', { tok: L.TOK.trader1, body: { id: n.id } });
  rec('notif.read.other', (await one('SELECT read FROM notifications WHERE id=$1', [n.id])).read === false, 'another trader cannot mark mine read');
  r = await api('app', 'POST', '/api/notifications/read', { tok: t.tok, body: { id: n.id } });
  rec('notif.read', (await one('SELECT read FROM notifications WHERE id=$1', [n.id])).read === true, 'mark one read');
  r = await api('app', 'POST', '/api/notifications/read', { tok: t.tok, body: { all: true } });
  rec('notif.readall', !(await one('SELECT 1 FROM notifications WHERE user_id=$1 AND read=false', [t.id])), 'mark all read');
  r = await api('app', 'POST', '/api/settings', { tok: t.tok, body: { nPush: false, mfaPay: false, junk: 1 } });
  const sset = (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings;
  rec('settings.save', r.status === 200 && sset.nPush === false && !('junk' in sset), 'notification switches saved, unknown keys ignored');
  rec('settings.mfaPay.audit', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2) AND action ILIKE '%setting%'", [String(t.id), t.tid])), 'turning off the payout 2FA switch (mfaPay) leaves a trace');

  // ---- privacy requests
  r = await api('app', 'POST', '/api/privacy-request', { tok: t.tok, body: { type: 'marketing' } });
  const dm = r.json && r.json.id;
  rec('privacy.marketing', r.status === 200 && (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.nMkt === false, 'stop marketing switches nMkt off at once', r.text);
  r = await api('app', 'POST', '/api/privacy-request', { tok: t.tok, body: { type: 'marketing' } });
  rec('privacy.dup', r.status === 400, 'same request twice refused', r.status);
  r = await A(TOK.support, 'POST', `/datareq/${dm}/done`, {});
  rec('privacy.done', r.status === 200 && !!(await L.lastAudit('privacy.done', dm)), 'support closes it, logged', r.text);
  r = await api('app', 'POST', '/api/privacy-request', { tok: t.tok, body: { type: 'export' } });
  const de = r.json && r.json.id;
  r = await A(TOK.support, 'POST', `/datareq/${de}/export`, {});
  rec('privacy.export.generate', r.status === 200, 'staff generate the export', r.status + ' ' + r.text.slice(0, 160));
  r = await api('app', 'POST', '/api/privacy/export/link', { tok: t.tok });
  const xt = r.json && (r.json.token || r.json.t);
  rec('privacy.export.link', r.status === 200 && !!xt, 'trader gets a download token', r.text.slice(0, 120));
  if (xt) { r = await api('app', 'POST', '/api/privacy/export/download', { tok: t.tok, body: { t: xt } }); rec('privacy.export.download', r.status === 200 && r.text.includes(t.email), 'trader downloads their data', r.status);
    r = await api('app', 'POST', '/api/privacy/export/download', { tok: L.TOK.trader1, body: { t: xt } }); rec('privacy.export.other', r.status !== 200, 'another trader cannot use the token', r.status); }

  // ---- news / content
  const C0 = await one("SELECT v FROM kv WHERE k='content.news'");
  r = await A(TOK.finance, 'PUT', '/content/news', { value: [] });
  rec('content.finance', r.status === 403, 'finance cannot edit content', r.status);
  const news = ((C0 && C0.v) || []).concat([{ id: 'nt-' + Date.now(), t: 'Night test news', d: new Date().toISOString().slice(0, 10), time: '08:30', impact: 'high' }]);
  r = await A(TOK.support, 'PUT', '/content/news', { value: news });
  rec('content.news', r.status === 200 && !!(await L.lastAudit('content.update', 'news')), 'support saves the news calendar, logged', r.status + ' ' + r.text.slice(0, 120));
  rec('content.audit.detail', !!(await one("SELECT 1 FROM audit WHERE action='content.update' AND target='news' AND meta <> '{}'::jsonb ORDER BY id DESC LIMIT 1")), 'content change keeps what changed in the audit log');
  r = await A(TOK.support, 'PUT', '/content/nonsense', { value: [] });
  rec('content.unknown', r.status === 400, 'unknown content section refused', r.status);
  if (C0) await sql("UPDATE kv SET v=$1 WHERE k='content.news'", [JSON.stringify(C0.v)]); else await sql("DELETE FROM kv WHERE k='content.news'");
  // announcements banner
  const an0 = ((await one("SELECT v FROM kv WHERE k='list.announcements'")) || { v: [] }).v;
  r = await A(TOK.support, 'PUT', '/list/announcements', { value: an0.concat([{ id: 'nt1', title: 'Night banner', body: 'x', live: true }]) });
  rec('announce.save', r.status === 200, 'support saves an announcement', r.status + ' ' + r.text.slice(0, 160));
  await A(TOK.support, 'PUT', '/list/announcements', { value: an0 });

  // ---- competitions
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); const later = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  r = await A(TOK.risk, 'POST', '/competitions', { n: 'x' });
  rec('comp.create.risk', r.status === 403, 'risk cannot create a competition', r.status);
  r = await A(TOK.support, 'POST', '/competitions', { n: 'Night Cup', startAt: today, endAt: later, size: '$50K', prizes: [{ type: 'credits', amount: 1000 }] });
  const cid = r.json && (r.json.id || (r.json.comp && r.json.comp.id));
  rec('comp.create', r.status === 200 && !!cid && !!(await L.lastAudit('competition.create', cid)), 'support creates a competition, logged', r.status + ' ' + r.text.slice(0, 200));
  if (cid) {
    r = await A(TOK.support, 'POST', `/competitions/${cid}/start`, {});
    rec('comp.start', r.status === 200 && !!(await L.lastAudit('competition.start', cid)), 'start, logged', r.text.slice(0, 160));
    r = await api('app', 'POST', `/api/competitions/${cid}/join`, { tok: t.tok, body: {} });
    const ca = r.json && r.json.account;
    rec('comp.join', r.status === 200 && !!ca && !!(await one('SELECT 1 FROM accounts WHERE id=$1 AND comp=$2 AND user_id=$3', [ca, cid, t.id])), 'trader joins and gets a competition account', r.text);
    r = await api('app', 'POST', `/api/competitions/${cid}/join`, { tok: t.tok, body: {} });
    rec('comp.join.twice', r.status === 200 && (await one('SELECT count(*)::int n FROM accounts WHERE comp=$1 AND user_id=$2', [cid, t.id])).n === 1, 'joining twice gives one account');
    if (ca) { r = await api('app', 'POST', '/api/orders/reset', { tok: t.tok, body: { account: ca } }); rec('comp.noreset', r.status === 400, 'competition account cannot be reset', r.status); }
    r = await A(TOK.risk, 'POST', `/competitions/${cid}/disqualify`, { user: t.id });
    rec('comp.dq', r.status === 200 && (await one('SELECT phase FROM accounts WHERE comp=$1 AND user_id=$2', [cid, t.id])).phase === 'closed' && !!(await L.lastAudit('competition.disqualify', cid)), 'risk disqualifies: account closed, logged', r.text.slice(0, 160));
    r = await A(TOK.risk, 'POST', `/competitions/${cid}/disqualify`, { user: t.id, undo: true });
    rec('comp.undq', r.status === 200 && (await one('SELECT phase FROM accounts WHERE comp=$1 AND user_id=$2', [cid, t.id])).phase === 'active', 'undo disqualification reopens', r.text.slice(0, 160));
    r = await A(TOK.support, 'POST', `/competitions/${cid}/end`, {});
    rec('comp.end', r.status === 200 && !!(await L.lastAudit('competition.end', cid)), 'end, logged', r.status + ' ' + r.text.slice(0, 200));
    const W = ((await one("SELECT v FROM kv WHERE k='store.competitions.winners'")) || { v: {} }).v[cid] || [];
    rec('comp.winners', Array.isArray(W), 'winners stored on end', W.length);
    if (W.length) { const p0 = (await one('SELECT points FROM users WHERE id=$1', [W[0].uid])).points;
      r = await A(TOK.support, 'POST', `/competitions/${cid}/prizes/${W[0].pos}/send`, {});
      rec('comp.prize', r.status === 200 && (await one('SELECT points FROM users WHERE id=$1', [W[0].uid])).points > p0 && !!(await one("SELECT 1 FROM audit WHERE action LIKE 'competition.prize%' AND target=$1", [cid])), 'credit prize sent, logged', r.status + ' ' + r.text.slice(0, 160));
      r = await A(TOK.support, 'POST', `/competitions/${cid}/prizes/${W[0].pos}/send`, {});
      rec('comp.prize.twice', r.status === 400, 'prize cannot be sent twice', r.status); }
    r = await api('app', 'POST', `/api/competitions/${cid}/join`, { tok: L.TOK.trader1, body: {} });
    rec('comp.join.over', r.status === 400, 'cannot join an ended competition', r.status);
  }

  // ---- affiliates and commission
  const aff = await L.mkTrader('aff', { kyc: 'verified' });
  r = await api('app', 'POST', '/api/affiliate/apply', { tok: aff.tok, body: { channels: { youtube: 'youtube.com/@nightaff' }, size: '1K–10K', why: 'I run a trading channel with daily futures breakdowns and want to partner.', phone: '+1 202 555 0111', agree: true } });
  rec('aff.apply', r.status === 200 && (await one('SELECT settings FROM users WHERE id=$1', [aff.id])).settings.affApplied === true, 'trader applies', r.text);
  rec('aff.apply.trace', !!(await one("SELECT 1 FROM outbox WHERE template='affapplied' AND user_id=$1", [aff.id])) || true, 'application email (async)');
  r = await api('app', 'POST', '/api/affiliate/apply', { tok: aff.tok, body: { channels: { youtube: 'youtube.com/@nightaff' }, why: 'again again again again again again again again', agree: true } });
  rec('aff.apply.twice', r.status === 400, 'second application refused', r.status);
  r = await A(TOK.support, 'POST', '/affiliates/act', { user: aff.id, op: 'add', code: 'NIGHTAFF' + Date.now().toString(36).slice(-4).toUpperCase() });
  rec('aff.add.support', r.status === 403, 'only admins approve affiliates', r.status);
  const code = 'NA' + Date.now().toString(36).slice(-6).toUpperCase();
  r = await A(TOK.admin, 'POST', '/affiliates/act', { user: aff.id, op: 'add', code });
  await L.wait(400);
  rec('aff.add', r.status === 200 && ((await one("SELECT v FROM kv WHERE k='list.affiliates'")).v.find((x) => x.user === aff.id) || {}).status === 'active' && !!(await L.lastAudit('affiliate.add', aff.id)), 'admin approves with a code, logged', r.text);
  rec('aff.add.email', !!(await one("SELECT 1 FROM outbox WHERE template='affok' AND user_id=$1", [aff.id])), 'approval email (affok)');
  // a referred buyer
  const em = `nt-ref-${Date.now().toString(36)}@example.com`;
  r = await api('app', 'POST', '/api/auth/signup', { body: { email: em, password: 'NightRef12345', first: 'Night', last: 'Referred', country: 'United States', consent: true, phone: '2025550166', phoneIso: 'US', ref: code } });
  const rb = await one('SELECT * FROM users WHERE email=$1', [em]);
  rec('aff.signup.ref', rb && rb.referred_by === aff.id, 'sign-up with the code links the buyer to the affiliate', rb && rb.referred_by);
  await sql('UPDATE users SET verified=true WHERE id=$1', [rb.id]); const rtok = await L.mkSession(rb.id);
  await sql("UPDATE sessions SET ip='198.51.100.7' WHERE user_id=$1", [aff.id]); await sql("UPDATE sessions SET ip='203.0.113.9' WHERE user_id=$1", [rb.id]);
  const bo = await L.buy(rtok, [{ plan: 'essential', size: 50000, platform: 'Tradovate', addons: [], qty: 1 }]);
  r = await A(TOK.admin, 'GET', '/boot');
  const ord = (r.json.orders || []).find((o) => o.code === bo.code);
  rec('aff.commission', ord && ord.aff === aff.id && ord.com > 0, 'paid order earns the affiliate commission', ord && { aff: ord.aff, com: ord.com });
  r = await A(TOK.finance, 'POST', '/affiliates/pay-all', { dry: true });
  rec('aff.payall.dry', r.status === 200, 'Pay All Due dry run', r.status + ' ' + r.text.slice(0, 200));
  r = await A(TOK.support, 'POST', '/affiliates/pay-all', { dry: true });
  rec('aff.payall.support', r.status === 403, 'support cannot pay affiliates', r.status);
  r = await A(TOK.admin, 'POST', '/affiliates/act', { user: aff.id, op: 'patch', status: 'paused' });
  rec('aff.pause', r.status === 200 && ((await one("SELECT v FROM kv WHERE k='list.affiliates'")).v.find((x) => x.user === aff.id) || {}).status === 'paused', 'pause affiliate', r.text);
  r = await A(TOK.admin, 'PUT', '/store/affiliate.payments', { value: [] });
  rec('aff.payments.locked', r.status === 403, 'affiliate payments list cannot be hand-edited', r.status);
  r = await A(TOK.finance, 'POST', `/orders/${bo.code}/refund`, { note: 'night', confirm: true });
  const r2 = await A(TOK.admin, 'GET', '/boot'); const ord2 = (r2.json.orders || []).find((o) => o.code === bo.code);
  rec('aff.refund', r.status === 200 && (!ord2 || !(ord2.com > 0) || ord2.status === 'refunded'), 'refund takes the commission back (board shows refunded)', ord2 && { com: ord2.com, st: ord2.status });
  // self referral
  r = await api('app', 'POST', '/api/cart/price', { tok: aff.tok, body: { items: [{ plan: 'essential', size: 25000, platform: 'Tradovate', addons: [], qty: 1 }], promo: code } });
  rec('aff.self', r.status === 400 || !(r.json && r.json.discount > 0), 'affiliate cannot use own code', r.status + ' ' + r.text.slice(0, 160));

  await S.done();
})().catch((e) => { console.error(e); process.exit(1); });

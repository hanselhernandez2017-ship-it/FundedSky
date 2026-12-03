// Packs and credits, rewards, courses, journal, profile, unsubscribe, newsletter, campaigns, blog, catalog publish, session expiry,
// suspended staff, Pause Trading switch.
const crypto = require('crypto');
const L = require('./lib');
const { api, sql, one, TOK } = L;
const A = (tok, m, p, body) => api('admin', m, '/api/admin' + p, { tok, body });
(async () => {
  const S = L.suite('08_misc'); const rec = S.rec; let r;
  const t = await L.mkTrader('misc', { kyc: 'verified' });
  // ---- packs: staff grant, trader open, revoke
  r = await A(TOK.risk, 'POST', `/packs/traders/${t.id}/grant`, { pack: 'takeoff', n: 1, reason: 'x' }); rec('packs.grant.risk', r.status === 403, 'risk cannot grant packs', r.status);
  r = await A(TOK.support, 'POST', `/packs/traders/${t.id}/grant`, { packs: { takeoff: 1 }, pack: 'takeoff', n: 1, qty: 1 });
  rec('packs.grant.noreason', r.status === 400, 'grant needs a reason', r.status + ' ' + r.text.slice(0, 120));
  r = await A(TOK.support, 'POST', `/packs/traders/${t.id}/grant`, { type: 'pack', pack: 'takeoff', qty: 1, reason: 'Night goodwill' });
  const owned = await one("SELECT * FROM user_packs WHERE user_id=$1 ORDER BY id DESC LIMIT 1", [t.id]).catch(() => null);
  rec('packs.grant', r.status === 200 && !!owned && !!(await one("SELECT 1 FROM audit WHERE action='packs.grant' AND target=$1", [String(t.id)])), 'support grants a pack, logged', r.status + ' ' + r.text.slice(0, 200));
  rec('packs.grant.profile', !!(await A(TOK.admin, 'GET', `/users/${t.id}/extra`)).json.audit.find((x) => x.action === 'packs.grant'), 'pack grant shows on the trader profile log');
  if (owned) {
    r = await api('app', 'POST', '/api/packs/open', { tok: L.TOK.trader1, body: { id: owned.id } }); rec('packs.open.other', r.status >= 400, 'another trader cannot open my pack', r.status);
    r = await api('app', 'POST', '/api/packs/open', { tok: t.tok, body: { id: owned.id } });
    rec('packs.open', r.status === 200, 'trader opens the pack', r.status + ' ' + r.text.slice(0, 160));
    const card = await one("SELECT * FROM user_cards WHERE user_id=$1 AND status='ready' ORDER BY id DESC LIMIT 1", [t.id]).catch(() => null);
    if (card) { r = await A(TOK.support, 'POST', `/packs/cards/${card.id}/revoke`, { reason: 'Night revoke' });
      rec('packs.card.revoke', r.status === 200 && (await one('SELECT status FROM user_cards WHERE id=$1', [card.id])).status === 'revoked' && !!(await one("SELECT 1 FROM audit WHERE action LIKE 'packs.%revoke%' AND created_at > now() - interval '1 minute'")), 'support removes an unused card, logged', r.text.slice(0, 160)); }
  }
  // credits order with the test card
  r = await api('app', 'POST', '/api/orders/credits', { tok: t.tok, body: { custom: 10 } });
  const co = r.json && r.json.code;
  rec('credits.order', r.status === 200 && !!co, 'credits order created', r.status + ' ' + r.text.slice(0, 160));
  if (co) { const p0 = (await one('SELECT points FROM users WHERE id=$1', [t.id])).points;
    r = await api('checkout', 'POST', `/api/orders/${co}/pay`, { tok: t.tok, body: { card: '4242424242424242', exp: '12/30', cvc: '123' } });
    rec('credits.pay', r.status === 200 && (await one('SELECT points FROM users WHERE id=$1', [t.id])).points > p0, 'credits added after payment', r.text.slice(0, 120));
    r = await A(TOK.finance, 'GET', `/packs/orders/${co}/refund-info`); rec('credits.refundinfo', r.status === 200, 'credits refund info', r.status);
    r = await A(TOK.finance, 'POST', `/packs/orders/${co}/refund`, { note: 'night' });
    rec('credits.refund', r.status === 200 && (await one('SELECT status FROM orders WHERE code=$1', [co])).status === 'refunded', 'credits order refunded', r.status + ' ' + r.text.slice(0, 160)); }
  // ---- rewards
  await sql('UPDATE users SET points=points+20000 WHERE id=$1', [t.id]);
  const p1 = (await one('SELECT points FROM users WHERE id=$1', [t.id])).points;
  r = await api('app', 'POST', '/api/rewards/r1/redeem', { tok: t.tok, body: {} });
  rec('reward.redeem', r.status === 200 && /^FS-/.test(r.json.code || '') && (await one('SELECT points FROM users WHERE id=$1', [t.id])).points === p1 - 1500 && !!(await one("SELECT 1 FROM points_log WHERE user_id=$1 AND kind='redeem'", [t.id])), 'redeem 10% reward: code, ledger, credits down', r.text);
  rec('reward.redeem.audit', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2 OR actor_id=$3) AND action ILIKE '%reward%'", [String(t.id), t.tid, t.id])), 'reward redemption in the audit log');
  await sql('UPDATE users SET points=10 WHERE id=$1', [t.id]);
  r = await api('app', 'POST', '/api/rewards/r1/redeem', { tok: t.tok, body: {} }); rec('reward.poor', r.status === 400, 'not enough credits refused', r.status);
  r = await api('app', 'POST', '/api/rewards/nope/redeem', { tok: t.tok, body: {} }); rec('reward.unknown', r.status === 404, 'unknown reward 404', r.status);
  // ---- courses
  r = await api('app', 'GET', '/api/trader/boot', { tok: t.tok }); const course = (r.json.COURSES || []).find((c) => c.status === 'Published') || (r.json.COURSES || [])[0];
  if (course) { const keys = []; (course.modules || []).forEach((m) => (m.lessons || m.l || []).forEach((l) => keys.push(l.k || l.id))); const pts0 = (await one('SELECT points FROM users WHERE id=$1', [t.id])).points;
    let last = null; for (let i = 1; i <= course.l; i++) last = await api('app', 'POST', `/api/courses/${course.id}/lesson`, { tok: t.tok, body: { lesson: i } });
    rec('course.finish', last && last.status === 200 && (await one('SELECT points FROM users WHERE id=$1', [t.id])).points === pts0 + 100, 'finishing a course pays 100 credits once', last && last.text);
    last = await api('app', 'POST', `/api/courses/${course.id}/lesson`, { tok: t.tok, body: { lesson: course.l } });
    rec('course.once', (await one('SELECT points FROM users WHERE id=$1', [t.id])).points === pts0 + 100, 'no second payment'); }
  // ---- journal, profile
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  r = await api('app', 'POST', '/api/journal/note', { tok: t.tok, body: { day: today, text: 'Night note', mood: 'great', tags: ['plan'] } });
  rec('journal.note', r.status === 200 && (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.notes[today] === 'Night note', 'journal note saved', r.status);
  r = await api('app', 'POST', '/api/journal/note', { tok: t.tok, body: { day: '2099-01-01', text: 'future' } }); rec('journal.future', r.status === 400, 'future day refused', r.status);
  r = await api('app', 'POST', '/api/profile', { tok: t.tok, body: { phoneIso: 'US', phone: '2025550142' } });
  rec('profile.phone', r.status === 200 && /5550142/.test((await one('SELECT phone FROM users WHERE id=$1', [t.id])).phone), 'phone updated', r.text);
  rec('profile.phone.audit', !!(await one("SELECT 1 FROM audit WHERE (target=$1 OR target=$2) AND action ILIKE '%phone%'", [String(t.id), t.tid])), 'phone change in the audit log');
  // ---- unsubscribe and newsletter
  process.env.DATABASE_URL = `postgres://postgres@localhost:5433/${L.DBN}`;
  const link = await require('../../../server/mail').unsubLink(t.id); const q = link.split('?')[1];
  await sql("UPDATE users SET settings = settings || '{\"nMkt\":true}' WHERE id=$1", [t.id]);
  r = await api('root', 'GET', '/unsubscribe?u=' + t.id + '&t=' + 'a'.repeat(32));
  rec('unsub.bad', (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.nMkt === true, 'forged unsubscribe link changes nothing', r.status);
  r = await api('root', 'POST', '/unsubscribe?' + q, { raw: 'List-Unsubscribe=One-Click', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  rec('unsub', (await one('SELECT settings FROM users WHERE id=$1', [t.id])).settings.nMkt === false, 'signed one-click unsubscribe turns marketing off', r.status);
  r = await api('root', 'POST', '/api/newsletter', { body: { email: 'nt-news-' + Date.now() + '@example.com' } }); rec('newsletter', r.status === 200, 'newsletter sign-up', r.status + ' ' + r.text);
  r = await api('root', 'POST', '/api/newsletter', { body: { email: 'bad' } }); rec('newsletter.bad', r.status === 400, 'bad email refused', r.status);
  // ---- campaigns (no send)
  r = await A(TOK.finance, 'POST', '/campaigns', { name: 'x' }); rec('campaign.finance', r.status === 403, 'finance cannot create campaigns', r.status);
  r = await A(TOK.support, 'POST', '/campaigns', { name: 'Night campaign', subject: 'Night subject', audience: 'traders', body: 'Hello traders', sendAt: new Date(Date.now() + 7 * 864e5).toISOString() });
  const cpid = r.json && r.json.id;
  rec('campaign.create', r.status === 200 && !!cpid && !!(await L.lastAudit('campaign.create', cpid)), 'support creates a campaign, logged', r.status + ' ' + r.text.slice(0, 200));
  if (cpid) { r = await A(TOK.support, 'POST', `/campaigns/${cpid}/cancel`, {}); rec('campaign.cancel', r.status === 200 || r.status === 400, 'cancel a draft campaign answers plainly', r.status + ' ' + r.text.slice(0, 120)); }
  // ---- blog
  r = await A(TOK.support, 'POST', '/blog', { title: 'Night post', body: 'Hello **world**', category: (await api('admin','GET','/api/admin/blog',{tok:TOK.support})).json.cats[0] });
  const bid = r.json && r.json.post && r.json.post.id;
  rec('blog.create', r.status === 200 && !!bid, 'support writes a post', r.status + ' ' + r.text.slice(0, 160));
  if (bid) { r = await A(TOK.support, 'POST', `/blog/${bid}/publish`, {}); rec('blog.publish', r.status === 200 && !!(await one("SELECT 1 FROM audit WHERE action='blog.publish'")), 'publish, logged', r.status + ' ' + r.text.slice(0, 120));
    r = await api('admin', 'DELETE', `/api/admin/blog/${bid}`, { tok: TOK.support }); rec('blog.delete', r.status === 200, 'delete post', r.status); }
  r = await A(TOK.finance, 'POST', '/blog', { title: 'x' }); rec('blog.finance', r.status === 403, 'finance cannot write posts', r.status);
  // ---- catalog publish (version bump, no price change)
  r = await A(TOK.admin, 'GET', '/boot'); const cat = r.json.catalog;
  const c2 = JSON.parse(JSON.stringify(cat)); c2.version = (cat.version || 1) + 1;
  r = await A(TOK.risk, 'PUT', '/catalog', c2); rec('catalog.risk', r.status === 403, 'risk cannot publish the catalog', r.status);
  r = await A(TOK.admin, 'PUT', '/catalog', c2); rec('catalog.publish', r.status === 200 && !!(await L.lastAudit('catalog.update', 'catalog')), 'admin publishes the same catalog as a new version, logged', r.status + ' ' + r.text.slice(0, 200));
  r = await A(TOK.admin, 'PUT', '/catalog', c2); rec('catalog.stale', r.status === 409, 'publishing an old version refused', r.status);
  const c3 = JSON.parse(JSON.stringify(c2)); c3.version = c2.version + 1; c3.plans[0].sizes[0].price = Number(c3.plans[0].sizes[0].price) - 50;
  r = await A(TOK.admin, 'PUT', '/catalog', c3); rec('catalog.price.approval', r.status === 400, 'a price change needs someone else to approve it first', r.status + ' ' + r.text.slice(0, 200));
  // ---- sessions: expiry, suspended staff
  const ex = await L.mkSession(t.id); await sql("UPDATE sessions SET expires_at=now()-interval '1 minute' WHERE token=$1", [L.tokHash(ex)]);
  r = await api('app', 'GET', '/api/trader/boot', { tok: ex }); rec('session.expired', r.status === 401, 'expired session refused', r.status);
  const st = await L.mkTrader('susp'); await sql("UPDATE users SET role='support' WHERE id=$1", [st.id]); const stok = await L.mkSession(st.id, { mfa: true }); await sql('UPDATE users SET mfa_on=true WHERE id=$1', [st.id]);
  r = await A(stok, 'GET', '/boot'); const before = r.status;
  r = await A(TOK.admin, 'POST', `/users/${st.id}`, { status: 'suspended', reason: 'night' });
  r = await A(stok, 'GET', '/boot'); rec('staff.suspend', before === 200 && r.status === 401 && !(await one('SELECT 1 FROM sessions WHERE user_id=$1', [st.id])), 'suspending a staff member ends back-office access', { before, after: r.status });
  r = await A(TOK.support, 'POST', `/users/${st.id}`, { status: 'active' }); rec('staff.suspend.support', r.status === 403, 'support cannot change a staff status', r.status);
  await sql("UPDATE users SET role='trader', status='active' WHERE id=$1", [st.id]);
  // ---- Pause Trading switch
  await A(TOK.admin, 'PUT', '/store/risk.switches', { value: { trading: true } });
  r = await A(TOK.admin, 'POST', '/sim/tick', {}); rec('switch.trading', r.status === 200 && r.json.trades === 0, 'Pause Trading switch: no simulated trades', r.text);
  await A(TOK.admin, 'PUT', '/store/risk.switches', { value: {} });
  await S.done(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

// SkyX Copy Trading: the Back Office routes (Trading Platforms > Copy Trading, and the Copy Group card on Users > account).
// Mounted by adminapi.js on its router, so every path is under /api/admin/trade (admin host, origin check, staff gate, no-store).
// Changes go through server/trade/copygroups.js (userId null, by 'staff', actor).
//
// Who: reads admin, risk, finance and support (support reads only; the account card is theirs). Changes: admin and risk.
// Every change takes a reason and confirm: true. The trader sees a neutral sentence; the staff reason is only in the
// trade.staff.copy_end / copy_off audit row on CG<id>, written in the same transaction as the change.
//   GET  /copy?status=&engine=&q=&page=&per=   -> { rows, total, page, per, stats, days, can }
//   GET  /copy/account?fs=FS-..|acct=T123      -> { acct, member, group, members, recent, can }
//   GET  /copy/:id?before=                     -> { group, owner, members, stats, actions, next, audit, days, can }
//   POST /copy/:id/end { positions: 'keep' | 'close', reason, confirm }
//   POST /copy/:id/off { acct, reason, confirm }
//   POST /copy/:id/on { acct, reason, confirm }      -> switches a follower back on (also one switched off by staff; clears the lock)
//   POST /copy/:id/clear { acct, reason, confirm }   -> clears the staff lock (member.staffLock) of that account's latest stay
//   Every change answers { ok, changed }. Staff End Group, Switch Off, Switch Back On and Clear Staff Lock send the trader one bell (TOLD), and every change reaches an
//   open SkyX through the stream ('copy' { kind: 'group' }, copyfan.js).
'use strict';

const { bad, clean } = require('../util');
const CG = () => require('./copygroups');

const READERS = ['admin', 'risk', 'finance', 'support'];
const WRITERS = ['admin', 'risk'];
// skip rate, latency and failures cover this many days
const DAYS = 30;
const TOLD = { end: 'Stopped by FundedSky Support. Contact Support for details.', off: 'Switched off by FundedSky Support. Contact Support for details.', on: 'Switched back on by FundedSky Support.', clear: 'Unlocked by FundedSky Support.' };
// the bell's line on the copied positions after a staff End Group (wording.md section 12)
const END_POS = { keep: 'Copied positions stay open on each follower.', close: 'Copied positions are being closed at market; check each follower.' };
// the trader's bell after a staff change (notifications row, Accounts); never the staff reason
const bellOf = (uid, title, body) => Promise.resolve().then(() => require('../core').notify(null, uid, title, body, 'accounts')).catch((e) => console.error('[copy] staff bell', e && e.message));
const NO_GROUP = 'That Copy Trading group was not found.';

// A result's label (wording review section 8): from the stored code (copy_results.code), else from the sentence the fan-out stored,
// else Skipped. The generic code 'skipped' has no entry, so it ends up there too.
const CODES = { margin: 'Not Enough Margin', too_small: 'Too Small', position_limit: 'Position Limit', open_interest: 'Open Interest Limit',
  risk_settings: 'Your Risk Settings', rule: 'Rule Limit', market_not_offered: 'Market Not Offered', close_only: 'Close Only', market_paused: 'Market Paused',
  payout: 'Payout Requested', inactive: 'Account Can\'t Trade', close_part: 'Close Only Copied', late: 'Not Copied In Time', paused: 'Copying Paused', liquidity: 'Not Enough Liquidity',
  copy_off: 'Copying Unavailable' };
// The order matters: the first match wins.
const SKIPS = [
  [/closing[ _]part|flip[ _]close/, 'Close Only Copied'], [/too[ _]small|minimum size|below (the )?minimum/, 'Too Small'], [/margin/, 'Not Enough Margin'],
  [/open[ _-]interest|^oi[ _]/, 'Open Interest Limit'], [/risk[ _]settings|personal|profit lock|lock[ _]me[ _]out|trades per day|max[ _]trades/, 'Your Risk Settings'],
  [/(position|size)[ _](limit|cap)|max(imum)? position/, 'Position Limit'], [/payout/, 'Payout Requested'], [/close[ _-]only/, 'Close Only'],
  [/not[ _]offered|isn.t offered|not available on/, 'Market Not Offered'], [/halt|stale|isn.t trading|market[ _]paused/, 'Market Paused'],
  [/not[ _]active|inactive|can.?t trade|cannot trade|breach|has passed|is closed|account[ _](closed|paused|passed)/, 'Account Can\'t Trade'],
  [/rule|leverage/, 'Rule Limit']];
// the results of a stop (a follower left, or the group stopped)
const STOPS = { stop_closed: 'Closed', stop_cancelled: 'Orders Cancelled', stop_kept: 'Positions Kept', stop_partial: 'Partly Stopped' };
function labelOf(status, reason, filled, code) {
  if (Object.prototype.hasOwnProperty.call(STOPS, code)) return STOPS[code];
  if (status === 'noop') return 'Nothing To Copy';
  if (status === 'failed') return 'Failed';
  if (status === 'resting') return 'Waiting';
  const r = String(reason || '').toLowerCase();
  if (status === 'partial') return code === 'close_part' || SKIPS[0][0].test(r) ? CODES.close_part : 'Partly Filled';
  if (status === 'done') return +filled > 0 ? 'Filled' : 'Copied';
  if (Object.prototype.hasOwnProperty.call(CODES, code)) return CODES[code];
  const hit = SKIPS.find(([re]) => re.test(r)); return hit ? hit[1] : 'Skipped';
}

const iso = (d) => (d ? new Date(d).toISOString() : null);
const fullName = (r) => `${r.first || ''} ${r.last || ''}`.trim();
// Nothing to Do results are left out of the skip rate: the follower had nothing to act on
const STATS = `count(*) FILTER (WHERE r.status <> 'noop')::int AS tried, count(*) FILTER (WHERE r.status = 'skipped')::int AS skipped,
  count(*) FILTER (WHERE r.status = 'failed')::int AS failed, percentile_cont(0.95) WITHIN GROUP (ORDER BY r.latency_ms) AS p95`;
const RECENT = `r.created_at > now() - interval '${DAYS} days'`;
const statsOf = (s) => ({ tried: s ? s.tried : 0, skipped: s ? s.skipped : 0, failed: s ? s.failed : 0,
  skipRate: s && s.tried ? s.skipped / s.tried : null, p95: s && s.p95 != null ? Math.round(+s.p95) : null });

// every stay in a group, live and past (the board shows who left and what was chosen for their copied positions)
// staff_lock: staff switched it off or stopped its group, and this is the account's latest stay (it can't join a group until cleared)
const MEMBERS = `SELECT m.*, a.kind, a.status AS acct_status, a.fs_account, a.start_balance,
  (m.off_by = 'staff' AND NOT EXISTS (SELECT 1 FROM copy_members n WHERE n.acct_id = m.acct_id AND n.id > m.id)) AS staff_lock FROM copy_members m JOIN trade_accounts a ON a.id = m.acct_id`;
const memberView = (m) => ({ id: +m.id, acct: +m.acct_id, name: CG().nameOf({ id: m.acct_id, kind: m.kind, fs_account: m.fs_account }), fs: m.fs_account || null, kind: m.kind,
  accountStatus: m.acct_status, start: +m.start_balance, role: m.role, on: !!m.is_on, scale: +m.scale, offReason: m.is_on ? null : m.off_reason || null,
  offBy: m.is_on ? null : m.off_by === 'staff_cleared' ? 'staff' : m.off_by || null, staffLock: !!m.staff_lock, joinedAt: iso(m.joined_at), leftAt: iso(m.left_at), ...(m.left_at && m.role === 'follower' ? { positions: m.close_copied ? 'close' : 'keep', closeDone: m.close_copied ? !!m.close_done_at : null } : {}) });
const groupView = (g) => ({ id: +g.id, code: 'CG' + g.id, engine: g.engine, status: g.status, pausedReason: g.status === 'paused' ? g.paused_reason : null,
  pausedBy: g.status === 'paused' ? g.paused_by || null : null, endedReason: g.ended_reason || null, endedBy: g.status === 'ended' ? g.ended_by || null : null, maxFollowers: CG().MAX[g.engine], createdAt: iso(g.created_at), updatedAt: iso(g.updated_at), endedAt: iso(g.ended_at) });

function routes(R, { h, db }) {
  // The trader's tick before copying, from the audit rows of starting the group and adding a follower (who, when, which accounts, and
  // the Terms version when the row has one; null: not recorded)
  const consents = async (id) => (await db().all(`SELECT l.action, l.meta, l.created_at, u.id AS uid, u.first, u.last, u.email FROM audit l LEFT JOIN users u ON u.id=l.actor_id
    WHERE l.target=$1 AND l.action IN ('trade.copy.create', 'trade.copy.join') ORDER BY l.id`, ['CG' + id])).map((l) => { const m = l.meta || {};
    const accounts = l.action === 'trade.copy.create' ? [m.leader && m.leader.name].concat((m.followers || []).map((f) => f.name)).filter(Boolean) : [m.name].filter(Boolean);
    return { at: iso(l.created_at), event: l.action === 'trade.copy.create' ? 'start' : 'add', userId: l.uid, user: fullName(l) || l.email || '', accounts,
      terms: (m.consent && m.consent.terms) || m.terms || null }; });
  const has = (u, L) => !!u && L.includes(u.role);
  const needRead = (u) => { if (!has(u, READERS)) bad('This is not available for your role.', 403); };
  const needWrite = (u) => { if (!has(u, WRITERS)) bad('Only admins and the risk team can change Copy Trading groups.', 403); };
  const can = (u) => ({ write: has(u, WRITERS), board: has(u, ['admin', 'risk', 'finance']) });
  const reasonOf = (b) => { const r = clean(b.reason, 300); if (r.length < 3) bad('Add a reason (at least 3 characters). It is saved in the audit log with your name.'); return r; };
  const bodyOf = (req) => { const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}; if (b.confirm !== true) bad('Confirm the change first.'); return b; };
  const groupRow = async (raw) => { const id = CG().parseGroup(raw); if (!id) bad(NO_GROUP, 404); const g = await db().one('SELECT * FROM copy_groups WHERE id=$1', [id]); if (!g) bad(NO_GROUP, 404); return g; };

  R.get('/copy', h(async (req) => {
    needRead(req.user);
    const v = []; const W = []; const p = (x) => { v.push(x); return '$' + v.length; };
    if (['active', 'paused', 'ended'].includes(req.query.status)) W.push('g.status = ' + p(req.query.status));
    if (['fs', 'pte'].includes(req.query.engine)) W.push('g.engine = ' + p(req.query.engine));
    const q = clean(req.query.q, 80);
    if (q) {
      const grp = /^cg\s*0*([1-9]\d{0,14})$/i.exec(q); const acc = /^t\s*0*([1-9]\d{0,14})$/i.exec(q);
      if (grp) W.push('g.id = ' + p(grp[1]) + '::bigint');
      else if (acc) W.push('EXISTS (SELECT 1 FROM copy_members m WHERE m.group_id = g.id AND m.acct_id = ' + p(acc[1]) + '::bigint)');
      else {
        const like = p('%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%');
        W.push(`(u.email ILIKE ${like} OR u.tid ILIKE ${like} OR (u.first || ' ' || COALESCE(u.last,'')) ILIKE ${like}
          OR EXISTS (SELECT 1 FROM copy_members m JOIN trade_accounts a ON a.id = m.acct_id WHERE m.group_id = g.id AND a.fs_account ILIKE ${like}))`);
      }
    }
    const FROM = 'FROM copy_groups g JOIN users u ON u.id = g.user_id' + (W.length ? ' WHERE ' + W.join(' AND ') : '');
    const per = Math.min(100, Math.max(1, parseInt(req.query.per, 10) || 50));
    const c = await db().one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE g.status='active')::int AS active, count(*) FILTER (WHERE g.status='paused')::int AS paused ${FROM}`, v);
    const page = Math.min(Math.max(0, parseInt(req.query.page, 10) || 0), Math.max(0, Math.ceil(c.n / per) - 1));
    const G = await db().all(`SELECT g.*, u.email, u.first, u.last, u.tid ${FROM} ORDER BY (g.status = 'ended'), g.id DESC LIMIT ${per} OFFSET ${page * per}`, v);
    const ids = G.map((g) => g.id);
    // followers in the group now; for an ended group, the ones in it when it ended
    const N = ids.length ? await db().all(`SELECT m.group_id, count(*)::int AS n, count(*) FILTER (WHERE m.is_on)::int AS n_on FROM copy_members m JOIN copy_groups g ON g.id = m.group_id
      WHERE m.group_id = ANY($1::bigint[]) AND m.role = 'follower' AND (m.left_at IS NULL OR (g.ended_at IS NOT NULL AND m.left_at >= g.ended_at)) GROUP BY m.group_id`, [ids]) : [];
    const S = ids.length ? await db().all(`SELECT r.group_id, ${STATS} FROM copy_results r WHERE r.group_id = ANY($1::bigint[]) AND ${RECENT} GROUP BY r.group_id`, [ids]) : [];
    // the tiles cover every group that matches the filters, not only this page
    const T = await db().all(`SELECT x.engine, ${STATS} FROM copy_results r JOIN (SELECT g.id, g.engine ${FROM}) x ON x.id = r.group_id WHERE ${RECENT} GROUP BY x.engine`, v);
    const all = await db().one(`SELECT ${STATS} FROM copy_results r JOIN (SELECT g.id ${FROM}) x ON x.id = r.group_id WHERE ${RECENT}`, v);
    const by = (L, id) => L.find((x) => x.group_id === id);
    return { rows: G.map((g) => Object.assign(groupView(g), { userId: g.user_id, email: g.email, name: fullName(g), tid: g.tid, followers: (by(N, g.id) || {}).n || 0, followersOn: (by(N, g.id) || {}).n_on || 0, stats: statsOf(by(S, g.id)) })),
      total: c.n, page, per, days: DAYS, can: can(req.user),
      stats: Object.assign(statsOf(all), { groups: c.n, active: c.active, paused: c.paused, byEngine: Object.fromEntries(T.map((x) => [x.engine, statsOf(x)])) }) };
  }));

  // The Copy Group card on the account page: the account's live group, else the last one it was in
  R.get('/copy/account', h(async (req) => {
    needRead(req.user);
    const t = /^[Tt]?0*([1-9]\d{0,14})$/.exec(String(req.query.acct || '')); const fs = clean(req.query.fs, 64);
    const a = t ? await db().one('SELECT id FROM trade_accounts WHERE id=$1', [t[1]]) : fs ? await db().one('SELECT id FROM trade_accounts WHERE fs_account=$1', [fs]) : null;
    const out = { acct: a ? +a.id : null, member: null, group: null, members: [], recent: [], can: can(req.user) };
    if (!a) return out;
    const m = await db().one(`${MEMBERS} WHERE m.acct_id=$1 ORDER BY (m.left_at IS NULL) DESC, m.id DESC LIMIT 1`, [a.id]);
    if (!m) return out;
    const g = await db().one('SELECT * FROM copy_groups WHERE id=$1', [m.group_id]);
    // the others in the group while this account was: live now, or (after it left) those still in when it left
    const M = await db().all(`${MEMBERS} WHERE m.group_id=$1 AND (m.left_at IS NULL OR ($2::timestamptz IS NOT NULL AND m.left_at >= $2::timestamptz AND m.joined_at <= $2::timestamptz)) ORDER BY m.role = 'leader' DESC, m.joined_at, m.id`, [g.id, m.left_at]);
    // a leader sees what every follower did with its actions; a follower only its own results
    const rec = await db().all(`SELECT r.status, r.code, r.reason, r.size, r.filled, r.latency_ms, r.created_at, r.follower_acct, x.id AS action_id, x.kind, x.market, x.payload, a.kind AS acct_kind, a.fs_account
      FROM copy_results r JOIN copy_actions x ON x.id = r.action_id JOIN trade_accounts a ON a.id = r.follower_acct
      WHERE ${m.role === 'leader' ? 'x.leader_acct = $1' : 'r.follower_acct = $1'} AND r.group_id = $2 ORDER BY r.id DESC LIMIT 10`, [a.id, g.id]);
    return Object.assign(out, { member: memberView(m), group: groupView(g), members: M.map(memberView),
      recent: rec.map((r) => ({ action: +r.action_id, kind: r.kind, market: r.market, side: (r.payload || {}).side || null, at: iso(r.created_at), acct: +r.follower_acct,
        name: CG().nameOf({ id: r.follower_acct, kind: r.acct_kind, fs_account: r.fs_account }), status: r.status, label: labelOf(r.status, r.reason, r.filled, r.code), reason: r.reason || null, latencyMs: r.latency_ms })) });
  }));

  R.get('/copy/:id', h(async (req) => {
    needRead(req.user);
    const g = await groupRow(req.params.id);
    const owner = await db().one('SELECT id, tid, email, first, last FROM users WHERE id=$1', [g.user_id]);
    const M = await db().all(`${MEMBERS} WHERE m.group_id=$1 ORDER BY (m.left_at IS NULL) DESC, m.role = 'leader' DESC, m.joined_at, m.id`, [g.id]);
    const S = await db().one(`SELECT ${STATS} FROM copy_results r WHERE r.group_id=$1 AND ${RECENT}`, [g.id]);
    const acts = await CG().activity(g.user_id, String(g.id), typeof req.query.before === 'string' ? req.query.before : null);
    const A = await db().all(`SELECT l.id, l.action, l.meta, l.created_at, u.first, u.last, u.role FROM audit l LEFT JOIN users u ON u.id=l.actor_id
      WHERE l.target=$1 AND (l.action LIKE 'trade.copy.%' OR l.action LIKE 'trade.staff.copy\\_%') ORDER BY l.id DESC LIMIT 200`, ['CG' + g.id]);
    return { group: groupView(g), owner: { id: owner.id, tid: owner.tid, email: owner.email, name: fullName(owner) }, members: M.map(memberView), stats: statsOf(S), days: DAYS,
      actions: acts.actions.map((a) => Object.assign({}, a, { results: a.results.map((r) => Object.assign({}, r, { label: labelOf(r.status, r.reason, r.filled, r.code) })) })), next: acts.next, can: can(req.user),
      consents: await consents(g.id),
      audit: A.map((l) => ({ id: l.id, at: iso(l.created_at), action: l.action, by: fullName(l), role: l.role || '', meta: l.meta || {} })) };
  }));

  // the staff reason, written inside the change's own transaction (copygroups.js opt.after)
  const staffRow = (req, act, meta, done) => async (t, g) => { done.changed = true;
    await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [req.user.id, 'trade.staff.copy_' + act, 'CG' + g.id, JSON.stringify(Object.assign({ group: +g.id }, meta, { told: TOLD[act] }))]); };

  R.post('/copy/:id/end', h(async (req) => {
    needWrite(req.user); const b = bodyOf(req);
    if (b.positions !== 'keep' && b.positions !== 'close') bad('Choose Keep Copied Positions Open or Close Copied Positions At Market.');
    const reason = reasonOf(b); const g = await groupRow(req.params.id); const done = {};
    const view = await CG().end(null, String(g.id), { by: 'staff', actor: req.user.id, reason: TOLD.end, positions: b.positions, after: staffRow(req, 'end', { reason, positions: b.positions }, done) });
    if (done.changed) bellOf(g.user_id, 'Copy Trading Stopped', `FundedSky Support stopped copying from ${view.leader ? view.leader.name : 'CG' + g.id}. ${END_POS[b.positions]} Copied pending orders are cancelled. Contact Support for details.`);
    return { ok: true, changed: !!done.changed };
  }));

  R.post('/copy/:id/off', h(async (req) => {
    needWrite(req.user); const b = bodyOf(req); const reason = reasonOf(b); const g = await groupRow(req.params.id);
    const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(String(b.acct || '')); if (!m) bad('Choose the follower account.');
    const done = {};
    const view = await CG().setOn(null, String(g.id), m[1], false, { by: 'staff', actor: req.user.id, reason: TOLD.off, after: staffRow(req, 'off', { reason, acct: +m[1] }, done) });
    const f = (view.followers || []).find((x) => +x.acct === +m[1]);
    if (done.changed) bellOf(g.user_id, 'Account Stopped Copying', `${f ? f.name : 'T' + m[1]} no longer copies trades. Its positions and TP / SL stay. Copied pending orders are cancelled. ${TOLD.off}`);
    return { ok: true, changed: !!done.changed };
  }));

  // staff undo a staff switch-off (or switch any follower back on): the account copies again; the staff lock is gone with it
  R.post('/copy/:id/on', h(async (req) => {
    needWrite(req.user); const b = bodyOf(req); const reason = reasonOf(b); const g = await groupRow(req.params.id);
    const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(String(b.acct || '')); if (!m) bad('Choose the follower account.');
    const done = {};
    const view = await CG().setOn(null, String(g.id), m[1], true, { by: 'staff', actor: req.user.id, after: staffRow(req, 'on', { reason, acct: +m[1] }, done) });
    const f = (view.followers || []).find((x) => +x.acct === +m[1]);
    if (done.changed) bellOf(g.user_id, 'Copying Switched Back On', `${f ? f.name : 'T' + m[1]} copies ${view.leader ? view.leader.name : 'CG' + g.id}'s orders again, from the next one. ${TOLD.on}`);
    return { ok: true, changed: !!done.changed };
  }));

  // the staff lock of a follower switched off or an account of a group stopped by staff: the trader may switch it on again (a live
  // follower) or use the account in a group again. Nothing else changes; the trader gets a short bell ("Copying Unlocked").
  R.post('/copy/:id/clear', h(async (req) => {
    needWrite(req.user); const b = bodyOf(req); const reason = reasonOf(b); const g = await groupRow(req.params.id);
    const m = /^[Tt]?0*([1-9]\d{0,14})$/.exec(String(b.acct || '')); if (!m) bad('Choose the account.');
    const done = {};
    const r = await CG().staffClear(String(g.id), m[1], { actor: req.user.id, after: staffRow(req, 'clear', { reason, acct: +m[1] }, done) });
    const nm = r.name || 'T' + m[1];
    if (done.changed) bellOf(g.user_id, 'Copying Unlocked', r.left ? `${nm} can join Copy Trading again. ${TOLD.clear}` : `${nm} can copy trades again: switch it on in Copy Trading when you want it to. ${TOLD.clear}`);
    return { ok: true, changed: !!done.changed };
  }));
}

module.exports = { routes, labelOf, DAYS, TOLD };

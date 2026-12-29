// SkyX Copy Trading: the trader's API (server/trade/copygroups.js does the work). Mounted by api.js mount() with one line.
// Signed in only (401 signed out; 403 when the login cannot trade). Changes are POSTs, so index.js's origin check applies (403 from
// another website); 20 changes per 10 s per trader (then per address at 10x), reads 120 a minute. Accounts are given as 123 or 'T123',
// groups as 12 or 'CG12'. Another trader's account or group is the same 404 as an unknown one.
//   GET  /api/trade/copy?ended=1                -> { groups: [group], available: [{ acct, name, kind, engine, start }], maxFollowers: { fs, pte }, ended?: [group] }
//   POST /api/trade/copy/group  { leader, followers: [acct], consent: true }  -> { group }   new group (all checks in copygroups.js)
//   POST /api/trade/copy/member { group, acct, on?, consent? }     -> { group, added }
//        acct not in the group: added as a follower (on true or missing; consent: true needed); acct a follower: switched on or off
//        consent: the trader ticked the confirmation (400 without it); the audit row keeps user, time, group, accounts, Terms version
//   POST /api/trade/copy/remove { group, acct, positions? }        -> { group }      the follower leaves (the last one ends the group)
//   POST /api/trade/copy/pause  { group, paused: true | false }    -> { group }      pause or resume the whole group
//   POST /api/trade/copy/end    { group, positions? }              -> { group }      ended for good
//        positions: 'keep' (default, "Keep Copied Positions Open") | 'close' ("Close Copied Positions At Market": only positions
//        opened by copying, closed by the fan-out; the request is stored on the member rows)
//   GET  /api/trade/copy/activity?group=&before=                   -> { group, actions: [...], next, changes? }
// group: { id, code, engine, status, pausedReason, pausedBy, endedReason, endedBy, maxFollowers, createdAt, updatedAt, endedAt, leader: member, followers: [member] }
//        pausedBy / endedBy: 'trader' | 'staff' | 'system' (null: not paused / not ended, or ended before it was kept)
// member: { acct, name, kind, accountStatus, start, role, on, scale, offReason, offBy, staffLock, joinedAt, leftAt, positions?, closeDone? } (the last two once it left)
//        offBy: who switched it off ('trader' | 'staff' | 'system'; null while on); staffLock: only FundedSky Support can switch it back on
// activity action kind 'stop' (a follower left or the group stopped) carries stop: { acct, positions 'keep' | 'close', cancelled,
//        closed: [{ market, sz, filled }], notClosed: [{ market, reason }] }; its result code is stop_closed | stop_cancelled (close, only orders) |
//        stop_kept (keep; status noop when nothing was cancelled) | stop_partial | noop (close, nothing there) | failed. The stream sends 'copy' { kind: 'group', action, group, by } to each account of a group that changed.
'use strict';

const { bad } = require('../util');
const CG = () => require('./copygroups');

function mount(app, { h, limit, signedIn, bodyOf }) {
  const W = limit(20, 10000, 'trade-copy');
  const R = limit(120, 60000, 'trade-copy-read', 600);
  const me = (req) => { signedIn(req); return req.user.id; };
  const groupIn = (b) => { if (b.group == null || b.group === '') bad('Choose the Copy Trading group.'); return b.group; };
  const acctIn = (b) => { if (b.acct == null || b.acct === '') bad('Choose the account.'); return b.acct; };
  const flag = (v) => { if (v === true || v === 'true') return true; if (v === false || v === 'false') return false; bad('Something went wrong with this change. Refresh and try again.'); return null; };

  app.get('/api/trade/copy', R, h(async (req, res) => { res.set('Cache-Control', 'no-store'); return CG().list(me(req), { ended: req.query.ended === '1' || req.query.ended === 'true' }); }));
  app.get('/api/trade/copy/activity', R, h(async (req, res) => { res.set('Cache-Control', 'no-store'); const uid = me(req);
    const g = typeof req.query.group === 'string' ? req.query.group : null; if (!g) bad('Choose the Copy Trading group.');
    return CG().activity(uid, g, req.query.before == null ? null : req.query.before); }));
  app.post('/api/trade/copy/group', W, h(async (req) => { const uid = me(req); const b = bodyOf(req); return { group: await CG().create(uid, { leader: b.leader, followers: b.followers, consent: b.consent }) }; }));
  app.post('/api/trade/copy/member', W, h(async (req) => { const uid = me(req); const b = bodyOf(req); const g = groupIn(b); const a = acctIn(b);
    const on = b.on === undefined ? undefined : flag(b.on, 'the account should copy');
    const gid = CG().parseGroup(g); const aid = require('./api').parseAcct(a);
    const inIt = gid && aid ? await require('../db').one("SELECT 1 FROM copy_members m JOIN copy_groups g ON g.id = m.group_id WHERE m.group_id=$1 AND m.acct_id=$2 AND m.left_at IS NULL AND g.user_id=$3", [gid, aid, uid]) : null;
    // not in the group: added (on true or missing); on false goes to setOn, which answers the group's or the member's 404
    if (!inIt) return on === false ? { group: await CG().setOn(uid, g, a, false), added: false } : { group: await CG().addMember(uid, g, a, { consent: b.consent }), added: true };
    if (on === undefined) bad('Choose whether this account copies.');
    return { group: await CG().setOn(uid, g, a, on), added: false }; }));
  app.post('/api/trade/copy/remove', W, h(async (req) => { const uid = me(req); const b = bodyOf(req); return { group: await CG().removeMember(uid, groupIn(b), acctIn(b), { positions: b.positions }) }; }));
  app.post('/api/trade/copy/pause', W, h(async (req) => { const uid = me(req); const b = bodyOf(req); const g = groupIn(b); const p = flag(b.paused, 'the group should be paused');
    return { group: p ? await CG().pause(uid, g) : await CG().resume(uid, g) }; }));
  app.post('/api/trade/copy/end', W, h(async (req) => { const uid = me(req); const b = bodyOf(req); return { group: await CG().end(uid, groupIn(b), { positions: b.positions }) }; }));
}

module.exports = { mount };

// SkyX Copy Trading: groups and members (owner, Dec 29 2026; plan /tmp/team/copytrade/plan.md; tables in server/trade/copy.sql).
// A trader picks one of their own accounts to lead and some of their other accounts to follow. Rules checked here, on the server:
//   - every account is the trader's own (another trader's or an unknown id is the same 404 as everywhere in the trade API);
//   - kinds: evaluation (eval), funded and Practice. Competition accounts never join, as leader or follower (owner, Dec 29 2026):
//     trade_accounts.kind 'comp', or a FundedSky account with accounts.comp set, whatever its kind;
//   - every account active (not breached, passed, closed, liquidated or paused) when it joins or is switched back on;
//   - one engine per group (trade_accounts.engine 'fs' or 'pte'; Practice is always on ours, so it joins only 'fs' groups);
//   - at most MAX[engine] followers (10 on ours, 5 on the external engine);
//   - an account is in at most one live group, as leader or follower, so there are no chains (also enforced by copy_members_live);
//   - scale = follower start balance / leader start balance, rounded to 4 decimals, fixed when it joins.
// Every change runs in one transaction under the trader's advisory lock (two tabs cannot build overlapping groups) and writes
// audit rows trade.copy.* on CG<group> and on T<account> for each account it touches. After the commit, bus emits 'change'
// { action, group, accts, by } for the fan-out (task 2: cancel copied resting entries of a removed follower, drop a worker, toasts).
//
// Hooks for the fan-out (copyfan.js) and Back Office (copyadmin.js):
//   followersFor(leaderAcctId)       -> null | { group: { id, engine, status, userId, leader, accts }, followers: [{ acct, scale, joinedAt }] }
//                                       followers: switched on only; group.accts: every live account of the group (leader and all
//                                       followers, on or off), for caps checked across the whole group (open interest, fixed USD).
//   roleOf(acctId) / rolesFor(ids)   -> the account's live copy role (the `copy` field of the accounts list)
//   memberOff(acctId, reason, opt)   -> switch a follower off (breached / passed / closed follower; staff). Idempotent.
//   leaderDown(acctId, reason, opt)  -> pause the group an account leads (leader breached, liquidated, flattened). Idempotent.
//   end(null, groupId, { by: 'staff', actor, reason }) and setOn(null, ...) for staff, who are not the owner.
//   opt.after(t, group) on end and setOn runs inside the change's transaction, only when something changed (Back Office writes its
//   own audit row there: reason here is shown to the trader, so the staff reason cannot go in it).
// Stopping (owner, Dec 29 2026): end and removeMember take positions 'keep' (default: "Keep Copied Positions Open") or 'close'
// ("Close Copied Positions At Market": only positions opened by copying, on every follower that left / that follower). The choice is
// stored on each leaving member row (copy_members.close_copied); the fan-out does the closes:
//   onStop(fn)                       -> fn({ action: 'end' | 'remove', group, accts, closeCopied, members: [copy_members.id] }) after the commit
//   pendingCloses()                  -> [{ member, group, acct, leftAt }] asked for and not done (also after a restart)
//   closeDone(memberId)              -> marks one done (close_done_at); true the first time only
//   pendingCancels() / cancelDone()  -> the same for followers that left with 'keep' (their copied pending orders; cancel_done_at)
// Staff lock (off_by 'staff': staff switched the follower off, or stopped the group): only staff switch it back on, and the account
// can't join any group again until staff clear it (staffClear, Back Office; off_by 'staff_cleared').
'use strict';

const EventEmitter = require('events');
const { bad, clean } = require('../util');
const db = () => require('../db');

const MAX = { fs: 10, pte: 5 };
const KINDS = new Set(['eval', 'funded', 'practice']);
const NOT_FOUND = 'That trading account was not found.';
const NO_GROUP = 'That Copy Trading group was not found.';
const NOT_MEMBER = "That account isn't in this Copy Trading group.";
// the switch-on refusal of a follower staff switched off; joining a group with a staff-locked account has its own (notStaffLocked)
const STAFF_OFF = 'FundedSky Support switched this account off. Contact Support for details.';
const STAFF_LOCKED = (a) => `${nameOf(a)} can't join Copy Trading: FundedSky Support stopped copying on this account. Contact Support for details.`;
const bus = new EventEmitter();
bus.setMaxListeners(50);
// 'keep' | 'close' from the stop dialog (missing: keep)
function positionsIn(v) {
  if (v == null || v === '' || v === 'keep') return false;
  if (v === 'close') return true;
  bad('Choose Keep Copied Positions Open or Close Copied Positions At Market.');
  return false;
}
// Consent (wording.md section 6): starting a group and adding a follower need the trader's tick (consent: true). The audit row of
// that change keeps who, when, the group, the accounts and the Terms version in force (server/legaldocs.js VERSION).
function consentIn(v) { if (v !== true) bad('Tick the box to confirm you understand how Copy Trading works before you start copying.'); }
// { at, terms, accts } (Back Office reads at and terms); the user is the row's actor, the group its target
const consentOf = (userId, groupId, accts) => ({ at: new Date().toISOString(), terms: require('../legaldocs').VERSION, accts: accts.map(Number) });
const STOP = [];
const onStop = (fn) => { if (typeof fn === 'function') STOP.push(fn); };
const stopped = (ev) => setImmediate(() => { for (const fn of STOP) { Promise.resolve().then(() => fn(ev)).catch((e) => console.error('[copy] stop hook', e && e.message)); } });

// acct ids as the trade API takes them (123, '123', 'T123'); null when missing, false when malformed
const parseId = (v) => require('./api').parseAcct(v);
const parseGroup = (v) => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' && typeof v !== 'number') return false;
  const m = /^(?:CG|cg)?0*([1-9]\d{0,14})$/.exec(String(v).trim()); return m ? m[1] : false;
};
// the name traders know an account by: its FundedSky account id (FS-50K-1234), Practice, else T<id>
const nameOf = (a) => (a.fs_account ? String(a.fs_account) : a.kind === 'practice' ? 'Practice' : 'T' + a.id);
// follower start / leader start to 4 decimals (NUMERIC(12,4)); null when it cannot be worked out or rounds to nothing
function scaleOf(leaderStart, followerStart) {
  const l = +leaderStart; const f = +followerStart;
  if (!(l > 0) || !(f > 0) || !Number.isFinite(l) || !Number.isFinite(f)) return null;
  const s = Math.round((f / l) * 1e4) / 1e4;
  return s > 0 && s < 1e8 ? s : null;
}
// why an account cannot join (or be switched back on), as the end of a sentence; null when it can
function cannot(a) {
  if (a.kind === 'comp' || a.comp) return "it's a competition account";
  if (!KINDS.has(a.kind)) return "this type of account can't use Copy Trading";
  if (a.kind === 'practice' && (a.engine || 'fs') !== 'fs') return 'Practice can only be in a group with accounts on the same trading system';
  // an open payout (pay_lock: requested, approved or failed, until paid, denied or cancelled) holds the account like a pause
  if (a.status === 'active' && a.pay_lock) return "it has a payout request (copying waits until it's paid, denied or cancelled)";
  if (a.status === 'active') return null;
  return ({ breached: 'it breached a rule and can no longer trade', passed: 'it has passed and can no longer trade', closed: "it's closed",
    liquidated: a.kind === 'practice' ? 'it was liquidated (reset it first)' : "it was liquidated and can't trade", paused: "it's paused" })[a.status] || "it can't trade right now";
}
// an account row with what the checks need; comp: the competition of its FundedSky account (null when none)
const ACCT = 'SELECT ta.id, ta.user_id, ta.kind, ta.engine, ta.status, ta.start_balance, ta.fs_account, ta.pay_lock, (SELECT f.comp FROM accounts f WHERE f.id = ta.fs_account) AS comp FROM trade_accounts ta';
const lockUser = (t, uid) => t.q('SELECT pg_advisory_xact_lock(hashtext($1))', ['copy.u:' + uid]);
// one audit row per target: the group (CG<id>) and every account the change touched (T<id>)
async function audit(t, actor, action, g, accts, meta) {
  const m = JSON.stringify(Object.assign({ group: +g.id }, meta || {}));
  for (const target of ['CG' + g.id].concat(accts.map((x) => 'T' + x))) await t.q('INSERT INTO audit(actor_id,action,target,meta) VALUES($1,$2,$3,$4)', [actor || null, 'trade.copy.' + action, target, m]);
}
// a unique index refused the write: someone (another tab) put one of these accounts in a group a moment ago
async function txn(fn) {
  try { return await db().tx(fn); } catch (e) {
    if (e && e.code === '23505' && /copy_/.test(String(e.constraint || e.message))) bad('One of these accounts joined a Copy Trading group a moment ago. Refresh and try again.', 409);
    throw e;
  }
}
const emit = (action, g, accts, by) => setImmediate(() => { try { bus.emit('change', { action, group: +g.id, accts: accts.map(Number), by }); } catch (e) { console.error('[copy] change listener', e && e.message); } });

// the trader's (or, with userId null, any) group, locked: the owner's advisory lock first, then the row. 404 for another trader's
async function lockGroup(t, userId, groupId) {
  const id = parseGroup(groupId); if (!id) bad(NO_GROUP, 404);
  const g0 = await t.one('SELECT user_id FROM copy_groups WHERE id=$1', [id]);
  if (!g0 || (userId != null && g0.user_id !== userId)) bad(NO_GROUP, 404);
  await lockUser(t, g0.user_id);
  return t.one('SELECT * FROM copy_groups WHERE id=$1 FOR UPDATE', [id]);
}
const live = (g) => { if (g.status === 'ended') bad('This Copy Trading group has stopped.', 409); };
// an account of this user by any accepted id form (404 when it is not theirs)
async function acctOf(t, userId, v) {
  const id = parseId(v); if (!id) bad(NOT_FOUND, 404);
  const a = await t.one(`${ACCT} WHERE ta.id=$1 AND ta.user_id=$2`, [id, userId]); if (!a) bad(NOT_FOUND, 404); return a;
}
const mustJoin = (a) => { const w = cannot(a); if (w) bad(`${nameOf(a)} can't join Copy Trading: ${w}.`, 409); };
async function notInAGroup(t, accts) {
  const M = await t.all('SELECT acct_id, role, group_id FROM copy_members WHERE acct_id = ANY($1::bigint[]) AND left_at IS NULL', [accts.map((a) => a.id)]);
  if (!M.length) return; const a = accts.find((x) => x.id === M[0].acct_id);
  bad(`${nameOf(a)} is already in another Copy Trading group (CG${M[0].group_id}). An account can be in one group at a time.`, 409);
}
// Staff lock: an account whose latest stay in a group was switched off or stopped by FundedSky Support (off_by 'staff') can't join a
// group again (as leader or follower, a new group or another one) until staff clear it (staffClear: off_by 'staff_cleared'). Leaving
// the group never clears it, so removing a staff-switched-off follower and adding it back is refused too.
async function notStaffLocked(t, accts) {
  const L = await t.all('SELECT DISTINCT ON (acct_id) acct_id, off_by FROM copy_members WHERE acct_id = ANY($1::bigint[]) ORDER BY acct_id, id DESC', [accts.map((a) => a.id)]);
  const hit = accts.find((a) => L.some((m) => m.off_by === 'staff' && String(m.acct_id) === String(a.id)));
  if (hit) bad(STAFF_LOCKED(hit), 409);
}

// ---------- views ----------
const iso = (d) => (d ? new Date(d).toISOString() : null);
// offBy: who switched it off ('trader' | 'staff' | 'system'; a staff switch-off whose lock staff cleared stays 'staff'); staffLock: only
// FundedSky Support can switch it back on (or let the account join a group again)
const offByOf = (m) => (m.is_on ? null : m.off_by === 'staff_cleared' ? 'staff' : m.off_by || null);
const memberView = (m) => ({ acct: +m.acct_id, name: nameOf({ id: m.acct_id, kind: m.kind, fs_account: m.fs_account }), kind: m.kind, accountStatus: m.status, start: +m.start_balance,
  role: m.role, on: !!m.is_on, scale: +m.scale, offReason: m.is_on ? null : m.off_reason || null, offBy: offByOf(m), staffLock: m.off_by === 'staff', joinedAt: iso(m.joined_at), leftAt: iso(m.left_at),
  ...(m.left_at ? { positions: m.close_copied ? 'close' : 'keep', closeDone: m.close_copied ? !!m.close_done_at : null } : {}) });
// groups with their members: live members, or for an ended group the ones still in it when it ended
async function views(q, G) {
  if (!G.length) return [];
  const M = await q.all(`SELECT m.*, a.kind, a.status, a.fs_account, a.start_balance, a.engine, a.pay_lock, (SELECT f.comp FROM accounts f WHERE f.id = a.fs_account) AS comp FROM copy_members m JOIN trade_accounts a ON a.id = m.acct_id JOIN copy_groups g ON g.id = m.group_id
    WHERE m.group_id = ANY($1::bigint[]) AND (m.left_at IS NULL OR (g.ended_at IS NOT NULL AND m.left_at >= g.ended_at)) ORDER BY m.joined_at, m.id`, [G.map((g) => g.id)]);
  return G.map((g) => { const mine = M.filter((m) => m.group_id === g.id); const L = mine.find((m) => m.role === 'leader');
    return { id: +g.id, code: 'CG' + g.id, engine: g.engine, status: g.status, pausedReason: g.status === 'paused' ? g.paused_reason : null, pausedBy: g.status === 'paused' ? g.paused_by || null : null,
      endedReason: g.ended_reason || null, endedBy: g.status === 'ended' ? g.ended_by || null : null,
      maxFollowers: MAX[g.engine], createdAt: iso(g.created_at), updatedAt: iso(g.updated_at), endedAt: iso(g.ended_at),
      // a paused group: whether the trader can resume it now, else the server's reason (resumeRefusal)
      ...(g.status === 'paused' ? { resume: (() => { const w = resumeRefusal(g, L ? Object.assign({}, L, { id: L.acct_id }) : null); return w ? { ok: false, why: w } : { ok: true, why: null }; })() } : {}),
      leader: L ? memberView(L) : null, followers: mine.filter((m) => m.role === 'follower').map(memberView) }; });
}
const viewOf = async (q, id) => (await views(q, await q.all('SELECT * FROM copy_groups WHERE id=$1', [id])))[0] || null;

// ---------- trader changes ----------
// create: { leader, followers: [ids] } -> the group's view
async function create(userId, body, opt) {
  const o = opt || {}; const b = body && typeof body === 'object' ? body : {};
  if (o.by !== 'staff') consentIn(b.consent);
  const lid = parseId(b.leader); if (lid === null) bad('Choose the leader.'); if (lid === false) bad(NOT_FOUND, 404);
  if (!Array.isArray(b.followers) || !b.followers.length) bad('Choose at least one follower.');
  const top = Math.max(MAX.fs, MAX.pte); if (b.followers.length > top) bad(`A Copy Trading group can have up to ${top} followers for this leader.`, 409);
  const fids = b.followers.map(parseId); if (fids.some((x) => !x)) bad(NOT_FOUND, 404);
  if (new Set(fids).size !== fids.length) bad('Each follower account can be chosen once.');
  if (fids.includes(lid)) bad("An account can't copy itself. Choose a different leader or follower.");
  const out = await txn(async (t) => {
    await lockUser(t, userId);
    const A = await t.all(`${ACCT} WHERE ta.id = ANY($1::bigint[]) AND ta.user_id=$2`, [[lid, ...fids], userId]);
    const by = (id) => A.find((a) => String(a.id) === String(id)); if ([lid, ...fids].some((id) => !by(id))) bad(NOT_FOUND, 404);
    const L = by(lid); const F = fids.map(by); const eng = L.engine || 'fs';
    for (const a of [L, ...F]) mustJoin(a);
    if (o.by !== 'staff') await notStaffLocked(t, [L, ...F]);
    const other = F.find((a) => (a.engine || 'fs') !== eng);
    if (other) bad(`${nameOf(other)} runs on a different trading system from ${nameOf(L)}. All accounts in a Copy Trading group must be on the same one.`, 409);
    if (F.length > MAX[eng]) bad(`A Copy Trading group can have up to ${MAX[eng]} followers for this leader.`, 409);
    const sc = F.map((a) => scaleOf(L.start_balance, a.start_balance)); const odd = F.find((a, i) => sc[i] == null);
    if (odd) bad(`We can't work out a copy size for ${nameOf(odd)} from ${nameOf(L)}. Choose other accounts or contact Support.`, 409);
    await notInAGroup(t, [L, ...F]);
    const g = await t.one('INSERT INTO copy_groups(user_id,engine,leader_acct) VALUES($1,$2,$3) RETURNING *', [userId, eng, L.id]);
    await t.q("INSERT INTO copy_members(group_id,acct_id,role,is_on,scale) VALUES($1,$2,'leader',true,1)", [g.id, L.id]);
    for (let i = 0; i < F.length; i++) await t.q("INSERT INTO copy_members(group_id,acct_id,role,is_on,scale) VALUES($1,$2,'follower',true,$3)", [g.id, F[i].id, sc[i]]);
    await audit(t, o.actor || userId, 'create', g, [L.id, ...F.map((a) => a.id)], { by: o.by || 'trader', engine: eng, leader: { acct: L.id, name: nameOf(L) }, followers: F.map((a, i) => ({ acct: a.id, name: nameOf(a), scale: sc[i] })),
      consent: consentOf(userId, g.id, [L.id, ...F.map((a) => a.id)]) });
    return { g, accts: [L.id, ...F.map((a) => a.id)], view: await viewOf(t, g.id) };
  });
  emit('create', out.g, out.accts, o.by || 'trader'); return out.view;
}

// add a follower to a group (active or paused; it copies only actions after it joins)
async function addMember(userId, groupId, acct, opt) {
  const o = opt || {}; if (o.by !== 'staff') consentIn(o.consent);
  const out = await txn(async (t) => {
    const g = await lockGroup(t, userId, groupId); live(g); const a = await acctOf(t, g.user_id, acct);
    const M = await t.one('SELECT role FROM copy_members WHERE group_id=$1 AND acct_id=$2 AND left_at IS NULL', [g.id, a.id]);
    if (M) bad(`${nameOf(a)} is already in this Copy Trading group.`, 409);
    mustJoin(a);
    if ((a.engine || 'fs') !== g.engine) bad(`${nameOf(a)} runs on a different trading system from this group's accounts. All accounts in a Copy Trading group must be on the same one.`, 409);
    await notInAGroup(t, [a]);
    if (o.by !== 'staff') await notStaffLocked(t, [a]);
    const n = await t.one("SELECT count(*)::int AS n FROM copy_members WHERE group_id=$1 AND role='follower' AND left_at IS NULL", [g.id]);
    if (n.n >= MAX[g.engine]) bad(`A Copy Trading group can have up to ${MAX[g.engine]} followers for this leader.`, 409);
    const L = await t.one('SELECT id, kind, fs_account, start_balance FROM trade_accounts WHERE id=$1', [g.leader_acct]);
    const sc = scaleOf(L.start_balance, a.start_balance); if (sc == null) bad(`We can't work out a copy size for ${nameOf(a)} from ${nameOf(L)}. Choose other accounts or contact Support.`, 409);
    await t.q("INSERT INTO copy_members(group_id,acct_id,role,is_on,scale) VALUES($1,$2,'follower',true,$3)", [g.id, a.id, sc]);
    await t.q('UPDATE copy_groups SET updated_at=now() WHERE id=$1', [g.id]);
    await audit(t, o.actor || userId, 'join', g, [a.id], { by: o.by || 'trader', acct: a.id, name: nameOf(a), scale: sc, consent: consentOf(userId, g.id, [g.leader_acct, a.id]) });
    return { g, accts: [a.id], view: await viewOf(t, g.id) };
  });
  emit('join', out.g, out.accts, o.by || 'trader'); return out.view;
}

// switch a follower on or off. reason: why it is off (default "Switched off by you."). Switching on needs an account that can join.
// Switched off by the trader or staff: its copied pending orders of this stay are cancelled (queueOffStop); positions and TP / SL stay.
// The same state again changes nothing (no audit row). Returns the group's view.
async function setOn(userId, groupId, acct, on, opt) {
  const o = opt || {};
  if (typeof on !== 'boolean') bad('Choose whether this account copies.');
  const out = await txn(async (t) => {
    const g = await lockGroup(t, userId, groupId); live(g);
    const id = parseId(acct); if (!id) bad(NOT_MEMBER, 404);
    const m = await t.one('SELECT id, role, is_on, acct_id, off_by FROM copy_members WHERE group_id=$1 AND acct_id=$2 AND left_at IS NULL FOR UPDATE', [g.id, id]);
    if (!m) bad(NOT_MEMBER, 404);
    const a = await t.one(`${ACCT} WHERE ta.id=$1`, [m.acct_id]);
    if (m.role === 'leader') bad("The leader can't be switched off. To stop copying, use Stop Copying.", 409);
    if (m.is_on === on) return { g, accts: [], view: await viewOf(t, g.id) };
    // switched off by staff: only staff switch it back on
    if (on && m.off_by === 'staff' && o.by !== 'staff') bad(STAFF_OFF, 409);
    if (on) { const w = cannot(a); if (w) bad(`${nameOf(a)} can't copy trades: ${w}.`, 409); }
    const why = on ? null : clean(o.reason || 'Switched off by you.', 300);
    await t.q('UPDATE copy_members SET is_on=$2, off_reason=$3, off_by=$4, updated_at=now() WHERE id=$1', [m.id, on, why, on ? null : o.by || 'trader']);
    await t.q('UPDATE copy_groups SET updated_at=now() WHERE id=$1', [g.id]);
    await audit(t, o.actor || (o.by === 'system' ? null : userId), on ? 'on' : 'off', g, [a.id], Object.assign({ by: o.by || 'trader', acct: +a.id, name: nameOf(a) }, on ? {} : { reason: why }));
    // switched off by the trader or staff (owner, Dec 29 2026): its copied pending orders from this stay are cancelled, as when it is
    // removed; positions and TP / SL stay. The stop job is queued here, in the same transaction, so a crash right after the commit
    // loses none (the fan-out's sweeper picks up actions left behind). A system switch-off (the follower can't trade) has none on our
    // engine, which cancels every order itself on a breach, pass, close or liquidation; on the external engine ('pte') our code relies on
    // that engine to do it, and a switched-off follower no longer gets the leader's cancels, so the job runs there too (stop.system).
    if (!on && (o.by !== 'system' || g.engine === 'pte')) await queueOffStop(t, g, m, o.by === 'system');
    if (o.after) await o.after(t, g);
    return { g, accts: [a.id], view: await viewOf(t, g.id) };
  });
  if (out.accts.length) emit(on ? 'on' : 'off', out.g, out.accts, o.by || 'trader'); return out.view;
}

// the fan-out's stop job for a follower switched off (copyfan.js stopAction with stop.off): it cancels the copied pending entries of
// this stay only (copy ids of this membership) and never closes. One per switch-off (leader_cid 'off-<member>-<random>'); it marks
// nothing on the member row (closeDone / cancelDone are for leaving), so a later removal still runs its own stop.
const queueOffStop = (t, g, m, system) => t.q(`INSERT INTO copy_actions(group_id,leader_acct,kind,leader_cid,payload,state,ready_at) VALUES($1,$2,'stop',$3,$4,'ready',now())`,
  [g.id, g.leader_acct, 'off-' + m.id + '-' + require('crypto').randomBytes(5).toString('hex'), JSON.stringify({ stop: Object.assign({ member: +m.id, acct: +m.acct_id, close: false, off: true }, system ? { system: true } : {}) })]);

// a follower leaves the group (its positions and TP/SL stay unless positions is 'close'; the fan-out cancels its copied resting orders, onStop).
// Removing the last follower ends the group.
async function removeMember(userId, groupId, acct, opt) {
  const o = opt || {}; const close = positionsIn(o.positions);
  const out = await txn(async (t) => {
    const g = await lockGroup(t, userId, groupId); live(g);
    const id = parseId(acct); if (!id) bad(NOT_MEMBER, 404);
    const m = await t.one('SELECT m.*, a.kind, a.fs_account FROM copy_members m JOIN trade_accounts a ON a.id = m.acct_id WHERE m.group_id=$1 AND m.acct_id=$2 AND m.left_at IS NULL FOR UPDATE OF m', [g.id, id]);
    if (!m) bad(NOT_MEMBER, 404);
    if (m.role === 'leader') bad("The leader can't be removed. Use Stop Copying instead.", 409);
    await t.q('UPDATE copy_members SET left_at=now(), close_copied=$2, updated_at=now() WHERE id=$1', [m.id, close]);
    const nm = nameOf({ id: m.acct_id, kind: m.kind, fs_account: m.fs_account });
    await audit(t, o.actor || userId, 'remove', g, [m.acct_id], { by: o.by || 'trader', acct: +m.acct_id, name: nm, positions: close ? 'close' : 'keep' });
    const left = await t.one("SELECT count(*)::int AS n FROM copy_members WHERE group_id=$1 AND role='follower' AND left_at IS NULL", [g.id]);
    let ended = false;
    if (!left.n) { await endIn(t, g, 'Stopped: its last follower was removed.', o.actor || userId, o.by || 'trader', false); ended = true; }
    else await t.q('UPDATE copy_groups SET updated_at=now() WHERE id=$1', [g.id]);
    return { g, accts: [+m.acct_id], member: +m.id, ended, view: await viewOf(t, g.id) };
  });
  emit('remove', out.g, out.accts, o.by || 'trader'); if (out.ended) emit('end', out.g, [], o.by || 'trader');
  stopped({ action: 'remove', group: +out.g.id, accts: out.accts, closeCopied: close, members: [out.member] }); return out.view;
}

// close: the trader chose "Close Copied Positions At Market" (recorded on the followers' rows; the leader has nothing copied)
async function endIn(t, g, reason, actor, by, close) {
  const M = await t.all('SELECT id, acct_id, role FROM copy_members WHERE group_id=$1 AND left_at IS NULL', [g.id]);
  await t.q("UPDATE copy_groups SET status='ended', ended_at=now(), ended_reason=$2, ended_by=$3, paused_reason=NULL, updated_at=now() WHERE id=$1", [g.id, reason, by || 'trader']);
  // stopped by staff: every account of the group keeps the staff lock (off_by 'staff') until staff clear it (notStaffLocked)
  await t.q("UPDATE copy_members SET left_at=(SELECT ended_at FROM copy_groups WHERE id=$1), close_copied=($2 AND role='follower'), off_by=CASE WHEN $3 THEN 'staff' ELSE off_by END, updated_at=now() WHERE group_id=$1 AND left_at IS NULL", [g.id, !!close, by === 'staff']);
  await audit(t, actor, 'end', g, M.map((m) => m.acct_id), { by, reason, positions: close ? 'close' : 'keep' });
  return { accts: M.map((m) => +m.acct_id), members: M.filter((m) => m.role === 'follower').map((m) => +m.id) };
}
// end ("Stop Copying") a group for good. Every follower's copied resting orders are cancelled by the fan-out (onStop), whatever the
// positions choice; positions stay unless positions is 'close'. reason defaults to "Stopped by you." (staff: "Stopped by FundedSky Support. ...")
async function end(userId, groupId, opt) {
  const o = opt || {}; const close = positionsIn(o.positions);
  const out = await txn(async (t) => {
    const g = await lockGroup(t, userId, groupId); if (g.status === 'ended') bad('This Copy Trading group has already stopped.', 409);
    const e = await endIn(t, g, clean(o.reason || (o.by === 'staff' ? 'Stopped by FundedSky Support. Contact Support for details.' : 'Stopped by you.'), 300), o.actor || userId, o.by || 'trader', close);
    if (o.after) await o.after(t, g);
    return { g, accts: e.accts, members: e.members, view: await viewOf(t, g.id) };
  });
  emit('end', out.g, out.accts, o.by || 'trader');
  stopped({ action: 'end', group: +out.g.id, accts: out.accts, closeCopied: close, members: out.members }); return out.view;
}
// close requests not done yet, oldest first (the fan-out's sweeper, so a crash between the commit and the closes loses none)
async function pendingCloses(q) {
  const R = await (q || db()).all('SELECT id, group_id, acct_id, left_at FROM copy_members WHERE close_copied AND close_done_at IS NULL ORDER BY id LIMIT 500');
  return R.map((r) => ({ member: +r.id, group: +r.group_id, acct: +r.acct_id, leftAt: iso(r.left_at) }));
}
const closeDone = async (memberId, q) => !!(await (q || db()).one('UPDATE copy_members SET close_done_at=now(), updated_at=now() WHERE id=$1 AND close_copied AND close_done_at IS NULL RETURNING id', [memberId]));
// followers that left with 'keep' whose copied pending orders were not cancelled yet (the fan-out's sweeper, as for closes;
// 'close' members are tracked by close_done_at, their stop cancels too)
async function pendingCancels(q) {
  const R = await (q || db()).all("SELECT id, group_id, acct_id, left_at FROM copy_members WHERE role='follower' AND left_at IS NOT NULL AND NOT close_copied AND cancel_done_at IS NULL ORDER BY id LIMIT 500");
  return R.map((r) => ({ member: +r.id, group: +r.group_id, acct: +r.acct_id, leftAt: iso(r.left_at) }));
}
// the stop of a member ran (its copied pending orders were cancelled) -> true the first time only
const cancelDone = async (memberId, q) => !!(await (q || db()).one('UPDATE copy_members SET cancel_done_at=now(), updated_at=now() WHERE id=$1 AND left_at IS NOT NULL AND cancel_done_at IS NULL RETURNING id', [memberId]));

// Staff clear the staff lock of an account (Back Office): its latest stay in a group, in this group, switched off or stopped by staff.
// A live member stays switched off (the trader can switch it back on); an account that left can join a group again. opt: { actor,
// after(t, group) }. -> { changed, name, left, view } (changed false: nothing to clear; name: the account's, left: it had left the group)
async function staffClear(groupId, acct, opt) {
  const o = opt || {};
  const out = await txn(async (t) => {
    const g = await lockGroup(t, null, groupId);
    const id = parseId(acct); if (!id) bad(NOT_MEMBER, 404);
    const m = await t.one('SELECT m.id, m.acct_id, m.off_by, m.left_at, a.kind, a.fs_account FROM copy_members m JOIN trade_accounts a ON a.id = m.acct_id WHERE m.acct_id=$1 ORDER BY m.id DESC LIMIT 1 FOR UPDATE OF m', [id]);
    if (!m || +m.acct_id !== +id) bad(NOT_MEMBER, 404);
    const mine = await t.one('SELECT 1 FROM copy_members WHERE id=$1 AND group_id=$2', [m.id, g.id]);
    if (!mine) bad("That account's latest Copy Trading group is a different one. Clear it there.", 409);
    if (m.off_by !== 'staff') return { g, changed: false, view: await viewOf(t, g.id) };
    await t.q("UPDATE copy_members SET off_by='staff_cleared', updated_at=now() WHERE id=$1", [m.id]);
    await audit(t, o.actor || null, 'staff_clear', g, [m.acct_id], { by: 'staff', acct: +m.acct_id, name: nameOf({ id: m.acct_id, kind: m.kind, fs_account: m.fs_account }), left: !!m.left_at });
    if (o.after) await o.after(t, g);
    return { g, changed: true, name: nameOf({ id: m.acct_id, kind: m.kind, fs_account: m.fs_account }), left: !!m.left_at, view: await viewOf(t, g.id) };
  });
  if (out.changed) emit('staff_clear', out.g, [], 'staff'); return { changed: out.changed, name: out.name || null, left: !!out.left, view: out.view };
}

// pause (copies nothing until resumed) or resume. A group whose leader cannot trade stays paused.
async function pause(userId, groupId, opt) {
  const o = opt || {};
  const out = await txn(async (t) => {
    const g = await lockGroup(t, userId, groupId); live(g);
    if (g.status === 'paused') return { g, changed: false, view: await viewOf(t, g.id) };
    const why = clean(o.reason || 'Paused by you.', 300);
    await t.q("UPDATE copy_groups SET status='paused', paused_reason=$2, paused_by=$3, updated_at=now() WHERE id=$1", [g.id, why, o.by || 'trader']);
    await audit(t, o.actor || (o.by === 'system' ? null : userId), 'pause', g, [g.leader_acct], { by: o.by || 'trader', reason: why });
    return { g, changed: true, view: await viewOf(t, g.id) };
  });
  if (out.changed) emit('pause', out.g, [], o.by || 'trader'); return out.view;
}
// why a paused group can't be resumed now (null: it can). The same sentence resume() answers and the group view shows (resume.why),
// so SkyX shows the reason instead of a Resume button that would be refused.
function resumeRefusal(g, L, by) {
  if (g.paused_by === 'staff' && by !== 'staff') return 'FundedSky Support paused copying for this group. Contact Support to resume it.';
  const w = L ? cannot(L) : "it isn't in this group any more"; if (w) return `${L ? nameOf(L) : 'The leader'} can't lead right now: ${w}. Copying stays paused.`;
  return null;
}
async function resume(userId, groupId, opt) {
  const o = opt || {};
  const out = await txn(async (t) => {
    const g = await lockGroup(t, userId, groupId); live(g);
    if (g.status === 'active') return { g, changed: false, view: await viewOf(t, g.id) };
    const L = await t.one(`${ACCT} WHERE ta.id=$1`, [g.leader_acct]);
    const no = resumeRefusal(g, L, o.by); if (no) bad(no, 409);
    await t.q("UPDATE copy_groups SET status='active', paused_reason=NULL, paused_by=NULL, updated_at=now() WHERE id=$1", [g.id]);
    await audit(t, o.actor || userId, 'resume', g, [g.leader_acct], { by: o.by || 'trader', was: g.paused_reason });
    return { g, changed: true, view: await viewOf(t, g.id) };
  });
  if (out.changed) emit('resume', out.g, [], o.by || 'trader'); return out.view;
}

// ---------- reads ----------
// the trader's groups (live; with ended: also the 20 that ended last), the accounts that could join one now, and the ones that
// can't because of a staff lock (locked: [{ acct, name }])
async function list(userId, opt) {
  const o = opt || {};
  const G = await db().all("SELECT * FROM copy_groups WHERE user_id=$1 AND status <> 'ended' ORDER BY id DESC", [userId]);
  const E = o.ended ? await db().all("SELECT * FROM copy_groups WHERE user_id=$1 AND status = 'ended' ORDER BY ended_at DESC, id DESC LIMIT 20", [userId]) : null;
  const free = await db().all(`${ACCT} WHERE ta.user_id=$1 AND ta.status='active' AND ta.kind IN ('eval','funded','practice')
    AND NOT EXISTS (SELECT 1 FROM copy_members m WHERE m.acct_id = ta.id AND m.left_at IS NULL) ORDER BY ta.kind = 'practice' DESC, ta.created_at DESC, ta.id DESC`, [userId]);
  // staff-locked (latest stay switched off or stopped by FundedSky Support, not cleared): can't join, listed apart so setup greys them
  const L = free.length ? await db().all('SELECT DISTINCT ON (acct_id) acct_id, off_by FROM copy_members WHERE acct_id = ANY($1::bigint[]) ORDER BY acct_id, id DESC', [free.map((a) => a.id)]) : [];
  const lockedIds = new Set(L.filter((m) => m.off_by === 'staff').map((m) => String(m.acct_id)));
  const out = { groups: await views(db(), G), available: free.filter((a) => !cannot(a) && !lockedIds.has(String(a.id))).map((a) => ({ acct: +a.id, name: nameOf(a), kind: a.kind, engine: a.engine || 'fs', start: +a.start_balance })),
    locked: free.filter((a) => lockedIds.has(String(a.id))).map((a) => ({ acct: +a.id, name: nameOf(a) })), maxFollowers: Object.assign({}, MAX) };
  if (E) out.ended = await views(db(), E);
  return out;
}
const roleRow = (r) => ({ group: +r.group_id, role: r.role, on: !!r.is_on, scale: +r.scale, leaderId: +r.leader_acct, offReason: r.is_on ? null : r.off_reason || null, status: r.status });
// the live copy role of each account: Map(acctId -> { group, role, on, scale, leaderId, offReason, status }) (one indexed query)
async function rolesFor(ids, q) {
  const L = (ids || []).map(Number).filter((x) => x > 0); const out = new Map(); if (!L.length) return out;
  const R = await (q || db()).all(`SELECT m.acct_id, m.group_id, m.role, m.is_on, m.scale, m.off_reason, g.leader_acct, g.status FROM copy_members m JOIN copy_groups g ON g.id = m.group_id
    WHERE m.acct_id = ANY($1::bigint[]) AND m.left_at IS NULL`, [L]);
  for (const r of R) out.set(+r.acct_id, roleRow(r)); return out;
}
const roleOf = async (acctId, q) => (await rolesFor([acctId], q)).get(+acctId) || null;
// the fan-out's question: the live group this account leads and its followers that are switched on (null: it leads none).
// group.accts lists every live account of the group (leader first, then followers on or off) for group-wide cap checks.
async function followersFor(leaderAcctId, q) {
  const D = q || db();
  const g = await D.one("SELECT id, engine, status, user_id, leader_acct FROM copy_groups WHERE leader_acct=$1 AND status <> 'ended'", [leaderAcctId]); if (!g) return null;
  const M = await D.all("SELECT acct_id, role, is_on, scale, joined_at FROM copy_members WHERE group_id=$1 AND left_at IS NULL ORDER BY role = 'leader' DESC, joined_at, id", [g.id]);
  return { group: { id: +g.id, engine: g.engine, status: g.status, userId: g.user_id, leader: +g.leader_acct, accts: M.map((m) => +m.acct_id) },
    followers: M.filter((m) => m.role === 'follower' && m.is_on).map((f) => ({ acct: +f.acct_id, scale: +f.scale, joinedAt: iso(f.joined_at) })) };
}
// switch a follower off wherever it follows (the fan-out: follower breached, passed or closed; staff with by 'staff' and actor).
// -> { changed, group } (changed false: it follows nowhere, or was already off; then no second audit row or bell)
async function memberOff(acctId, reason, opt) {
  const o = Object.assign({ by: 'system' }, opt || {});
  const r = await db().one("SELECT group_id, is_on FROM copy_members WHERE acct_id=$1 AND role='follower' AND left_at IS NULL", [acctId]); if (!r) return { changed: false, group: null };
  if (!r.is_on) return { changed: false, group: +r.group_id };
  try { await setOn(null, r.group_id, acctId, false, Object.assign({}, o, { reason: reason || "Switched off: this account can't trade right now." })); } catch (e) { if (e && (e.status === 404 || e.status === 409)) return { changed: false, group: +r.group_id }; throw e; }
  return { changed: true, group: +r.group_id };
}
// pause the group this account leads (the fan-out: leader breached, liquidated or flattened by its own risk settings) -> { changed, group }
// A group already paused for the leader's payout (PAY_PAUSE, by the system) takes the new cause instead (changed true: the fan-out sends
// its bell), so the trader hears of a breach or a staff pause during a payout and the payout's auto-resume no longer applies to it.
// Any other pause (the trader's, staff's, an earlier system cause) stays as it is.
const PAY_PAUSE = 'Paused: the leader has a payout request.';
async function leaderDown(acctId, reason, opt) {
  const o = Object.assign({ by: 'system' }, opt || {});
  const g = await db().one("SELECT id, status, paused_by, paused_reason FROM copy_groups WHERE leader_acct=$1 AND status <> 'ended'", [acctId]); if (!g) return { changed: false, group: null };
  if (g.status === 'paused') {
    const why = clean(reason || "Paused: the leader can't trade right now.", 300);
    if (g.paused_by !== 'system' || g.paused_reason !== PAY_PAUSE || why === PAY_PAUSE) return { changed: false, group: +g.id };
    const out = await txn(async (t) => {
      const x = await lockGroup(t, null, g.id);
      if (x.status !== 'paused' || x.paused_by !== 'system' || x.paused_reason !== PAY_PAUSE) return null;
      await t.q('UPDATE copy_groups SET paused_reason=$2, paused_by=$3, updated_at=now() WHERE id=$1', [x.id, why, o.by]);
      await audit(t, o.actor || null, 'pause', x, [x.leader_acct], { by: o.by, reason: why, was: x.paused_reason });
      return x;
    });
    if (!out) return { changed: false, group: +g.id };
    emit('pause', out, [], o.by); return { changed: true, group: +g.id };
  }
  await pause(null, g.id, Object.assign({}, o, { reason: reason || "Paused: the leader can't trade right now." }));
  return { changed: true, group: +g.id };
}

// a group's activity: the leader actions copied (newest first, 50 a page; before = an action id) with each follower's result,
// and on the first page the group's changes (joins, switches, pauses) from the audit log. Only whitelisted payload fields go out.
const DETAIL = ['side', 'type', 'sz', 'px', 'trigger', 'filled', 'lev', 'tp', 'sl'];
async function activity(userId, groupId, before) {
  const id = parseGroup(groupId); if (!id) bad(NO_GROUP, 404);
  const g = await db().one('SELECT id, user_id FROM copy_groups WHERE id=$1 AND user_id=$2', [id, userId]); if (!g) bad(NO_GROUP, 404);
  let b = null; if (before != null && before !== '') { if (typeof before !== 'string' || !/^\d{1,15}$/.test(before)) bad('Enter before as an activity id.'); b = before; }
  const A = await db().all('SELECT id, kind, market, state, payload, leader_order_id, leader_cid, created_at, done_at FROM copy_actions WHERE group_id=$1 AND ($2::bigint IS NULL OR id < $2::bigint) ORDER BY id DESC LIMIT 51', [g.id, b]);
  const more = A.length > 50; const page = A.slice(0, 50);
  const R = page.length ? await db().all('SELECT r.*, a.kind AS acct_kind, a.fs_account FROM copy_results r JOIN trade_accounts a ON a.id = r.follower_acct WHERE r.action_id = ANY($1::bigint[]) ORDER BY r.id', [page.map((x) => x.id)]) : [];
  const actions = page.map((x) => {
    const p = x.payload && typeof x.payload === 'object' ? x.payload : {}; const d = {};
    for (const k of DETAIL) if (p[k] != null && typeof p[k] !== 'object') d[k] = p[k];
    // leaderOrderId / leaderCid: the leader's order this action copied (Order History matches it exactly); null for a stop or a cancel
    // a stop (kind 'stop': a follower left or the group stopped): what was asked and what happened, for the trader's wording
    const stop = x.kind === 'stop' && p.stop ? { acct: +p.stop.acct, positions: p.stop.close ? 'close' : 'keep', ...(p.stop.off ? { off: true } : {}), cancelled: p.result ? +p.result.cancelled || 0 : null,
      closed: p.result && Array.isArray(p.result.closed) ? p.result.closed : null, notClosed: p.result && Array.isArray(p.result.notClosed) ? p.result.notClosed : null } : undefined;
    return { id: +x.id, kind: x.kind, market: x.market, state: x.state, detail: d, ...(stop ? { stop } : {}), leaderOrderId: x.leader_order_id || null, leaderCid: x.leader_cid && !/^(stop|off)-/.test(x.leader_cid) ? x.leader_cid : null, at: iso(x.created_at), doneAt: iso(x.done_at),
      results: R.filter((r) => r.action_id === x.id).map((r) => ({ acct: +r.follower_acct, name: nameOf({ id: r.follower_acct, kind: r.acct_kind, fs_account: r.fs_account }), status: r.status, code: r.code || null, reason: r.reason || null, orderId: r.follower_order_id || null, cid: r.follower_cid || null,
        size: r.size, filled: r.filled, avgPx: r.avg_px, latencyMs: r.latency_ms, at: iso(r.created_at) })) };
  });
  const out = { group: +g.id, actions, next: more ? +page[page.length - 1].id : null };
  if (!b) {
    const C = await db().all("SELECT action, meta, created_at FROM audit WHERE target=$1 AND action LIKE 'trade.copy.%' ORDER BY id DESC LIMIT 50", ['CG' + g.id]);
    out.changes = C.map((x) => { const m = x.meta || {}; return { kind: x.action.slice('trade.copy.'.length), at: iso(x.created_at), by: m.by || null, acct: m.acct || null, name: m.name || null, reason: m.reason || null, scale: m.scale != null ? m.scale : null }; });
  }
  return out;
}

module.exports = { MAX, KINDS, STAFF_OFF, PAY_PAUSE, bus, onStop, pendingCloses, closeDone, pendingCancels, cancelDone, staffClear, positionsIn, nameOf, scaleOf, cannot, parseGroup, create, addMember, setOn, removeMember, end, pause, resume, list, rolesFor, roleOf, followersFor, memberOff, leaderDown, activity };

/* Copy Trading state for the whole app:
     store.copy      { groups, available, maxFollowers, error } (GET /api/trade/copy), read when an account's `copy` field changes
     store.copyRev   bumps when the copied actions of a group (activity below) change
   It also says what happened: paused, a follower stopped copying, and the results of each copied order (from the server's `copy`
   event, or by looking them up after an order this tab sent on the leader). */
import { pairName } from '../core/format.js';
import { acctNo, nameText } from '../accounts/parts.js';
import { reasonText, reasonKey } from './reasons.js';

/* when to look up the results after an order on the leader (ms after it was sent) */
const LOOK = [500, 1200, 2500, 4000, 6000, 9000, 14000, 22000];

const acts = new Map();
const seen = new Map();
const told = new Map();
const runs = new Map();
let loading = null;
let loadedOnce = false;

export const hasCopy = (ctx) => !!ctx.engine.copyList;
export const actionsOf = (group) => acts.get(group) || null;

/* a call that never throws: a lost connection reads like a refusal */
export async function attempt(fn) {
  try { return await fn(); } catch (e) { return { ok: false, message: 'Check your connection and try again.' }; }
}

export const byId = (ctx, acct) => ctx.account('T' + acct);
export const noOf = (ctx, m) => (m ? (byId(ctx, m.acct) ? acctNo(byId(ctx, m.acct)) : m.name) : '');
export const nameOfMember = (ctx, m) => (m ? (byId(ctx, m.acct) ? nameText(byId(ctx, m.acct)) : m.name) : '');

/* the group the account is in, else the newest */
export function groupFor(ctx, a) {
  const g = (ctx.store.get().copy || {}).groups || [];
  return (a && a.copy && g.find((x) => x.id === a.copy.group)) || g[0] || null;
}
export const onCount = (g) => g.followers.filter((f) => f.on).length;
export const accountsWord = (n) => n + (n === 1 ? ' account' : ' accounts');

export function loadCopy(ctx, silent = false) {
  if (loading) return loading.then(() => loadCopy(ctx, silent));
  loading = attempt(() => ctx.engine.copyList()).then((r) => {
    const prev = ctx.store.get().copy;
    if (!r || r.ok === false) { ctx.store.set({ copy: { ...(prev || { groups: [], available: [], maxFollowers: {} }), error: (r && r.message) || 'Could not load.' } }); return; }
    if (!silent && loadedOnce && prev) notices(ctx, prev.groups, r.groups);
    loadedOnce = true;
    ctx.store.set({ copy: { groups: r.groups, available: r.available, maxFollowers: r.maxFollowers, error: '' } });
    for (const g of r.groups) if (!seen.has(g.id)) loadActivity(ctx, g.id);
  }).finally(() => { loading = null; });
  return loading;
}

/* after a change made here: the groups and the accounts' badges, without telling the trader what they just did */
export async function changed(ctx) {
  await loadCopy(ctx, true);
  if (ctx.engine.refreshAccounts) await ctx.engine.refreshAccounts();
}

const openLink = (ctx) => ({ label: 'Open Copy Trading', onClick: () => ctx.openCopy && ctx.openCopy() });
const CANT = { breached: 'It breached a rule and can\u2019t trade', passed: 'It has passed and can\u2019t trade any more', closed: 'This account is closed', liquidated: 'It was liquidated and can\u2019t trade', paused: 'This account is paused' };

function notices(ctx, before, after) {
  for (const was of before) {
    const now = after.find((g) => g.id === was.id);
    if (!now) { ctx.toast({ title: 'Copying Stopped', body: 'Copied positions stay open on each follower. Copied pending orders are cancelled.', key: 'copy-group:' + was.id }); continue; }
    if (was.status === 'active' && now.status === 'paused') {
      const L = now.leader;
      const down = L && (L.accountStatus === 'breached' || L.accountStatus === 'liquidated');
      const flat = !down && /flatten|risk setting/i.test(now.pausedReason || '');
      ctx.toast({ title: 'Copying Paused \u00b7 ' + noOf(ctx, L) + (down ? (L.accountStatus === 'breached' ? ' Breached' : ' Liquidated') : flat ? ' Flattened' : ''),
        body: down ? 'Followers keep their open positions and their own TP / SL.' : flat ? 'Your risk settings closed the leader\u2019s positions. Followers keep theirs.' : 'Nothing new is copied. Followers keep their open positions.',
        tone: 'wa', key: 'copy-group:' + was.id, link: openLink(ctx) });
    }
    for (const f of now.followers) {
      const old = was.followers.find((x) => x.acct === f.acct);
      if (old && old.on && !f.on && f.accountStatus !== 'active') ctx.toast({ title: noOf(ctx, f) + ' Stopped Copying', body: (CANT[f.accountStatus] || 'It can\u2019t trade') + ', so nothing more is copied to it. The other followers still copy.', tone: 'wa', key: 'copy-left:' + f.acct });
    }
  }
}

async function loadActivity(ctx, group) {
  const r = await attempt(() => ctx.engine.copyActivity(group));
  if (!r || r.ok === false) return null;
  r.sig = JSON.stringify(r.actions.map((a) => [a.id, a.state, a.results.length]));
  const old = acts.get(group);
  acts.set(group, r);
  if (!seen.has(group)) seen.set(group, r.actions.length ? r.actions[0].id : 0);
  if (!old || old.sig !== r.sig) ctx.store.set({ copyRev: (ctx.store.get().copyRev || 0) + 1 });
  return r;
}

export function counts(action) {
  const c = { copied: 0, partly: 0, skipped: 0, failed: 0 };
  for (const r of action.results) {
    if (r.status === 'done') c.copied++;
    else if (r.status === 'partial') c.partly++;
    else if (r.status === 'skipped') c.skipped++;
    else if (r.status === 'failed') c.failed++;
  }
  c.missed = c.skipped + c.failed;
  return c;
}
/* "Copied 2 · Partly 1 · Skipped 1" (lead: the toast always says Copied, also "Copied 0") */
export function countText(c, lead = false) {
  return [c.copied || lead ? 'Copied ' + c.copied : '', c.partly ? 'Partly ' + c.partly : '', c.skipped ? 'Skipped ' + c.skipped : '', c.failed ? 'Failed ' + c.failed : ''].filter(Boolean).join(' \u00b7 ');
}

const fmtSz = (ctx, m, v) => ctx.fmt.size(+v, m || undefined);

/* one follower's result as a line of the toast and of Order History */
export function resultLine(ctx, action, r) {
  const m = action.market ? ctx.market(action.market) : null;
  const base = m ? ' ' + m.base : '';
  const order = action.kind === 'order' || action.kind === 'close';
  const acct = byId(ctx, r.acct);
  const x = { amount: order && +r.size > 0 ? fmtSz(ctx, m, r.size) + base : '', pair: action.market ? pairName(action.market) : 'This market', status: acct && acct.serverStatus };
  let text = 'Copied';
  let label = '';
  let tone = 'ok';
  if (r.status === 'skipped' || r.status === 'failed') {
    const why = reasonText(r, x);
    label = why.label;
    text = why.text;
    tone = 'wa';
  } else if (r.status === 'noop') { text = reasonText(r, x).text; tone = ''; }
  else if (order && +r.filled > 0) {
    text = r.status === 'partial' && +r.size > +r.filled ? 'Filled ' + fmtSz(ctx, m, r.filled) + ' of ' + fmtSz(ctx, m, r.size) + base + '. The rest wasn\u2019t placed.' : 'Filled ' + fmtSz(ctx, m, r.filled) + base;
    if (r.status === 'partial' && reasonKey(r) === 'close_part') text += ' ' + reasonText(r, x).text;
  } else if (order && +r.size > 0) text = 'Placed ' + fmtSz(ctx, m, r.size) + base;
  return { name: acct ? acctNo(acct) : r.name, text, tone, label };
}

/* "Skipped orders aren't placed later. FS-25K-5182 now differs from the leader." */
export function laterNote(ctx, action) {
  const names = action.results.filter((r) => r.status === 'skipped' || r.status === 'failed' || r.status === 'partial').map((r) => (byId(ctx, r.acct) ? acctNo(byId(ctx, r.acct)) : r.name));
  return names.length ? 'Skipped orders aren\u2019t placed later. ' + names.join(', ') + (names.length === 1 ? ' now differs' : ' now differ') + ' from the leader.' : '';
}

const KIND_WORD = { modify: 'Order Changed', cancel: 'Order Cancelled', cancel_all: 'Orders Cancelled', tpsl: 'TP / SL Set', leverage: 'Leverage Set' };
function what(ctx, action) {
  const d = action.detail || {};
  const m = action.market ? ctx.market(action.market) : null;
  const sz = +d.filled > 0 ? d.filled : d.sz;
  const amount = sz != null && +sz > 0 ? ' ' + fmtSz(ctx, m, sz) + (m ? ' ' + m.base : '') : m ? ' ' + pairName(action.market) : '';
  if (action.kind === 'close') return 'Closed' + amount;
  if (action.kind === 'order') {
    const buy = d.side === 'buy';
    return (+d.filled > 0 ? (buy ? 'Bought' : 'Sold') : (buy ? 'Buy Order' : 'Sell Order')) + amount;
  }
  return (KIND_WORD[action.kind] || 'Order') + (m ? ' \u00b7 ' + pairName(action.market) : '');
}

function tell(ctx, g, action) {
  const sig = action.state + ':' + action.results.length;
  if (told.get(action.id) === sig) return;
  told.set(action.id, sig);
  const c = counts(action);
  const got = c.copied + c.partly;
  const order = action.kind === 'order' || action.kind === 'close';
  if (!order && !c.missed) return;
  const key = 'copy:' + action.id;
  const L = g.leader;
  if (action.state !== 'done') {
    ctx.toast({ title: 'Sending Copies \u00b7 ' + action.results.length + ' Of ' + Math.max(onCount(g), action.results.length) + ' Done', body: what(ctx, action) + ' on ' + nameOfMember(ctx, L) + '. Followers fill one after another.', key });
    return;
  }
  if (!got && !c.missed) return;
  const d = action.detail || {};
  const m = action.market ? ctx.market(action.market) : null;
  const title = what(ctx, action) + ' \u00b7 ' + countText(c, true);
  const link = { label: got ? 'View In Order History' : 'See Why', onClick: () => ctx.store.set({ copyShow: { at: Date.now(), action: action.id } }) };
  if (!got) {
    ctx.toast({ title, body: 'No follower could take this order. It ' + (+d.filled > 0 ? 'filled' : 'stays') + ' on the leader only, so your followers don\u2019t hold it. It won\u2019t be placed later.', tone: 'wa', key, link });
    return;
  }
  const price = d.px > 0 && m ? ' at ' + ctx.fmt.price(+d.px, m) : '';
  const off = c.missed + c.partly > 0;
  ctx.toast({ title, body: nameOfMember(ctx, L) + price, tone: off ? 'wa' : 'ok', key,
    lines: off ? action.results.filter((r) => r.status !== 'noop').map((r) => resultLine(ctx, action, r)).map((l) => (l.label ? { ...l, text: (l.label === 'Failed' ? 'Failed' : 'Skipped') + ' \u00b7 ' + l.text.replace(/\.$/, '') } : l)) : null, note: off ? laterNote(ctx, action) : '', link: off ? link : null });
}

/* looks up the group's results until the new actions are done */
function follow(ctx, group) {
  const old = runs.get(group);
  if (old) old.forEach(clearTimeout);
  if (!seen.has(group)) seen.set(group, 0);
  const timers = LOOK.map((ms, i) => setTimeout(async () => {
    const r = await loadActivity(ctx, group);
    const g = ((ctx.store.get().copy || {}).groups || []).find((x) => x.id === group);
    if (!r || !g) return;
    const base = seen.get(group);
    const fresh = r.actions.filter((a) => a.id > base && Date.now() - Date.parse(a.at) < 120000).reverse();
    for (const a of fresh) tell(ctx, g, a);
    if ((fresh.length && fresh.every((a) => a.state === 'done')) || i === LOOK.length - 1) {
      timers.forEach(clearTimeout);
      if (runs.get(group) === timers) runs.delete(group);
      seen.set(group, Math.max(base, ...r.actions.filter((a) => a.state === 'done').map((a) => a.id)));
    }
  }, ms));
  runs.set(group, timers);
}

const COPIED_PATHS = /\/api\/trade\/(order|close|modify|cancel|cancel-all|tpsl|leverage)$/;

export function startCopy(ctx) {
  if (!hasCopy(ctx)) return;
  let sig = '';
  const check = (s) => {
    const next = (s.accounts || []).map((a) => (a.copy ? a.id + ':' + a.copy.group + a.copy.role + a.copy.on + a.copy.status + a.status : '')).join('');
    if (next === sig) return;
    sig = next;
    loadCopy(ctx);
  };
  ctx.store.watch(['accounts'], check);
  check(ctx.store.get());
  ctx.engine.onCopy((d) => {
    const group = +String((d && d.group) || '').replace(/^CG/i, '');
    if (group) follow(ctx, group);
  });
  ctx.engine.onSent(({ accountId, path }) => {
    const a = ctx.account(accountId);
    if (a && a.copy && a.copy.role === 'leader' && a.copy.status === 'active' && COPIED_PATHS.test(path)) follow(ctx, a.copy.group);
  });
  ctx.store.watch(['accountId'], () => { const a = ctx.account(); if (a && a.copy) loadActivity(ctx, a.copy.group); });
}

/* The Copy Trading panel: a 560px dialog on desktop, a sheet on phone. Views: setup (no group yet), edit (the running group)
   and stop. Every rule is the server's; the reasons shown beside an account that cannot join are read from the same account list
   the selector shows. */
import { esc } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd, pairName } from '../core/format.js';
import { sizeBadge } from '../core/sizeart.js';
import { siteBase } from '../shell/links.js';
import { acctNo, nameHtml, nameText, phaseLabel, sizeText } from '../accounts/parts.js';
import { copyPill, fmtScale } from './pills.js';
import { CONSENT_TEXT, SKIP_DISCLOSURE } from './text.js';
import { attempt, changed, loadCopy, groupFor, onCount, accountsWord, byId, noOf, stopping, isStop, stopInfo, ordersText, positionsText, staffOff, staffStopped, STAFF_OFF, STAFF_STOPPED } from './state.js';

const MAX = { fs: 10, pte: 5 };
const EXAMPLE_SIZE = 0.5;
const OFF_TEXT = 'Copy Trading isn\u2019t open on your account yet. Your accounts and orders aren\u2019t affected.';
const WIND_TEXT = 'New positions aren\u2019t copied for now. The leader\u2019s closes, cancels and TP / SL changes still are. You can pause, switch followers off, remove them or stop copying.';
/* how long the stop dialog waits for the copied positions to close before it hands over to the order history */
const CLOSE_WAIT = [700, 1500, 2500, 3500, 4000];

/* why an account can't be picked: the label beside it -> the longer reason (its tooltip) */
const WHY = {
  'Different Trading System': 'Runs on a different trading system from the leader, so they can\u2019t be in one group.',
  Breached: 'It breached a rule and can\u2019t trade.',
  'Competition Account': 'Competition accounts can\u2019t use Copy Trading.',
  'Group Full': 'Up to 10 followers (5 on some accounts).',
  Passed: 'It has passed and can\u2019t trade any more.',
  Closed: 'This account is closed.',
  Liquidated: 'It was liquidated and can\u2019t trade.',
  'Payout Requested': 'It has a payout request, so it can\u2019t take new trades until that is paid, denied or cancelled.',
  Paused: 'This account is paused.',
  'In Another Group': 'Already leads (or follows) another Copy Trading group. An account can be in one group at a time.',
  'Can\u2019t Copy Now': 'This account can\u2019t join right now.',
  'Locked By Support': 'FundedSky Support stopped copying on this account. Contact Support for details.'
};
const whyTip = (a, why) => (why === 'Liquidated' && a.kind === 'practice' ? 'It was liquidated. Reset it to use it again.' : WHY[why] || '');

export function openCopy(ctx) {
  ctx.sheet({ title: 'Copy Trading', wide: true, mount: (el, c, o) => mountCopy(el, ctx, o) });
}

const num = (s) => String(s.id).replace(/^T/, '');
const engineOf = (a) => (a.engine === 'pte' ? 'pte' : 'fs');

/* Why an account cannot lead (engine null) or follow a leader on that engine; '' when it can. */
function refusal(ctx, a, engine) {
  const cs = ctx.store.get().copy || {};
  const s = a.serverStatus || a.status;
  if (a.program === 'Competition') return 'Competition Account';
  if (s === 'breached') return 'Breached';
  if (s === 'passed') return 'Passed';
  if (s === 'closed') return 'Closed';
  if (s === 'liquidated') return 'Liquidated';
  /* a staff lock (switched off or stopped by FundedSky Support, not cleared): never pickable */
  if ((cs.locked || []).some((x) => x.acct === +num(a))) return 'Locked By Support';
  if (!(cs.available || []).some((x) => x.acct === +num(a))) return a.copy ? 'In Another Group' : s === 'paused' ? 'Paused' : a.payLock ? 'Payout Requested' : 'Can\u2019t Copy Now';
  if (a.payLock) return 'Payout Requested';
  if (engine && engineOf(a) !== engine) return 'Different Trading System';
  return '';
}
const byWhy = (x, y) => (x.why ? 1 : 0) - (y.why ? 1 : 0);

const tile = (a, where, off) => '<span class="cp-tile' + (off ? ' off' : '') + '">' + sizeBadge(a, 24, where) + '</span>';
const sub = (a, extra) => '<span class="cp-sub num">' + esc(acctNo(a)) + ' \u00b7 ' + extra + '</span>';
const who = (a, extra) => '<span class="cp-who"><b class="ac-full">' + nameHtml(a) + '</b>' + sub(a, extra) + '</span>';
const kindWord = (a) => esc(a.program === 'Competition' ? 'Competition' : phaseLabel(a));
const spin = '<i class="cp-spin" aria-hidden="true"></i>';
const banner = (tone, title, text) => '<div class="cp-banner ' + tone + '" role="' + (tone === 'no' ? 'alert' : 'status') + '">' + (tone === 'wa' ? ICON.pause : ICON.warn) + '<div><b>' + esc(title) + '</b><p>' + esc(text) + '</p></div></div>';
/* why the group is paused, from who paused it and the server's reason */
function pausedText(g) {
  const r = g.pausedReason || '';
  if (g.pausedBy === 'trader') return 'You paused copying. Nothing new is copied. Followers keep their open positions.';
  if (g.pausedBy === 'staff') return 'FundedSky Support paused copying for this group. Contact Support for details.';
  if (/payout/i.test(r)) return 'The leader has a payout request. Copying resumes by itself when it\u2019s paid, denied or cancelled.';
  const cause = r.replace(/^Paused:\s*/i, '').replace(/\.?\s*$/, '');
  const keep = /breach|liquidat/i.test(r) ? 'Followers keep their open positions and every TP / SL on them.' : 'Followers keep their open positions.';
  return (cause ? cause.charAt(0).toUpperCase() + cause.slice(1) + '. ' : '') + 'Nothing new is copied. ' + keep;
}
/* the paused banner: why, then Resume Copying when the server would allow it, else the server's reason (not when the banner already
   says it: a staff pause, or a payout still open on a payout pause) */
function pausedBanner(g, title, busy) {
  const r = g.resume || { ok: true };
  const act = r.ok ? '<div class="cp-bact"><button type="button" class="btn sm pri" data-cp="resume"' + (busy ? ' disabled' : '') + '>' + (busy === 'resume' ? '<i class="cp-spin" aria-hidden="true"></i>Resuming\u2026' : 'Resume Copying') + '</button></div>'
    : r.why && g.pausedBy !== 'staff' && !(/payout/i.test(g.pausedReason || '') && /payout/i.test(r.why)) ? '<p class="cp-bwhy">' + esc(r.why) + '</p>' : '';
  return '<div class="cp-banner wa" role="status">' + ICON.pause + '<div><b>' + esc(title) + '</b><p>' + esc(pausedText(g)) + '</p>' + act + '</div></div>';
}
const foot = (left, right) => '<div class="cp-foot">' + (left ? '<div class="cp-fl">' + left + '</div>' : '') + '<div class="cp-fr">' + right + '</div></div>';
const btn = (act, label, cls = '', off = false) => '<button type="button" class="btn ' + cls + '" data-cp="' + act + '"' + (off ? ' disabled' : '') + '>' + label + '</button>';

function mountCopy(el, ctx, o) {
  el.classList.add('cp');
  const sheet = el.closest('.t2-sheet');
  const titleEl = sheet.querySelector('.t2-shead h2');
  const st = {
    view: '', loading: true, failed: false, leader: null, picked: new Set(), consent: false, listOpen: false,
    adding: false, add: new Set(), busy: '', error: null, group: null, choice: 'keep', stopped: null
  };
  let alive = true;
  let html = '';

  const copy = () => ctx.store.get().copy || { groups: [], available: [], maxFollowers: MAX };
  const accounts = () => ctx.store.get().accounts;
  const maxFor = (engine) => (copy().maxFollowers || {})[engine] || MAX[engine];
  const current = () => (st.group ? copy().groups.find((g) => g.id === st.group) || null : null);
  /* the launch switch (server copyswitch.js): off for this trader, a group they still have can only be wound down */
  const enabled = () => copy().enabled !== false;

  const leaderList = () => accounts().map((a) => ({ a, why: refusal(ctx, a, null) })).sort(byWhy);
  const followerList = (leader) => accounts().filter((a) => !leader || a.id !== leader.id).map((a) => ({ a, why: refusal(ctx, a, leader ? engineOf(leader) : null) })).sort(byWhy);
  const canPair = () => {
    const ok = accounts().filter((a) => !refusal(ctx, a, null));
    return ok.some((a) => ok.filter((b) => engineOf(b) === engineOf(a)).length > 1);
  };

  function pickLeader(id) {
    st.leader = id;
    const L = ctx.account(id);
    const ok = new Set(followerList(L).filter((x) => !x.why).map((x) => x.a.id));
    st.picked = new Set([...st.picked].filter((x) => ok.has(x)).slice(0, L ? maxFor(engineOf(L)) : 0));
  }
  /* preset: accounts to tick; not: an account to avoid as the first choice of leader */
  function toSetup(preset, not) {
    st.view = 'setup';
    st.consent = false;
    st.listOpen = false;
    st.error = null;
    const ok = leaderList().filter((x) => !x.why).map((x) => x.a.id);
    const cur = ctx.store.get().accountId;
    st.picked = new Set(preset || []);
    const can = ok.filter((x) => x !== not);
    pickLeader(can.includes(cur) ? cur : can[0] || ok[0] || null);
  }
  function start() {
    const g = groupFor(ctx, ctx.account());
    if (g) { st.group = g.id; st.view = 'edit'; } else toSetup();
  }

  /* ---------- views ---------- */
  function skeleton() {
    const row = '<div class="cp-row cp-sk"><i class="s"></i><i class="t"></i><span><i></i><i></i></span><i class="v"></i></div>';
    return '<div class="cp-body" aria-busy="true"><span class="sr" role="status">Loading Copy Trading</span><div class="cp-lab">Leader</div><div class="cp-skbox"></div><div class="cp-lab">Followers</div><div class="cp-list">' + row + row + row + row + '</div></div>'
      + foot('', btn('close', 'Cancel') + btn('start', 'Start Copying', 'pri', true));
  }
  function failed() {
    return '<div class="cp-empty" role="alert"><span class="no">' + ICON.warn + '</span><b>Could Not Load Copy Trading</b><p>Your accounts and any running copy group aren\u2019t affected.</p></div>'
      + foot('', btn('close', 'Close') + btn('retry', 'Try Again', 'pri'));
  }
  /* the last group to stop was stopped by staff: said until the trader starts another */
  const staffNote = () => (staffStopped((copy().ended || [])[0]) ? banner('wa', 'Copying Stopped', STAFF_STOPPED) : '');
  function empty() {
    const url = siteBase('checkout');
    const note = staffNote();
    return (note ? '<div class="cp-body">' + note + '</div>' : '') + '<div class="cp-empty"><span class="sk">' + ICON.copy + '</span><b>Copy Trading Needs Two Accounts</b><p>You need at least two of your own active accounts on the same trading system. Practice accounts count.</p></div>'
      + foot('', btn('close', 'Close') + (url ? '<a class="btn pri" href="' + url + '">Get An Account</a>' : ''));
  }

  function unavailable() {
    return '<div class="cp-empty"><span class="sk">' + ICON.copy + '</span><b>Copy Trading Isn\u2019t Available Yet</b><p>' + esc(OFF_TEXT) + '</p></div>' + foot('', btn('close', 'Close'));
  }

  function followRow(a, leader, why, checked, full) {
    const reason = why || (full && !checked ? 'Group Full' : '');
    return '<label class="cp-row' + (reason ? ' off' : '') + '"' + (reason ? ' title="' + esc(whyTip(a, reason)) + '"' : '') + '><input type="checkbox" data-pick="' + esc(a.id) + '"' + (checked ? ' checked' : '') + (reason || st.busy ? ' disabled' : '') + '>'
      + tile(a, 'cpf', !!why) + who(a, kindWord(a))
      + '<span class="cp-side">' + (reason ? '<span class="cp-why">' + reason + '</span>' : '<b class="num">' + (leader ? fmtScale(a.startBalance / leader.startBalance) : '') + '</b><small>by account size</small>') + '</span></label>';
  }

  const qty = (v) => v.toFixed(Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? 2 : 4);
  function example(L) {
    const sel = [...st.picked].map((id) => ctx.account(id)).filter(Boolean);
    let line = 'Tick a follower to see what it would trade.';
    if (L && sel.length) {
      line = 'Buy <b class="num">' + EXAMPLE_SIZE.toFixed(2) + ' BTC</b> on the ' + sizeText(L.startBalance) + ' leader \u2192 '
        + sel.map((a) => '<b class="num">' + qty(EXAMPLE_SIZE * a.startBalance / L.startBalance) + '</b> on ' + (a.kind === 'practice' ? 'Practice ' : '') + sizeText(a.startBalance)).join(', ')
        + '. Sizes are rounded down to each market\u2019s size step.';
    }
    return '<div class="cp-ex"><b>Example</b><p>' + line + '</p><p class="mu">' + esc(SKIP_DISCLOSURE) + '</p></div>';
  }

  function leaderPick(L) {
    const info = (a) => esc(phaseLabel(a)) + (a.balance == null ? '' : ' \u00b7 ' + usd(a.balance));
    return '<div class="cp-lab" id="cp-llab">Leader</div><div class="cp-lead">'
      + '<button type="button" class="cp-select" data-cp="list" aria-haspopup="listbox" aria-expanded="' + st.listOpen + '" aria-labelledby="cp-llab cp-lval"' + (st.busy ? ' disabled' : '') + '>'
      + (L ? tile(L, 'cpl') + '<span id="cp-lval" class="cp-who"><b class="ac-full">' + nameHtml(L) + '</b>' + sub(L, info(L)) + '</span>' : '<span id="cp-lval" class="cp-who"><b>No Account Can Lead</b></span>') + ICON.chev + '</button>'
      + (st.listOpen ? '<div class="cp-options" role="listbox" aria-labelledby="cp-llab">' + leaderList().map(({ a, why }) => '<button type="button" role="option" class="cp-row' + (why ? ' off' : '') + '" data-leader="' + esc(a.id) + '" aria-selected="' + (a.id === st.leader) + '"' + (why ? ' aria-disabled="true" title="' + esc(whyTip(a, why)) + '"' : '') + '>'
        + tile(a, 'cpo', !!why) + who(a, kindWord(a)) + '<span class="cp-side">' + (why ? '<span class="cp-why">' + why + '</span>' : a.id === st.leader ? '<span class="sk">' + ICON.check + '</span>' : '') + '</span></button>').join('') + '</div>' : '')
      + '</div><p class="cp-hint">Orders you place on the leader are copied to each follower, sized by account size. Pick any account you can trade.</p>';
  }

  function setup() {
    const L = st.leader ? ctx.account(st.leader) : null;
    const max = L ? maxFor(engineOf(L)) : MAX.fs;
    const n = st.picked.size;
    const full = n >= max;
    const ready = L && n > 0 && st.consent && !st.busy;
    const label = st.busy ? spin + 'Starting\u2026' : n ? 'Start Copying To ' + n + (n === 1 ? ' Account' : ' Accounts') : 'Start Copying';
    return '<div class="cp-body"><p class="cp-intro">Copy orders between your own accounts: one leads, the others follow.</p>'
      + staffNote()
      + (st.error ? banner('no', st.error.title, st.error.text) : '')
      + leaderPick(L)
      + '<div class="cp-lab">Followers <span>' + n + ' selected \u00b7 ' + max + ' max</span></div>'
      + '<div class="cp-list">' + followerList(L).map(({ a, why }) => followRow(a, L, why, st.picked.has(a.id), full)).join('') + '</div>'
      + (full ? '<p class="cp-hint">This group is full: up to ' + max + ' followers for this leader. Untick one to add another.</p>' : '')
      + example(L)
      + '<label class="cp-consent"><input type="checkbox" data-consent' + (st.consent ? ' checked' : '') + (st.busy ? ' disabled' : '') + '><span>' + esc(CONSENT_TEXT) + '</span></label></div>'
      + foot('', btn('close', 'Cancel', '', !!st.busy) + btn('start', label, 'pri' + (st.busy ? ' busy' : ''), !ready));
  }

  const sinceText = (g) => (g.createdAt ? 'since ' + new Date(g.createdAt).toISOString().slice(11, 16) + ' UTC' : '');
  /* the member's account as the list knows it, or enough of it to draw */
  const acctFor = (m) => byId(ctx, m.acct) || { id: 'T' + m.acct, label: m.name, kind: 'evaluation', startBalance: m.start, status: m.accountStatus, phase: null };
  const STATUS_WORD = { breached: 'Breached', liquidated: 'Liquidated', passed: 'Passed', closed: 'Closed', paused: 'Paused' };

  function edit() {
    const g0 = current();
    if (!g0) return '';
    /* switched off: nothing can be resumed, switched back on or added */
    const wind = !enabled();
    const g = wind && g0.status === 'paused' ? { ...g0, resume: { ok: false, why: '' } } : g0;
    const paused = g.status === 'paused';
    const L = g.leader ? acctFor(g.leader) : null;
    const down = g.leader && g.leader.accountStatus !== 'active';
    const downWord = down ? STATUS_WORD[g.leader.accountStatus] || 'Can\u2019t Trade' : '';
    const on = onCount(g);
    const total = g.followers.length;
    const count = paused ? accountsWord(total) : g.followers.some((f) => !f.on && f.accountStatus !== 'active') ? on + ' copying' : on < total ? on + ' of ' + total + ' on' : accountsWord(total);
    const addable = L ? accounts().filter((a) => a.id !== L.id && !g.followers.some((f) => 'T' + f.acct === a.id)).map((a) => ({ a, why: refusal(ctx, a, g.engine) })).sort(byWhy) : [];
    const room = maxFor(g.engine) - total;
    const rows = g.followers.map((f) => {
      const a = acctFor(f);
      const gone = !f.on && f.accountStatus !== 'active';
      const state = gone ? esc((STATUS_WORD[f.accountStatus] || 'Can\u2019t Trade') + ' \u00b7 no longer copying') : paused ? 'Paused' : f.on ? fmtScale(f.scale) : 'Off, no new copies';
      const note = !gone && staffOff(f) ? '<span class="cp-staff">' + STAFF_OFF + '</span>' : '';
      return '<div class="cp-row' + (gone ? ' left' : '') + '">' + tile(a, 'cpe', gone) + (note ? '<span class="cp-who"><b class="ac-full">' + nameHtml(a) + '</b>' + sub(a, state) + note + '</span>' : who(a, state))
        + (gone ? '<button type="button" class="btn sm" data-dismiss="' + f.acct + '"' + (st.busy ? ' disabled' : '') + '>Dismiss</button>'
          : '<button type="button" role="switch" class="cp-sw" data-toggle="' + f.acct + '" aria-checked="' + (f.on && !paused) + '" aria-label="Copy to ' + esc(acctNo(a)) + '"' + (paused || st.busy || f.staffLock || (wind && !f.on) ? ' disabled' : '') + '><i></i></button>'
            + '<button type="button" class="btn sm" data-remove="' + f.acct + '"' + (st.busy ? ' disabled' : '') + ' aria-label="Remove ' + esc(acctNo(a)) + '">Remove</button>')
        + '</div>';
    }).join('');
    let adder = '';
    if (wind) adder = '';
    else if (!paused && st.adding) {
      const full = st.add.size >= room;
      adder = '<div class="cp-adder"><div class="cp-list">' + addable.map(({ a, why }) => followRow(a, L, why, st.add.has(a.id), full)).join('') + '</div>'
        + '<div class="cp-addfoot">' + btn('addx', 'Cancel', 'sm') + btn('addgo', st.busy === 'add' ? spin + 'Adding\u2026' : 'Add ' + (st.add.size || '') + (st.add.size === 1 ? ' Follower' : ' Followers'), 'sm pri', !st.add.size || !!st.busy) + '</div>'
        + '<p class="cp-hint">A new follower copies only orders you place from now on. It doesn\u2019t copy positions already open.</p></div>';
    } else if (!paused && room > 0 && addable.some((x) => !x.why)) adder = '<button type="button" class="cp-addlink" data-cp="add">' + ICON.plus + 'Add Follower</button>';
    return '<div class="cp-body"><p class="cp-intro">' + (paused ? 'Copying is paused.' : 'Changes apply from the next order. Switching a follower off or removing it keeps its open positions and cancels its copied pending orders.') + '</p>'
      + (wind ? banner('wa', 'Copy Trading Isn\u2019t Available Right Now', WIND_TEXT) : '')
      + (paused ? pausedBanner(g, 'Copying Paused' + (down ? ' \u00b7 ' + noOf(ctx, g.leader) + ' ' + downWord : ''), st.busy) : '')
      + (st.error ? banner('no', st.error.title, st.error.text) : '')
      + '<div class="cp-lab">Leader</div><div class="cp-leadcard">' + (L ? tile(L, 'cpg', !!down) + who(L, down ? downWord : esc(sinceText(g))) : '')
      + (paused ? '<span class="pill wa">Paused</span>' : copyPill({ copy: { role: 'leader', status: 'active' } })) + '</div>'
      + '<div class="cp-lab">Followers <span>' + count + '</span></div><div class="cp-list">' + rows + '</div>' + adder + '</div>'
      + foot(btn('stop', 'Stop Copying', 'danger', !!st.busy), paused && wind ? btn('close', 'Done') : paused ? btn('newleader', st.busy === 'leader' ? spin + 'Stopping\u2026' : 'Pick A New Leader', 'pri' + (st.busy === 'leader' ? ' busy' : ''), !!st.busy)
        : btn('pause', st.busy === 'pause' ? spin + 'Pausing\u2026' : 'Pause Copying', '', !!st.busy) + btn('close', 'Done'));
  }

  function stop() {
    const g = current();
    if (!g) return '';
    const L = g.leader ? acctFor(g.leader) : null;
    const opt = (v, title, text) => '<label class="cp-radio' + (st.choice === v ? ' on' : '') + '"><input type="radio" name="cp-stop" value="' + v + '"' + (st.choice === v ? ' checked' : '') + (st.busy ? ' disabled' : '') + '><span><b>' + title + '</b><small>' + text + '</small></span></label>';
    const n = g.followers.length;
    return '<div class="cp-body"><p class="cp-say">New orders on <b>' + esc(L ? nameText(L) + ' \u00b7 ' + acctNo(L) : '') + '</b> will no longer be copied to its ' + n + (n === 1 ? ' follower' : ' followers') + '.</p>'
      + (st.error ? banner('no', st.error.title, st.error.text) : '')
      + '<div class="cp-radios" role="radiogroup" aria-label="Copied positions">' + opt('keep', 'Keep Copied Positions Open', 'Each follower keeps its copied positions and their TP / SL. You manage them on each account. Copied pending orders are cancelled.')
      + opt('close', 'Close Copied Positions At Market', 'Closes only positions that were copied, on every follower, at the market price. Positions you opened yourself on a follower stay open.') + '</div></div>'
      + foot('', btn('back', 'Cancel', '', !!st.busy) + btn('end', st.busy ? spin + 'Stopping\u2026' : 'Stop Copying', 'danger' + (st.busy ? ' busy' : ''), !!st.busy));
  }

  function stopFail() {
    const f = st.stopped;
    const n = f.length;
    const first = f[0];
    return '<div class="cp-body">' + banner('no', 'Copying Stopped, ' + n + (n === 1 ? ' Position' : ' Positions') + ' Still Open',
      f.map((x) => (x.market ? x.name + ' ' + pairName(x.market) : 'A copied position on ' + x.name) + ' couldn\u2019t be closed.').join(' ') + ' Close ' + (n === 1 ? 'it on that account.' : 'them on those accounts.')) + '</div>'
      + foot('', btn('close', 'Done') + (ctx.account('T' + first.acct) ? '<button type="button" class="btn pri" data-switch="T' + first.acct + '">Switch To ' + esc(first.name) + '</button>' : ''));
  }

  function paint() {
    if (!alive) return;
    let view = st.loading ? 'loading' : st.failed ? 'failed' : st.view;
    /* the group stopped elsewhere (another tab, staff) */
    if ((view === 'edit' || view === 'stop') && !current() && !st.busy) { st.group = null; toSetup(); view = 'setup'; }
    if (view === 'setup' && !st.busy && !enabled()) view = 'off';
    if (view === 'setup' && !st.busy && !canPair()) view = 'empty';
    const next = view === 'loading' ? skeleton() : view === 'failed' ? failed() : view === 'off' ? unavailable() : view === 'empty' ? empty() : view === 'setup' ? setup() : view === 'edit' ? edit() : view === 'stop' ? stop() : stopFail();
    sheet.classList.toggle('cp-mid', view === 'edit');
    sheet.classList.toggle('cp-small', view === 'stop' || view === 'stopfail' || view === 'empty' || view === 'failed' || view === 'off');
    titleEl.textContent = view === 'stop' ? 'Stop Copying?' : view === 'stopfail' ? 'Stop Copying' : 'Copy Trading';
    if (next === html) return;
    html = next;
    const scroll = el.scrollTop;
    const f = document.activeElement;
    const key = f && el.contains(f) ? ['data-cp', 'data-pick', 'data-toggle', 'data-remove', 'data-leader'].map((k) => (f.hasAttribute(k) ? '[' + k + '="' + CSS.escape(f.getAttribute(k)) + '"]' : '')).join('') || (f.hasAttribute('data-consent') ? '[data-consent]' : f.name === 'cp-stop' ? '[value="' + f.value + '"]' : '') : '';
    const listTop = el.querySelector('.cp-options') ? el.querySelector('.cp-options').scrollTop : 0;
    el.innerHTML = next;
    el.scrollTop = scroll;
    if (el.querySelector('.cp-options')) el.querySelector('.cp-options').scrollTop = listTop;
    const to = key && el.querySelector(key);
    if (to) to.focus({ preventScroll: true });
    else if (f && f !== document.body && !f.isConnected) { const x = sheet.querySelector('.t2-x'); if (x) x.focus({ preventScroll: true }); }
  }

  /* ---------- actions ---------- */
  async function load() {
    st.loading = true;
    st.failed = false;
    paint();
    await loadCopy(ctx, true);
    if (!alive) return;
    st.loading = false;
    st.failed = !!copy().error;
    if (!st.failed) start();
    paint();
  }

  async function begin() {
    const L = ctx.account(st.leader);
    const followers = [...st.picked];
    if (!L || !followers.length || !st.consent || st.busy) return;
    st.busy = 'start';
    st.error = null;
    st.listOpen = false;
    paint();
    const r = await attempt(() => ctx.engine.copyCreate(L.id, followers));
    if (r && r.ok === false) {
      await changed(ctx);
      st.busy = '';
      st.error = { title: 'Could Not Start Copying', text: r.message };
      pickLeader(st.leader);
      paint();
      el.scrollTop = 0;
      return;
    }
    await changed(ctx);
    st.busy = '';
    ctx.toast({ title: 'Copying Started', body: 'Orders you place on ' + acctNo(L) + ' from now on are copied to ' + accountsWord(followers.length) + '.', tone: 'ok' });
    o.close();
  }

  /* one change to the running group; on a refusal the screen keeps the server's state and says why */
  async function save(call, failText) {
    if (st.busy) return false;
    st.busy = 'save';
    st.error = null;
    paint();
    const r = await attempt(call);
    await changed(ctx);
    st.busy = '';
    if (r && r.ok === false) st.error = { title: 'Could Not Save', text: failText ? failText + ' ' + r.message : r.message };
    html = '';
    paint();
    return !(r && r.ok === false);
  }

  async function addPicked() {
    const g = current();
    if (!g || !st.add.size || st.busy) return;
    st.busy = 'add';
    st.error = null;
    paint();
    let r = null;
    for (const id of st.add) {
      r = await attempt(() => ctx.engine.copyAdd(g.id, id));
      if (r && r.ok === false) break;
      st.add.delete(id);
    }
    await changed(ctx);
    st.busy = '';
    if (r && r.ok === false) st.error = { title: 'Could Not Save', text: r.message };
    else { st.adding = false; st.add = new Set(); }
    paint();
  }

  /* stop this group (every account keeps its positions), then set up again with the same accounts ticked */
  async function newLeader() {
    const g = current();
    if (!g || st.busy) return;
    const again = g.followers.filter((f) => f.accountStatus === 'active').map((f) => 'T' + f.acct);
    const old = g.leader;
    if (old && old.accountStatus === 'active') again.push('T' + old.acct);
    st.busy = 'leader';
    st.error = null;
    paint();
    stopping.add(g.id);
    const r = await attempt(() => ctx.engine.copyEnd(g.id, 'keep'));
    if (r && r.ok === false) {
      stopping.delete(g.id);
      st.busy = '';
      st.error = { title: 'Could Not Save', text: r.message };
      paint();
      return;
    }
    await changed(ctx);
    st.group = null;
    st.busy = '';
    toSetup(again, old && old.accountStatus !== 'active' ? 'T' + old.acct : null);
    paint();
    el.scrollTop = 0;
  }

  async function endGroup() {
    const g = current();
    if (!g || st.busy) return;
    const close = st.choice === 'close';
    st.busy = 'end';
    st.error = null;
    paint();
    const before = close ? await attempt(() => ctx.engine.copyActivity(g.id)) : null;
    const base = before && before.actions && before.actions.length ? before.actions[0].id : 0;
    stopping.add(g.id);
    const r = await attempt(() => ctx.engine.copyEnd(g.id, st.choice));
    if (r && r.ok === false) {
      stopping.delete(g.id);
      st.busy = '';
      st.error = { title: 'Could Not Save', text: r.message };
      paint();
      return;
    }
    let done = !close;
    let left = [];
    let closed = 0;
    let anyClosed = false;
    let cancelled = 0;
    /* the server closes after it answers: wait a little for every follower's close */
    for (let i = 0; !done && i < CLOSE_WAIT.length; i++) {
      await new Promise((ok) => setTimeout(ok, CLOSE_WAIT[i]));
      const [list, act] = await Promise.all([attempt(() => ctx.engine.copyListEnded()), attempt(() => ctx.engine.copyActivity(g.id))]);
      const ended = list && list.ended && list.ended.find((x) => x.id === g.id);
      const results = act && act.actions ? act.actions.filter((a) => a.id > base && isStop(a) && !(a.stop && a.stop.off)).flatMap((a) => a.results.map((x) => ({ ...x, market: x.market || a.market, stop: a.stop }))) : [];
      const info = results.map((x) => stopInfo(x, x.stop));
      left = results.filter((x, k) => info[k].open);
      closed = info.reduce((n, x) => n + x.closed, 0);
      anyClosed = info.some((x) => x.anyClosed);
      cancelled = info.reduce((n, x) => n + x.cancelled, 0);
      done = !!ended && ended.followers.every((f) => f.closeDone !== false);
    }
    st.group = null;
    st.stopped = left.map((x) => ({ acct: x.acct, name: noOf(ctx, x), market: x.market }));
    /* stays busy (nothing repaints into another view) until the account list has caught up */
    if (left.length) st.view = 'stopfail';
    await changed(ctx);
    st.busy = '';
    if (left.length) { paint(); return; }
    const did = [anyClosed ? positionsText(closed) + ' at market.' : 'No copied positions needed closing.', cancelled ? ordersText(cancelled) + '.' : ''].filter(Boolean).join(' ');
    ctx.toast({ title: 'Copying Stopped', tone: close && done ? 'ok' : close ? 'wa' : '', key: 'copy-group:' + g.id,
      body: !close ? 'Copied positions stay open on each follower. Copied pending orders are cancelled.' : !done ? 'Copied positions are still being closed. Check each follower.' : did });
    o.close();
  }

  const actions = {
    close: () => o.close(),
    retry: load,
    list: () => { st.listOpen = !st.listOpen; paint(); if (st.listOpen) { const s = el.querySelector('[data-leader][aria-selected="true"]'); if (s) s.focus({ preventScroll: true }); } },
    start: begin,
    add: () => { st.adding = true; st.add = new Set(); st.error = null; paint(); },
    addx: () => { st.adding = false; paint(); },
    addgo: addPicked,
    stop: () => { st.view = 'stop'; st.choice = 'keep'; st.error = null; st.adding = false; paint(); el.scrollTop = 0; },
    back: () => { st.view = 'edit'; st.error = null; paint(); },
    end: endGroup,
    newleader: newLeader,
    /* the server decides (a staff pause, a leader that can't lead, a payout still open): a refusal shows its own sentence */
    pause: () => { const g = current(); if (g) pauseTo(g, true); },
    resume: () => { const g = current(); if (g) pauseTo(g, false); }
  };
  async function pauseTo(g, paused) {
    if (st.busy) return;
    st.busy = paused ? 'pause' : 'resume'; st.error = null; paint();
    const r = await attempt(() => ctx.engine.copyPause(g.id, paused));
    await changed(ctx);
    st.busy = '';
    if (r && r.ok === false) st.error = { title: paused ? 'Could Not Pause' : 'Could Not Resume', text: r.message };
    html = ''; paint();
  }

  const click = (e) => {
    const t = e.target.closest('button,a');
    if (st.listOpen && !e.target.closest('.cp-lead')) { st.listOpen = false; paint(); }
    if (!t || !el.contains(t) || t.disabled) return;
    const d = t.dataset;
    if (d.cp && actions[d.cp]) actions[d.cp]();
    else if (d.leader) { if (t.getAttribute('aria-disabled') === 'true') return; st.listOpen = false; pickLeader(d.leader); paint(); const s = el.querySelector('.cp-select'); if (s) s.focus({ preventScroll: true }); }
    else if (d.toggle) {
      const g = current();
      if (!g) return;
      const to = t.getAttribute('aria-checked') !== 'true';
      const f = g.followers.find((x) => x.acct === +d.toggle);
      t.setAttribute('aria-checked', String(to));
      save(() => ctx.engine.copyMember(g.id, 'T' + d.toggle, to), noOf(ctx, f) + ' is still ' + (to ? 'off' : 'on') + '.');
    } else if (d.remove || d.dismiss) {
      const g = current();
      if (!g) return;
      const id = d.remove || d.dismiss;
      const f = g.followers.find((x) => x.acct === +id);
      save(() => ctx.engine.copyRemove(g.id, 'T' + id), noOf(ctx, f) + ' is still in the group.');
    } else if (d.switch) { ctx.store.set({ accountId: d.switch }); o.close(); }
  };
  const change = (e) => {
    const t = e.target;
    if (t.dataset.pick) {
      const set = st.view === 'edit' ? st.add : st.picked;
      if (t.checked) set.add(t.dataset.pick); else set.delete(t.dataset.pick);
    } else if (t.hasAttribute('data-consent')) st.consent = t.checked;
    else if (t.name === 'cp-stop') st.choice = t.value;
    else return;
    paint();
  };
  /* Escape closes the leader list, not the panel (the sheet listens on the document); arrows move through the list */
  const key = (e) => {
    if (!st.listOpen) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); st.listOpen = false; paint(); const s = el.querySelector('.cp-select'); if (s) s.focus({ preventScroll: true }); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...el.querySelectorAll('[data-leader]')];
    if (!all.length) return;
    e.preventDefault();
    const i = all.indexOf(document.activeElement);
    all[i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus();
  };
  el.addEventListener('click', click);
  el.addEventListener('change', change);
  addEventListener('keydown', key, true);
  const off = ctx.store.watch(['accounts', 'copy'], () => { if (!st.loading) paint(); });
  load();
  return () => { alive = false; off(); el.removeEventListener('click', click); el.removeEventListener('change', change); removeEventListener('keydown', key, true); };
}

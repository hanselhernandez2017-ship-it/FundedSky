/* Risk Settings: the trader's own stricter limits on the selected account (personal risk controls; server/trade/personal.js,
   docs/company/personal-risk.md). Opened from the account menu and the rule meter. Shown only when the engine has
   getRiskSettings (the live engine; not the mock preview) and account.personal.available. Accounts on our engine and on the
   trading engine (server/pte/personal.js) use the same panel.

   Four controls: Personal Daily Loss Limit, Daily Profit Lock, Max Trades Per Day, Lock Me Out. Stricter values apply at once,
   looser values and removals at the next 00:00 UTC (shown, and cancellable). Reaching one locks new trades until 00:00 UTC and
   never fails the account. Every check is the server's: this panel only shows and asks. Wording here goes to SUP + LEG. */

import { esc, on, setText } from '../core/dom.js';
import { ICON } from '../core/icons.js';
import { usd, countdown } from '../core/format.js';

const FIELD = {
  lossLimit: { title: 'Personal Daily Loss Limit', label: 'Most I Can Lose Today', unit: '$', key: 'lossLimit' },
  profitLock: { title: 'Daily Profit Lock', label: 'Lock In Profit At', unit: '$', key: 'profitLock' },
  maxTrades: { title: 'Max Trades Per Day', label: 'Trades Per Day', unit: '', key: 'maxTrades' }
};
const ORDER = ['lossLimit', 'profitLock', 'maxTrades'];
const DUR = [['1h', '1 Hour'], ['4h', '4 Hours'], ['day', 'Until 00:00 UTC']];

/* the engine can do it, and this account has Risk Settings */
export function hasRisk(ctx, a) {
  return !!(ctx.engine && typeof ctx.engine.getRiskSettings === 'function' && a && (!a.personal || a.personal.available !== false));
}
export function openRiskSettings(ctx) {
  ctx.sheet({ title: 'Risk Settings', mount: (el, c, o) => mountRisk(el, ctx, o) });
}

const money = (v) => (v == null ? '' : usd(v, { d: Number.isInteger(v) ? 0 : 2 }));
const whenUtc = (ms) => new Date(ms).toISOString().slice(11, 16) + ' UTC';
/* the number typed in a field: null for empty, NaN for anything else that is not a number */
function readField(input, f) {
  const raw = input.value.trim().replace(/[$,\s]/g, '');
  if (!raw) return null;
  if (!/^\d+(\.\d+)?$/.test(raw)) return NaN;
  const n = parseFloat(raw);
  return f === 'maxTrades' ? (Number.isInteger(n) ? n : NaN) : n;
}
const shown = (v) => (v == null ? '' : String(v));

function lossHint(P) {
  const F = P.firm || {};
  if (F.capWhy === 'daily' && F.lossCap) return 'Must be below ' + money(F.lossCap) + ', this account\u2019s daily loss limit. We suggest ' + money(Math.floor(F.lossCap * 0.9)) + ' or less, so fees and slippage have room.';
  if (F.capWhy === 'max' && F.lossCap != null) return 'Must be below ' + money(F.lossCap) + ', the room left to your max loss line today.';
  if (F.lossCap) return 'Must be below ' + money(F.lossCap) + ', your balance at the start of the day.';
  return '';
}
const EXPLAIN = {
  lossLimit: 'When equity falls this far below the day\u2019s starting equity, we cancel your opening orders, close all positions at market prices and lock new trades until 00:00 UTC.',
  profitLock: 'When equity is this far above the day\u2019s starting equity, we cancel your opening orders, close all positions at market prices and lock new trades until 00:00 UTC. It is checked on equity, so realized profit after fees and slippage can end a little below this number.',
  maxTrades: 'A trade is an order that opens, adds to or flips a position and fills at least partly. Closing, take profit and stop loss do not count. At the limit, your opening orders are cancelled and new trades are locked until 00:00 UTC; open positions stay open.'
};

function sectionHtml(f) {
  const F = FIELD[f];
  return '<section class="t2-card t2-set ac-rs-sec" data-f="' + f + '"><h2>' + F.title + '<span class="ac-rs-state" data-state></span></h2>'
    + '<div class="ac-rs-row"><label for="rs-' + f + '">' + F.label + '</label><span class="ac-rs-in">' + (F.unit ? '<i>' + F.unit + '</i>' : '')
    + '<input id="rs-' + f + '" data-in="' + f + '" inputmode="' + (f === 'maxTrades' ? 'numeric' : 'decimal') + '" autocomplete="off" spellcheck="false" placeholder="Off" aria-describedby="rs-' + f + '-h"></span></div>'
    + '<p class="ac-rs-h mu" id="rs-' + f + '-h">' + EXPLAIN[f] + ' <span data-hint></span></p>'
    + '<div class="ac-rs-prog" data-prog hidden><span class="ac-bar"><i></i></span><span class="mu" data-progt></span></div>'
    + '<p class="ac-rs-pend" data-pend hidden><span data-pendt></span> <button type="button" class="btn sm" data-cancel="' + f + '">Cancel Change</button></p>'
    + '<p class="ac-rs-err" data-err role="alert" hidden></p></section>';
}

function mountRisk(el, ctx, o) {
  el.classList.add('ac-rs');
  let P = null;
  let dur = 'day';
  let alsoClose = false;
  let busy = false;
  const acct = () => ctx.account();
  el.innerHTML = '<div class="ac-rs-lock" data-lock hidden role="status">' + ICON.lock + '<div><b data-lockt></b><span data-lockm></span><span class="mu" data-lockc></span></div></div>'
    + '<p class="ac-rs-lead mu" data-lead></p>'
    + ORDER.map(sectionHtml).join('')
    + '<div class="ac-rs-act"><button type="button" class="btn pri" data-save>Save Risk Settings</button></div>'
    + '<section class="t2-card t2-set ac-rs-sec ac-rs-out"><h2>Lock Me Out<span class="ac-rs-state" data-ostate></span></h2>'
    + '<p class="ac-rs-h mu">Take a break: no new trades on this account until the time you choose. It starts at once. You cannot shorten or cancel it, and Support will not end it early on request; you can extend it. You can still close positions, set take profit and stop loss, and cancel orders.</p>'
    + '<div class="ac-rs-durs"><div class="t2-seg" role="group" aria-label="How long">' + DUR.map(([k, l]) => '<button type="button" data-dur="' + k + '" aria-pressed="' + (k === dur) + '">' + l + '</button>').join('') + '</div></div>'
    + '<button type="button" class="t2-sw" role="switch" aria-checked="false" data-also><span><b>Also Close My Positions</b><span class="mu">Closes every open position at market prices when the lock starts</span></span><i></i></button>'
    + '<div class="ac-rs-act"><button type="button" class="btn danger" data-lockme>Lock Me Out</button></div></section>'
    + '<p class="t2-pnote ac-rs-foot">These are your own settings, not FundedSky rules, and they can only make trading stricter. They are not a guaranteed stop: a price gap, slippage or an outage can mean a bigger loss, and this account\u2019s own rules (daily loss, max loss) still apply and can still fail it. Settings stay on this account only; a new phase or funded account starts with none.</p>';

  const q = (s) => el.querySelector(s);
  const inputs = Object.fromEntries(ORDER.map((f) => [f, q('[data-in="' + f + '"]')]));
  const errs = () => el.querySelectorAll('[data-err]').forEach((x) => { x.hidden = true; x.textContent = ''; });
  let shownFor = null;
  /* an answer from a change is newer than the account state for a moment (the stream brings the same soon after) */
  let fresh = null;
  let freshAt = 0;
  const took = (p) => { fresh = p; freshAt = Date.now(); P = p; fillFrom(p); };
  function fillFrom(p) { for (const f of ORDER) inputs[f].value = shown(p[f]); }

  function paint() {
    const a = acct();
    if (!a) return;
    if (shownFor !== a.id) { shownFor = a.id; P = null; fresh = null; errs(); }
    const p = fresh && Date.now() - freshAt < 4000 ? fresh : a.personal || P;
    if (!p) return;
    /* the fields keep what the trader is typing; they take the server's values when the panel opens or the account changes */
    if (!P) fillFrom(p);
    P = p;
    const now = ctx.now();
    setText(q('[data-lead]'), 'Your own limits for ' + a.label + '. Stricter changes apply now; looser changes and removals apply at 00:00 UTC (in ' + countdown(p.resetsAt - now) + '). Reaching one of your own limits is never a breach by itself.');
    const L = p.lock;
    const lk = q('[data-lock]');
    lk.hidden = !L;
    if (L) {
      setText(q('[data-lockt]'), (L.why === 'out' ? 'Lock Me Out Is On' : 'Locked By ' + L.title) + '.');
      setText(q('[data-lockm]'), ' ' + L.msg);
      setText(q('[data-lockc]'), ' Unlocks in ' + countdown(L.until - now) + '.' + (p.flatPending ? ' Some positions could not be closed yet (a paused market or not enough liquidity); they close as soon as prices allow.' : ''));
    }
    const hitOf = (k) => (p.hits || []).find((h) => h.control === k);
    for (const f of ORDER) {
      const sec = q('[data-f="' + f + '"]');
      const hk = { lossLimit: 'loss', profitLock: 'profit', maxTrades: 'trades' }[f];
      const hit = hitOf(hk);
      const st = sec.querySelector('[data-state]');
      st.className = 'ac-rs-state ' + (hit ? 'no' : p[f] != null ? 'on' : '');
      setText(st, hit ? 'Reached ' + whenUtc(Date.parse(hit.at)) : p[f] != null ? 'On' : 'Off');
      setText(sec.querySelector('[data-hint]'), f === 'lossLimit' ? lossHint(p) : f === 'profitLock' && a.kind === 'funded' && a.startBalance ? 'A profitable day for payouts needs at least ' + money(a.startBalance * 0.005) + ' (0.5% of your starting balance); a lock below that may not count.' : '');
      const prog = sec.querySelector('[data-prog]');
      let frac = null;
      let txt = '';
      if (f === 'lossLimit' && p.lossLimit != null && p.today != null) { const used = Math.max(0, -p.today); frac = used / p.lossLimit; txt = money(used) + ' lost today of ' + money(p.lossLimit) + (p.lossLine != null ? ' \u00b7 your line is equity ' + usd(p.lossLine) : '') + (p.firm && p.firm.capWhy === 'max' && p.firm.maxRoom != null && p.firm.maxRoom < p.lossLimit ? ' \u00b7 your max loss line comes first' : ''); }
      if (f === 'profitLock' && p.profitLock != null && p.today != null) { frac = Math.max(0, p.today) / p.profitLock; txt = usd(Math.max(0, p.today)) + ' up today of ' + money(p.profitLock); }
      if (f === 'maxTrades' && p.maxTrades != null && p.trades != null) { frac = p.trades / p.maxTrades; txt = p.trades + ' of ' + p.maxTrades + ' trades today'; }
      prog.hidden = frac == null;
      if (frac != null) {
        const bar = prog.querySelector('.ac-bar');
        bar.className = 'ac-bar ' + (frac >= 0.9 ? 'no' : frac >= 0.75 ? 'wa' : '');
        bar.firstElementChild.style.width = (Math.max(0, Math.min(1, frac)) * 100).toFixed(1) + '%';
        setText(prog.querySelector('[data-progt]'), txt);
      }
      const pend = p.pending && Object.prototype.hasOwnProperty.call(p.pending, f);
      const pe = sec.querySelector('[data-pend]');
      pe.hidden = !pend;
      if (pend) setText(pe.querySelector('[data-pendt]'), (p.pending[f] == null ? 'Turns off' : 'Changes to ' + (f === 'maxTrades' ? p.pending[f] + ' trades' : money(p.pending[f]))) + ' at 00:00 UTC.');
    }
    const os = q('[data-ostate]');
    os.className = 'ac-rs-state ' + (p.out ? 'no' : '');
    setText(os, p.out ? 'On Until ' + whenUtc(p.out.until) : '');
    q('[data-lockme]').textContent = p.out ? 'Extend Lock' : 'Lock Me Out';
    q('[data-also]').setAttribute('aria-checked', String(alsoClose));
    el.querySelectorAll('[data-dur]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dur === dur)));
  }

  const errAt = (f, msg) => { const x = q('[data-f="' + f + '"] [data-err]'); x.textContent = msg; x.hidden = false; inputs[f].focus(); };
  const fieldOf = (msg) => (/Max Trades/.test(msg) ? 'maxTrades' : /Profit Lock/.test(msg) ? 'profitLock' : /Loss Limit/.test(msg) ? 'lossLimit' : null);

  async function save() {
    if (busy || !P) return;
    errs();
    const a = acct();
    const body = {};
    const looser = [];
    for (const f of ORDER) {
      const v = readField(inputs[f], f);
      if (Number.isNaN(v)) { errAt(f, f === 'maxTrades' ? 'Enter a whole number of trades, or leave it empty to turn it off.' : 'Enter an amount in dollars, like 500, or leave it empty to turn it off.'); return; }
      if (f === 'lossLimit' && v != null && P.firm && P.firm.lossCap != null && v >= P.firm.lossCap) { errAt(f, lossHint(P)); return; }
      const cur = P[f];
      const pend = P.pending && Object.prototype.hasOwnProperty.call(P.pending, f);
      if (v === cur && !pend) continue;
      if (pend && v === P.pending[f]) continue;
      body[f] = v;
      if (v != null && cur != null && v < cur) continue;
      if (v != null && cur == null) continue;
      if (v !== cur) looser.push(FIELD[f].title + (v == null ? ' turns off' : ' becomes ' + (f === 'maxTrades' ? v + ' trades' : money(v))));
    }
    if (!Object.keys(body).length) { ctx.toast({ title: 'Nothing To Save', body: 'Change a value first, or leave a field empty to turn it off.', tone: '' }); return; }
    const closeNow = body.lossLimit != null && P.today != null && -P.today >= body.lossLimit && (a.positionsCount || 0) > 0;
    const go = async () => {
      busy = true;
      q('[data-save]').disabled = true;
      try {
        const r = await ctx.engine.setRiskSettings(a.id, body);
        if (r.ok === false) { const f = fieldOf(r.message); if (f) errAt(f, r.message); else ctx.toast({ title: 'Could Not Save', body: r.message, tone: 'no' }); return; }
        took(r.personal);
        const now = (r.changes || []).filter((c) => c.when === 'now').length;
        const later = (r.changes || []).filter((c) => c.when === 'next_day').length;
        ctx.toast({ title: r.hit ? 'Limit Reached: Positions Closing' : 'Risk Settings Saved', body: r.hit ? 'A new limit was already reached, so we are closing your positions and new trades are locked until 00:00 UTC.' : (now ? 'Stricter changes apply now. ' : '') + (later ? 'Looser changes apply at 00:00 UTC.' : ''), tone: r.hit ? 'wa' : 'ok' });
        paint();
      } catch (e) {
        ctx.toast({ title: 'Could Not Save', body: e.message || 'Try again in a moment.', tone: 'no' });
      } finally { busy = false; q('[data-save]').disabled = false; }
    };
    if (!looser.length && !closeNow) return go();
    const lines = [];
    if (closeNow) lines.push('<p><b>You have already lost ' + money(-P.today) + ' today.</b> Saving a ' + money(body.lossLimit) + ' Personal Daily Loss Limit closes all your positions now at market prices and locks new trades until 00:00 UTC.</p>');
    if (looser.length) lines.push('<p>Looser changes wait until 00:00 UTC (in ' + countdown(P.resetsAt - ctx.now()) + '): ' + esc(looser.join('; ')) + '. Until then your current settings stay on. You can cancel a waiting change.</p>');
    ctx.confirm({ title: closeNow ? 'Close Positions Now?' : 'Save Risk Settings?', body: lines.join(''), yes: closeNow ? 'Save And Close Positions' : 'Save', tone: closeNow ? 'no' : '', onYes: go });
  }

  async function cancelPending(f) {
    if (busy) return;
    busy = true;
    try {
      const r = await ctx.engine.cancelRiskPending(acct().id, f);
      if (r.ok === false) ctx.toast({ title: 'Could Not Cancel', body: r.message, tone: 'no' });
      else { took(r.personal); ctx.toast({ title: 'Change Cancelled', body: 'Your current setting stays on.', tone: 'ok' }); paint(); }
    } catch (e) { ctx.toast({ title: 'Could Not Cancel', body: e.message, tone: 'no' }); } finally { busy = false; }
  }

  function lockMe() {
    if (busy || !P) return;
    const a = acct();
    const until = dur === 'day' ? P.resetsAt : ctx.now() + (dur === '1h' ? 3600e3 : 4 * 3600e3);
    if (P.out && until <= P.out.until) { ctx.toast({ title: 'Already Locked Longer', body: 'You are locked out until ' + whenUtc(P.out.until) + '. A lock can be extended, not shortened.', tone: 'wa' }); return; }
    const what = (alsoClose && (a.positionsCount || 0) > 0 ? 'Your open positions close now at market prices. ' : 'Your open positions stay open with their take profit and stop loss; you can close them. ') + 'Waiting orders that would open or add to a position are cancelled.';
    ctx.confirm({
      title: 'Lock Me Out Until ' + whenUtc(until) + '?',
      body: '<p>No new trades on ' + esc(a.label) + ' until ' + whenUtc(until) + ' (in ' + countdown(until - ctx.now()) + '). ' + what + '</p>',
      yes: 'Continue', tone: 'no',
      onYes: () => ctx.confirm({
        title: 'Are You Sure?',
        body: '<p><b>You cannot undo or shorten this, and Support will not end it early on request.</b> The account\u2019s own rules, funding and any inactivity clock keep running while you are locked out.</p>',
        yes: 'Yes, Lock Me Out', tone: 'no',
        onYes: async () => {
          busy = true;
          try {
            const r = await ctx.engine.lockMeOut(a.id, { duration: dur, closePositions: alsoClose });
            if (r.ok === false) ctx.toast({ title: 'Could Not Lock', body: r.message, tone: 'no' });
            else { took(r.personal); ctx.toast({ title: 'Locked Out Until ' + whenUtc(r.personal.out.until), body: r.closeFailed ? 'Some positions could not be closed. Close them yourself when prices allow.' : 'You can still close positions and cancel orders.', tone: r.closeFailed ? 'wa' : 'ok' }); paint(); }
          } catch (e) { ctx.toast({ title: 'Could Not Lock', body: e.message, tone: 'no' }); } finally { busy = false; }
        }
      })
    });
  }

  /* the first read, so the panel has numbers even before the account's next state arrives */
  const a0 = acct();
  if (a0 && !a0.personal) ctx.engine.getRiskSettings(a0.id).then((p) => { if (p && p.ok !== false && p.available !== false) { took(p); paint(); } }).catch(() => {});
  paint();
  const offs = [
    on(el, 'click', '[data-save]', save),
    on(el, 'click', '[data-cancel]', (e, b) => cancelPending(b.dataset.cancel)),
    on(el, 'click', '[data-dur]', (e, b) => { dur = b.dataset.dur; paint(); }),
    on(el, 'click', '[data-also]', () => { alsoClose = !alsoClose; paint(); }),
    on(el, 'click', '[data-lockme]', lockMe),
    on(el, 'keydown', '[data-in]', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }),
    ctx.store.watch(['accounts', 'accountId'], () => { const a = acct(); if (!hasRisk(ctx, a)) { o.close(); return; } paint(); })
  ];
  const t = setInterval(paint, 1000);
  return () => { clearInterval(t); offs.forEach((f) => f()); };
}

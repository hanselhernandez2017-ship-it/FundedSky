/* The status items in the desktop footer: round-trip time to the server, where prices come from and whether they are flowing,
   and which engine runs the account. The connection dot and the UTC clock beside them are the shell's. The live adapter gives
   ping() and feedAge(); the preview has neither, so it shows no latency. Not drawn on phones (there is no footer). */

import { setText } from '../core/dom.js';

const PING_MS = 10000;
/* prices arrive every second; this long without any is late */
const LATE_MS = 5000;

export const statusHtml = (hasPing) => (hasPing ? '<span class="t2-st" data-st="lat" title="Round trip to the FundedSky server">Latency <b class="num">\u2014</b></span>' : '')
  + '<span class="t2-st" data-st="feed">Market Data <b>\u2014</b></span><span class="t2-st" data-st="eng">Engine <b>\u2014</b></span>';

export function initStatus(root, ctx) {
  const { engine, store } = ctx;
  let tick = null;
  let offTick = () => {};
  let dead = false;
  let busy = false;

  const set = (name, text, tone, title) => {
    const el = root.querySelector('[data-st="' + name + '"]');
    if (!el) return;
    const b = el.querySelector('b');
    setText(b, text);
    b.className = (name === 'lat' ? 'num ' : '') + (tone || '');
    if (title) el.title = title;
  };

  function paint() {
    const s = store.get();
    const c = s.conn;
    const age = engine.feedAge ? engine.feedAge() : null;
    const source = engine.info.simulated ? 'Sample' : 'Live';
    let feed = [source, '', ''];
    if (!c || c.state === 'connecting') feed = ['Connecting', '', ''];
    else if (c.state === 'reconnecting') feed = ['Reconnecting', 'wa', ''];
    else if (c.state === 'down') feed = ['Disconnected', 'dn', ''];
    else if (c.state === 'paused' || (tick && tick.status === 'halted')) feed = ['Paused', 'wa', (tick && tick.statusReason) || c.reason];
    else if (age != null && age > LATE_MS) feed = ['Delayed ' + Math.round(age / 1000) + 's', 'wa', ''];
    const a = s.session.signedIn ? ctx.account() : null;
    const pte = !!a && a.engine === 'pte';
    set('feed', feed[0], feed[1], feed[2] || (engine.info.simulated ? 'Sample prices' : pte ? 'Prices from the trading engine for ' + s.market : 'Live public market prices for ' + s.market));
    const el = root.querySelector('[data-st="eng"]');
    if (el) el.hidden = !a;
    set('eng', engine.info.simulated ? 'Sample' : pte ? 'Paper Trading' : 'FundedSky', '', 'Where this account\u2019s orders are filled (simulated)');
  }

  async function ping() {
    if (!engine.ping || busy || document.hidden || !root.querySelector('[data-st="lat"]')) return;
    busy = true;
    let ms = null;
    try { ms = await engine.ping(); } catch (e) { ms = null; }
    busy = false;
    if (!dead) set('lat', ms == null ? '\u2014' : Math.round(ms) + ' ms', ms != null && ms > 1000 ? 'wa' : '', '');
  }

  function follow() {
    offTick();
    tick = null;
    offTick = engine.subscribe('ticker', { market: store.get().market }, (t) => { tick = t; paint(); });
    paint();
  }

  const offs = [store.watch('market', follow), store.watch(['conn', 'accountId', 'accounts', 'session', 'layout', 'screen'], paint)];
  const a = setInterval(paint, 1000);
  const b = setInterval(ping, PING_MS);
  const seen = () => { if (!document.hidden) ping(); };
  document.addEventListener('visibilitychange', seen);
  follow();
  ping();

  return {
    /* after the shell redraws the footer */
    refresh() { paint(); ping(); },
    destroy() {
      dead = true;
      offTick();
      offs.forEach((f) => f());
      clearInterval(a);
      clearInterval(b);
      document.removeEventListener('visibilitychange', seen);
    }
  };
}

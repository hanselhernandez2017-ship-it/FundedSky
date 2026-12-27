/* FundedSky Trade v2: boot. Picks the engine (window.FS_ENGINE if a real adapter was loaded first, else the mock), builds
   the store, theme and router, merges every area's MOUNTS and mounts the shell.

   URL options (query string, for testing and screenshots):
     ?seed=abc       mock seed (default 'fundedsky')
     ?freeze=1       no ticks: prices stand still (stable screenshots); implies a fixed clock
     ?start=ISO      fixed virtual clock start, e.g. 2026-12-26T14:30:00Z (default with freeze: that time)
     ?theme=light    force a theme without saving it
     ?layout=phone   force the phone or desktop layout
     ?account=ID     select an account
     ?speed=3        multiply volatility (livelier demo)
     ?funding=60     pay funding every 60 seconds instead of every hour
     ?demo=1         demo switcher (bottom-left) and the demo markets / account; &state=<id> forces a state (see engine/mock/demo.js) */

import { createStore } from './core/store.js';
import { createRouter } from './core/router.js';
import { bindTheme } from './core/theme.js';
import { createMounts } from './core/mounts.js';
import * as fmt from './core/format.js';
import { assertEngine } from './engine/adapter.js';
import { createMockEngine } from './engine/mock/index.js';
import { mountShell } from './shell/shell.js';
import { openSheet, openConfirm } from './shell/sheet.js';
import { bootScenario } from './shell/demo.js';
import { siteBase } from './shell/links.js';
import { toast } from './shell/toast.js';
import { MOUNTS as chartMounts } from './chart/index.js';
import { MOUNTS as bookMounts } from './book/index.js';
import { MOUNTS as ticketMounts } from './ticket/index.js';
import { MOUNTS as tablesMounts } from './tables/index.js';
import { MOUNTS as marketsMounts } from './markets/index.js';
import * as marketsArea from './markets/index.js';
import { MOUNTS as accountsMounts } from './accounts/index.js';

async function boot() {
  const q = new URLSearchParams(location.search);
  const freeze = q.get('freeze') === '1';
  const startQ = q.get('start');
  const start = startQ ? Date.parse(startQ) : freeze ? Date.parse('2026-12-26T14:30:00Z') : null;
  const demo = q.get('demo') === '1' && !window.FS_ENGINE;
  const engine = assertEngine(window.FS_ENGINE || createMockEngine({
    seed: q.get('seed') || 'fundedsky',
    start: isFinite(start) ? start : null,
    frozen: freeze,
    demo,
    volMult: Number(q.get('speed')) || 1,
    fundingEveryMs: Number(q.get('funding')) ? Number(q.get('funding')) * 1000 : null
  }));
  const forced = demo ? bootScenario(engine, q.get('state')) : {};

  const store = createStore({
    layout: 'desktop', theme: 'dark', screen: 'trade', market: engine.info.defaultMarket || 'BTC-USD',
    accountId: engine.info.defaultAccountId || null, accounts: [], markets: [], tf: '15m', phoneTab: 'chart',
    ticketSide: 'buy', ticketPrice: null, favs: ['BTC-USD', 'ETH-USD', 'SOL-USD'], panes: null, conn: null,
    session: { signedIn: false, user: null }, chartReload: 0, prefs: { orderLines: true, flash: true, sizeUnit: 'coin', oneClick: false, oneClickAcct: null, oneClickMax: 1, tradeKeys: false, sound: { on: true, fill: true, tpsl: true, rule: true, alert: true }, systemNotify: false },
    templates: [], alerts: [], tourDone: false
  }, ['accountId', 'tf', 'favs', 'panes', 'phoneTab', 'market', 'prefs', 'templates', 'alerts', 'tourDone']);
  bindTheme(store, q.get('theme'));

  const markets = await engine.getMarkets();
  const byId = new Map(markets.map((m) => [m.id, m]));
  if (!byId.has(store.get().market)) store.set({ market: engine.info.defaultMarket || markets[0].id });
  if (forced.market && byId.has(forced.market)) store.set({ market: forced.market });
  const session = await engine.getSession();
  const accounts = await engine.getAccounts();
  const accQ = forced.accountId || q.get('account');
  let accountId = accQ && accounts.some((a) => a.id === accQ) ? accQ : store.get().accountId;
  if (!accounts.some((a) => a.id === accountId)) accountId = accounts.length ? (accounts.find((a) => a.id === engine.info.defaultAccountId) || accounts[0]).id : null;
  store.set({ markets, accounts, accountId, session });
  if (forced.market && location.hash.indexOf('#/trade/') === 0) location.hash = '#/trade/' + forced.market;

  const router = createRouter(store, { knownMarket: (id) => byId.has(id), defaultMarket: engine.info.defaultMarket || markets[0].id });

  const ctx = {
    engine, store, router, fmt,
    mounts: createMounts(chartMounts, bookMounts, ticketMounts, tablesMounts, marketsMounts, accountsMounts),
    market: (id) => byId.get(id || store.get().market),
    account: (id) => store.get().accounts.find((a) => a.id === (id || store.get().accountId)) || null,
    sheet: (o) => openSheet(ctx, o),
    confirm: (o) => openConfirm(ctx, o),
    now: () => (engine.debug && engine.debug.now ? engine.debug.now() : Date.now()),
    /* Sign In: the FundedSky sign-in page on a FundedSky host; in the preview the mock signs in at once. */
    signIn() {
      const app = siteBase('app');
      if (app && !engine.info.simulated) { location.href = app + '/login?next=' + encodeURIComponent(location.href); return; }
      if (engine.debug && engine.debug.setSession) { engine.debug.setSession(true); toast({ title: 'Signed In (Preview)', body: 'The preview signs you in without a password.', tone: 'ok' }); }
    },
    toast
  };
  window.__T2 = ctx;
  /* price alerts are watched from the start, whichever screen is open */
  if (marketsArea.startAlerts) marketsArea.startAlerts(ctx);

  engine.subscribe('accounts', {}, (list) => {
    const cur = store.get().accountId;
    const keep = list.some((a) => a.id === cur);
    store.set({ accounts: list, accountId: keep ? cur : list.length ? (list.find((a) => a.id === engine.info.defaultAccountId) || list[0]).id : null });
  });
  engine.subscribe('session', {}, (se) => store.set({ session: se }));
  engine.subscribe('status', {}, (st) => store.set({ conn: st }));

  await engine.connect();
  const layout = q.get('layout');
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
  mountShell(document.getElementById('t2'), ctx, { forceLayout: layout === 'phone' || layout === 'desktop' ? layout : null, demo });
  const l = document.getElementById('t2load');
  if (l) l.remove();
}

boot().catch((e) => {
  console.error(e);
  const l = document.getElementById('t2load');
  if (l) l.innerHTML = '<div role="alert">FundedSky Trade could not start. <a href="">Try Again</a></div>';
});

/* FundedSky Trade v2: the preview's entry. Picks the engine (window.FS_ENGINE if an adapter was loaded first, else the
   mock) and boots the app (boot.js). The live platform starts from main-live.js instead.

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

import { boot } from './boot.js';
import { createMockEngine } from './engine/mock/index.js';
import { hasDemo, openDemoSheet, bootScenario, applyPending } from './shell/demo.js';

boot((q) => {
  const freeze = q.get('freeze') === '1';
  const startQ = q.get('start');
  const start = startQ ? Date.parse(startQ) : freeze ? Date.parse('2026-12-26T14:30:00Z') : null;
  const demo = q.get('demo') === '1' && !window.FS_ENGINE;
  const engine = window.FS_ENGINE || createMockEngine({
    seed: q.get('seed') || 'fundedsky',
    start: isFinite(start) ? start : null,
    frozen: freeze,
    demo,
    volMult: Number(q.get('speed')) || 1,
    fundingEveryMs: Number(q.get('funding')) ? Number(q.get('funding')) * 1000 : null
  });
  const forced = demo ? bootScenario(engine, q.get('state')) : {};
  return { engine, demo, forced, demoUi: { has: hasDemo, open: openDemoSheet, applyPending } };
});

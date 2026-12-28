# SkyX v2 (web/trade2): Clickable Preview on Fake Data

This is a working, clickable trading app for desktop and phone, running on a mock engine. It is built to the design spec
(`/tmp/team/trade2/spec.md`, P0/P1/P2) and the round-1 Perpzy board. It is **not live**:
- It doesn't touch `web/trade/` or `server/`.
- It isn't part of `npm run build`.
- Its outputs go to the git-ignored `web/dist`.

The engine contract is in [`ENGINE.md`](ENGINE.md). The plan for the real TradingView chart library is in
[`TRADINGVIEW.md`](TRADINGVIEW.md).

## Run, Build, Publish
| What | How |
|---|---|
| Build | `node scripts/build-trade2.js` (`--check` only bundles and syntax-checks) |
| See it locally | `bash tools/dev/lane.sh up <lane>`, then `node scripts/build-trade2.js`, then open `http://fundedsky.localhost:<port>/static/trade2/single.html` (single file) or `/static/trade2/` (ES modules, for debugging). The modules page needs `/static/lwc.js`, which `npm run build` makes. |
| Single file to publish | `web/dist/trade2-single.html` (about 430 KB): all modules, all CSS and the vendored Lightweight Charts inlined. It needs no server; routing is by `#hash`. Fonts come from Google Fonts, with system fonts as the fallback. |
| Stable screenshots | `?freeze=1` (no ticks, clock fixed at Dec 26 2026 14:30 UTC). Also `&theme=light`, `&layout=phone`, `&account=<id>`, `&seed=<s>`. |
| Demo states | `?demo=1` shows the Demo States switcher (bottom-left on desktop, top-right on phone). `&state=<id>` forces one state: `signed-out practice eval-2step funded empty daily-80 daily-95 daily-reached breached payout-review passed market-halted market-close-only feed-reconnecting chart-loading chart-error long-name big-price many-positions no-history`. |
| Livelier prices | `?speed=3` multiplies volatility. `?funding=60` pays funding every 60 s. |

## Asset Logos
`core/coins.js` `coinIcon(market | base, size)` is the only way to draw an asset icon.
- Coin logos from [cryptocurrency-icons](https://github.com/spothq/cryptocurrency-icons) **0.18.1**, licence **CC0 1.0**
  (owner approved 2026-12-26). Nothing is loaded from outside at runtime. The top coins are inline in `core/coins/logos.js`
  (ADA's shadow filter and `<use>` references were flattened so no ids repeat). The rest are files in `web/trade2/coins/`
  (width/height added, whitespace removed), copied to `/static/coins/` by the build and loaded only when shown. The single-file
  preview has no server for them, so it shows letter glyphs there.
- To add one: check the set's `manifest.json` names the SAME asset (it reuses tickers: ACT is Achain, BEAM and BLZ are other
  coins, OMNI is Omni Layer), add the file and its base to `FILES` in `core/coins.js`. Changed a file? Change `VER`.
- Stocks, indices, metals, energy and coins the set lacks (HYPE, SUI, TAO) are drawn FundedSky glyphs (no company logos), tinted
  by category in `core/coins.css`. A new market without a logo gets two letters; `kPEPE` / `1000PEPE` read as PEPE.

## File Layout
```
web/trade2/
  index.html            page template (build fills <!--T2:CSS-->, <!--T2:LWC-->, <!--T2:APP-->)
  ENGINE.md             the engine contract
  src/main.js           boot: engine, store, theme, router, ctx, merges every area's MOUNTS, mounts the shell
  src/core/             shared, owned by the shell lane
    base.css            tokens (design system + spec §2: --p3, --ont, density and type scale, phone overrides < 768px)
    store.js            UI state store (keys listed at the top; saved keys in localStorage "fs.t2.<key>")
    router.js           #/trade/<market>, #/markets, #/portfolio, #/account
    theme.js            dark / light (fs_theme cookie / localStorage, ?theme=), canvas tokens for the chart
    format.js           THE formatting module (spec §2.4): price, size, usd, pct, funding, compactUsd, clock, countdown, dateTime
    dom.js icons.js     helpers (esc, h, on, rafThrottle, setText, trapFocus) and line icons
    mounts.js           mount registry and mountSlots()
  src/engine/adapter.js contract constants, ERR codes, assertEngine()
  src/engine/mock/      mock engine: index (clock, channels, latency), feed (prices, candles, book, prints),
                        ledger (orders, fills, margin, liquidation, rules, funding), markets, seed (sample accounts),
                        demo (demo states), rng (seeded)
  src/shell/            layout and frame: shell.js/.css (desktop grid, tablet stack, phone screens, nav, Buy / Sell bar,
                        footer), sheet.js (bottom sheet / dialog / confirm), toast.js, resize.js (tables splitter),
                        links.js (nav links to app.<base>), demo.js (switcher)
  src/chart/ src/book/ src/ticket/ src/tables/ src/markets/ src/accounts/
                        one folder per area: index.js exports MOUNTS, <area>.css. Each is a working STARTER.
```

## How the Parts Mount
- The shell writes empty slots: `<section data-mount="chart" data-variant="phone">`.
- `mountSlots()` calls `MOUNTS[name](el, ctx, opts)`:
  - The area owns the slot's inner HTML.
  - It returns a cleanup function.
  - `opts.variant` is `''` on desktop, or `'phone'`, `'page'`, `'portfolio'`, `'popover'`, `'sheet'`.
  - In a sheet, `opts.close()` closes the sheet, and `opts.headerSlot` is the space in the sheet header.
- A slot without a mount shows a dashed "not built yet" placeholder.

`ctx` = `{ engine, store, router, fmt, mounts, market(id?), account(id?), sheet(opts), confirm(opts), toast(opts), signIn(), now() }`.

| Area | Mount names | Slots |
|---|---|---|
| chart | `chart` | desktop chart panel; phone Chart tab |
| book | `book-column` (desktop tabs), `book`, `trades` | desktop column; phone Book / Trades tabs |
| ticket | `ticket` | desktop ticket column; phone order sheet (Buy / Sell, book tap = Limit with price) |
| tables | `tables` | desktop bottom panel; phone under the chart (`phone`) and the Portfolio screen (`portfolio`) |
| markets | `market-header`, `market-price`, `market-info`, `market-picker` | desktop strip and popover; phone sticky bar, price block, Info tab, Markets screen |
| accounts | `account-switcher`, `rules-card`, `rulemeter`, `rule-banner`, `portfolio-summary` (`rules-strip` is still registered but no longer drawn) | top bar; under the ticket; rule meter (desktop strip, phone header line, landscape pill), banner, Portfolio, Account |

**Rules for every lane:**
- Edit only your own folder. Add CSS in `src/<area>/<area>.css` (the build picks up every `.css` file by itself).
- Use the tokens in `core/base.css`, and `core/format.js` for every number.
- Talk to the engine only through `ctx.engine` (ENGINE.md).
- Re-render inputs only when their structure changes, never on ticks.
- Use the module style below.
- No `//` comment inside a one-line function.
- Run `node scripts/build-trade2.js --check` before you hand back.
- Need something in `core/` or `shell/`? Ask the controller; the shell lane owns those folders.

**Module style** (the single-file build understands only this):
- `import { a, b as c } from './x.js'` and `import * as ns from './x.js'`.
- `export function|const|let|class name` and `export { a, b as c }`.
- No default exports, no dynamic `import()`, no circular imports, no bare package names.

## Store Keys
`layout theme screen market accountId accounts markets session tf phoneTab ticketSide ticketPrice ticketSize favs panes conn chartReload prefs templates alerts tourDone`.
They are described at the top of `core/store.js`. Saved keys: `accountId tf favs panes phoneTab market prefs templates alerts tourDone`.

## Trading Tools
- **Close All** (`shell/flatten.js`, order of sending in `shell/flatten-run.js`): ⋯ menu, positions panel, hotkey. Its confirm can narrow it to the market on screen.
- **Keyboard shortcuts** (`shell/hotkeys.js` rules, `shell/shortcuts.js` panel): saved in `users.settings.t2Keys` and on the device.
- **CSV export** (`portfolio/csv.js`, `portfolio/export.js`): history tabs and the Portfolio screen.
- **Status bar** (`shell/statusbar.js`): in the desktop footer.

## Chart (`src/chart/`)
The maths and data are kept apart from the drawing, so a move to the TradingView library keeps them.
| File | What | Touches the chart library |
|---|---|---|
| `ind/math.js` | indicator formulas (tests: `node tools/qa/chart_indicators.test.js`) | No |
| `ind/registry.js` | the indicator catalogue: inputs, plots, compute | No |
| `calc.js` | timeframes (1m to 1M; unserved ones are built from smaller bars), aggregation, Heikin Ashi | No |
| `feed.js` | extra candles indicators need (daily bars for pivots, the start of a VWAP period) | No |
| `indicators.js`, `drawings.js`, `breaks.js`, `overlay.js`, `scale.js` | rendering | Yes |
| `multi.js` | the 1 / 2 / 4 chart layout (desktop). Extra charts send no orders; their last bar comes from the stream mids (`live.js`), history only on change or bar close | No |

Saved in localStorage: `fs.t2.chart` (settings, indicators, favourite timeframes), `fs.t2.draw.<market>`,
`fs.t2.chartLayout`. A `.u<id>` suffix is added when `session.user` has a `tid` or `id`.

## One Gate For Every Order
`src/ticket/confirm.js` `confirmOrder` decides for the ticket, the chart, the positions table and hotkeys whether an order asks
first (One-Click and its safeguards), and `setOneClick` is the only way to turn One-Click on. Close All always has its own confirm;
Reverse always confirms (`forceConfirm`). Trading Settings (`shell/settings.js`) is the one settings screen: the ⋯ menu, the
ticket's gear and the phone Account screen all show it.

## What Each Next Lane Builds (Spec Sections)
- **chart** (§5): toolbar (More timeframes, chart types incl. Heikin Ashi, indicators MA/EMA/RSI with panes, undo / redo),
  hover legend, candle countdown tag, drawing rail and tools (series primitives, saved per market), draggable TP / SL /
  limit lines (HTML overlay, invalid-zone snap-back), fill markers, settings, screenshot, fullscreen, phone long-press
  crosshair, landscape (§10.8), and older bars on scroll.
- **ticket** (§6): mode row chips, leverage and margin sheet (slider, Isolated), Market | Limit | Stop ▾, Mid / BBO, unit
  switch, slider and %, TP / SL ROI % / Change % / PnL, preview with liquidation and slippage, settings popover, confirm modal
  (on by default), every §6.4 reason (the starter already shows 1–6), idempotent `clientId`, phone keyboard (visualViewport).
- **tables** (§7, §10.5): two-line cells, sorting, This Market Only, TP / SL popover, Close Limit, inline order edit, Close All
  modal listing positions, history date chips and Load More, skeletons, card swipe (pointer events, `touch-action: pan-y`,
  axis lock after 8 px; test in WebKit touch and on a real iPhone).
- **book** (§8): grouping and unit chips, Both / Bids / Asks, my-order dots, hover sums, imbalance bar, size flashes, tape row
  fade, depth chart (P1), phone side-by-side book.
- **markets** (§3.3, §9): sortable picker, fuzzy search, keyboard (`/`, Ctrl+K, arrows), stat tooltips, collapsing phone
  price block, Trending / New (P1).
- **accounts** (§3.2, §6.5, §10.3): rule tooltips with floors, rules detail sheet, banner dismiss (1h, returns at +5 points),
  account menu Reset for Practice. All rule wording goes to SUP + LEG first.
- **shell / phone sheets** (§10, §11): landscape overlay, sticky price collapse, ⋯ menu content, the Account tab's ticket
  settings, keyboard shortcuts (§12).

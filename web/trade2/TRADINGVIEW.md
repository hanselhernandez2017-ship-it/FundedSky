# Swapping the Chart for the TradingView Library

The owner chose the real TradingView charting library for the live product (Dec 26 2026). The licence is pending. Until it
arrives, `src/chart/` runs on Lightweight Charts 5.3 and is styled to look like the TradingView chart themed to FundedSky
(Direction A, `/tmp/team/trade2/polish.md` §4). This file tells the engine team how to swap it, and what to keep.

**Two products:**
- **Advanced Charts:** the chart, its indicators and its drawing tools. It needs a **datafeed**.
- **Trading Platform:** Advanced Charts plus trading. It adds the **Broker API**: order and position lines, drag-to-modify,
  TP / SL brackets, an account manager and an order panel.

Both are licensed by TradingView after an application. Confirm the tier and its terms with TradingView before building on a
feature. In particular, confirm whether the trading primitives (`createOrderLine`, `createPositionLine`) come with your
tier. The library arrives as a private repository; it is not on npm. Keep it out of any public place.

## 1. Where It Plugs In
- **Mount:** the chart area mounts through `MOUNTS.chart(el, ctx, opts)` (`src/chart/index.js`). Keep that signature, because
  the shell calls it on desktop, on the phone Chart tab and in landscape.
- **Picking the chart:** add `src/chart/tv.js` with a `mountTv(el, ctx, opts)` that builds the widget. In `index.js`, call it
  when `window.TradingView && window.TradingView.widget` exists; otherwise fall back to today's Lightweight Charts code.
- **Files:** serve the library from our own origin, for example `web/vendor/charting_library/` → `/static/charting_library/`.
  It runs in a same-origin iframe, so the trade page CSP (`server/index.js TRADE_CSP`) needs `frame-src 'self'` (and
  `worker-src 'self' blob:` if the build uses workers). That is a server change and needs reviewer sign-off.
- **Store keys the chart follows:**

  | Key | What to do |
  |---|---|
  | `market` | `widget.activeChart().setSymbol(id)` |
  | `tf` | Map it to a resolution (§2) and call `setResolution` |
  | `theme` | `changeTheme()`, then reapply the overrides (§4) |
  | `prefs.orderLines` | Show or hide the order and position lines |
  | `prefs.confirmOrders` | Ask before a dragged line commits (§5) |
  | `landscape` | Nothing: `autosize: true` follows the shell's panel |

  When the trader changes the interval inside TradingView, write it back to `store.tf` through
  `activeChart().onIntervalChanged()`.
- **What goes away:** our toolbar, drawing bar, legend, `calc.js` indicator maths, `indicators.js`, `drawings.js` and
  `scale.js`. TradingView owns all of these. What stays is the confirm-on-drag rules, the invalid-zone check, and the
  optimistic update with rollback from `overlay.js` (§5).

## 2. Datafeed (the ENGINE.md Contract → the JS API)
Every price comes from `ctx.engine`. The browser never calls an exchange.

| Datafeed method | Engine call | Notes |
|---|---|---|
| `onReady(cb)` | `engine.capabilities.timeframes` | `supported_resolutions: ['1','5','15','60','240','1D']`, `supports_marks: false`, `supports_timescale_marks: false`, `supports_time: true`. Call `cb` asynchronously (`setTimeout`). |
| `searchSymbols` | none | Return `[]`. Our market picker owns the symbol (symbol search is turned off, §3). |
| `resolveSymbol(name, ok, err)` | `engine.getMarkets()` | Builds the `LibrarySymbolInfo` described below. |
| `getBars(info, res, { from, to, countBack, firstDataRequest }, ok, err)` | `engine.getCandles({ market, tf, limit: max(countBack, 300), before: to })` | `candle.time` is in **seconds**, and TradingView wants **ms**: `time: c.time * 1000`. Keep bars with `time >= from`. Call `ok(bars, { noData: !bars.length })`. Only a transport failure (a rejected promise) calls `err`. |
| `subscribeBars(info, res, onTick, guid, onReset)` | `engine.subscribe('candles', { market, tf }, c => onTick({ ...c, time: c.time * 1000 }))` | Keep the unsubscribe function under `guid`. The engine sends only the changed bar or a new bar, which is what `onTick` expects. |
| `unsubscribeBars(guid)` | the stored unsubscribe | |
| `getServerTime(cb)` | `Math.floor(ctx.now() / 1000)` | Optional. It keeps the countdown on the engine clock. |

**`resolveSymbol` fields:**
- Names: `name` and `ticker` are `market.id`; `description` is `market.name`.
- Venue and session: `type: 'crypto'`, `exchange` and `listed_exchange` are `'FundedSky'`, `timezone: 'Etc/UTC'`.
  `session: '24x7'` when `market.hours === '24/7'`; otherwise map the market's hours.
- Price format: `format: 'price'`, `pricescale: 10 ** market.priceDecimals`, and
  `minmov: Math.round(market.tick * 10 ** market.priceDecimals)`. For example, a tick of 0.5 gives pricescale 10, minmov 5.
- Resolutions: `has_intraday: true`, `has_daily: true`, `has_weekly_and_monthly: true`,
  `intraday_multipliers: ['1','5','15','60','240']`, `daily_multipliers: ['1']`. TradingView builds 3m, 30m, 2H and the
  rest from these, as our `calc.js` does today.
- Volume and data: `volume_precision: market.sizeDecimals` (the engine sends volume in base units),
  `data_status: 'streaming'`.

**Resolution ↔ `tf`:** `'1'↔'1m'`, `'5'↔'5m'`, `'15'↔'15m'`, `'60'↔'1h'`, `'240'↔'4h'`, `'1D'↔'1d'`.

**Reconnects:** when the `status` channel goes from `reconnecting` back to `live` after a gap, call the stored `onReset` for
each subscription, then `widget.activeChart().resetData()`, so the missing bars reload.

**Status:** keep our "Reconnecting · Last Update 12s Ago" chip over the chart (it is ours, not TradingView's).

## 3. Widget Options
- **Basics:** `container: el`, `library_path: '/static/charting_library/'`, `datafeed`, `symbol: store.market`,
  `interval: res(store.tf)`, `locale: 'en'`, `timezone: 'Etc/UTC'`, `autosize: true`.
- **Theme:** `theme: store.theme`, `custom_css_url` (§4) and
  `custom_font_family: "'Mona Sans', system-ui, sans-serif"`.
- **Loading screen:** `loading_screen: { backgroundColor: <surface>, foregroundColor: <sky> }`.
- **Toolbar shortcuts:** `favorites: { intervals: ['1','5','15','60','240','1D'], chartTypes: ['Candles'] }`. These are the
  timeframes and chart types our toolbar shows today.
- **No snapshots:** leave `snapshot_url` **unset** (§6).
- **Settings:** `use_localstorage_for_settings` stays on, so the trader's indicators and drawings persist in their browser.
  Server-side saving per user (`save_load_adapter`) is P2.

**Features to switch off** (check each name against the licensed version's featureset list):

| Feature | Why |
|---|---|
| `header_symbol_search`, `symbol_search_hot_key`, `header_compare`, `compare_symbol` | Our market picker owns the symbol |
| `create_volume_indicator_by_default` | No indicators by default (owner, Dec 26) |
| `header_saveload` | P2 |
| `header_screenshot` | Preview builds only (the preview frame blocks downloads) |
| `popup_hints` | Quieter first run |
| Trading Platform: `buy_sell_buttons`, `order_panel`, `trading_account_manager` (or the version's equivalents) | Our ticket, tables and account section stay |

On phones, use `hide_left_toolbar_by_default`. TradingView's mobile layout hides the drawing bar, as our phone chart does
today.

## 4. Theming (Direction A)
**Library chrome:** use CSS custom properties in the file given as `custom_css_url` (or the newer Custom Themes API), with
the selectors `.theme-dark:root` and `:root:not(.theme-dark)`. Values are from `web/trade2/src/core/base.css`.

| Variable | Dark | Light |
|---|---|---|
| `--tv-color-platform-background` | `#08080A` (`--bg`) | `#FFFFFF` (`--p1`) |
| `--tv-color-pane-background` | `#08080A` | `#FFFFFF` |
| `--tv-color-toolbar-divider-background` | `#1C1C20` (`--ln2`) | `#ECEEF2` |
| `--tv-color-toolbar-button-text` | `#D4CFCD` (`--t2`) | `#2B2E34` |
| `--tv-color-toolbar-button-text-active` | `#F4F2F1` (`--tx`) | `#101216` |
| `--tv-color-toolbar-button-background-hover` | `#1F1F23` (`--p3`) | `#F4F5F7` |
| `--tv-color-toolbar-toggle-button-background-active` | `rgba(124,196,255,.12)` (`--skyt`) | `rgba(28,132,222,.11)` |
| `--tv-color-item-active-text` | `#7CC4FF` (`--skytx`) | `#1565AD` |
| `--tv-color-popup-background` | `#18181A` (`--p2`) | `#FFFFFF` |
| `--tv-color-popup-element-background-hover` | `#1F1F23` | `#F4F5F7` |

**Pane, grid, candles and scales** go in `overrides` and are reapplied after `changeTheme()` with
`widget.applyOverrides()`. Today's values are in `chart/index.js chartOptions()` / `mainOptions()`.
- Pane: `paneProperties.background` = surface, `paneProperties.backgroundType: 'solid'`.
- Grid: `paneProperties.vertGridProperties.color` and `horzGridProperties.color` = `--ln2`.
- Scales: `scalesProperties.textColor` = `--mu`, `scalesProperties.lineColor` = `--ln2`, `scalesProperties.fontSize: 11`.
- Candles: `mainSeriesProperties.candleStyle.upColor` / `downColor` and `wickUpColor` / `wickDownColor` = `--ok` /
  `--no`; `drawBorder: false`.
- Countdown: `mainSeriesProperties.showCountdown: true`. This gives the two-line last-price tag with the candle countdown.
- Indicator colours: put the indicator palette in `studies_overrides` (`--sky`, `--wa`, `--t2`). In light theme, text
  colours use `#1565AD`, not `#1C84DE` (contrast 6:1).

## 5. Orders, Positions, TP / SL on the Chart
The look follows §4.1 of the polish plan: [qty filled in the line colour] [text in the line colour on the surface] [×].
- Lines: entry solid; TP, SL and limit dashed; Liq. dotted in `--wa`.
- Labels: Long "0.2500 | Long · +$215.50 | ×", TP "TP | +$550.00 | ×", SL "SL | −$425.00 | ×",
  Limit "0.1000 | Buy Limit | ×".

**With the Broker API (Trading Platform):**
- Implement the broker against `ctx.engine`:
  - `positions()` → `getPositions`, `orders()` → `getOpenOrders`.
  - `placeOrder` / `modifyOrder` / `cancelOrder` → the same names on the engine.
  - `closePosition` → `closePosition`.
  - `editPositionBrackets` → `setPositionTpSl`.
  - Push updates from the `account` channel.
- Config flags: `supportModifyOrderPrice`, `supportPositionBrackets`, `supportOrderBrackets` and `supportClosePosition`
  on; `showQuantityInsteadOfAmount` on.
- The library then draws and drags the lines itself.
- Engine refusals come back as `{ ok: false, message }`. Show `message` as is (`host.showNotification`) and put the line
  back.

**With trading primitives only (if your tier includes them):**
- Creating lines:
  - Orders: `activeChart().createOrderLine()` with `.setText('Buy Limit')`, `.setQuantity('0.1000')`, `.setPrice()`,
    `.setLineStyle(2)`, `.setLineColor(sky)`.
  - Label colours: `.setBodyBorderColor` / `.setBodyTextColor` = the line colour, `.setBodyBackgroundColor` = surface.
  - Quantity box: `.setQuantityBackgroundColor` = the line colour, `.setQuantityTextColor` = `--ont`.
- Callbacks:
  - `.onMove(cb)`: read `getPrice()`, run today's checks, then call the engine.
  - `.onCancel(cb)`: cancel the order.
- Positions: `createPositionLine()` with `.onClose(cb)`. Close through our confirm dialog.
- TP / SL: order lines whose quantity box reads "TP" / "SL" and whose text is the PnL if hit.
- Liq. and the Daily Loss floor: a locked horizontal line (`createShape(..., { shape: 'horizontal_line', lock: true,
  disableSelection: true })`).
- Refresh PnL text from the `account` channel, at most every 300 ms.

**Keep these rules from `chart/overlay.js`, whichever API draws the lines:**
1. **Invalid zone.** A TP / SL or stop that would trigger at once, or a limit that would fill at once, snaps back with the
   reason ("Would Trigger Now"). The engine still checks everything; this only prevents surprises.
2. **Confirm Orders.** With `prefs.confirmOrders` on, a dragged line asks Confirm / Cancel before the engine call.
   - The Confirm button must only take a press that started on it. The click a browser fires when the drag's finger lifts
     must never confirm (QA blocker 1, Dec 26).
   - On touch, put the question away from the finger, with 44px buttons.
3. **Rollback.** Changes are optimistic. On a refusal, the line goes back and the engine's message is shown.
4. **Read only.** Breached, passed and halted accounts get no drag and no ×.

**Executions:** fill markers stay **off by default**, matching TradingView's own setting. Draw them with
`createExecutionShape()` or the broker's executions when the trader turns them on.

## 6. Screenshot
- Never set `snapshot_url`. TradingView's default would upload the image to a server.
- On live, wire our camera button to `widget.takeClientScreenshot()`. It returns a canvas made in the browser, with no
  upload. Add the same stamp as today ("FundedSky · BTC-USD · 15m · Simulated · date UTC").
- In the preview link (a sandboxed frame), hide the button. Today `index.js inFrame()` does this; switch it to
  `core/env.js inFrame` once the shell lane adds that.

## 7. Attribution
The licence requires TradingView's attribution to stay visible. The library shows it, so never hide it with CSS. LEG
confirms the wording. Drop the footer credit ("Charts by TradingView Lightweight Charts™") only once LEG agrees the
in-chart attribution covers it. Today's Lightweight Charts build keeps its own logo (`attributionLogo: true`) under its
Apache-2.0 notice.

## 8. Checks Before It Goes Live
- Both themes, at 1440×900, 1024×768, 390×844, 320 wide and 844×390 landscape.
- No indicators on first load. The trader's indicators survive a reload.
- Drag a TP, an SL and a limit with a mouse and with touch, including a 15px drag released at once: it must ask before it
  commits.
- Switching market, interval and theme leaves no stale lines.
- A reconnect reloads the missing bars.
- No requests to any TradingView server from the trade page (the network tab shows only our origin).

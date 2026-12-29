# Area: SkyX, the trading platform (trade.fundedsky.com)

Our own web trading screen for simulated perpetuals. Phase 1: a free $50,000 Practice account for any signed-in user; signed out,
the screen is read only. Prices are Hyperliquid's public market data; every fill is simulated on our server.
**Name and logo** (owner, Dec 28 2026): **SkyX**, logo Option C "Glass X" (not "FundedSky X", not "FundedSky Trade"). In text:
"SkyX" (one word, capital S and X); where the company must be named, "SkyX by FundedSky" or "SkyX, our trading platform". The
stored platform key stays `FundedSky Trade` (`accounts.platform`, order lines, catalog); `util.platformName()` shows it as SkyX.
Wordmark, icons and lock-up: `docs/areas/design-system.md` › Logo. Saved text was renamed once by `server/brandrename.js`
(kv `migr.brandskyx.v1`; legal text and the email footer's legal line are skipped and listed for LEG).
**Who works here:** the engine, schema, routing and anything touching money-like numbers is senior-dev work with reviewer sign-off.

## Files
| What | Where |
|---|---|
| Market ids and categories (main dex = Crypto; xyz dex by symbol lists; delisted and unlisted hidden), price/size rounding | `server/trade/instruments.js` |
| Hyperliquid message parsing and the live transport (REST + one websocket, Node's built-in WebSocket) | `server/trade/hl.js` |
| Synthetic Hyperliquid for local dev and tests (same message formats, seeded random walks) | `server/trade/replay.js` |
| Price service: markets, mids, books, prints, candles, bad-tick guard, stale halt, demand subscriptions | `server/trade/feed.js` |
| Execution engine: orders, fills, margin, P&L, fees, funding, liquidation, row locks | `server/trade/engine.js` |
| Account rules (phase-2 hook for prop accounts) | `server/trade/policy.js` |
| HTTP API and the live stream (server-sent events) | `server/trade/api.js` (mounted in `server/index.js`) |
| Tables `trade_accounts`, `trade_orders`, `trade_fills`, `trade_positions`, `trade_funding` | `server/trade/schema.sql` (loaded by `server/migrate.js`) |
| The page | `web/trade/trade.js`, `web/trade/trade.css`; built to `web/dist/trade.html` by `scripts/build-web.js` |
| SkyX wordmark, lock-up and icons (rules: `docs/areas/design-system.md` › Logo) | Trade 2 header `web/trade2/src/shell/shell.js` LOGO + `shell.css .logo`; phone account bar icon `.t2-abar::before` (`x-mark-56/84.png`); loading lock-up `web/trade2/index.html`; share card `web/trade2/src/share/card.js`; old page `web/trade/trade.js`; Coming Soon `scripts/build-web.js`; tab and app icons `web/runtime/x-*` drawn by `tools/brand/skyxmark.py`, linked on the trade host only (`build-web.js X_ICONS`, `build-trade2.js`, `server/index.js /favicon.ico`) |
| Market logos from the engine's instrument list (owner, Dec 28 2026): field picked from `logoUrl`, `logo`, `iconUrl`, `icon`, `image`, `imageUrl` (string or `{ url }`; https to a public host on 443, a path on the engine, or a png/svg/webp data address under 64 KB). The live engine sends `iconUrl` as a relative path: it is resolved against the configured engine base (with its prefix) and read only through the PTE client (`client.asset`: the engine host, the platform token for `/v1/...` paths, none otherwise; an engine redirect is read with the public guarded fetch, no credentials). The engine's stocks, indices and commodities carry our `XYZ-<SYM>-PERP` id (see Engine market ids below), so they find their logo under it (old `/api/trade/logo/<SYM>-PERP` addresses still answer); served only through our `GET /api/trade/logo/:id` (public, 300/min per IP; SSRF guard on every hop via `netguard.guardedLookup`, 5 s, 256 KB, type sniffed, SVG without script or outside references, `CSP default-src 'none'; sandbox` + nosniff; cached 24 h, failures 10 min); market rows (ours and the engine's) carry `logo` when there is one. Client order in `core/coins.js`: our CC0 coin logo, then the engine logo, then the glyph. Back Office › Trading Engine › Diagnostics shows which field carried logos (`instrumentKeys`). The map is filled at server start (after listen) and every 5 min by the same engine read as the offered markets (`server/trade/offered.js` start; retry 5 s doubling), no Diagnostics or engine account needed; kv `trade.logos` keeps ids and `?v` hashes so logos are listed right after a restart (the image route waits for the first read, else 404 no-store). Tests `tools/qa/pte_logos_boot.test.js` (lane database, lane server down) | `server/pte/logos.js`, `server/pte/market.js`, `server/trade/api.js`, `web/trade2/src/core/coins.js`; tests `tools/qa/pte_logos.test.js` |
| Chart library (TradingView Lightweight Charts 5.3.0, Apache-2.0, vendored unchanged) | `web/vendor/lightweight-charts/` → `/static/lwc.js`, `/static/lwc-LICENSE.txt` |
| Personal risk controls (Risk Settings): loss limit, profit lock, max trades, Lock Me Out; table `trade_personal`; trader API `/api/trade/personal*`; staff release `POST /api/admin/trade/personal/:id/release` | `server/trade/personal.js`, `server/trade/personalapi.js`, `web/trade2/src/accounts/risk.js`; tests `tools/qa/trade_personal.test.js` |
| Copy Trading between a trader's own accounts (owner, Dec 29 2026): groups and members, consent (Terms version in the audit row), staff lock (`off_by`, `paused_by`), stop choice keep / close (`copygroups.js`, trader API `copyapi.js`, tables `copy.sql`); the fan-out `copyfan.js`: api.js wraps every write route (`FAN().wrap`), a leader's action is an outbox row (`copy_actions`, intent before the call, ready after the answer, never slowing it), replayed per group in order on each switched-on follower as a normal order (size x scale rounded down to the step; closes only the copied part, `copiedOf`; flips that cannot open close only; group-wide open-interest cap), one `copy_results` row per follower (status, `code` from wording.md section 8, sentence, size, filled, avg, latency), skip + notify (bell merged per 60 s), stream event `copy`; leader down pauses the group and cancels followers' copied pending orders; stop cancels copied pending orders and closes copied positions with 'close'. Copy ids `cp_` + 30 hex (`-c` flip retry with the same order type, `-<10 hex of the market>` stop closes, `~tp`, `:sl` suffixes); one drainer per group across instances (session advisory lock, `db.session`); staff lock (`off_by` 'staff' on a switched-off follower or every member of a staff-stopped group) blocks joining any group until Back Office › Copy Group › Clear Staff Lock, view `copy_fills`, `trade_fills.cid` on engine fills. External engine calls run in `tradeapi.asCopy` (trade priority) | `server/trade/copy*.js`, `server/pte/tradeapi.js` (`copyBook`, `copyPositions`, `copyOpenMarkets`, `asCopy`); tests `tools/qa/trade_copy_groups.test.js`, `trade_copy_fanout.test.js` |
| Tests and Hyperliquid fixtures | `tools/qa/trade_engine.test.js`, `tools/qa/fixtures/hl/` |
| News and Economic Calendar (server): quiet polling with backoff (`pull.js`), headlines (`news.js`), calendar providers (`econ.js`), public routes `GET /api/trade/news?source=` and `GET /api/trade/calendar` (`feedsapi.js`) | `server/trade/{pull,news,econ,feedsapi}.js`; tests `tools/qa/trade_feeds.test.js`, samples `tools/qa/fixtures/feeds/` |
| News, Economic Calendar and Trading Hours tabs (after the account tabs in the bottom panel; signed out too; not on the Portfolio screen). Exchange sessions and holiday rules are in `hours-data.js` (browser only) | `web/trade2/src/feeds/`; hook in `web/trade2/src/tables/index.js` |

## How it fits
- **Host:** `trade.<base>` is the internal path `/trade` (`server/hosts.js`); `/<MARKET-ID>` opens a market (`/trade/BTC-PERP` inside).
  `/login` and the other account pages go to `app.`; `/trade` on any other host redirects to `trade.`. The page sends its own CSP
  (`index.js TRADE_CSP`: `connect-src 'self'`), `X-Frame-Options: DENY`, and is `noindex`; robots.txt on `trade.` disallows everything.
- **Prices:** browsers never call Hyperliquid. `TRADE_FEED=hyperliquid|replay` (production defaults to hyperliquid, everything else
  to replay; this sandbox cannot reach api.hyperliquid.xyz). `HL_API_URL`/`HL_WS_URL` point at a 127.0.0.1 stand-in outside
  production only.
- **Switch:** production starts the feed and engine only with `TRADE_ON=1` (or `TRADE_FEED` set on purpose); `TRADE_OFF=1` always
  stops them. While off, `trade.` shows a Coming Soon page (`web/dist/trade-soon.html`) and `/api/trade/*` answers 503.
- **Hyperliquid weight budget** (`hl.js Budget`, `HL_WEIGHT_PER_MIN`, default 900 of their ~1200 per minute per IP): market list and
  mids may use all of it, l2Book 85%, candles and recent trades 60%; over budget answers 503 at once. Candles are one cached
  500-bar series per market and interval (kept current by the candle subscription); 24h stats and recent trades come from
  memory and are fetched only for watched markets; the public book endpoint is memory-only.
- **Live order books** (Dec 29 2026; `feed.js` header "books", tests `tools/qa/trade_book_live.test.js`,
  `trade_book_fast.test.js`): Hyperliquid's `l2Book` without `fast` sends 20 levels every 5 s (that starved production books,
  "ws raw 0.08/s"); every watched book also holds `{type:'l2Book', coin, fast:true}` (5 levels every 0.5 s, frames marked
  `fast:true`; `TRADE_BOOK_FAST=0` turns it off; refused once, dropped for good). A fast frame sets the top 5 levels, the levels
  beyond come from the newest 20-level book (socket or REST, at most `TRADE_BOOK_DEEP_MAX_MS` 30 s old); each speed is ordered
  on its own Hyperliquid clock; the 20-level subscription is resubscribed after 30 s quiet, the fast one after 15 s. A frame not
  marked fast with at most 5 levels a side, on a coin holding a fast subscription, is taken as top-only too (never replaces the
  depth; counted "short unmarked", logged once). Engine walks (market fills, max size at market, TP/SL and limit fills,
  liquidation) that need more than a fast top's 5 levels while the depth under it is older than `TRADE_BOOK_DEEP_STALE_MS` (6 s)
  read REST depth first (`feed.depthFor`; on failure the book as it was). That read waits at most `TRADE_BOOK_DEPTH_TIMEOUT_MS`
  (1.2 s; `hl.js info(body, prio, { timeoutMs })`, code `HL_TIMEOUT`; every other REST read keeps 8 s); after a timeout or failure
  the market is not read again for `TRADE_BOOK_DEPTH_COOL_MS` (10 s; a budget refusal or 429 hold sets none); callers at the same
  time share one read per market; fills, `execResting` and `liquidate` always go on with the book held. Counted per market and
  in total in the minute line (`depth reads N (ok, slowest, timed out, failed, busy), K skipped in cooldown, S shared a read`) and
  `bookStats()` (`depthRest`, `notes.depth`). Tests `tools/qa/trade_book_depth.test.js`. The first
  `subscriptionResponse` of each kind is logged whole. Every socket `l2Book` frame
  updates the book and the stream sends it at once (coalesced, at most every 100 ms; was a fixed 100 ms tick); a market a browser
  views also gets `bbo` for its quote (dropped for good if Hyperliquid refuses it; `TRADE_BBO=0` turns it off). The socket
  always wins: a socket book is compared by Hyperliquid time only with the last socket book (older dropped, same time and same
  top a duplicate), never with a REST answer (REST times ran ahead of the socket's and dropped nearly every socket book, Dec 29
  2026). A REST book older than the one held is ignored. A book subscription with no l2Book frame at all for 15 s while the
  socket talks is sent again (once a minute at most). A viewed market with no book for 1 s and no socket book for
  `TRADE_BOOK_WS_QUIET_MS` (2 s) is read over REST at most every `TRADE_BOOK_POLL_MS` (1 s), 3 markets a pass, in the budget's
  `poll` tier (35%). One log line a minute `[trade] order books, last 60 s ...`: per watched market `ws raw` (every frame
  before any check; `[fast x/s, deep y/s]`), `taken`, `dropped:` by reason (unreadable, empty, crossed, guard, older, duplicate), rest, bbo, socket
  books taken behind a REST time; then `| socket:` subscription answers, error frames (last text) and books for coins we do not
  list. Same figures in Back Office › Platforms › Feed Health › Order Books (`bookStats()`). Engine (PTE) accounts: socket book
  frames, else REST at most once a second per viewed book (4 markets a second); `[pte] order books ...` once a minute, and
  `streamStats().books`.
- **Market list** (`metaAndAssetCtxs`, main dex and xyz, weight 20 each): every 60 s while the socket is live (markets with an
  order, a position or a viewer get mark, oracle, funding and open interest over `activeAssetCtx` anyway), every 15 s while it is
  down or before the first list loads. Normal spend is about 40 weight a minute; with the socket down, 280 (REST mids included).
- **HTTP 429** (`hl.js Backoff`): each request type is held on its own, 5 s doubling to 5 min (30 s for `allMids` and `l2Book`),
  with jitter, or Retry-After when longer (at most 10 min). Held calls fail at once with no network call (503 "busy" to browsers);
  the feed keeps its last good data. One log line when a hold starts and one when that type answers again.
  Market data older than 5 min raises one `risk` alert (and one when fresh again); Back Office › Platforms › Feed Health shows
  its age and any hold (`/api/admin/trade/control` `feed.ctxAgeMs`, `ctxStale`, `limited`). Tests `tools/qa/trade_feed429.test.js`.
- **Streams:** at most 500 at once (8 per address); mids are sent every 250 ms as changes only (the full list on connect and after a quiet second); held markets also get `marks` within ~50 ms of a tick.
- **Our rate limits** (`api.js` `U` / `W`, `index.js limit(n, ms, name, by)`): signed in, counted per trader (user id), then per
  address against a looser cap (10× for writes, 5× for reads; a request the trader's own limit refuses does not count against the
  address); signed out, per address. Per 10 s per trader: order and modify 40, close 120, tpsl 60, cancel 60, Cancel All 20 (its
  own count), leverage 30; reads (ticker, book, trades, limits) and candles 120/min, equity 60/min, reset 10/hour.
  Order input is strict: `reduceOnly` true/false (or "true"/"false"), `market` and `cid` text, number text plain decimals only,
  leverage a whole number. A cid from before a Practice reset is refused (409); a retried Close with the same cid answers
  `dup: true`. Tests `tools/qa/trade_api_limits.test.js`.
- **Guard:** `TRADE_JUMP_PCT` (0.08), `TRADE_CONFIRM_N` (3 prints over 2 s accept a real gap), `TRADE_STALE_MS` (20000: halt).
  Halted markets refuse orders, do not fill or trigger, and postpone liquidation.
- **Engine settings:** kv `trade.cfg` (`startBalance`, `takerBps`, `makerBps`, `maxSlipPct`, `minNotional`, `maxOpenOrders`,
  `defaultLev`, `maxPositionNotional`, `bookMaxAge` 1000, `execDelayMs` 300, `depthWindowMs` 3000, `thinVolume` 10000000,
  `thinMaxLev` 3, `thinOiPct` 0.25, `thinMarkets` [], `thinDexes` []); `TRADE_LEV_CAP` (20) caps Hyperliquid's per-market maximum leverage.
- **Fill realism** (`engine.js` header; tests `tools/qa/trade_fills_realism.test.js`):
  - Market and crossing orders fill on the first book received `execDelayMs` after the order; none within `bookMaxAge`: 409.
  - A crossing limit walks the book no further than its price or `maxSlipPct` from the mid; a price further through is moved
    to that bound (stored, rests and reserves there), and its margin and position-cap checks use the walk, not the typed price
    (`tools/qa/trade_cross_limit.test.js`).
  - Depth a trader takes stays taken for `depthWindowMs` per user (all their accounts), market and side, in memory per server.
  - Waiting limits fill only the size shown at their price (partial fills over time), best price then oldest first.
    TP/SL walk the book within `maxSlipPct`; the rest keeps closing on the next prices.
  - Lowering leverage re-checks the margin of that market's waiting limits (refused if it does not fit; the orders take the new leverage).
  - Thin markets (24h volume under `thinVolume`, or listed in `thinMarkets` / `thinDexes`): leverage at most `thinMaxLev` for
    everyone; prop accounts' open-interest cap at most `thinOiPct` % unless kv `trade.markets` sets one. The ticket shows them
    (`GET /api/trade/limits?m=&acct=`).
- **Mark:** Hyperliquid's mark while under 5 s old, else the last good mid (liquidation and TP/SL).
- **Live figures** (Dec 29 2026): the stream's `marks` event carries the mark the server's own figures use for each market the
  account holds (our engine: `feed.quote().mark`, sent within 50 ms of a tick and checked every 100 ms; engine accounts: `remark()`'s
  rule, every 100 ms), only when one moved. Trade 2 (`engine/live/marks.js`) moves positions, P&L, equity, margin, free margin,
  liquidation prices, rule figures and Risk Settings figures to them with the server's formulas and draws once per animation frame;
  every `acct` state replaces them. The `acct` read follows an engine event after 25 ms (was 120), one read at a time. Market-list
  `mids` go out every 250 ms with only the markets that moved (the whole list on connect and after a quiet second). Measured on the
  lane: price tick to P&L / equity on screen 1.4-1.6 s mean (2.7-3.7 s worst) before, about 35-70 ms mean (under 250 ms worst) after;
  fill to screen about 200 ms before, 75-110 ms after. Tests `tools/qa/trade_live_marks.test.js` (against `engine.summary`,
  `rules.perpsCheck` and the engine accounts' `remark`).
- **Margin:** cross margin (v1). Initial = notional / leverage; maintenance = notional / (2 × Hyperliquid max leverage).
- **Payout lock** (owner, Dec 22 2026): a payout request on a funded account needs no open positions (payquote) and cancels its
  waiting orders. `trade_accounts.pay_lock` = the open payout's code (requested, approved or failed, a held Rise send included) until
  it is paid, denied or cancelled: only cancels and reduce/close orders pass (`engine.gateIn`, `api.gate`), the terminal, dashboard
  and Back Office show "Payout Review". Set and cleared only in `bridge.payLockSync` inside `core.payRun`; `payLockSweep` resyncs at
  boot and nightly. Audit `trade.pay_lock` / `trade.pay_unlock` on `T<id>`. Tests `tools/qa/payout_lock.test.js`.
- **Which account opens:** `boot?acct=` (a link or the browser's remembered choice) opens that account; without one, the trader's
  newest active evaluation or funded account, else Practice. The account-ready and funded emails link to `trade.<base>/?acct=T<id>`
  (`fills.loginVars`). Tests `tools/qa/trade_accounts_api.test.js`.
- **Engine (PTE) accounts open only in Trade 2** (`server/trade/version.js` engineAcct): `?acct=` naming the trader's engine account,
  or no `?acct=` with their newest active evaluation/funded account on the engine, gets Trade 2 whatever `trade.v2`, `?v=1` or `fs_tv=1`.
  The old page sends an engine account chosen there (or remembered) to `?acct=T<id>` once a minute at most, else opens the newest other
  account with a note; Trade 2 hides Use The Old Platform for engine accounts. `POST /api/admin/pte/mode` refuses staff/all without a
  built Trade 2, and all unless `trade.v2` is all. Streams never swap markets: an unlisted market is hello `{market: null, unavailable}`
  on both feeds (mids and account events keep flowing); Trade 2 served for an engine account is marked `data-fs-engine` so its
  start-up error offers Open Dashboard instead of the old platform; both pages drop q/book/trades/candle not for the market they asked for. Tests `tools/qa/trade_version_engine.test.js`.
- **Markets offered = the engine's list** (owner, Dec 28 2026; `server/trade/offered.js`): every account's list is the engine's pairs
  (131; engine read, else the last saved list in kv `trade.offered`, else the table in `server/pte/classes.js`; a list under half the size
  is taken only after 10 minutes of the same answer). Our-engine accounts see only those we also price. A market not offered is in no list;
  it refuses new exposure ("This market is no longer offered. You can still close your position.", code close_only), reads close_only on
  ticker/stream, and stays priced, rule-checked and closable while held (Trade 2 `boot.js heldMarket` reads its row on demand). Engine pairs
  we do not price get a fixed USD position cap (`policy.oiSource`/`fixedOiUsd`, kv `trade.markets[id].oiUsd`, default $10,000; Back Office
  › Markets › OI Cap). Tests `tools/qa/pte_pairs.test.js`.
- **Engine market ids** (owner, Dec 28 2026; `server/pte/instruments.js` explain / canon / aliases): every engine instrument is
  `<BASE>USDT-PERP`; its class comes from the reviewed table `server/pte/classes.js` (not the quote): a stock, index or commodity base is our feed's `XYZ-<SYM>-PERP` (engine `AAPLUSDT-PERP` -> `XYZ-AAPL-PERP`, `WTIOIL` -> `XYZ-CL-PERP`, `SKHY` -> `XYZ-SKHX-PERP`, `SPX` = SPX6900 coin), an unknown base is crypto and logged,
  so the Stocks / Indices / Metals / Energy tab, leverage class (equity, metals_energy), maximum leverage and fee class follow; crypto
  is unchanged and an explicit override still wins. An engine account still pays its one account fee rate on stocks (DECISIONS). Old
  ids (`AAPL-PERP`, used for engine accounts before) still resolve: `market.js has/instrument` and every trade route, the stream, the
  logo route, ingest's entry lookup and riskscan read them as the current id; `trade_fills` rows are never rewritten. Market rows send
  `aka: ['AAPL-PERP']` and Trade 2 (`boot.js adoptAliases`, `router.js aliasOf`, `chart/ui.js loadDrawings`) moves the saved market,
  stars, price alerts, chart size, drawings and `#/trade/` links once. Proxy size gate (QA Dec 28, worst case): every opening order already
  waiting in that market on the order's side counts as filled first, so opposite limits stacked against a position cannot flip it
  past the class or open-interest cap (refusal adds "Your waiting sell orders ... count as filled"); new, modified and stop orders alike,
  reduce-only never refused (`tradeapi.js checks`, `capGate`). After a fill that makes the position smaller (a close, reduce-only, a
  TP / SL, an ingested fill) the newest waiting opening orders that no longer fit are cancelled (`trimOpen`, bell, audit `trade.pte.trim`).
  Our own engine checks each waiting limit's opening part against margin and the position cap (flips too) when it fills
  (`engine.js execResting`, "Cancelled when it would fill: ..."). Market rows and the ticker carry the account's leverage
  (min(market, class cap), `levRow`). Engine restrictions per market (CLOSE_ONLY / FLATTEN / HALT on one instrument or all):
  `server/pte/restrict.js` (GET /v1/trading every 30 s while asked, at once after a general TRADING_MODE_SET; kv `pte.trading` when the
  engine does not answer) -> the market's status in the list, header and stream, and per-market refusals ("ETH-USD is close-only right
  now"). Tests `tools/qa/pte_tradfi.test.js`, `pte_proxy.test.js`, `pte_ingest.test.js`, `trade_engine.test.js`.
- **Personal risk controls** (owner, Dec 28 2026; design `docs/company/personal-risk.md`): our engine only (engine accounts show
  "not available"). Stricter than the firm rules only; tighten at once, loosen at the next 00:00 UTC (pending, cancellable). A hit
  cancels opening orders, (loss limit, profit lock) closes everything with a book walk within `maxSlipPct` like a stop, never at the
  mark (fill kind `personal`), and locks new exposure until 00:00 UTC; never a breach, a status change or a trade_events row. Lock Me
  Out (1 h, 4 h, until 00:00 UTC) can be extended, not shortened. Staff release (admin, risk; reason) only for a platform error.
  Trade 2: Risk Settings in the account menu and the rule meter, lock banner, Close Only ticket; the old page shows a note.
  Back Office › account: Personal Limits card and history; Account Tools › Release Personal Lock. Audit `trade.personal.*` on `T<id>`.
- **Trailing stop** (our engine only; `engine.js` header, columns `trail_*` on `trade_orders`): the position's one stop loss (type `sl`,
  whole position) whose trigger the price loop moves with each new best mark, by a price distance or 0.1-50 %, never back (one
  tightening UPDATE, no account lock). Optional activation price: it waits at its starting level until the mark reaches it. Set on a
  position (`POST /api/trade/tpsl { trail: { by: 'px'|'pct', value, activation? } }`, starts from the mark) or with an entry order
  (`POST /api/trade/order { trail }` instead of `sl`, starts from the first fill). Triggers on the mark and fills like a stop; newest
  stop loss wins as before; it cannot be moved by hand (set a new one). Engine (PTE) accounts: refused (`api.js noTrail`), hidden in
  Trade 2 (`caps.trailingStop`). Audit `trade.order.tpsl` (with `trail`) and `trade.order.trail_triggered`. Tests `tools/qa/trade_trailing.test.js`.
- **Take profit levels** (our engine only; `engine.js` header "tp levels", columns `leg_no`, `leg_pct`, `on_fill`): an entry order may send
  `tps: [{ px, pct }]` (up to 3, TP1 nearest, shares adding to 100 %) instead of `tp`, plus `beAfterTp1: true` and/or `trailAfterTp1: { by, value }`.
  Each level is a sized reduce-only `tp` leg re-sized on every entry fill (`sizeLegs`: share of min(filled, position + what the levels
  closed), the last takes the rest, never below what a leg closed, a filled level never reopened); adds don't grow them; the price loop caps
  every leg at the position. Newest wins: a later whole-position TP (dialog or an entry's own `tp`) cancels the levels (also the rest of
  one that started to fill); levels that become active cancel an older whole-position TP; levels of two orders stack. TP1's first fill moves
  the stop to break-even and/or a trailing stop in the same transaction, only ever tighter (`afterTp1`, audit `trade.order.after_tp1`,
  bell). Engine (PTE) accounts: refused (`api.js noTrail`), hidden in Trade 2 (`caps.tpLevels`). Tests `tools/qa/trade_brackets.test.js`.
- **Chase orders** (our engine only; `engine.js` header "chase", column `chase` on `trade_orders`): `POST /api/trade/order { type: 'chase',
  chase: { maxPct 0.1-10 (default 1), ttlSec 10-3600 (default 300) } }` is stored as a limit at the best bid (buy) / best ask (sell), never
  through the book or the quote (post-only: every fill is a maker fill at its own price). The price loop moves it to the new best when the
  book runs away from it (never away from the market), at most every `chaseMinMs` (500 ms, kv `trade.cfg`), one conditional UPDATE without
  the account lock; margin and the position cap are checked at placement at the furthest price a buy may chase to, and again at the fill.
  Past its max distance or its time limit (also while halted) the rest is cancelled with a bell and audit `trade.order.chase_end`. It cannot
  be modified (cancel and place a new one). Copy Trading copies it as a chase with the same limits (each follower follows the same book; the
  leader's moves are never copied one by one). Engine (PTE) accounts: refused (`api.js noTrail`), hidden in Trade 2 (`caps.chase`).
  Tests `tools/qa/trade_chase.test.js`, `trade_copy_fanout.test.js`.
- **Max slippage per market order** (our engine only): `slip` (percent, 0.1-10) narrows `maxSlipPct` for that order (walk, max at market,
  reasons), never wider than the engine's bound. Trade 2 shows "Est: x% | Max: y%" and saves the trader's own as `prefs.maxSlipPct`
  (sent only when below the bound). Copied with the order. Engine (PTE) accounts: refused.
- **Order panel figures** (`web/trade2/src/ticket/`): Buying Power (available x leverage), Est. Breach Price (`core/breach.js`
  `orderBreachPrice`, the positions table's Breach Price maths on the position after the order), Fees with the market class's taker /
  maker rates, 10/25/50/75/Max chips; Keep Size (`prefs.persistSize`) and Keep % Of Available Margin (`prefs.persistPct`, recomputed
  from the new available margin after the fill, also when the phone sheet reopens).
- **Audit:** `trade.account.open`, `trade.account.reset`, `trade.liquidated` in `audit`; every fill in `trade_fills` (UPDATE refused by trigger).
- **Idempotency:** each order carries the browser's `cid`; the same cid on one account returns the first order.

## Phase 2 (not built): prop accounts
- `trade_accounts.kind` `eval`/`funded`, `fs_account` = `accounts.id`, `rules` = snapshot from `server/rules.js`.
- `policy.forAccount(acct)`: `preOrder` (size caps, locks), `afterFill` / `onEquity` (drawdown, daily loss limit → `{ breach }`,
  which closes everything through `engine.liquidate(acctId, reason)`), all inside the engine's locked transaction.
- An account picker in the top bar (`#acct-slot`), and results handed to `rules.js` / `core.js` so the dashboard, emails and
  payouts see them. Checkout and plans stay on `checkout.`; the ticket's Get an Account already links there.

## How to check
- Lane: `http://trade.fundedsky.localhost:<port>/` signed out and with a trader cookie; both themes (`fs_theme`), 1440 and 390.
- `DATABASE_URL=postgres://postgres@localhost:5433/fs_<lane> node --test tools/qa/trade_engine.test.js`.
- The crawler starts on `trade.` for guests and traders.

## News and calendar sources
Rule: a source is listed only when its terms let us show it. News keeps title, source, link and published time; never article text
or pictures. **The terms and feed addresses below come from general knowledge: the build sandbox could not reach any of these sites
(Dec 29 2026), so LEG should read each notice and someone should open each feed before launch.**

| Source | Feed | Basis |
|---|---|---|
| Federal Reserve | `federalreserve.gov/feeds/press_all.xml` | US federal government work, public domain (17 U.S.C. 105); the Board asks to be cited |
| SEC | `sec.gov/news/pressreleases.rss` | US government work; SEC asks automated readers to identify themselves with a contact |
| CFTC | `cftc.gov/RSS/RSSGP/rssgp.xml` | US government work |
| BLS (news and release calendar) | `bls.gov/feed/bls_latest.rss`, `bls.gov/schedule/news_release/bls.ics` | US government work; BLS also asks for a contact from automated readers |
| BEA | `apps.bea.gov/rss/rss.xml` | US government work |
| EIA | `eia.gov/rss/todayinenergy.xml` | US government work |

Seals and agency logos are not covered and are not used.

**Left out:** CoinDesk, Cointelegraph, The Block, Decrypt (commercial publishers; their terms could not be read here and RSS terms
of this kind commonly limit commercial reuse: get written permission or a licensed news API), FinancialJuice and X / Twitter
(need a paid licence or API). After clearance a source is one row in `news.js SOURCES`.

**Calendar:** no free forecast / actual / previous provider with clear display rights is wired in. **A data source decision is
needed.** Today: the BLS release schedule (US only, dates and times; impact is our own grading, `econ.js IMPACT`) plus an owner
list in kv `trade.calendar` (no Back Office screen yet), for example
`{"events":[{"time":"2027-01-27T14:00:00-05:00","impact":"high","currency":"USD","country":"US","event":"FOMC Rate Decision","actual":"","forecast":"","previous":""}]}`.
The time needs a zone; an owner row with the same name on the same New York day replaces the BLS one. A licensed provider is one
more object in `econ.js PROVIDERS`.

**Running:** production polls by itself while the trade feed is on (news every 3 minutes per source, calendar every 6 hours,
failures back off to 1 hour). `FEEDS_OFF=1` stops it; `FEEDS_USER_AGENT` sets the name and contact we send. Elsewhere nothing is
fetched unless `FEEDS_FETCH=1` or `FEEDS_BASE=http://127.0.0.1:<port>` (a stand-in). Last answers are kept in kv `trade.news` and
`trade.calendar.bls`.

**Trading Hours:** CME (equity index futures), NYSE (with 04:00-20:00 extended), LSE, Euronext Paris, TSE, HKEX, ASX. Holidays and
early closes are computed by rule for US, London and Euronext; Tokyo, Hong Kong and Sydney have only New Year / Christmas
closures (the tab says so). One-off closures are never shown.

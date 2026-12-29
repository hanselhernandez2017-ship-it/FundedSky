# SkyX v2: Engine Adapter Contract

The trading UI in `web/trade2/` talks to **one object**, the engine adapter. Today that object is the mock engine
(`src/engine/mock/`), which runs in the browser on fake data. When the real engine is ready, its team writes an adapter
with the same methods (talking to their API or websocket) and loads it before the app as `window.FS_ENGINE`. Nothing else in
the UI changes. `src/engine/adapter.js` holds the constants, the refusal codes and `assertEngine()`, which checks an adapter at
boot.

## Ground rules
- Getters and actions return **Promises**.
- **Business refusals never throw.** An action resolves to `{ ok: false, code, message }`. The UI shows `message` to the
  trader as-is, so write it as one plain sentence. Only transport failures (no connection) reject.
- `subscribe(channel, params, cb)` returns an **unsubscribe function**. It calls `cb` with the current value soon after
  subscribing (a snapshot), then on every change. **Candles and trades are deltas**: `cb` gets only the changed bar or the
  new trades, so load history first with `getCandles` / `getTrades`.
- **Units.**
  - Times: ms since epoch (UTC). Exception: `candle.time` is **seconds** (bar open), the unit Lightweight Charts uses.
  - Money: USD (accounts are paid in USDC; prices are quoted in USD).
  - Sizes: the market's base unit (BTC, NVDA, oz…), always positive.
  - Rates: fractions (`0.0000125` = 0.00125%). Funding rates are **per hour** (`fundingIntervalH: 1`), as on the live platform.
- **Sides.** Orders and fills use `'buy' | 'sell'`. Positions use `'long' | 'short'`. One-way mode: one net position per
  market per account.
- **Ids are opaque strings.** Market ids look like `BTC-USD`. The UI never parses them, except to show the base (`market.base`).

## Object shape
```
info          { name, version, simulated: bool, defaultAccountId, defaultMarket }
capabilities  { orderTypes: ['market','limit','stop-market','stop-limit'], tif: ['gtc','ioc','post-only'],
                marginModes: ['cross','isolated'], triggerRefs: ['mark'], positionTpSl, orderTpSl, modifyOrder,
                reduceOnly, timeframes: ['1m','5m','15m','1h','4h','1d'], maxBookDepth, fundingIntervalH }
```
The UI hides a feature the adapter's `capabilities` leave out, for example isolated margin if `marginModes` is `['cross']`.

## Methods
| Group | Method | Returns |
|---|---|---|
| Lifecycle | `connect()` · `disconnect()` · `getStatus()` | `Status` |
| Session | `getSession()` | `{ signedIn, user: { initials, name } }` |
| Streams | `subscribe(channel, params, cb)` | unsubscribe function |
| Markets | `getMarkets()` · `getTickers()` · `getTicker(market)` | `Market[]` · `Ticker[]` · `Ticker` |
| Chart | `getCandles({ market, tf, limit = 500, before? })` | `Candle[]`, oldest first. `before` (seconds) pages back. |
| Book / tape | `getBook({ market, depth = 20, group = 0 })` · `getTrades({ market, limit = 50 })` | `Book` · `Trade[]` (newest first) |
| Accounts | `getAccounts()` · `getAccount(id)` | `Account[]` · `Account` |
| Account data | `getPositions(id)` · `getOpenOrders(id)` · `getOrderHistory(id, { limit })` · `getFills(id, { limit })` · `getFundingHistory(id, { limit })` | arrays, newest first |
| Trading | `placeOrder(OrderRequest)` | `{ ok, order, fills }` or refusal |
| | `cancelOrder({ accountId, orderId })` · `cancelAll({ accountId, market? })` | `{ ok }` / `{ ok, cancelled }` |
| | `modifyOrder({ accountId, orderId, size?, price?, triggerPrice? })` | like `placeOrder`. The mock replaces the order with a new id; a real engine may keep it. |
| | `closePosition({ accountId, market, size?, type = 'market', price? })` · `closeAll({ accountId })` | like `placeOrder` / `{ ok, results }` |
| | `getLeverage({ accountId, market })` · `setLeverage({ accountId, market, leverage, marginMode })` | `{ leverage, marginMode, max }` / `{ ok }` |
| | `setPositionTpSl({ accountId, market, tp?, sl?, trail? })` | `{ ok }`. `null` removes one; leaving it out keeps it. `trail: { by: 'px' \| 'pct', value, activation? }` sets a trailing stop as the stop loss (only when `capabilities.trailingStop`); Position.slTrail / Order.trail / Order.slTrail describe it (`{ by, value, activation, from, best, active }`). |
| | `placeOrder({ …, tps?, beAfterTp1?, trailAfterTp1? })` | Take profit levels (only when `capabilities.tpLevels`): `tps: [{ price, pct }]` (up to 3, TP1 nearest, the last share is the rest) instead of `tp`; Position.tps `[{ id, no, price, size, filled }]`, Order.leg `{ no, pct }`, Order.then `{ breakEven, trail }`, a resting entry's Order.tps `[{ no, price, pct }]`. |
| | `resetPractice({ accountId })` | `{ ok }`. Practice accounts only. |
| | Optional: `getPositioning(market)` | `{ market, funded, eval }`, each `{ enough: false }` or `{ enough: true, traders: { long, short }, notional: { long, short } \| null }`. Totals only; signed in only; nothing under 10 traders a side. The book's Info tab and Market Info show it. |
| | Optional: `getCaps(accountId)` | `{ marketId: usd \| null }`: the most one position may be worth (market list, Position Cap). |
| | Optional: `getSiteStatus()` | `{ system: 'ok' \| 'degraded' \| null, online: number \| null }` (desktop footer; `online` is null under 10). |

## Channels
| Channel | Params | `cb` receives | Mock cadence |
|---|---|---|---|
| `status` | none | `Status` | on change |
| `session` | none | `{ signedIn, user }` | on change |
| `tickers` | none | `Ticker[]` (all markets) | 300 ms |
| `ticker` | `{ market }` | `Ticker` | 100 ms |
| `candles` | `{ market, tf }` | `Candle` (the bar that changed, or a new bar) | 100 ms |
| `book` | `{ market, depth, group }` | `Book` | 100 ms (spec: at most 10/s) |
| `trades` | `{ market }` | `Trade[]` (only the new prints, newest first) | as they print (0.2–2 s) |
| `accounts` | none | `Account[]` | 300 ms |
| `account` | `{ accountId }` | `{ account, positions, orders }` | 300 ms and after every action |
| `events` | `{ accountId? }` | `Event` | as they happen |

## Types
**Status** `{ state: 'connecting'|'live'|'reconnecting'|'paused'|'down', since, reason, simulated }`

**Market**
```
{ id:'BTC-USD', base:'BTC', quote:'USD', name:'Bitcoin', category:'crypto'|'stocks'|'indices'|'metals'|'energy',
  tick:0.1, priceDecimals:1, sizeStep:0.0001, sizeDecimals:4, minNotional:10, maxLeverage:10,
  takerFee:0.00045, makerFee:0.00015, maintenanceRate:0.05, fundingIntervalH:1, hours:'24/7',
  status:'open'|'close-only'|'halted', statusReason }
```
**Ticker**
```
{ market, last, mark, index, open24h, change24h, change24hPct, high24h, low24h, volume24h (USD), openInterest (USD),
  funding (per hour), nextFundingAt (ms), status, statusReason, ts }
```
**Candle** `{ time (s), open, high, low, close, volume (base units) }`

**Book** `{ market, bids: [[price, size], …] (best first), asks: [[price, size], …] (best first), mid, spread, bookTick, ts }`.
With `group` > 0, levels are summed into buckets of that size (bids round down, asks round up).

**Trade** `{ id, market, price, size, side (taker side), time }`

**Account**
```
{ id, label, kind:'practice'|'evaluation'|'funded', program, phase:'1-step'|'2-step-1'|'2-step-2'|null,
  startBalance, balance (closed), equity (balance + unrealized), unrealizedPnl, marginUsed, orderMargin,
  maintenanceMargin, available, todayPnl (equity − equity at 00:00 UTC), dayStartEquity,
  status:'active'|'halted'|'close-only'|'payout-review'|'breached'|'passed', statusReason,
  canOpen, canClose, positionsCount, ordersCount, leverageCap, tradingDays, minTradingDays|null, currency:'USD', createdAt,
  rules: null (practice) | {
    dailyLoss:    { limit, used, left, floor, resetsAt (next 00:00 UTC) },
    maxLoss:      { limit, used, left, floor, type:'static'|'trailing' },
    profitTarget: { target, progress, left } | null (funded)
  } }
```
Rule meaning, as the live engine does it (`server/trade/engine.js`, `rules.perpsCheck`):
- **Daily Loss** is measured from the day's starting equity: the higher of balance and equity at 00:00 UTC
  (`floor = dayStartEquity − limit`). Equity at or below the floor **breaches** the account. A daily-loss breach fails or closes
  the account (`server/rules.js` dllMode 'breach'), in the mock as on live.
- **Max Loss** `type: 'static'` (evaluations): `floor = startBalance − limit`. `type: 'trailing'` (funded): the floor follows
  the highest closed balance, `floor = min(startBalance, highestBalance − limit)`, so it stops at the starting balance.
  `used = floor + limit − equity`.
- **Profit Target** is met on the closed balance with no open positions. The account becomes `passed` and read only.

Status effects:
| Status | Trading |
|---|---|
| `active` | Everything is allowed. |
| `close-only`, `payout-review` | Only orders that reduce or close a position. |
| `halted` | No new orders. Cancels still work. |
| `breached`, `passed` | Read only. |

The market `status` works the same way per market: `close-only`, or `halted` (no new orders, and no fills or triggers on that
market).

**OrderRequest**
```
{ accountId, market, side:'buy'|'sell', type:'market'|'limit'|'stop-market'|'stop-limit', size,
  price? (limit / stop-limit), triggerPrice? (stop types, on mark), tif?:'gtc'|'ioc'|'post-only' (limit),
  reduceOnly?, tp?, sl? (trigger prices; become the position's TP / SL when the order fills),
  leverage?, marginMode?:'cross'|'isolated', clientId? (idempotency key) }
```
**Order**
```
{ id, clientId, accountId, market, side, type ('take-profit'|'stop-loss' for position TP / SL rows), size, filled, price,
  triggerPrice, tif, reduceOnly, tp, sl, wholePosition? (position TP / SL), triggered,
  status:'open'|'partially-filled'|'filled'|'cancelled'|'rejected'|'replaced', reason, avgFillPrice, createdAt, updatedAt }
```
Position TP / SL appear in `getOpenOrders` as rows with ids `tp:<market>` / `sl:<market>`. Cancelling or modifying those ids
changes the position's TP / SL.

**Position**
```
{ accountId, market, side:'long'|'short', size, entryPrice, markPrice, notional, leverage, marginMode, margin,
  maintenanceMargin, unrealizedPnl, roe (uPnL ÷ initial margin), liqPrice|null, tp, sl, fundingPaid, openedAt }
```
**Fill**
```
{ id, orderId, accountId, market, side, price, size, fee, liquidity:'maker'|'taker', realizedPnl,
  direction:'Open Long'|'Close Long'|'Open Short'|'Close Short',
  kind:'order'|'take-profit'|'stop-loss'|'liquidation'|'breach', time,
  entryPrice?, closedSize?, leverage? (closing fills only) }
```
`entryPrice`, `closedSize` and `leverage` are optional, on closing fills: the average entry of the position that was closed,
how much of it this fill closed (less than `size` when the fill also opened the other side) and its leverage. The share card
shows ROE from them; without `leverage` it shows the unleveraged price return.
`liquidity` is `'taker'` for market orders, limits that cross the book, IOC limits, and a **stop limit that is marketable when
it triggers** (that part fills at once as taker, up to its limit price). It is `'maker'` only for a resting limit that the book
crosses later, including the unfilled rest of a triggered stop limit. The fee follows it (taker 0.045%, maker 0.015%).
**Funding** `{ id, accountId, market, rate, positionSize, side, payment (+ received, − paid), time }`

**Event** `{ type:'fill'|'order'|'funding'|'liquidation'|'rule'|'status'|'notice', level? ('warn'|'breach'|'pass' for rule), accountId, market?, message?, data?, time }`

**Refusal codes** (`ERR` in `adapter.js`): `NOT_SIGNED_IN ACCOUNT_READ_ONLY ACCOUNT_HALTED CLOSE_ONLY MARKET_HALTED MARKET_CLOSED
INSUFFICIENT_MARGIN MIN_SIZE MIN_NOTIONAL BAD_PRICE BAD_TRIGGER BAD_TPSL LEVERAGE_TOO_HIGH REDUCE_ONLY POST_ONLY_WOULD_TAKE
NO_LIQUIDITY UNKNOWN_ORDER UNKNOWN_MARKET UNKNOWN_ACCOUNT NOT_SUPPORTED RATE_LIMIT`

## How the mock behaves (the reference the real engine replaces)
- **Markets:** 32 markets: 14 crypto, 7 stocks, 4 indices, 4 metals, 3 energy (`mock/markets.js`). Prices are sample starting
  points. Leverage follows the live classes. `?demo=1` adds a long-name market and a 7-digit-price market.
- **Feed** (`mock/feed.js`):
  - Seeded random walk with occasional jumps. Sample history uses mild volatility clusters plus a slow trend term, so the
    chart reads like a market rather than noise.
  - The tape starts with 40 seeded prints per market (also with `?freeze=1`, where no tick runs).
  - The book is rebuilt every 100 ms around the mid. Prints come every 0.2–2 s.
  - Candles for 1m–1D: generated history ending at the current price, then built live from the prints.
  - Each market has one 15m base history. 1h, 4h and 1d are built from it, and 1m and 5m are split out of it, so a price at a
    time is on the chart at every timeframe. 4h and 1d bars older than 48 days are generated on their own.
  - The history is pinned through the sample positions' entry prices.
- **Matching** (`mock/ledger.js`):
  - Market orders walk the book and fill after 300 ms. The rest is cancelled beyond 5% slippage.
  - A limit that crosses the book takes liquidity. A resting limit fills as maker when the book crosses it, partially (up to
    60% of the touch level each tick).
  - Stops trigger on mark. TP / SL trigger on mark and close the whole position.
  - A stop limit that is marketable when it triggers fills at once as taker (up to its limit price); the rest waits as maker.
    A limit with IOC is always taker. Money in refusal messages is formatted (`core/format.js` `usd`).
  - Fees: 0.045% taker, 0.015% maker.
  - Margin:
    - Cross: initial margin = notional ÷ leverage; maintenance = notional × 0.5 ÷ max leverage.
    - Isolated: margin is fixed at entry.
  - Liquidation: all positions when cross equity ≤ maintenance; a single position for isolated.
  - Rules are checked every tick. Funding is paid every hour, on the hour. The day rolls at 00:00 UTC.
- **Sample accounts** (`mock/seed.js`): Practice, Classic 1-Step 50K (BTC long with TP and SL, ETH short, SOL long, a resting
  BTC Buy Limit), 2-Step 100K Phase 2 (84% of Daily Loss used), Funded 50K, Funded 25K (payout review), a breached account
  and a passed account. All sample data.
- **Sample history** (`mock/history.js`): every seeded account has closed trades (about four weeks; the Practice account
  about one), with fills, orders and funding, from the seeded generator.
  - Fill prices come from the candle history at their times.
  - For each account, realized PnL − fees + funding = balance − starting balance. Trading days, the trailing Max Loss peak and
    the day's starting equity follow from the same records, and the history does not break a rule before the account's status
    says it did.
  - `resetPractice` clears the account's fills, orders and funding along with the balance.
  - `debug.equityHistory(accountId)` returns `[[ms, equity, balance], …]` (hourly plus every record, last point live). It is
    under `debug` and is **not** the adapter's optional `getEquityHistory`: the UI takes that method to mean real history and
    drops its Sample label.
- **Mock-only `engine.debug`:** `pause resume step setPrice fundingNow dayRollNow setAccountStatus setMarketStatus
  setFeedStatus setSession scenario faults now equityHistory`. The real adapter has no `debug`.

## Writing the real adapter
1. Implement every method in `METHODS` (`adapter.js`) and the channels above. Keep the field names; add fields freely.
2. Load it before the app: `<script src="engine-adapter.js"></script>` that sets `window.FS_ENGINE = { … }`.
3. Check it with `assertEngine(window.FS_ENGINE)` (the app does this at boot and shows an error if anything is missing).
4. Map the engine's own refusals to the `ERR` codes, with a trader-readable `message`.
5. Every money check, rule check and permission check stays on the engine side. The UI only displays and asks.

## Optional Methods For The Trading Tools
The UI checks each one before using it; the mock has none.

| Method | Returns | Used by |
|---|---|---|
| `ping()` | round trip to the server in ms, or null | status bar latency |
| `feedAge()` | ms since the last stream event, or null | status bar "Delayed" |
| `getHotkeys()` | `{ actionId: binding }` saved for the signed-in trader, or null signed out | keyboard shortcuts |
| `saveHotkeys(map)` | true when saved | keyboard shortcuts |

`getOrderHistory`, `getFills` and `getFundingHistory` may also be given `since` (ms): the adapter can stop reading older pages
once it has reached that time (CSV export). An adapter may ignore it.

`getPositions` and `getOpenOrders` may be given `{ fresh: true }` (Flatten All): the answer must come from a read made after the
call, not from a cache. An adapter without a cache ignores it.

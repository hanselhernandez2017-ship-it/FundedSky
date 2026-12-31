# Fake Paper Trading Engine

A local stand-in for the engine's v1 API, for tests only. State is in memory and lost on exit. It listens on 127.0.0.1 only.

```bash
node tools/dev/pte-fake/server.js --port 8790
# options: --delay 100 (ms before orders act; 0 = next tick)  --walk 0 (ms between random price steps; 0 = off)
#          --seed 1  --key pte_test_key  --secret pte_test_secret  --tenant fake-tenant  --ws-connections 20 (per subject)
node tools/dev/pte-fake/stream-test.js   # WebSocket, webhooks and market data, with a stand-in state
```

Point the app at it with `PTE_BASE=http://127.0.0.1:8790`. In a test, `require('./server').start({port: 0, delayMs: 0})`
resolves to `{server, state, stream, hooks, market, port, url, stop}`.
`wsLimits: {accounts, markets, candles, perSubject}` changes the WebSocket limits (defaults 200, 100, 50 and 20 connections per
subject, the engine's defaults). `node tools/dev/pte-scale-sim.js` measures our stream and REST use with 5,000 accounts.

| File | Serves |
|---|---|
| `state.js` | accounts, orders, rules, payouts, tokens, journal |
| `rest.js` | the v1 REST paths and the `/_fake/*` controls below |
| `market.js` | book, ticker, trades, candles |
| `ws.js` | `/v1/ws`, `/_fake/gap`, `/_fake/ws-error` |
| `reports.js` | `effectiveConfig`, `/stats`, `/daily`, `/rules/history`, `/_fake/rules` |
| `rulecmd.js` | `POST /v1/accounts/{id}/rules` and `/rules/preview`: versions, the one scheduled change, pause / resume, market halts |
| `hooks.js` | `/v1/webhook*`, `/_fake/webhook`, `/_fake/webhook/replay`, `/_fake/webhook/general` |

Webhooks carry lifecycle, rule (`RULE_*`, `RULES_*`), payout, balance, trading control and personal limit events, plus `DAY_ROLLED` only after
`PUT /v1/webhook {"url": ..., "dayRolled": true}` (off at first; omitting it keeps the setting; other fields are refused).

## Test controls (POST, JSON, no auth)

| Path | Body |
|---|---|
| `/_fake/mark` | `{instrumentId, price}`: move the mark; triggers orders and rule checks |
| `/_fake/walk` | `{steps}`: seeded random walk |
| `/_fake/depth` | `{instrumentId, qty}`: cap each fill (partial fill, remainder canceled); `null` removes it |
| `/_fake/oi` | `{instrumentId, usd, status?}`: the ticker's open interest (`LIVE` by default; `STALE`, `MISSING`). None set: `MISSING` |
| `/_fake/terms` | `{instrumentId, maxLeverage?, makerFeeRate?, takerFeeRate?, thinMarket?, omit?}` overrides one row of `trading-terms`; `{off: true}` makes the route 404 |
| `/_fake/feed` | `{instrumentId, feedState}`: `LIVE`, `STALE`, `HALTED`, ... |
| `/_fake/roll` | `{accountId?}`: day roll (all active accounts without an id). There is no automatic roll |
| `/_fake/funding` | `{instrumentId, rate, accountId?}` |
| `/_fake/halt` | `{mode?, reason?, instrumentId?}`: operator control; `mode: "OPEN"` lifts it |
| `/_fake/rules` | `{accountId, type?, action?, reason?, actor?, config?, code?}`: add a rule change to the history (`RULES_APPLIED` with `config` also changes the terms) |
| `/_fake/flag` | `{detector?, accounts?, score?}`: new risk flag |
| `/_fake/risk` | `{mode}`: `"null"` sends `risk: null` on account reads and no `risk` on new events (an older account); `"v1"` (default) puts the snapshot back |
| `/_fake/expire` | `{subject?}`: expire tokens. Open sockets are closed only when no subject is given |
| `/_fake/next` | `{status, method?, path?, commit?, code?, retryAfter?}`: one fault for the next matching REST request (not market data or webhooks). `status` is 202, 429, 500 or `"drop"`. `commit:false` means the command never ran; the default runs it and then fails the reply |
| `/_fake/service` | `{mode}`: `"gateway"` answers like production on Dec 28 (`/health` 404, `/ready` a plain-text 200), `"down"` both 503, anything else JSON 200 |
| `/_fake/webhook/general` | `{tenant?, accountId?, mode?, instrumentId?, sequence?}`: one general `TRADING_MODE_SET` delivery (webhook only). `tenant`: `"omit"` (default, as production sent them), `"null"`, `"other"`, `"same"` |
| `/_fake/volume` | `{instrumentId, volumeUsd}`: 24h USD volume for `POST /v1/trading-profiles/resolve` (default 50,000,000); `volumeUsd: null` = no fresh candles (thin); omit `volumeUsd` to restore the default |
| `/_fake/event` | `{accountId, type, data?, risk?, sequence?}`: one event of any type as given, into the account's journal (stream, REST, webhook as usual); `sequence: 0` sends a platform item outside the journal |
| `/_fake/reset` | wipe accounts, tokens and prices; sockets are closed. Webhook settings stay |

## What `state.js` gives the other files

`on('event', fn(event))` after each append (`sequence` 0 = platform item), `events(accountId)` (journal or `null`),
`account(accountId)` (or `null`), `auth(token)` (claims or `null`), `tenantId`, `instruments` (array), `mark(id)`, `feedState(id)`.

## Where the fake assumes what the guide does not say

Do not treat these as facts about the real engine:

- Daily loss line = higher of balance and equity at the last roll, minus `dailyLossRate * limitBase`. Touching it breaches.
- Balance adjustments (guide "Balance adjustments", "Closed balance drawdown"): `KEEP_LIMITS` and `SCALE_LIMITS` are capital changes:
  `initialBalance`, the profit baseline, the peaks and the attained floor move with the amount (`SCALE_LIMITS` also `limitBase`; a
  narrower limit can raise the floor, never lower it). `COUNT_AS_PROFIT` moves only the balance (profit), never `initialBalance`, the
  peaks or the floor. Every mode moves the day's opening value (never daily P&L). A reversal (`reverses`) uses the original's amount and
  mode, once. Debits are refused with `TRADING_HALTED` under a HALT control, `INSUFFICIENT_MARGIN` when equity after it would not cover
  the margin in use, and on `CLOSED_BALANCE_TRAILING` with `INVALID_ADJUSTMENT` when a position's feed is not `LIVE` or equity after it
  would not be strictly above the floor. A refused adjustment id is not kept (it can be sent again).
- `TRAILING` follows peak equity, `EOD_TRAILING` the balance at the roll. `CLOSED_BALANCE_TRAILING`: floor = `min(initialBalance,
  max(previous floor, peak - limit))`, the limit being `maxDrawdownAmount` or `maxDrawdownRate * limitBase`; the peak is the balance
  after a fill that reduces a position. Breach rule `CLOSED_BALANCE_DRAWDOWN`.
- `risk` (v1 snapshot) is on every account read and every event. `peakEquity` is the highest equity seen at a rule check;
  `historyComplete` is always true; `trailingLocked` is null on a static line.
- An approved payout does not count towards the daily loss.
- Orders during `PAYOUT_REVIEW` are refused with `ACCOUNT_LOCKED`.
- Prices: bid and ask are one tick either side of the mark; a resting limit fills when the mark passes through it.
- Money is rounded to 8 decimals using floating point. Maintenance margin is 0.5 %.
- Instrument logos: each built-in instrument has `iconUrl` as a path on the engine, `/v1/instruments/<id>/icon` (the real engine
  sends `iconUrl` as a relative path; its exact shape is not in the spec). That path needs a token like any v1 read and answers a
  coloured disc with the symbol (SVG). `/static/icons/<SYM>.svg` answers the same with no token. `state.iconReads` records
  `{ path, auth }` for each icon request. `/_fake/instrument` passes `iconUrl` (or another logo field) through as given.
- Platform API v1 (Dec 31 2026): `AccountConfig` takes the v1 keys and `purchaseId` (one account per purchase and phase, else 409
  `ALREADY_EXISTS`). Checked: enums, `MARK` needs `stalePriceGuard`, `EVALUATION_V1` needs `maxLeverage` 10 and `thinInstrumentIds`,
  threshold and snapshot together, `orderPolicy` ranges, `CLOSED_BALANCE_TRAILING` needs a limit and no `trailingLockProfit`. The real
  gateway checks more.
- `EVALUATION_V1` fees and leverage come from `evaluation-v1.csv` next to this file (the engine team's table, read here and never from
  `server/`): fee by fee group unless `feePolicy.markets` overrides it; cap = min(account, CSV instrument max, program group, and
  `thinMaxLeverage` on a market in either thin list). `GET /v1/accounts/{id}/trading-terms` reports both.
- `effectiveConfig` is the active terms (`a.current`, kept apart from `config`, the original terms) with the guide's defaults
  expanded; blocks not sent are null. `config` stays the terms at creation once a rule change has replaced them.
- Rule changes (`rulecmd.js`; `/rules/preview` takes the same body and changes nothing): `rulesVersion` starts at 1 and each accepted
  action, and the decision on a scheduled change, adds 1. `APPLY_NOW` / `NEXT_DAY` (one pending change, applied or rejected with
  `automatic: true` just before `DAY_ROLLED`, so only on `/_fake/roll`), `CANCEL_CHANGE`, `PAUSE_TRADING` / `RESUME_TRADING` (orders
  refused `TRADING_PAUSED`; open orders cancelled except a reduce-only stop on an open position). A market with
  `orderPolicy.markets[].halted` refuses every order in it (`TRADING_HALTED`) and its orders are cancelled `account_market_halt`.
  Refused: 409 `RULES_VERSION_CONFLICT`, `RULES_PENDING`, `RULES_NOT_FOUND`, `RULES_REQUEST_CONFLICT` (the id with another body);
  422 `RULES_NOT_APPLICABLE` (not ACTIVE, an operator's change, open orders unless only halts change, open positions unless only loss
  thresholds / targets / minimum days / daily loss action change, a static max loss or daily limit already reached). An ordinary
  refusal is a sequence-0 `RULES_REJECTED` and leaves the version; an identical retry is a sequence-0 `RULES_REPLAYED` (a refused one
  gets its error again). The real engine checks more (history, migrateTerms, fresh prices, payouts).
- Advanced orders (`STOP_LIMIT`, `TRAILING_STOP`, `CHASE`, `takeProfits`, `POST /leverage`) need `advancedTrading`; a refusal is
  `INVALID_ORDER`. `takeProfits` needs a `stopLossPrice`; its legs are `<group>:sl`, `<group>:tp1..3` with `ocoGroup` the group (the
  guide does not name them). A chase follows the book on each mark move (`intervalMs` and `stepTicks` are not applied) and holds at
  `priceLimit` until `durationMs` ends. With `orderPolicy`, open entries reserve a place for each protective leg.
- `DAY_ROLLED.data.previousDay` (daily totals version 2) is summed from the journal since the last roll; `payoutDebits` uses
  `PAYOUT_APPROVED.amount`.
- Not modelled: payout `winningDays` and `consistencyRate`, `shortHold`, news, inactivity, rate limits, `flatByMinute`,
  `weekdaysOnly`, `maxDepthShare`, stats and daily reports.

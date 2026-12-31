# Fake Paper Trading Engine

A local stand-in for the engine's v1 API, for tests only. State is in memory and lost on exit. It listens on 127.0.0.1 only.

```bash
node tools/dev/pte-fake/server.js --port 8790
# options: --delay 100 (ms before orders act; 0 = next tick)  --walk 0 (ms between random price steps; 0 = off)
#          --seed 1  --key pte_test_key  --secret pte_test_secret  --tenant fake-tenant
node tools/dev/pte-fake/stream-test.js   # WebSocket, webhooks and market data, with a stand-in state
```

Point the app at it with `PTE_BASE=http://127.0.0.1:8790`. In a test, `require('./server').start({port: 0, delayMs: 0})`
resolves to `{server, state, stream, hooks, market, port, url, stop}`.

| File | Serves |
|---|---|
| `state.js` | accounts, orders, rules, payouts, tokens, journal |
| `rest.js` | the v1 REST paths and the `/_fake/*` controls below |
| `market.js` | book, ticker, trades, candles |
| `ws.js` | `/v1/ws`, `/_fake/gap`, `/_fake/ws-error` |
| `hooks.js` | `/v1/webhook*`, `/_fake/webhook`, `/_fake/webhook/replay`, `/_fake/webhook/general` |

Webhooks carry lifecycle, rule (`RULE_*`, `RULES_*`), payout, balance, trading control and personal limit events, plus `DAY_ROLLED` only after
`PUT /v1/webhook {"url": ..., "dayRolled": true}` (off at first; omitting it keeps the setting; other fields are refused).

## Test controls (POST, JSON, no auth)

| Path | Body |
|---|---|
| `/_fake/mark` | `{instrumentId, price}`: move the mark; triggers orders and rule checks |
| `/_fake/walk` | `{steps}`: seeded random walk |
| `/_fake/depth` | `{instrumentId, qty}`: cap each fill (partial fill, remainder canceled); `null` removes it |
| `/_fake/feed` | `{instrumentId, feedState}`: `LIVE`, `STALE`, `HALTED`, ... |
| `/_fake/roll` | `{accountId?}`: day roll (all active accounts without an id). There is no automatic roll |
| `/_fake/funding` | `{instrumentId, rate, accountId?}` |
| `/_fake/halt` | `{mode?, reason?, instrumentId?}`: operator control; `mode: "OPEN"` lifts it |
| `/_fake/flag` | `{detector?, accounts?, score?}`: new risk flag |
| `/_fake/expire` | `{subject?}`: expire tokens. Open sockets are closed only when no subject is given |
| `/_fake/next` | `{status, method?, path?, commit?, code?, retryAfter?}`: one fault for the next matching REST request (not market data or webhooks). `status` is 202, 429, 500 or `"drop"`. `commit:false` means the command never ran; the default runs it and then fails the reply |
| `/_fake/service` | `{mode}`: `"gateway"` answers like production on Dec 28 (`/health` 404, `/ready` a plain-text 200), `"down"` both 503, anything else JSON 200 |
| `/_fake/webhook/general` | `{tenant?, accountId?, mode?, instrumentId?, sequence?}`: one general `TRADING_MODE_SET` delivery (webhook only). `tenant`: `"omit"` (default, as production sent them), `"null"`, `"other"`, `"same"` |
| `/_fake/event` | `{accountId, type, data?, risk?, sequence?}`: one event of any type as given, into the account's journal (stream, REST, webhook as usual); `sequence: 0` sends a platform item outside the journal |
| `/_fake/reset` | wipe accounts, tokens and prices; sockets are closed. Webhook settings stay |

## What `state.js` gives the other files

`on('event', fn(event))` after each append (`sequence` 0 = platform item), `events(accountId)` (journal or `null`),
`account(accountId)` (or `null`), `auth(token)` (claims or `null`), `tenantId`, `instruments` (array), `mark(id)`, `feedState(id)`.

## Where the fake assumes what the guide does not say

Do not treat these as facts about the real engine:

- Daily loss line = higher of balance and equity at the last roll, minus `dailyLossRate * limitBase`. Touching it breaches.
- `TRAILING` follows peak equity, `EOD_TRAILING` the balance at the roll.
- An approved payout does not count towards the daily loss.
- Orders during `PAYOUT_REVIEW` are refused with `ACCOUNT_LOCKED`.
- Prices: bid and ask are one tick either side of the mark; a resting limit fills when the mark passes through it.
- Money is rounded to 8 decimals using floating point. Maintenance margin is 0.5 %.
- Instrument logos: each built-in instrument has `iconUrl` as a path on the engine, `/v1/instruments/<id>/icon` (the real engine
  sends `iconUrl` as a relative path; its exact shape is not in the spec). That path needs a token like any v1 read and answers a
  coloured disc with the symbol (SVG). `/static/icons/<SYM>.svg` answers the same with no token. `state.iconReads` records
  `{ path, auth }` for each icon request. `/_fake/instrument` passes `iconUrl` (or another logo field) through as given.
- `DAY_ROLLED.data.previousDay` (daily totals version 2) is summed from the journal since the last roll; `payoutDebits` uses
  `PAYOUT_APPROVED.amount`.
- Not modelled: payout `winningDays` and `consistencyRate`, `shortHold`, news, inactivity, rate limits, `flatByMinute`,
  `weekdaysOnly`, `maxDepthShare`, stats and daily reports.

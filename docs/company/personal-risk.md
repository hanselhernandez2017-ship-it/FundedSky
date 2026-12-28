# SkyX Personal Risk Controls: proposed rules (RISK, 2026-12-28)
Design proposal only, read from code. Nothing built or changed. No historical effect is measured: the controls are opt-in (no
account would have breached, passed or been paid differently unless a trader had switched one on), and local data is mock.

## 0. Recommendation
**v1 (4 controls):** (1) Personal Daily Loss Limit with auto-flatten, (2) Daily Profit Lock, (3) Lock Me Out, (4) Max Trades Per Day.
**Next:** max position size per market, symbol block list. **Later:** max loss per trade, cooldown after N losses, trading hours.

## 1. What exists today
- **Firm rules (perps), server side:** static or trailing max loss, daily loss (a BREACH, equity <= day start - limit; day start =
  higher of balance and equity at 00:00 UTC), leverage caps, open-interest cap, market close-only/halt, max 50 open orders
  (`server/rules.js` perpsCheck, `server/trade/engine.js` judge, `server/trade/policy.js`).
- **Trader settings:** One-Click Max Order, rule meter, "Max Size Inside Limits", stop-risk warning. These warn or ask for a
  confirm in the browser (localStorage); none is a server limit.
- **No** personal loss limit, profit lock, lockout, trade cap, symbol block or hours window in engine.js, server/pte or Trade 2.

## 2. Common rules (all controls)
- **Only stricter.** Effective limit = the tighter of firm and personal. Firm checks run first. A staff override that becomes
  tighter than the personal value simply wins. A personal setting never changes rulesFor, lines, targets or payouts.
- **A personal hit is never a breach.** No phase change, no breach_reason, no breach email or count. It is its own state, NOT
  `trade_accounts.status='paused'` (that means staff pause). Firm rules still judge the equity that results from the closing fills.
- **Tighten at once; loosen or remove at the next 00:00 UTC.** A pending change is shown and can be cancelled. If a tighter value
  is already exceeded, the confirm says positions close now.
- **While locked:** cancels, reduce-only, closes and TP/SL always work. Nothing that adds or flips exposure is accepted, placed,
  modified or filled from a resting order.
- **Reset:** 00:00 UTC (same as the firm day). Settings persist; the hit and counters clear. Limits are re-checked at the roll: a
  losing position carried over still counts (day start = the higher of balance and equity).
- **Scope:** per trading account. Practice included. Off by default. Not copied to a new phase or funded account (prompt instead).
- **No early release**, by the trader or on request to Support.

## 3. v1 controls
### 3.1 Personal Daily Loss Limit
- Set: dollars (show % too), below the firm daily limit; suggest a ceiling of 90% of it so fees and slippage have room. Without a
  firm daily limit, below the room to max loss. UI shows both lines; if max loss is nearer, say the firm line comes first.
- Trigger: equity <= day start equity - personal limit, checked on every price, fill and funding, same base as the firm rule.
- Action: cancel all orders, close all positions, lock new exposure until 00:00 UTC.
- Edges: a gap or slippage can pass the personal line and even the firm line: then the firm breach applies (not a guaranteed stop).
  Market halted or price stale: lock at once, close when the price returns. Partial liquidity: stay locked, retry the rest.

### 3.2 Daily Profit Lock
- Set: dollar day profit (equity - day start equity). Choose at set-up: Close Positions And Lock (default) or Stop New Trades Only.
- Trigger is on equity, so realized profit after fees can end below the number. Say so.
- Note: it can help a trader stay under the 40% best-day payout rule. That is legitimate. It does not change the rule and is no
  promise that a day counts: warn if the value is below the profitable-day minimum (0.5% of size).

### 3.3 Lock Me Out
- Set: 1 h, 4 h, or until 00:00 UTC; later 1 to 7 days. Starts at once. Strong two-step confirm. Cannot be shortened or cancelled;
  extending is allowed. A timed lock is not cleared by the 00:00 reset.
- Default: cancel non-reduce-only orders, keep positions close-only with TP/SL. Option: "Also Close My Positions".
- Does not pause the daily or max loss rules, funding, liquidation, or any inactivity clock. Open positions can still breach.

### 3.4 Max Trades Per Day
- Set: whole number. A trade = one order that adds or flips exposure and fills at least partly (partial fills count once; adds
  count; closes, TP/SL and rejected orders do not). `trade_days.trades` counts fills, so it cannot be reused.
- Action at the limit: cancel resting non-reduce-only orders, lock new exposure. No flatten.
- Edge: resting orders that could fill past the limit are cancelled in the same transaction as the last counted fill.

## 4. Later controls
| Control | Rule | Positions when hit | Note |
|---|---|---|---|
| Max position size per market | Cap in USD, applied with the OI and leverage caps, smallest wins; includes resting orders | None closed; only refuse adds | Already-larger positions may only shrink. Next after v1 |
| Symbol block list | Block new exposure per market; unblock next 00:00 UTC | Existing one stays, close-only; cancel its opening orders | Next after v1 |
| Max loss per trade | Close that market when position PnL <= -X | Flatten that market | Adds/partial closes need a precise "trade" definition. Until then require or prefill a stop |
| Cooldown after N losses | A loss = position closed flat with net PnL after fees < 0; N in a row gives 15 min to rest of day | Close-only | Splitting closes must not add or dodge counts |
| Cooldown after a personal hit | Optional extra days of lock | As the hit | A firm breach already ends the account: no cooldown to design |
| Trading hours window | UTC start-end and weekdays | Close-only outside; option to flatten at end | Daylight saving: show UTC and local |

## 5. Abuse and edge cases
- **Free guaranteed stop (most important).** The existing `closeAll` (breach and pass) fills at MARK with a taker fee and no book
  slippage. If personal flatten reuses it, traders get an exit better than a real stop. Personal flatten must walk the book like a
  market order. Add it to the reviewer checklist.
- **Dodging minimum days / consistency:** a lock only removes trading; it creates no day and excludes none. Perps evaluations have
  min days 0 and no consistency rule; funded payouts need 3 profitable days and best day <= 40%. Those stay computed as now.
- **Farming profitable days** with a small profit lock: already possible by hand. The day's result counts as today, no more.
- **Loosening just before 00:00:** allowed under "next reset". Alternative: require 12 h notice (owner question).
- **Another account:** a lock on one account does not stop another. Offer "Lock All My Accounts" for Lock Me Out.
- **Payout, staff pause, market close-only:** stack; the strictest applies and each lifts only itself.
- **Practice reset** must not clear an active lock. **Staff reinstate** leaves personal settings in place.
- **Races:** one gate inside the account lock, used by placeOrder, modifyOrder and execResting; the price check also has to be in the
  fast path (`checkLiqFast` / `propLooksBroken`), or the limit only fires on the next fill. New event kinds must be checked against
  the bridge hooks so none is read as a breach.

## 6. Back Office and audit
- Users > trading account: read-only "Personal Limits" card (current, pending, active lock and its end) and history. Risk queue and
  alerts unchanged; a hit is not a risk flag.
- Support sees the same so it can answer "why can't I trade". The refusal message names the personal limit, not FundedSky.
- Staff release: only for a proven platform error, Risk or admin, reason required, audited. Not for changes of mind.
- Audit and account events: set, tightened, loosen requested, loosen applied, hit (equity, line, day start, positions closed with
  prices), lock ended, staff release. Server time UTC.

## 7. External engine (PTE) support
From `/tmp/team/pte/integration.en.md` and openapi. Account rules are immutable, so no per-trader personal limit can be set on the
engine. It offers one account mode: OPEN / CLOSE_ONLY / FLATTEN. All enforcement is ours, in the proxy (`server/pte/tradeapi.js`),
which is the only route to the engine.
| Control | PTE | How / limit |
|---|---|---|
| Daily loss limit, profit lock | Partial | We watch equity and send FLATTEN. Delayed by webhook/poll, not tick-exact. No native personal trigger |
| Lock Me Out | Yes | Proxy gate + cancel resting opening orders (or CLOSE_ONLY) |
| Max trades | Partial | Proxy gate; fills arrive asynchronously, so resting or in-flight orders can exceed the count |
| Position size, symbol block, hours | Yes | Proxy gate; cancel resting orders when the rule starts |
| Max loss per trade | Partial | Watch position PnL, send a reduce-only market order |
- **Must fix before using the mode:** it is one slot, already used by staff pause and payout holds. "OPEN" after a personal reset
  could lift a staff pause. Compose one effective mode from all reasons. `server/pte/ingest.js` also turns CLOSE_ONLY/FLATTEN into
  "paused / Under review" (only reasons starting "payout" are excepted); personal needs the same exception.
- **Ask the engine team:** does FLATTEN cancel resting orders; do its fills walk the book; any breach side effect; delay; and can
  they offer a mutable per-account personal limit.
- v1 suggestion: ship on FundedSky Trade first; on engine accounts show "Not Available On This Account" until the above is answered.

## 8. Questions for LEG (Terms and UI wording)
1. Wording that limits are a self-help tool, not a guaranteed stop: gaps, slippage, outages and delay can cause a larger loss or a
   breach, with no refund or reinstatement for that.
2. Wording that a lock cannot be undone, including by Support, and that the fee and account terms (inactivity) still run.
3. Liability if a personal flatten fails or fires wrongly through our fault: what remedy do we state?
4. Do the Terms need a clause authorising us to close positions on the trader's standing instruction?
5. Any claim limits for marketing ("protects your account" should not be used unless LEG approves).

## 9. Decisions for the owner
1. Approve the four v1 controls?
2. Loosening: next 00:00 UTC (recommended) or next reset at least 12 h away?
3. Profit lock default: close and lock (recommended) or stop new trades only?
4. Staff release only for platform errors (recommended)?
5. Ship on FundedSky Trade first, engine accounts after the engine team answers (recommended)?
6. Free for every account (recommended: fewer daily-loss breaches is good for retention, but also means fewer failed evaluations;
   FIN should look at that before launch).

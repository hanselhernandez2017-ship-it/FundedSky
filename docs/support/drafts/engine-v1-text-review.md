# Engine v1 Trader Text Review (SUP, Dec 31 2026)

Proposals only. No code or Help Center file was changed. Scope: `origin/main..main`. Engine behaviour is taken from the code and
`/home/claude/roman-api/platform-integration.en.md` (the guide). Nothing was run, so screens were not checked.

Priority: **P1** wrong or a promise we may not keep, **P2** unclear or inconsistent, **P3** polish.
Funded and payout strings for engine accounts stay dormant while funded on the engine is off (`kv pte.funded`, `payoutFloor` block).

## Pause and Halt (P1)

| # | File:line | Current text | Problem | Proposed text |
|---|---|---|---|---|
| 1 | server/trade/api.js:92, used by server/trader.js:92 | "This account is paused (trading is halted). You can close positions and cancel orders, but not open new ones." | On an engine halt the dashboard uses this sentence, but closes are refused. SkyX has the right one (tradeapi.js:93); the dashboard does not use it. | When `eff.halt`: "Trading on this account is halted. You can cancel waiting orders, but no orders can be placed, changed, closed or filled until it reopens." |
| 2 | web/trade2/src/accounts/banner.js:60, ticket/index.js:466 | Banner "Close Only." / "Close Only", body = the halt sentence; ticket still offers closing | A halted account reaches SkyX as `paused`, which maps to close-only. The heading and close buttons contradict the body. | Send a halt flag to the client; heading "Trading Halted", closing controls off with the same halt sentence. |
| 3 | server/pte/tradeapi.js:93, 240 | "halted by the trading engine" / "(set by the trading engine)" | Internal wording. Traders know the platform as SkyX. | "Trading on this account is halted right now. You can cancel waiting orders, but no orders can be placed, changed, closed or filled until it reopens." Market: "{Market} is halted right now..." and "{Market} is close-only right now..." without "set by the trading engine". |
| 4 | server/pte/rulesedit.js:297 | "Trading paused on FS-…" / "FundedSky paused trading on this account for now. Open orders were cancelled; open positions stay open. We will let you know when it reopens." | Guide: a staff pause blocks all new orders (closes too) and leverage changes, while risk checks, forced exits and funding continue. The bell does not say the trader cannot close and can still breach. | "FundedSky paused trading on this account. You cannot place orders, including to close, or change leverage until it reopens. Open positions stay open, and your loss limits and funding still apply. Waiting orders were cancelled. We will tell you when it reopens." |
| 5 | server/pte/tradeapi.js:216-217 | "This account is paused... You can close positions and cancel orders, but not open new ones." | May be shown during a staff pause, where closing is blocked (#4). ENG to confirm which code the engine returns. CLOSE_ONLY_MODE wording is fine for close-only. | Staff pause: "Trading on this account is paused. You cannot place or close orders until it reopens. You can cancel waiting orders." |
| 6 | server/pte/rulesedit.js:303 (bell title :305) | "Trading in {M} is stopped on this account for now; its open orders were cancelled." under "Rules updated on FS-…" | Guide: a halted market refuses exits and leverage changes; risk checks and funding continue. "Stopped" differs from "halted" elsewhere. A halt is not a rules update to the trader. | Title "{M} halted on FS-…". Body "{M} is halted on this account. You cannot open or close orders in it until it reopens. Open positions stay open, and your loss limits and funding still apply. Waiting orders in it were cancelled." Reopen title "{M} open again on FS-…". |
| 7 | server/pte/rulesedit.js:305 with web/src/tr_pages1.js:197-198, server/dc_account.js:198 | Bell "Rules updated on FS-…" while the rules tab says "Rules only change for new accounts." | Contradiction. Terms (server/legal/terms.txt:79) allow changes to existing accounts only for law, a clear error or abuse, and say we tell you. | Rules tab and Discord: "Rules are fixed when you buy. We change them on an existing account only if the law requires it, to fix a clear error or to stop abuse, and we tell you when we do." Keep the bell. LEG to check. |

## Payouts (server/core.js, server/pte/payouts.js)

Refusal bell: "Your $X request on FS-… was cancelled because {why}. Nothing was taken from your balance."

| # | File:line | Current text | Problem | Proposed text |
|---|---|---|---|---|
| 8 (P1) | core.js:1103, 1215 | "$X is back in the balance of FS-…" / "$X is back in your balance." | On engine accounts the reversal is sent afterwards, can be refused and is retried (payouts.js giveBack). The bell states it is already done. Check the `paydeny` email's `returned` row too. | Engine accounts: "$X is being returned to the balance of FS-…. Trading opens again once it is back." Our own engine: unchanged. |
| 9 (P2) | core.js:1074 | Title "Payout {code} could not be requested" | Follows a "Payout {code} requested" bell and email. | "Payout {code} was cancelled" |
| 10 (P2) | core.js:1059 (INVALID_ADJUSTMENT) | "the trading engine would not take it off your balance: it would have left your equity at or below the max loss line" | "It" is unclear; internal wording. The guide also allows this refusal for stale prices and says "Can", so keep the documented floor cause; ENG to confirm it is the only one reachable with no open positions. | "taking it off the account would have left your equity at or below your max loss line. You can request a smaller amount" |
| 11 (P2) | core.js:1060 | "the account did not have enough free margin on the trading engine" | Internal wording; no next step. | "the account did not have enough free margin. Cancel any waiting orders, then request it again" |
| 12 (P3) | core.js:1060 (TRADING_HALTED) | "trading was halted on the platform at that moment. Request it again once trading is open" | Fine. | "trading was halted at that moment. Request it again once trading reopens" |
| 13 (P2) | core.js:1060 (ACCOUNT_CLOSED, ACCOUNT_NOT_OPEN), 1058 (ACCOUNT_LOCKED, PAYOUTS_DISABLED) | "... on the trading engine" | Internal wording; no next step. | "the account is closed" / "the account is not open on SkyX. Contact Support" / "payouts are not open on this account. Contact Support" |
| 14 (P3) | payouts.js:159 | "Payout {code} was {sent/not approved/cancelled}, so you can trade on this account again." | Accurate after a payout. If the account is also halted or breached, "you can trade" is not true. | ENG: send only when the account can trade. |

Matches the Help Center: payouts.js:155 and :295 (pause and cancelled orders), :381 ("approved" only after the debit, owner Dec 27).
The floor rule in #10 matches Payout Policy ("A payout cannot take your balance down to the maximum loss line").

## Funded Promotion and Opening

| # | File:line | Current text | Problem | Proposed text |
|---|---|---|---|---|
| 16 (P2) | core.js:557 | "Payouts start after 3 winning days." | Reads as automatic. The rule is 3 profitable days of at least 0.5%, plus the other payout checks. The Help Center says "profitable days". | "Your first payout needs 3 profitable days of at least 0.5% and the other payout rules." (keep the plan's own day count) |
| 17 (P3) | web/src/tr_pages1.js:171 | "Promoted from your evaluation FS-…, passed {date}. Same SkyX login, new funded rules." | "New funded rules" does not say where to see them, or that SkyX lists a new account ID. | "Promoted from your evaluation FS-…, passed {date}. Same SkyX sign-in. Pick this account in SkyX; funded rules apply." |
| 18 (P3) | web/src/tr_pages1.js:152 | "This account was promoted to your funded account FS-…. Its record stays here as it was on the day you passed." | Clear. | No change. |
| 19 (P2, existing) | server/emaildefs.json `funded` | "Profit you make is paid out at your split." | Payouts depend on the payout rules. | "Profit you make can be paid out at your split, under the payout rules." LEG. |

"Your funded account {id} is being opened" (core.js:535), the wait text (opening.js:37), "Funded", "From FS-…", "View Evaluation",
"Open Your Funded Account" and "Evaluation Stats In SkyX" are fine.

## SkyX Ticket, Editors and Risk Settings

| # | File:line | Current text | Problem | Proposed text |
|---|---|---|---|---|
| 20 (P1) | web/trade2/src/ticket/index.js:646 | "... Never moves past {price} or after 5 min." | Broken sentence: it says the order never moves after 5 minutes. It is cancelled then. | "Never moves past {price}. Any unfilled part is cancelled after 5 min." |
| 21 (P2) | server/pte/tradeapi.js:205 | "You can have at most 50 open orders, counting the take profit and stop loss places held for waiting orders." | "Places held" is hard to read. Line 592 gives the same limit without this. | "You can have at most 50 open orders. Take profit and stop loss on waiting orders count toward the 50." |
| 22 (P2) | server/pte/personal.js:153 | "The trading engine is closing your positions and new trades are locked until 00:00 UTC." | Internal wording. The toast and our engine say "we". | "We are closing your positions, and new trades are locked until 00:00 UTC." |
| 23 (P3) | personal.js:24, 187, 249 | "... with the trading engine ..." / "The trading engine did not accept that setting." | Internal wording (same pattern at tradeapi.js UNCERTAIN, existing). | "We could not confirm this. Check Risk Settings before trying again." / "That setting was not accepted. Check the value and try again." |
| 24 (P3) | web/trade2/src/accounts/risk.js:50-51 | "... we cancel your opening orders, close all positions ..." | Guide: the engine cancels orders, not only opening ones. ENG to confirm on a test account. | If confirmed, for engine accounts: "we cancel your orders, close all positions at market prices and lock new trades until 00:00 UTC." |

Fine as written: the no-trailing, no-break-even, activation, level and chase notes (view.js, editors.js, tradeapi.js:75-85), "Add A
Stop Loss", "Switch Size To Coin Or USD", the Lock Me Out toasts (risk.js:223), "Max Trades Per Day" bell. "A chase order..."
tooltip (view.js CHASE_HOLDS_TIP) matches the engine behaviour in the code.
server/rulespage.js:65: "Up to these limits; some markets are lower." is a fragment; "These are maximums; some markets are lower."
(same line in content-seed.json and article 18695761).

Title Case: the new bell titles use sentence case ("Trading paused on", "Rules updated on", "You're funded"), like existing bells;
Risk Settings bells use Title Case. [OWNER: should all bell titles be in Title Case?] Change them together, not only the new ones.

## Help Center Notes Needed (drafts in docs/help/)

| Article | Engine-account note |
|---|---|
| new-funding-fees-and-orders | Orders: stop market; where the account allows it, stop limit, chase, trailing stop (open position only, no activation price), up to 3 take profit levels with one shared stop loss. No break-even or trailing after TP1; chase takes no TP/SL. 50 open orders including TP/SL on waiting orders. [OWNER: which order types are on for live engine accounts?] [OWNER: do engine accounts charge the lower stock, index and commodity fee? The article shows only 0.045% / 0.015%] |
| new-halted-and-thin-markets | **Conflicts with the engine (LEG).** Article: rule checks and the daily reset wait while a market is halted. Guide: on an account-level market halt or staff pause, risk checks, forced exits and funding continue. State both, after ENG confirms per halt type. |
| new-what-is-fundedsky-trade | Rename to SkyX (owner retired "FundedSky Trade"; also in new-funding-fees-and-orders). Same sign-in for engine accounts. |
| New article: Risk Settings | None exists. Four controls, stricter at once, looser at 00:00 UTC, never a breach by itself, lock cannot be shortened. |
| new-trading-pause-during-payout, 18695692, 18695695, 18695690 | Before funded opens on the engine: the amount comes off the account shortly after the request; if denied or cancelled it is returned and trading opens once it is back; the request can be cancelled if the platform refuses it, with the reason. |
| 18695725 (funded promotion) | Before funded opens on the engine: same card with a Funded badge, a new account ID in SkyX, "View Evaluation" keeps the record; opening can take a moment and we notify when ready. |
| policies / rules articles on rule changes | Staff can now change, pause or halt on one account. Say when (Terms 4.3 wording) and that the trader is told. |

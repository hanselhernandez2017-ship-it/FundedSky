# Engine (Roman Platform API v1) trader text and behaviour vs Terms: draft (LEG, 2026-12-31)

**Not legal advice.** This is research and proposed wording from Compliance & Legal. None of it is in force. The owner's lawyer
must read and approve it before ENG changes `server/legal/*`. Each item ends with what the lawyer must confirm.

Scope: `git diff origin/main..main -- server web docs/company/DECISIONS.md` (main at 02b57ba, not deployed; prod is 6a27ce7),
checked against `server/legal/terms.txt` and `server/legal/funded.txt` (Terms 4.3) and DECISIONS (Dec 22, 23, 27, 28, 29, 31).
Engine behaviour is taken from `/home/claude/roman-api/platform-integration.en.md` (Roman's v1 guide, opened 2026-12-31).

**Overall verdict: change needed (items 1, 4, 5) + lawyer needed (item 3) + one behaviour change ENG should make before the staff
tool is used on a trader's account (item 3, pause and market halt trap open positions).** Item 2 is safe.

What is live where: items 1 and 2 sit behind `pte.funded` (off) and the `payoutFloor` block, so no trader sees them yet. Items 3, 4
and 5 apply to every engine evaluation account as soon as main is deployed (Rollout = Everyone for new evaluations; checkout off).

---

## 1. Payouts on engine accounts (debit at request, held in review, reversed on deny/cancel, paused until final)

**Behaviour** (`server/pte/payouts.js` header, `server/core.js` requestPayout/cancelPayout/engineRefused): at request the gross is
taken off the engine balance with a `COUNT_AS_PROFIT` adjustment (starting balance, peak and max loss line stay; balance and profit
go down; the day's opening values move with it, so it is never a daily loss). Trading is CLOSE_ONLY from request until the payout is
paid, denied or cancelled **and**, for deny/cancel, until the reversal has landed on the engine (`HELD`). Staff approval makes no
engine call; the trader hears "Approved" only once our approval and the engine debit both exist (DECISIONS Dec 27). If the engine
refuses the debit, the request is cancelled automatically and the trader is told why. Denied/cancelled requests do not count toward
the 7-day gap or the monthly limit (`server/trade/payquote.js:19,46`).

**Does the payout section match?** Mostly yes. Terms :108-111 and FTA :33-35, :43 are accurate on positions, the pause, the 7 days,
the monthly limit and the max loss room. Three gaps:

- **R1 (medium): the hold itself is not in the Terms or the FTA.** Neither says the amount leaves the balance at request. The Help
  Center already says it (`docs/help/payouts-billing/18695692-how-to-request-a-payout.md:26`), and our own engine already holds it,
  so this is a clarification, not new behaviour. Engine journals make the debit visible to the trader as a balance change.
- **R2 (medium): what a payout does to the room above the max loss line.** `COUNT_AS_PROFIT` keeps the peak and the line, so after a
  payout the balance is that much closer to the line, and the line does not rise again until the balance passes the pre-payout peak.
  FTA :15 ("payouts do not move it") is true but a trader can read "highest closed balance" as the post-payout balance. Payquote keeps
  only $1 above the line (`payouts.js` header), so a large payout can leave an account one small loss from closing.
- **R3 (low): pause end.** On deny/cancel, trading reopens only after the reversal lands; if the engine refuses the reversal
  (account closed there), the lock stays (`stuckRejections`). Terms :108 says "until ... denied or cancelled".

**Proposed wording**

FTA `server/legal/funded.txt:43`, after "...waiting orders are cancelled.", add:
> When you request a payout, the payout amount (before your split) is taken off the account's balance at once and held while we
> review it. If the payout is denied or you cancel it, the amount goes back to the balance, and the account opens for trading once it
> is back, usually within a few minutes. Taking the amount off, or giving it back, is not a gain or a loss for the daily loss limit.

FTA `server/legal/funded.txt:15`, replace "Open profit you give back does not move it, and payouts do not move it." with:
> Open profit you give back does not move it, and payouts do not move it: the line stays where it was, so after a payout your
> balance is closer to the line by the payout amount, and the line moves up again only once your closed balance passes its earlier
> high.

Terms `server/legal/terms.txt:108`, replace the bullet with:
> - All positions must be closed when you request a payout. The payout amount is taken off the account's balance and held while we
>   review it, and goes back if the payout is denied or cancelled. From the request until the payout is paid, or the held amount is
>   back after a denial or cancellation, that account cannot open new orders or change leverage, and waiting orders are cancelled

Optional, FTA :32: "at least 7 days after your last payout request on the account" -> "...after your last payout request on the
account that was not denied or cancelled" (matches payquote; also true on our engine).

**Trader messages (ENG, `server/core.js`)** — accurate except two that run ahead of the engine:
- `core.js:1103` (cancel) and `core.js:1215` (deny) say "$X is back in the balance" at the moment of the click; on an engine account
  the reversal is sent afterwards by the worker and can be refused. For engine accounts use:
  > "$X is going back to the balance of {account}. Trading opens again once it is back; we will tell you."
  (The existing "Trading resumed on ..." bell, `payouts.js:159`, then confirms it.)
- `core.js:1074` title "Payout {code} could not be requested" -> "Payout {code} was cancelled" (the trader did request it; the body
  already says it was cancelled and that nothing was taken). Body is fine. `ENGINE_NO` reasons (`core.js:1055-1061`) are factual;
  `PAYOUTS_DISABLED` / `NO_PROFIT` are legacy and should not reach traders now (ENG to confirm they cannot).

**Fold into 4.4?** Yes. No engine payout reaches a trader until `pte.funded` is on, so it can ship with 4.4.

**Lawyer to confirm:** (a) whether stating the hold and the post-payout line position is material (re-acceptance) or a
clarification; (b) that an automatic cancellation on an engine refusal, with the reason given, fits FTA :61 ("We tell you the
reason ... a different team member will review it"), or whether the trader needs the same appeal route.

---

## 2. Funded promotion (new engine account after pass + agreement; KYC only before the first payout)

**Behaviour** (`core.js:509-557` activateFunded/fundedNote, `server/pte/switch.js`, `server/trader.js` promo/promoTo,
`web/src/tr_pages1.js` evalRecord): signing the FTA (no activation fee) calls activateFunded; on the engine a new funded engine
account is queued ("is being opened", `core.js:535`), "You're funded" goes once it opens. The evaluation is closed and frozen; the
dashboard shows the funded card as "Promoted from your evaluation ... Same SkyX login, new funded rules." `signAgreement` has no
identity check; `requestPayout` refuses without verified KYC (`core.js:1003-1005`) and staff approval re-checks it (`core.js:1134`).

**Matches the agreement: yes (safe).** FTA lead ("You sign it in your dashboard before your first funded account opens"), FTA :14
(rules of its plan and size at purchase: the funded snapshot comes from the evaluation's), FTA :45 (identity check before the first
payout) and Terms :75 / :106-107 all describe exactly this. "Promoted" plus "new funded rules" is accurate as long as the card is
not called "the same account" anywhere (it is not).

Notes, no wording change needed:
- Stale code comment `core.js:682` says the agreement email waits for "identity is verified"; the code does not. ENG: fix the
  comment so nobody "fixes" the behaviour to match it.
- The Discord "Just Funded" post fires at activateFunded (`core.js:529`), before the engine has opened the account. If opening
  fails ("Setup Problem"), a public "funded" post may be early. Suggest ENG move it to fundedNote on engine accounts.
- ENG to confirm the frozen evaluation engine account takes no orders (our phase is 'closed'; the engine account is left as is).

**Fold into 4.4?** Nothing to fold.

**Lawyer to confirm:** that letting an unverified person sign the FTA and trade a simulated funded account (with KYC, tax form and
sanctions screening before any money moves) is acceptable for contract formation and OFAC purposes, or whether identity should be
checked before signing.

---

## 3. Staff rule changes on engine accounts (daily/max loss, target, min days; now or next UTC day; pause; market halt)

**Behaviour** (`server/pte/rulesedit.js`, Back Office › Trading Engine › Account Controls; admins and Risk): any change in either
direction within wide bounds (`rulesedit.js:177`: daily loss $0 to account size, max loss $1 to half the size, target $1 to size,
min days 0 to 60), on evaluations and funded accounts (target/min days evaluations only), applied now (also with open positions) or
at 00:00 UTC; a free-text reason of 3+ characters, kept internal. The trader's bell says what changed, never why (`rulesedit.js:297-305`).
Per the v1 guide (opened 2026-12-31):
- `PAUSE_TRADING` "Cancel[s] all orders except mandatory stops on open positions. Block[s] new orders ... Positions stay open. Risk
  checks, forced exits and funding continue." (guide :325)
- A per-account market halt "prevents user orders including exits ... cancels live orders ... Marks, funding, risk checks and forced
  exits continue." (guide :827). A staff pause or halt "takes precedence" over the reduce-only exit (guide :825).

**Risk: high.**
- **R1 (conflict with Terms :79 and FTA :67).** "An account keeps the rules it was sold with ... We change the rules of an existing
  account only if the law requires it, to fix a clear error, or to stop abuse, and we tell you when we do." The tool allows any
  change for any reason, including stricter rules with no stated ground, and adding minimum trading days to an evaluation sold with
  none (DECISIONS plans: "No minimum days"). Under Florida's implied covenant of good faith, discretion in a contract must be used
  reasonably and not to defeat the other side's reasonable expectations (Cox v. CSX Intermodal, Fla. 1st DCA 1999); a stricter rule
  without one of the stated grounds is a plain breach risk, and a misleading "rules are fixed" claim is a FDUTPA / FTC Act s.5 risk.
- **R2 (trapped positions, the most serious).** A pause or a market halt with an open position cancels the trader's stop loss and
  take profit and blocks closing it, while the position keeps counting toward the daily and max loss. The bells say "open positions
  stay open" / "its open orders were cancelled", not that the trader cannot close and has lost their stop. Terms :64 describes a
  halted market where "rule checks ... wait"; this halt is the opposite. A loss the trader cannot avoid is the textbook FTC Act s.5(n)
  unfairness test ("substantial injury ... not reasonably avoidable by consumers themselves").
- **R3 (notice).** Terms :79 needs only "we tell you"; FTA :68 and Terms :138 promise the reason ("we tell you why" / "where we can").
  The bell gives no reason.
- **R4 (loosening).** Easier rules for one trader are not among the three grounds either. Legally low risk, but it should be written
  down so it is not read as a breach of "fixed rules".

**ENG/RISK behaviour asks (before the tool is used on a real trader's account):**
1. Pause: use `PUT /v1/accounts/{id}/trading` `CLOSE_ONLY` (exits allowed, guide :1031) instead of `PAUSE_TRADING`, or refuse a pause
   while the account has open positions unless staff flatten first (`FLATTEN`).
2. Market restriction: use `markets[].closeOnly` (guide :802) instead of `halted`, or refuse a halt while the account holds that market.
3. Stricter changes default to Next UTC Day and never apply now with open positions, except for abuse/law; looser changes any time.
4. Minimum trading days: only lower than the plan's (the plans have none, so effectively off) unless the lawyer approves otherwise.
5. Replace the free-text-only reason with a required category matching the Terms (law or processor / clear error / abuse or
   prohibited conduct / risk review (FTA :64) / trader's request / in the trader's favour) plus the note. The bell names the category.

**Proposed wording** (assumes asks 1-2 are done; if not, the lawyer must approve an explicit "you may not be able to close" sentence)

Terms `server/legal/terms.txt:79`, replace the paragraph with:
> **Rules are fixed when you buy.** An account keeps the rules it was sold with. We may change rules, plans and prices for future
> purchases at any time. We make an existing account's rules stricter only if the law, a regulator or a payment processor requires
> it, to fix a clear error in how the account was set up, or to stop abuse or prohibited conduct, including after a review of the
> account. We may make an account's rules easier at any time, or change them when you ask us to. A change takes effect either at
> once or at the start of the next UTC day (00:00 UTC). It never applies to trades or days before it takes effect, and we do not make
> a loss limit tighter than your account's current loss so that the change itself fails or closes the account. We tell you in your
> dashboard what changed, when it takes effect and the reason.

Terms `server/legal/terms.txt:64`, replace the last sentence "We may also set a market to close only or halt it." with:
> We may also set a market to close only or halt it, for every account or only for yours, and we may pause trading on an account,
> for example while we review it. On a market set to close only for your account, and while your account is paused, you can still
> reduce and close positions. [LAWYER/ENG: if a per-account halt or pause can still block closing, say so here: "your orders,
> including stop loss and take profit orders, are cancelled, you may not be able to close the position, and it still counts toward
> your loss limits" and confirm that is acceptable.]

FTA `server/legal/funded.txt:67-68`, replace the two bullets with:
> - We change the rules of an existing funded account only as the Terms of Service allow (see "Rules are fixed when you buy"), and
>   we tell you what changed, when and why
> - We may lower an account's leverage limits, set a market to close only for it, or pause it if we see a risk to the program, and we
>   tell you why

Trader bell, `rulesedit.js:302` (ENG): after "FundedSky changed this account's rules: ...", add "It takes effect {now / at 00:00
UTC}. Reason: {category}." `rulesedit.js:297` (pause): "FundedSky paused new trading on this account while we review it. Waiting
orders were cancelled. You can still close your positions, and they still count toward your loss limits. We will contact you." (only
true once ask 1 is done).

**Fold into 4.4?** Yes, and it should: 4.4 already carries the leverage carve-out for `terms.txt:79`
(`docs/legal/drafts/leverage-wording-2026-12-31.md` item 3). Merge both into one :79 paragraph, keeping that draft's last sentence
("Your plan's leverage ceilings are fixed in this way; each market's own maximum and thin status can change as described under
Leverage limits."). Until 4.4 is in force, staff should use the tool only for the three grounds Terms 4.3 already allows.

**Lawyer to confirm:** (a) whether a unilateral rule change on a bought evaluation or a funded account, even with the listed
grounds, needs notice in advance, a refund option for stricter changes not caused by the trader, or consent; (b) whether the trader
can be asked to accept these grounds through re-acceptance of 4.4, and what applies to accounts bought under 4.3; (c) whether a
per-account halt or pause that blocks exits can ever be used with open positions, and with what wording; (d) whether giving one
trader easier rules creates any consistency or advertising issue.

---

## 4. Personal Risk Settings messages and payout refusal sentences

**Behaviour** (`server/pte/personal.js`; engine guide :425-457): tighter settings now, looser at 00:00 UTC; on the daily loss or
profit threshold the engine cancels orders, "flatten[s] against available depth and pause[s] until UTC midnight"; the personal
daily P&L "is realized P&L minus fees plus funding plus the change in unrealized P&L since midnight"; "A personal pause alone does
not fail a phase. Account controls and program risk checks continue to apply." Lock Me Out still allows reducing risk.

**Current text** `personal.js:154`: "{Daily Loss Limit} on {acct} was reached. The trading engine is closing your positions and new
trades are locked until 00:00 UTC. This is your own setting, not a FundedSky rule, and it does not fail the account."

**Risk: medium.**
- "does not fail the account" is true of the setting, but the closes happen at market against available depth: slippage and fees
  from them, or a part that does not fill, count toward the account's real limits and can breach them. As written it reads as a
  promise.
- The personal daily P&L is measured from midnight equity; the account's daily loss limit is measured from the higher of balance and
  equity at 00:00 UTC (FTA :18). With an open loss at midnight the account limit can be reached first. A trader who sets the personal
  limit "just inside" the account limit can be surprised.
- Risk Settings are not mentioned in the Terms at all (grep 2026-12-31), on our engine or the external one.

**Proposed message** `personal.js:152-154` (ENG):
> "{title} on {acct} was reached. Your open positions are being closed at market and new trades are locked until 00:00 UTC. This is
> your own setting, not a FundedSky rule: reaching it does not fail the account, but the closing trades count toward your account's
> rules like any other trade."
(trades variant: "New trades are locked until 00:00 UTC. Your open positions stay open and still count toward your account's rules.")

`personal.js:28` PERSONAL_NOT_APPLICABLE: fine. Suggest adding one line in the Risk Settings panel (SUP/ENG): "Measured from your
equity at 00:00 UTC, which can differ from your account's daily loss limit."

**Proposed Terms paragraph** (new, after `terms.txt:83`, Rules section):
> **Risk Settings.** On FundedSky Trade you can set your own limits for an account, such as a daily loss limit, a daily profit lock,
> a maximum number of trades per day or a lock-out. They can only be stricter than your account's rules. A stricter setting applies
> at once; a looser one, or removing one, applies at the next 00:00 UTC. When one is reached, new trades are locked and, for the daily
> loss limit and profit lock, your positions are closed at market, which can fill at worse prices or not in full. Reaching your own
> setting does not fail or close the account, but trades and losses on the account, including those closes, count toward its rules.
> Your settings are measured in their own way and do not replace or change your account's rules. They are a tool, not a promise that
> your losses will stop at that amount.

**Payout refusal sentences** (`core.js:1055-1061`, `:1074`, `:1087-1099`): factual, no promises, consistent with FTA :43; only the
two timing fixes in item 1 apply.

**Fold into 4.4?** Yes (it also covers Risk Settings on our engine, which have shipped without Terms text).

**Lawyer to confirm:** that "a tool, not a promise" plus the at-market and partial-fill wording is enough to avoid a reliance claim
when a personal limit does not stop a loss, and that the personal limit being measured differently from the account's daily limit is
adequately disclosed in the panel rather than in the Terms.

---

## 5. Advanced order types on engine accounts

**Behaviour** (lane F, `server/pte/tradeapi.js:36-66`, `server/pte/config.js:140`, `web/trade2/src/ticket/view.js:68-70`): new engine
accounts are created with `advancedTrading: true`, so stop limit, chase, trailing stop and up to 3 take profit levels are available,
with these differences from our engine, each shown as "not available on this account" in the ticket: no trailing stop on a new order
(only on an open position), no activation price, no break-even/trailing after TP1, TP levels must share one stop loss that cannot be
changed alone, no TP/SL on a chase order, no per-order max slippage (an account-wide `marketSlippageRate` applies instead), and a
chase "never moves past" its max distance and waits there instead of stopping. Engine accounts created without `advancedTrading`
have only market, limit and stop market.

**Risk: low for the Terms, medium for marketing.** The Terms make no order-type promise. The risk is a public or Help Center claim
(Propr-gap launch: "Chase orders + per-order max slippage", break-even after TP1) read as available on every account, while engine
evaluations lack some of them and funded accounts (our engine) have them all. The ticket discloses each gap at the point of use, which
is the right place.

**Proposed Terms sentence** (new paragraph after `terms.txt:68`, Fills):
> **Order types and tools.** The order types and trading tools on FundedSky Trade, such as stop limit, chase, trailing stop, take
> profit levels and max slippage, can differ between accounts depending on the trading system the account runs on. The order ticket
> shows what your account offers and how each tool works there. We may add, change or remove order types and tools; doing so does not
> change your account's rules. A stop or take profit order fills at market once triggered, so its fill can differ from its price.

MKT/SUP: any feature list that names chase, max slippage, trailing activation or break-even after TP1 adds "on supported accounts" or
"availability depends on your account".

**Fold into 4.4?** Yes.

**Lawyer to confirm:** that feature differences between accounts of the same plan, disclosed in the ticket and the Terms, raise no
fairness or advertising issue.

---

## Version

Items 1, 3, 4 and 5 add or change terms traders rely on (payout hold, rule-change grounds, Risk Settings, order tools). I would treat
them as material: bundle into Terms 4.4 / FTA with the low-start plan, Copy Trading and the leverage wording, one version bump and one
re-acceptance. The lawyer decides materiality. Legal texts keep "FundedSky Trade" until SkyX is cleared (DECISIONS Dec 28).

## Sources (opened 2026-12-31)

- 15 U.S.C. 45(n) (FTC Act s.5, unfair practices: "causes or is likely to cause substantial injury to consumers which is not
  reasonably avoidable by consumers themselves" and "not outweighed by countervailing benefits"), Cornell LII:
  https://www.law.cornell.edu/uscode/text/15/45
- Fla. Stat. 501.204 (2026): unfair or deceptive acts unlawful; "due consideration and great weight" to FTC interpretations:
  https://m.flsenate.gov/Statutes/501.204
- Cox v. CSX Intermodal, Inc., 732 So. 2d 1092 (Fla. 1st DCA, Jan 13, 1999): where a contract gives one party discretion that can
  take away a substantial part of the other's benefit, the implied duty of good faith requires that discretion be used reasonably and
  not capriciously against the other party's reasonable expectations; it cannot override express terms:
  https://caselaw.findlaw.com/court/fl-district-court-of-appeal/1159455.html
- Roman Platform API v1 guide (`/home/claude/roman-api/platform-integration.en.md`, local copy): :322-326 rule actions and pause,
  :425-457 personal limits, :802-827 close-only and per-account halt, :1023 COUNT_AS_PROFIT, :1031 account CLOSE_ONLY / FLATTEN.

## What the lawyer must confirm (all items)

1. Item 3: grounds, notice and any refund or consent for unilateral rule changes on bought evaluations and funded accounts; how 4.4
   applies to accounts bought under 4.3; whether a pause or market halt that blocks exits may ever be used with open positions.
2. Item 1: whether the payout hold and post-payout line wording is material; whether automatic engine-refusal cancellations need the
   FTA :61 appeal route.
3. Item 2: signing the FTA and trading a simulated funded account before identity verification.
4. Item 4: the Risk Settings paragraph is enough against reliance claims.
5. Item 5: feature differences between accounts of one plan.
6. Whether all of this bundles into 4.4 with one re-acceptance.

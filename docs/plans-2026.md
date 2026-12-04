# Launch plans (Nov 29 2026)

Applied by `server/plans2026.js` (one-time, on server start). Built from two research passes:
a survey of 25+ futures prop firms' current plans, rules and payouts, and a unit-economics model of
evaluation and funded-account costs (pass rates, payout rates, platform/data, processing, chargebacks).

## Why these numbers

- The market has converged: 6% profit target, end-of-day trailing drawdown that locks at start + $100,
  about half of plans with a daily loss limit (usually a pause, not a failure), 90% split, payouts after
  about 5 winning days, capped per request. One-time fees replaced monthly subscriptions in 2026.
- Published data: about 17% of evaluations pass; about 20–25% of funded accounts are ever paid; average
  payout $1.1K–2.1K. At industry list prices with permanent 50–90% codes, many firms sell below cost —
  several shut down in 2025–26 (loose rules, platform loss, payout runs).
- Margin is driven more by payout rules (caps, consistency, buffer, winning days) than by price. So prices
  sit a little above the market median and discounts are bounded, while rules stay market-standard.

## Plans (25K / 50K / 100K / 150K)

| | Essential | Prime | Instant |
|---|---|---|---|
| Price (one-time) | $99 / $149 / $239 / $329 | $149 / $219 / $339 / $449 | $349 / $499 / $669 / $829 |
| Reset | $69 / $105 / $169 / $229 | $105 / $155 / $239 / $315 | none |
| Activation fee | none | none | none |
| Target / goal | 6% ($1.5K / $3K / $6K / $9K) | 6% | 6% before first payout |
| Max loss (EOD trailing) | $1K / $2K / $3K / $4.5K | $1.25K / $2.5K / $3.5K / $5K | $1K / $2K / $3K / $4.5K |
| Daily loss limit (pauses the day) | $500 / $1K / $1.5K / $2.25K | none | $500 / $1K / $1.5K / $2.25K |
| Eval consistency (best day) | 50% | 40% | — |
| Min days | 2 | 3 | — |
| Funded consistency | 40% | none | 20% |
| Winning days per payout | 5 × $100 / $150 / $200 / $250 | same | same |
| Payout caps | first 3: $750 / $1.5K / $2K / $2.5K, then $1K / $2K / $2.5K / $3K | flat $1.5K / $2.5K / $3K / $3.5K | first 3: $1K / $2K / $2.5K / $3K, then $1.5K / $2.5K / $3K / $3.5K |
| Paid before live review | $5K / $10K / $12.5K / $15K | $7.5K / $12.5K / $15K / $17.5K | $5K / $10K / $12.5K / $15K |
| Split | 90% | 100% of the first payout, then 90% | 90% |

All plans: half size until the first payout on evaluations' funded stage, $100 buffer, review after 5 payouts,
no news trading within 2 minutes on funded accounts, flat by 4:55 PM ET, closed after 29 idle days,
profit from trades held under 11 seconds capped at 50%.

## Discounts and bundles

- Bundles (evaluations only): 2 accounts 10%, 3 accounts 15%, 5 accounts 20%. Codes don't stack with bundles
  (the better deal applies). Promo codes capped at 30%. Every size has a floor at 50% of its price.
- Add-ons: Free Reset 20% of the price, Daily Payouts 35% (Essential and Prime).
- Keep 100% (Instant only, added Dec 2026 by `server/keep100.js`, once, only if missing): 25% of the price ($87 / $125 / $167 / $207,
  whole dollars like every add-on). 100% split on the first 3 paid payouts, then the plan's split. Written into the account's rule
  snapshot at purchase (`rules.keep100Snap`: `splitFirst` 100, `splitFirstCount` 3); the dashboard shows how many are left.
  Tests `tools/qa/keep100.test.js`.

## Packs and credits

- Free packs per order: 2 accounts Scalper, 3 Day Trader, 4 Day Trader + Scalper, 5+ Swing + Day Trader
  (about 3–5% of the order's revenue in expected cost).
- Card costs re-estimated from expected payouts (a free $50K evaluation ≈ $84). Mastermind odds lowered;
  the Mythic balance card is $500 (was $1,000).
- Purchases earn 5 credits per $1 (5% back at 100 credits = $1).

## Watch monthly

Payouts ÷ revenue (target under 40%), pass rate per plan, share of funded accounts paid, average discount,
chargebacks. Never change rules retroactively; new rules apply to new purchases only.

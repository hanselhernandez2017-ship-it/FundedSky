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
  Tests `tools/qa/keep100.test.js (removed in the perps conversion)`.

## Packs and credits

- Free packs per order: 2 accounts Scalper, 3 Day Trader, 4 Day Trader + Scalper, 5+ Swing + Day Trader
  (about 3–5% of the order's revenue in expected cost).
- Card costs re-estimated from expected payouts (a free $50K evaluation ≈ $84). Mastermind odds lowered;
  the Mythic balance card is $500 (was $1,000).
- Purchases earn 5 credits per $1 (5% back at 100 credits = $1).

## Watch monthly

Payouts ÷ revenue (target under 40%), pass rate per plan, share of funded accounts paid, average discount,
chargebacks. Never change rules retroactively; new rules apply to new purchases only.

# 2027 Lineup (Dec 2026, new purchases only)

Applied once by `server/lineup2027.js` on server start (kv `migr.lineup2027.v1`, claimed before the change, so two servers starting
together apply it once and a later edit or roll back is never overwritten). It adds a catalog version and a Versions entry (plus an
entry for the catalog before it, so Catalog › Versions can roll back). Built from the research report "Futures prop firm plans and
add-ons" (recommended lineup) and the owner's Starter plan. **Accounts already sold keep their rule snapshot, fees and add-ons.**

## Why

At the paid rates futures firms now publish (28.5% / 33% / 39% of funded traders paid at Tradeify / Topstep / MFFU), the launch
lineup modelled at about 75% payouts-to-revenue against the 40% target. The recommended lineup models at about 46% (base case),
mainly from a market-standard "up to 50% of profit per payout" rule, caps sized to the price, and add-ons that pay out rarely.

## Plans (25K / 50K / 100K / 150K)

| | Starter (new) | Essential | Prime | Instant |
|---|---|---|---|---|
| Price (one-time) | $49 / $79 / $129 / $179 | $99 / **$159** / $239 / $329 | $149 / **$229** / $339 / $449 | $349 / $499 / $669 / $829 |
| Activation fee (after passing) | **$129 / $149 / $199 / $249** | none | none | none |
| Reset (about 70%) | $35 / $55 / $90 / $125 | $69 / **$111** / $169 / $229 | $105 / **$160** / $239 / $315 | none |
| Floor (no discount below) | $25 / $40 / $65 / $90 | $50 / $80 / $120 / $165 | $75 / $115 / $170 / $225 | $175 / $250 / $335 / $415 |
| Evaluation and funded rules | Same as Essential | unchanged | unchanged | unchanged |
| Each payout | **Up to 50% of profit** | **Up to 50% of profit** | **Up to 50% of profit** | **Up to 50% of profit** |
| Caps, payouts 1-3 | $500 / $1,000 / $1,500 / $2,000 | $750 / **$1,250** / $2,000 / $2,500 | **$1,000 / $1,750 / $2,500 / $3,000** | **$750 / $1,500 / $2,000 / $2,500** |
| Caps, payout 4 on | $750 / $1,500 / $2,000 / $2,500 | $1,000 / $2,000 / $2,500 / $3,000 | $1,500 / $2,500 / $3,000 / $3,500 | $1,000 / $2,000 / $2,500 / $3,000 |
| Paid before live review | $3,750 / $7,500 / $10,000 / $12,500 | $5K / $10K / $12.5K / $15K | $7.5K / $12.5K / $15K / $17.5K | $5K / $10K / $12.5K / $15K |
| Bundles | Yes | Yes | Yes | **No** |
| Keep 100% | 20% ($10 / $16 / $26 / $36) | 20% ($20 / $32 / $48 / $66) | 15% ($22 / $34 / $51 / $67) | 25% ($87 / $125 / $167 / $207) |

Bold: changed from the launch plans. Starter's later caps follow the report's one-step tiering (as Instant: +$250 at 25K, +$500 above),
and its live-review total is Essential's scaled by the later-cap ratio; both are proposals the owner can change in Catalog › Rule Sets.

- **Up to 50% of profit per payout** (`funded.profitPct` 50, `rules.payoutQuote`): of the account's profit at the time (balance over
  the starting balance), at most 50% leaves the account in one payout (the gross amount, before the split). The cap, buffer and
  lifetime limit still apply; whichever is lowest sets the payout. Example: $3,000 profit on 100K Essential pays at most $1,350.
- **Activation fee** (Starter): the existing flow. Pass, sign the Funded Trader Agreement, then Pay Activation Fee
  (`payments.createActivationOrder`); the funded account opens only when that order is paid (`core.activateFunded` from `fulfilOrder`).
  Never discounted, never part of the evaluation order. Shown on the plan cards, checkout, rules, receipt, pass email and dashboard.

## Add-ons

- **Keep 100%** (`split100`) on every plan, priced per plan (`addons.split100.pctBy`). On an evaluation it is written into the
  evaluation's snapshot, survives a reset (same account row) and the funded account opens with it (100% on payouts 1-3, then the
  plan's split). On Prime it extends the 100% first payout to the first 3.
- **Free Reset and Daily Payouts retired** for new purchases (`forSale: false`): not sold at checkout or on a reset, but their
  definitions stay, and accounts that bought them keep them. A publish that leaves out an add-on puts it back as retired.
- **A second add-on** (the report suggests Consistency Relief) can be switched on in Back Office › Catalog › Add-Ons with no code
  change: price per plan, Offered On, and Rule Effect (+N points on every consistency limit, written into the snapshot at purchase).

## Watch

The report's watch list: payouts ÷ revenue by purchase cohort (target under 40%; trigger at 50%), paid share per account, average
payout ÷ cap (the 50% rule's effect, assumed 55%), Instant paid share at day 60 (trigger 25%), add-on attach rates, and Starter's
activation conversion (passes that pay the fee).

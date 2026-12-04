# 2027 Lineup: Help Center and Sky (Fin) Text

The Help Center lives in Intercom (help.fundedsky.com) and its drafts are in the main copy's `docs/help/` (not in git), so this
lane cannot edit them. Below is the replacement text, ready to paste into `docs/help/` and publish to Intercom once the lineup is
deployed. Every number matches `server/lineup2027.js` and `docs/plans-2026.md` (2027 Lineup). Do not name the payment processor.
Publish only after the deploy: until then the live site still sells the old lineup.

---

## plans-pricing/01-pricing-reference.md (replace the body)

description: Prices for every FundedSky plan and account size, with activation fees, reset prices, add-ons and discounts in one place.

# Pricing Reference

All prices are in U.S. dollars and are one-time fees. There is no monthly subscription. Starter adds a one-time activation fee
when you pass; Essential, Prime and Instant have no activation fee.

## Plan Prices

Prices can change for future purchases. The price shown at checkout before you pay is the one that applies, and an account you
already bought keeps its price, fees and rules.

| Account Size | Starter | Essential | Prime | Instant |
|---|---|---|---|---|
| $25,000 | $49 | $99 | $149 | $349 |
| $50,000 | $79 | $159 | $229 | $499 |
| $100,000 | $129 | $239 | $339 | $669 |
| $150,000 | $179 | $329 | $449 | $829 |

## Activation Fee (Starter Only)

Charged once, only after you pass, before your funded account opens. Never charged if you don't pass.

| Account Size | Starter |
|---|---|
| $25,000 | $129 |
| $50,000 | $149 |
| $100,000 | $199 |
| $150,000 | $249 |

## Reset Prices

| Account Size | Starter | Essential | Prime |
|---|---|---|---|
| $25,000 | $35 | $69 | $105 |
| $50,000 | $55 | $111 | $160 |
| $100,000 | $90 | $169 | $239 |
| $150,000 | $125 | $229 | $315 |

Instant accounts cannot be reset.

## Add-On: Keep 100%

Keep 100% of your profit on your first 3 payouts instead of 90%. On an evaluation it starts on the funded account you get when you
pass. On Prime, whose first payout is already 100%, it covers your first 3.

| | Percent of Plan Price | $25K | $50K | $100K | $150K |
|---|---|---|---|---|---|
| Starter | 20% | $10 | $16 | $26 | $36 |
| Essential | 20% | $20 | $32 | $48 | $66 |
| Prime | 15% | $22 | $34 | $51 | $67 |
| Instant | 25% | $87 | $125 | $167 | $207 |

Free Reset and Daily Payouts are no longer sold. Accounts that already have them keep them.

## Discounts

Buying several accounts of the same plan at once (Starter, Essential or Prime) saves more on each extra account: the 2nd is 10% off,
the 3rd 15%, the 4th 20% and the 5th is free. Instant accounts are not part of bundles. See [Bundles and Promo Codes](07-bundles-and-promo-codes.md).

---

## plans-pricing/11-starter-plan.md (new article)

title: Starter Plan / description: The lowest price to start an evaluation, with a one-time activation fee only when you pass.

# Starter Plan

Starter is the lowest price to start. You pay a one-time activation fee only if you pass, before your funded account opens.

## Prices

| Size | Evaluation | Activation Fee (When You Pass) | Reset |
|---|---|---|---|
| $25K | $49 | $129 | $35 |
| $50K | $79 | $149 | $55 |
| $100K | $129 | $199 | $90 |
| $150K | $179 | $249 | $125 |

## Rules

The evaluation and funded rules are the same as Essential at each size: 6% profit target, end-of-day trailing max loss, a daily loss
limit that pauses the day, 2 minimum trading days, 50% consistency to pass, 40% consistency for payouts, 90% split.

## Payouts

Each payout can take up to 50% of the profit in the account, up to these caps:

| Size | Payouts 1 to 3 | Payout 4 On | Paid Before Review |
|---|---|---|---|
| $25K | $500 | $750 | $3,750 |
| $50K | $1,000 | $1,500 | $7,500 |
| $100K | $1,500 | $2,000 | $10,000 |
| $150K | $2,000 | $2,500 | $12,500 |

## Getting Funded

1. Pass the evaluation.
2. Sign the Funded Trader Agreement on the account page.
3. Click **Pay Activation Fee**. Your funded account opens as soon as it is paid.

The activation fee is not refundable once your funded account is open.

---

## plans-pricing/08-activation-fees.md and payouts-billing/10-activation-and-monthly-fees.md (replace the body)

description: Starter has a one-time activation fee when you pass. Essential, Prime and Instant have none. There are no monthly fees.

# Are There Activation Fees?

Only on Starter. Every FundedSky plan is a one-time payment with no monthly subscription.

- **Starter:** a one-time activation fee when you pass, before your funded account opens: $129 (25K), $149 (50K), $199 (100K),
  $249 (150K). You never pay it if you don't pass.
- **Essential, Prime and Instant:** no activation fee.

The fee your account was sold with is shown on its Rules tab and stays the same even if prices change later.

## How You Pay It

After you pass, sign the Funded Trader Agreement, then click **Pay Activation Fee** on the account page (also in the "You Passed"
email). Your funded account opens as soon as it is paid.

---

## payouts-billing/01-payout-policy.md (change these parts)

- "Who Can Request a Payout": "...passing a Starter, Essential or Prime evaluation, or an Instant account."
- Add after the rules table:

### Up to 50% of Profit per Payout

For accounts bought from [deploy date], each payout can take up to 50% of the profit in the account (your balance above the
starting balance). The rest stays in the account. Your cap, the buffer and the lifetime limit still apply; the lowest one sets the
payout. Example: a $100K Essential account with $3,000 profit can take $1,500 out, which pays $1,350 at a 90% split. Accounts
bought earlier keep the rules they were sold with. The Request a Payout window shows the limit.

- Daily Payouts Add-On: "No longer sold. Accounts that already have it keep it: one winning day is enough..."
- Payout Caps table: say "For accounts bought from [deploy date]. Older accounts show their own caps on the Rules tab." and use the
  table in `docs/plans-2026.md` (2027 Lineup: caps 1-3, payout 4 on, paid before review) for all four plans.

## plans-pricing/02-essential-plan.md, 03-prime-plan.md, 04-instant-plan.md (change these numbers)

- Essential 50K price $159 (was $149), reset $111, first-3 cap $1,250. No activation fee. Keep 100% 20%. "Lowest price" wording: Starter is now the lowest; Essential is the lowest with no activation fee.
- Prime 50K price $229 (was $219), reset $160. Caps now rise: $1,000 / $1,750 / $2,500 / $3,000 on payouts 1-3, then $1,500 / $2,500 / $3,000 / $3,500. Keep 100% 15% (extends the 100% first payout to the first 3).
- Instant first-3 caps $750 / $1,500 / $2,000 / $2,500, then $1,000 / $2,000 / $2,500 / $3,000. Not part of bundles. Keep 100% 25%.
- All plans: each payout up to 50% of profit (accounts bought from the deploy date).

## plans-pricing/05-free-reset-add-on.md and 06-daily-payouts-add-on.md (add at the top)

> This add-on is no longer sold, at checkout or on a reset. If your account already has it, it keeps working exactly as before.

## plans-pricing/07-bundles-and-promo-codes.md

- Bundles: Starter, Essential and Prime. Instant accounts are not part of bundles. Promo codes and bundles never take an account
  below half its price. The Starter activation fee is never discounted.

---

## _fin/custom-answers.md (Sky): add

- **Is there an activation fee?** Only on Starter: $129 / $149 / $199 / $249 by size, once, after you pass and before the funded
  account opens. Essential, Prime and Instant have none. Your account's Rules tab shows the fee it was sold with.
- **How much can I take out per payout?** On accounts bought from [deploy date], up to 50% of the account's profit per payout, up to
  the cap for your plan and size. Older accounts keep their own rules. The Request a Payout window shows the amount.
- **Can I still buy Free Reset or Daily Payouts?** No, they are no longer sold. Accounts that have them keep them.
- **What does Keep 100% cost?** 20% of the price on Starter and Essential, 15% on Prime, 25% on Instant. 100% split on your first 3
  payouts.

Sky's account answers already include these per account (`server/finconn.js`: `activationFee`, `fundedPayoutLimits`,
`perPayoutShareOfProfitPct`, `perPayoutProfitLimit`, `payoutCap`).

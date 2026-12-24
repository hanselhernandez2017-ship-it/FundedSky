# Departments

FundedSky's work is split into eight departments. Each works on its own, and all share one picture of the business.

| Tag | Department | Owns | Roles it uses |
| --- | --- | --- | --- |
| ENG | Engineering | Site, checkout, trader dashboard, FundedSky Trade, back office, server | eng-lead, senior-dev, developer, junior-dev, qa, reviewer |
| DES | Design | Canvas, design system, new screens | design-lead, designer |
| PAY | Payments & Payouts | Processors, checkout money flow, refunds, chargebacks, payouts, KYC flow | senior-dev, reviewer, finance-analyst |
| RISK | Risk | Rule abuse, payout holds, detectors, identity links, card/promo abuse | risk-analyst, senior-dev |
| SUP | Support | Help Center, Intercom and Fin, Discord, support macros | support-lead, marketer |
| LEG | Compliance & Legal | Terms and policies, legal versions, claims in copy, processor and jurisdiction rules | compliance-lead, reviewer |
| MKT | Marketing & Growth | Copy, SEO, promos, campaigns, affiliates, packs content | marketer, design-lead |
| FIN | Finance | Revenue, refunds, payout liability, pack and promo costs, reconciliation | finance-analyst |

## Same Page Rules
1. **Read first, every task:** `docs/company/STATE.md`, `docs/company/DECISIONS.md`, your department brief here, then only
   the `docs/areas/` brief your task touches.
2. **One source of truth per fact.** Plan numbers: the live catalog. Rules: the code. Owner decisions: `DECISIONS.md`.
   If you find two places disagreeing, report it; don't pick one silently.
3. **Report back to the controller, never to the owner.** End every report with:
   - **STATE updates:** facts in `STATE.md` that changed or were wrong.
   - **Backlog updates:** items to add, close or re-order in `BACKLOG.md`, with the department tag.
   - **Needs from other departments:** what you need from whom (e.g. "LEG: wording check of refund text").
4. **Cross-department work goes through the controller.** A department doesn't edit another department's files; it asks.
   The controller runs the other department and merges both.
5. **Hand-offs that always happen:**
   - Anything a trader reads about money, payouts, refunds, packs or rules: SUP updates the Help Center and LEG checks the
     wording, in the same round as ENG's change.
   - Any price, discount, card or payout change: FIN re-checks cost, RISK checks abuse paths.
   - Any visual change: DES keeps the canvas in step.
6. The standing rules and lanes in `CLAUDE.md` apply to every department.

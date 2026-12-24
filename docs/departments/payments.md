# Payments & Payouts (PAY)

**Mission:** traders can pay safely, get refunds by the rules, and get paid out correctly and on time.

**Owns:** processor integrations (TailoredPay, Stripe, Confirmo), webhooks, checkout money flow (`server/payments.js`,
`server/core.js` pricing), refunds and chargebacks, payouts and the pay lock (`core.js`, `finance.js`, `flows.js`), Rise, KYC
flow with Sumsub, staging test payments.

**Roles:** senior-dev for all code (reviewer sign-off always), finance-analyst for reconciliation, qa on staging only.

**Rules:** never handle keys — the owner pastes them in Back Office › Settings › Integrations. Test payments only on the
local copy or staging. Processor policy questions (e.g. Stripe's prohibited list) go to LEG before any live payment.

**Always hands off:** any change traders feel (refunds, payout timing, limits) → SUP + LEG; limits and cards → RISK + FIN.

**Current focus:** see `BACKLOG.md` (PAY) — processor decision, gateway sync, Rise, staging purchase test.

# Area: Server (payments, KYC, emails, integrations, rules)

Node.js + Express + Postgres. Entry is `server/index.js`. The schema is in `server/schema.sql` and is created on boot; migrations are in `server/migrate.js` and `mig_e.js`.

## Files
| What | Where |
|---|---|
| Routes for the public site, auth, checkout and webhooks | `server/index.js` |
| Back office API | `server/admin.js` |
| Trader API | `server/trader.js` |
| Sign-in, sessions, `BASE()` (public URL) | `server/auth.js`, `mfa.js`, `google.js` (Google callback always on the main domain) |
| Subdomains and cookies shared across them | `server/hosts.js` |
| Prices, notifications, audit log | `server/core.js` (`priceCart`, `notify`, `audit`) |
| Payments, Stripe, receipts, refunds | `server/payments.js` |
| Trading rules engine, simulated feed | `server/rules.js`, `ruletable.js`, `sim.js` |
| Third-party keys and calls (Sumsub, Rise, Track1099, Crisp, etc.) | `server/integrations.js`, configured in Back Office › Settings › Integrations |
| KYC (Sumsub): webhook, copying verified details (`kycSync`), document photos (`kycDocs`, `kycImage`) | `server/flows.js` |
| Emails: `mail.sendT(key, to, vars)`, templates | `server/mail.js`, templates in `server/emaildefs.json` (one line JSON; edit by load + dump with `ensure_ascii=False`) |
| Email list, welcome codes | `server/maillist.js` |
| Affiliates: list, apply, commission, payouts | `server/affiliates.js` |
| Packs and credits, competitions, certificates | `server/packs.js`, `comps.js`, `certs.js` |
| Mock data | `server/mock.js`, `seed.js` (`MOCK_DATA=wipe` before launch) |
| Card-testing defences: rate limits on orders and payments, decline caps (counters in `rate_counts`) | `server/guard.js` |

## Rules for this area
- **Who works here:** money, sign-in, sessions, KYC, payouts, commission, schema and webhooks are **senior-dev** work and need **reviewer** sign-off.
- **Third-party services:** never call them from tests. For Sumsub use a local stand-in with `SUMSUB_BASE` (non-production only).
- **Write endpoints:**
  - Check the role with `need()`.
  - Validate input with `clean()`.
  - Write to the audit log for anything a trader would care about.
  - Return plain-English errors through `bad('...')`.
- **Webhooks:** must stay idempotent (Sumsub keeps a list of seen events).
- **Checking changes:** run `node --check server/<file>.js` after every edit. Restart with `tools/dev/up.sh` and test the endpoint with curl using `--resolve <host>:80:127.0.0.1 -b fs_sess=<token>`.
  In a lane (`docs/lanes.md`), restart with `tools/dev/lane.sh up <name>` and use the lane's port in place of 80.
- **Lanes and `DEV_HOST_PORT`:** `server/hosts.js` adds `DEV_HOST_PORT` to the subdomain addresses it builds (`urlFor`) so lane redirects keep their port. It is set only by `lane.sh` and is ignored in production and on Railway.
- **Session and link tokens are stored hashed** (`sessions.token` and `tokens.token` hold the SHA-256; `req.sess` is that key, `req.sessTok` the cookie). A test session inserted with a raw token (`hashed=false`) still works and is hashed by the server soon after.
- **Paid but not fulfilled:** `payments.sweepUnfulfilled` (automations) finishes paid orders without `meta.fulfilled` after 2 minutes; `core.fulfilOrder` is idempotent and returns `already: true` when it did nothing.

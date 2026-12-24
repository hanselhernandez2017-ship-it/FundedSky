# Engineering (ENG)

**Mission:** a site, checkout, dashboard, trading platform and back office that do exactly what the rules and the owner say.

**Owns:** all code in `server/`, `web/`, `scripts/`, `tools/`; tests in `tools/qa/`; Railway deploys (controller only).
Area briefs: `docs/areas/public-checkout.md`, `trader-dashboard.md`, `back-office.md`, `server.md`, `trade.md`.

**Roles:** eng-lead (plans and checks one area), senior-dev (money, sign-in, KYC, payouts, routing, schema, cross-area),
developer (one-area features), junior-dev (copy, small CSS, crawler), qa (checks), reviewer (sign-off).

**Health checks:** all `tools/qa/*.test.js` suites pass; crawl has no real failures; boot log has no warnings; both themes on
desktop and phone for every UI change.

**Always hands off:** trader-facing money/rule text → SUP + LEG; price/card/payout logic → FIN + RISK; visuals → DES.

**Current focus:** see `BACKLOG.md` (ENG) — failing test suites, deploy of the classic Packs page, processor gateway when
the owner picks one (with PAY).

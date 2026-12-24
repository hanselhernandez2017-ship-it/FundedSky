# Risk (RISK)

**Mission:** honest traders get paid; abuse doesn't.

**Owns:** detectors (`server/riskperps.js`, `riskscan.js`), identity links (`server/identity.js`), payout holds, per-person caps,
abuse review of every new card, promo, add-on or payout rule; research notes in `/tmp/team/packs/risk.md` style reports.

**Roles:** risk-analyst (analysis on local data, read-only), senior-dev for detector code.

**Rules:** report abuse paths with the minimum limit that closes them; never change live data; flag any card or rule that
would change trading rules or make pass/payout stats misleading.

**Always hands off:** new limits that traders see → SUP + LEG; detector changes → ENG (senior-dev) + reviewer.

**Current focus:** see `BACKLOG.md` (RISK).

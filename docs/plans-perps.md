# Perps plans (catalog)

The plans FundedSky sells since the perps conversion. The plan of record is `docs/plans/perps-conversion.md` ("Plans (catalog)");
this page describes how the catalog stores it. Code: `server/catalog.js` (default catalog, a fresh database starts with it) and
`server/lineupperps.js` (the one-time update of a database that has the futures catalog). Tests: `tools/qa/lineup_perps.test.js`.

## Plans
Three one-step evaluations, all traded on our own platform, **FundedSky Trade** (`platforms: ['FundedSky Trade']`, no platform
choice). No activation fee, no resets (`resets: false`), no time limit, no minimum days. Floor (lowest price any discount can reach)
is half the price, rounded.

| Plan | Badge | 5K | 10K | 25K | 50K | 100K | 200K | Target | Daily loss | Max loss |
|---|---|---|---|---|---|---|---|---|---|---|
| Sprint (`sprint`) | | $25 | $45 | $115 | $219 | $419 | $829 | 9% | 3% | 4% |
| Classic (`classic`) | Recommended | $49 | $89 | $219 | $399 | $769 | $1,499 | 10% | 3% | 6% |
| Wide (`wide`) | | $59 | $109 | $279 | $529 | $999 | $1,949 | 10% | 4% | 8% |

## Rule sets: `planRules[plan][size] = { version: 1, eval, funded }`
Both phases:
- `mode: 'perps'` (how the rule engine tells a perps account from a futures one)
- `dll` / `dllPct`, `maxLoss` / `maxLossPct`: USD and percent of the starting balance
- `ddType: 'static'` (max loss from the starting balance), `dllMode: 'breach'`, `dllBase: 'dayStartEquity'` (the higher of balance
  and equity at 00:00 UTC), `day: 'UTC'`
- `lev`: leverage cap by market class: `btc_eth` 10, `top10` 5, `crypto` 3, `equity` 4, `metals_energy` 8, `fx` 0 (off)
- `oiPct: 1`: a **percent** of the market's Hyperliquid open interest. Per-market overrides in kv `trade.markets` are **fractions**
  (0.01 = 1%); `server/trade/policy.js` converts.
- `minDays: 0`; `consistency`, `scalp`, `news`, `inactivity`: `null` (no rule); `overnight`, `weekend`: `true`

Evaluation adds `target` (USD) and `targetPct`. Pass only when flat and at target.

Funded adds the payout terms (read by `server/trade/payquote.js`, plan values win over its kv defaults):
- `split: 80` (90 with the 90% Split add-on), `payoutMin: 50` (USD, on the trader's share)
- `capPctFirst: 5`, `capPctLater: 8`, `capFirstN: 3`: cap in **percent** of the starting balance for payouts 1 to 3, then after
- `firstDays: 3`, `profDayPct: 0.5`: the first payout needs 3 profitable days of at least 0.5% (**percent**) of the starting balance
- `bestDayPct: 0.4`: best day at most 40% of the window's profit (a **fraction**)
- `newDay: true`: one new profitable day between payouts
- USD equivalents for older screens: `cap { first, later, lifetime: 0 }` (0 = no lifetime cap), `winDayMin` (0.5% in USD),
  `buffer: 0`, `daysBetween: 0`, `reviewAfter: 0`

## Add-ons (ids exact)
- `split90`: 90% Split, +20% of the evaluation fee, `split: 90`
- `feeBack`: Fee Back, +15% of the evaluation fee, `refund: 'firstPayout'` (the fee is paid back with the first payout, on top of
  the trader's share, not from the account)

## Other catalog fields
- `traderCaps { eval: 400000, funded: 200000 }`: most starting balance a trader may hold at once, per kind
- `evalRules`, `fundedCaps`, `evalCommon`, `fundedCommon`: the older shared blocks, filled with **Classic's numbers at every size**.
  The Back Office publish check needs `evalRules[size]` and `fundedCaps[size].first > 0` for every size on any plan. The rule
  engine reads each plan's own `planRules`; these blocks are not the source of any perps rule.
- Bundles and the discount ladder are unchanged. No promo codes in the default catalog.

## The one-time update (`server/lineupperps.js`)
On a database whose catalog is still futures, at start-up:
- kv `migr.lineupperps.v1` is claimed first (two servers starting together: one applies it). A claim with nothing saved that is older
  than 10 minutes is taken over by one server. If the change fails before saving, the claim is given back.
- In one transaction (catalog row locked): accounts without a rule snapshot get one from the old catalog; Sprint, Classic, Wide go in
  first with their rule sets, add-ons and trader caps; Starter, Essential, Prime and Instant are set `active: false` and nothing else
  about them changes; Keep 100% gets `forSale: false` and is taken off the retired plans; Free Reset and Daily Payouts stay retired;
  the shared blocks get Classic's numbers (sizes only the futures plans have, 150K, keep theirs). Version History gets the catalog from
  before (if missing) and the new one; an audit row `catalog.lineupperps` lists what changed.
- Saved directly, not through `core.saveCatalog`, whose `syncPhases` would copy the changed shared values into the retired plans.
- Never runs again once saved, so a later owner edit or a roll back stays. A catalog that already sells perps (a fresh database) only
  records `skipped`.
- The older futures updates (`planmigr`, `plans2026`, `keep100`, `lineup2027`) run at start-up only while the catalog is not perps yet.
  `lineup2027.backfillFees` still runs.

Accounts already sold keep their stored rules (`accounts.rs`) and fees (`accounts.fees`): their rules, payout quotes and fees are the
same before and after the update.

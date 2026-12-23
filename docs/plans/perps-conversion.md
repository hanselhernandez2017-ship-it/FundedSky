# FundedSky → perps prop firm: conversion plan (rebuild)

Owner's decision: **FundedSky stays FundedSky** (brand, fundedsky.com, design, structure, back office, payouts, KYC). Futures go.
Every eval, funded and competition account trades on **our own platform, FundedSky Trade** (`server/trade/*`, `web/trade/*`,
trade.fundedsky.com). No trading-platform choice anywhere. Nothing goes live until the owner says "deploy".

Work happens on branch `perps-conversion` (backup pushed to GitHub after every merge; Railway deploys only `main`).
A first build of this plan was lost when the workspace was replaced (never pushed); this file records what was built
and decided so the rebuild matches it.

## Plans (catalog)
- Plans `sprint`, `classic` (badge Recommended), `wide`; one-step evaluation; sizes 5K, 10K, 25K, 50K, 100K, 200K.
- Prices (USD): Sprint 25/45/115/219/419/829 · Classic 49/89/219/399/769/1,499 · Wide 59/109/279/529/999/1,949.
- Rules: Sprint target 9%, daily loss 3%, max loss 4% · Classic 10% / 3% / 6% · Wide 10% / 4% / 8%. Max loss static (from
  starting balance). Daily loss measured from the day's start equity (higher of balance and equity at 00:00 UTC). No time
  limit, no minimum days, no activation fee, no resets. Pass when flat and at target.
- Funded: split 80% (90% with add-on), payouts in Rise or USDC as FundedSky does today, $50 minimum on the trader's share,
  first payout needs 3 profitable days ≥ 0.5% of starting balance, caps 5% of starting balance for payouts 1–3 then 8%
  (`capFirstN` 3), best day ≤ 40% of the profit in the payout window (window from funding or from the last paid payout that
  left no profit carried; window profit includes profit already paid inside it), one new profitable day between payouts
  (`newDay`, default on). Fee Back refunds the evaluation fee with the first payout (paid on top, not from the account).
- Leverage by class: BTC/ETH 10x, top-10 coins 5x, other crypto 3x, stocks/indices 4x, metals/energy 8x, forex 0 (off).
- Open-interest cap: plan `oiPct` is a **percent** (1 = 1% of the market's Hyperliquid open interest); per-market overrides
  in kv `trade.markets` are **fractions** (0.01 = 1%). `policy.js` converts.
- Add-ons (ids exact): `split90` (+20% of fee, split 90), `feeBack` (+15% of fee, refund with first payout).
- Per-trader caps: `traderCaps {eval: 400000, funded: 200000}`.
- Retired (owner to confirm): Starter, Essential, Prime, Instant (active:false), Keep 100% and Daily Payouts and Free Reset
  (forSale:false). Accounts already sold keep their stored rules and fees.
- One-time catalog update `server/lineupperps.js` (kv `migr.lineupperps.v1`, claim before change, Version History entry);
  boot runs the old futures lineups only when the catalog isn't perps yet.

## Rule engine contract
- Mode chosen per account: rule set (`a.rs.o` snapshot, else catalog `planRules[plan][size]`) has `mode:'perps'` on
  `.eval` and `.funded`. Futures accounts keep their exact old `rulesFor` output.
- `rules.js`: `snapshotForTrade(cat,a)`, `perpsCheck(S,{equity,dayStartEquity,open,status})` → `{lines,left,breach,pass}`,
  `perpsLines`, `dayStartEquity`, `utcDay`, `utcMidnight`, `levClass`, `levCap`, `isPerps`; `payoutQuote` for perps calls
  `require('./trade/payquote').quoteFor(r,a,opts)` synchronously (bridge sets it), fails closed without data.
- `server/trade/payquote.js`: pure `computeQuote({account,days,payouts,settings,feeRefundCents,stop})`, `DEFAULTS`,
  `KV_KEY='store.payouts.perps'`, `normalizeSettings`, `loadSettings`, `withRules` (plan rule values win over kv defaults).
  Integer micro-USD maths. Only `paid` closes a window; requested/approved/failed block a new request.
- Engine (`server/trade/engine.js`/`policy.js`): `openProp`, `byFs`, `withAccount` (locks trade_accounts **before**
  accounts), `adjust` (with `shiftDay`), `pauseIn`, `closeIn`, `reinstate`, `setRules`, `pause/unpause/close/enforce/rollDue`;
  rule checks after every fill, on the price loop, after funding and staff changes; breach = cancel orders, close at mark,
  status `breached` (never `liquidated`); pass only flat and at target; stale price postpones checks and the day roll;
  `trade_events` outbox kinds: opened, day_closed, breached, passed, adjusted, paused, unpaused, reinstated, closed,
  rules_changed (each with an audit row). One Railway replica until the engine has a leader.
- Trade API: `GET /api/trade/accounts`; every account route takes `acct` (`123` or `T123`, default Practice); other users'
  ids → 404; orders refused on breached/passed/paused/closed (cancel always allowed; close/reduce-only allowed when paused);
  per-account stream.
- Bridge (`server/trade/bridge.js`): purchases open trade accounts in the same transaction; tx hook mirrors balance/phase/
  days into `accounts`/`days`; outbox worker delivers emails/bell/Discord once (by event key); payouts request/deny/cancel
  via `withFs` + `adjust` (keys `payout:<id>:hold|release`), write `balance_after`, `quote` (with `quote.day`), `fee_refund`;
  `preload(rows)` must run before `R.payoutQuote` in every caller; sim skips trade-linked accounts; `SIM_FEED=off` → no
  futures ticks; `fills.loginVars` gives `trade_url`, `trade_cta`, `trade_acct`; `priceCart` ignores any old platform value;
  nightly reconcile reports drift; reset orders on perps accounts refused.
- Trading day: `util.tradeDate` = UTC date; weekends are trading days.

## Lanes (rebuild order; ≤4–6 at once, no shared files within a wave)
1. **rules** (schema.sql, trade/schema.sql, rules.js) · **catalog** (catalog.js, lineupperps.js, index.js boot block, tests,
   docs/plans-perps.md) · **payquote** (trade/payquote.js + test)
2. **engine** (trade/engine.js, policy.js) · **trade-api** (trade/api.js) · **day-utc** (util.js, riskscan.js, riskui.js:
   perps detectors lev/oi/funding/latency, futures detectors retired) · **checkout** (web/pages Main/Payment/Confirmed,
   web/runtime site.js: no platform pills)
3. **bridge** (trade/bridge.js, core.js, sim.js, fills.js, index.js start line) · **trade-picker** (web/trade/*) ·
   **catalog-board** (web/admin/pages/catalog.*, planmigr.js syncPhases leaves perps/retired sets alone) ·
   **trading-board** (Trading Platform board: platforms.* pages/boards, trade/adminapi.js, halts/close-only/Halt All)
4. **writers** (admin.js, payments.js, packs.js, automations.js, comps.js: reset refusal first, all balance writers through
   the engine, disputes pause/close, caps, finance pays amount + fee_refund, catalog/payout-settings validation) ·
   **emails** (emaildefs.json, mail.js, Emails board) · **dashboard** (web/src/*, trader.js) · **risk-settings boards** ·
   **support-health boards**
5. **home/SEO** (landing2 HeroT, seo.js) · **rules/legal/blog/certs** (legal texts marked `review: pending`) ·
   **help/edu/finconn** · **discord** (dc_*.js, calendar.js) · **dashboard copy** (Resources, RULE_ALL perps branch)
6. **mock data in perps shape** · **futures cleanup** (old lineups, sim futures generator, calendar stubs, agreementVars
   perps wording, reset emails off for perps) · **QA end to end** · **reviewer** · owner says deploy → set `TRADE_ON=1`,
   `SIM_FEED=off`, wipe mock data.

## Open owner decisions (defaults in use)
Logo "futures" badge (unchanged until decided) · retired plans · 1% OI cap · BLACKFRIDAY promo (now applies to nothing) ·
halted market: checks wait (default) vs close at last price · old blog posts: one-time swap at deploy vs manual · US
traders unchanged · payout methods unchanged · KYC at first payout · free practice account kept · hedging later, paused.

## Deploy runbook (only when the owner says "deploy")
1. Reviewer sign-off on both halves; QA green; owner decisions recorded; legal text reviewed (and VERSION/EFFECTIVE bumped if the owner wants re-acceptance).
2. Check production: count rows in trades/trades_reset/trades_void (qty rewrite), live futures accounts still trading (they freeze with SIM_FEED=off and UTC trading day).
3. Set Railway variables first: SIM_FEED=off. Keep ONE replica.
4. MOCK_DATA=wipe before (or with) TRADE_ON=1 — otherwise the engine judges mock positions on live prices and fires breach webhooks/alerts.
5. Push main → Railway builds. On boot: schema, qty migration (own step, lock_timeout), lineupperps catalog switch, bridge sweep opens any missing trade accounts (covers sales made by the old instance during the overlap).
6. TRADE_ON=1 and BLOG_SWAP_PERPS=1 (owner chose the automatic swap). Before pushing: set EFFECTIVE in server/legaldocs.js to the deploy day.
7. Smoke test on production with no purchases: home, /checkout prices, /rules, admin control board, Health trade tiles.

## Owner decisions (2026-12-20, from the owner in chat)
- Logo badge: "futures" → "perps" (same #7CC4FF badge, black text, wordmark size).
- Funded breach email keeps the 30-day window to request eligible pre-breach profit.
- Fee Back refunds what was actually paid (share of the order); accounts with no paid order get none.
- Breach closes positions at the mark price.
- Reinstate refused if the account would breach again immediately.
- Halted market held by a prop account: reduce-only everywhere until checks run.
- Live competition board ranks on closed profit; open positions count when end() closes them.
- Reward "Free Reset" → "15% Off Any Evaluation".
- Packs: retire reset / reset-coupon / skip-a-day / rule-removal cards; split card capped at 90%; reward "95% Split" → 90%.
- After passing: unchanged (agreement, then funded account on FundedSky Trade; KYC before first payout).
- Live fundedsky.com has no real futures traders: futures can be switched off fully.
- Blog: automatic swap at deploy (BLOG_SWAP_PERPS=1).
- Live saved content (help, lessons, rewards): one-time update at deploy; staff-edited entries kept and listed.
- Legal texts approved as written by the owner; bump VERSION/EFFECTIVE so traders accept again.
- (2026-12-20, owner) Inactivity Shield retired (perps has no inactivity rule). Mythic chance halved on every pack (the freed share goes to the lowest tier each pack draws) so expected cash per pack stays as before. Legal EFFECTIVE = the deploy day (controller sets it just before pushing).
- (2026-12-20, owner) Top Mythic card stays the $500 Balance Card live uses today (DEF aligned to $500); halved Mythic odds applied to live's saved pack config by a one-time step.

## Deployed 2026-12-21 13:00 UTC (owner said "deploy")
- Commit e78f0d7 on main; Railway deployment 6aad7af3 SUCCESS. Variables set first (no deploy): SIM_FEED=off, MOCK_DATA=wipe, SEED_DEMO=0, TRADE_ON=1, BLOG_SWAP_PERPS=1. One replica (iad).
- Found production CRASHED since 2026-12-21 11:24 UTC (and failing since 12-04): Node < 22 (no built-in WebSocket for the price feed) and an uncaughtException from 404 sendFile fallbacks after a client abort. Fixed in e78f0d7 (.node-version 22, engines >=22, !res.headersSent guards).
- Boot: qty migration ok; blog swapped; catalog perps; content partial (8 staff-edited entries kept, kv migr.contentperps.v1); packs replaced; odds halved; legal 3.0 recorded; mock wiped (10,219 traders, 13,015 accounts); feed hyperliquid; "no payment processor: checkout is off".
- One error at wipe: comps snapshot comp_ranks_user_id_fkey (not repeated). C-08 (ended, 1 real entrant) and C-09 (live, 3 real entrants) sample competitions were kept because real traders entered them.
- Checked live: home title perps, /rules tables match the catalog, checkout title Sprint/Classic/Wide, no errors after boot.
- (2026-12-21, owner) Pricing table: new layout — options first (A/B/C). New pack cards: discount/fee perks and payout perks (not trading perks, not free accounts); owner picks between 2 lineups. Competitions: same format, perps wording/rules; competition accounts and evaluation prizes use Classic (labels say so). C-08 $150K funded 1st prize → $200K Classic funded. Affiliate commission stays on Fee Back. "As Seen On" press logos hidden until real.
- (2026-12-21, owner) Packs: lineup A+ (docs/plans/pack-lineup-options.html; checkout-value cards + Fast Track First Payout at Epic). Every coupon card gets a dollar cap. Payout perk cards only on funded accounts from paid orders (not competition prize accounts).
- (2026-12-21, owner) Catalog: three plans, each sold as 1-Step or 2-Step; sizes 5K–200K. Names: Starter (id sprint) / Classic (id classic) / Pro (id wide) — ids unchanged, display names only. 1-Step rules and prices unchanged. Owner left these to the controller's recommendation (to confirm with the owner): 2-Step = phase 1 8%, phase 2 5%; loss limits Starter 3%/5%, Classic 4%/8%, Pro 5%/10% (daily/static max); 2-Step about 10% below 1-Step (docs/plans/catalog-proposal.html); funded accounts use the plan's 1-Step limits whichever route; phase 2 opens automatically (new account, no agreement/KYC until the final pass); pack cards/coupons apply to both routes; competitions and free-evaluation rewards stay Classic 1-Step. Build order: catalog + Back Office + engine flow first (2-Step plans stay Draft, not sold); pricing table and checkout after. Implementation plan: docs/plans/two-step-plan.md.

## Owner decisions — readiness audit (2026-12-22)
- Headline "Get Funded to Trade Perps" replaces "Trade Our Capital" (landing, SEO, footers).
- 2-Step refund: only if never traded, within 14 days (same as 1-Step); none after Phase 1.
- Closures: terms change to match the system (unsent payouts on banned/deleted accounts denied; no automatic fee refund).
- Payout review time stays "1–2 business days".
- Funded max loss: trailing from the highest balance, locking at the starting balance (all plans, 1-Step and 2-Step funded).
- Reward codes and pack cards respect the price floor and the 50% max discount.
- Payouts: at least 7 days apart, max $20,000 per trader per calendar month.
- Rewards store: price the split reward by size, dollar-cap reward discounts, trim the 5-account reward and require a minimum spend.
- Severe risk detectors (hedge, copy, group, duplicate identity/payment, latency) HOLD payouts until staff review.
- Payout request locks the funded account: no trading while the payout is under review (so it can't breach meanwhile); trading resumes when the payout is paid, denied or cancelled (kept locked between approval and sending).
- Breached funded accounts: the 30-day post-breach payout window (Dec 20) is dropped; emails and terms don't promise it (owner, 2026-12-22).
- 2-Step funded accounts use the plan's 1-Step funded limits (owner confirmed 2026-12-23).
- Email subjects stay in sentence case (owner, 2026-12-23).

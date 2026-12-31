# Backlog (all departments)

One list for everyone. Each item: department tag, short title, status, owner (role), notes. The controller keeps it in order;
agents propose additions under "Backlog updates" in their report. Status: Todo, Doing, Waiting (on owner or outside party), Done.

| # | Dept | Item | Status | Notes |
| --- | --- | --- | --- | --- |
| 1 | PAY | Card processor that accepts prop firms | Waiting (owner) | TailoredPay needs gateway sync (duplicate-charge protection, refunds/chargebacks back into FundedSky); Stripe policy prohibits funded prop trading |
| 2 | PAY | TailoredPay gateway sync | Todo | Build only if the owner picks TailoredPay; senior-dev + reviewer |
| 3 | PAY | Connect Rise for payouts | Waiting (owner) | Owner enters keys in Back Office |
| 4 | PAY | Staging test purchase end to end | Waiting (owner) | Owner pastes sandbox keys into staging Back Office; staging domains must verify |
| 5 | PAY | Live Stripe account tidy-up | Waiting (owner) | Live webhook; statement descriptor FUNDEDSKY.COM; support email |
| 6 | ENG | Fix 5 failing local test suites | Done | All 80 tools/qa suites pass (stale tests updated) |
| 7 | ENG | Deploy classic Packs page + phone wrap fix | Done | Deployed 2026-12-24 (97623d1) |
| 8 | SUP | help.fundedsky.com HTTPS | Done | Live with HTTPS Dec 23 |
| 9 | SUP | Help Center FAQ sub-headings | Done | Questions set to H3 in both FAQs |
| 10 | SUP | Intercom Fin (Sky) custom answers review | Done | Guidance fixed (Instant, ET, platforms); retired articles off for Fin |
| 11 | LEG | Lawyer review of Terms 4.2, Refund Policy, pack rules | Waiting (owner) | |
| 12 | LEG | Company details in Back Office | Waiting (owner) | Legal name, address, tax number, support email |
| 13 | DES | Canvas TraderApp boards rebuilt from today's app | Done | Canvas 1798073974-0899 |
| 14 | DES | Pack opening/reveal frames on canvas | Todo | Optional |
| 15 | FIN | Recheck pack costs after first month of real orders | Todo | Comeback Pass cost understated since the rule loosened |
| 16 | RISK | Comeback Pass on near-free staff-code orders | Waiting (owner) | Exclude orders under a set amount? |
| 17 | OPS | Delete SEED_DEMO variable in Railway production | Waiting (owner) | |
| 18 | OPS | Slack alerts webhook | Waiting (owner) | |
| 19 | MKT | Leverage limits and OI caps shown in Help Center match live trading settings | Todo | Verify live trading settings |
| 20 | MKT | Remove the FundedSky Hoodie (merch) from the rewards store | Todo | Owner: no merch at launch. Seed default in server/content-seed.json + live Back Office store item (needs the owner's Chrome) |
| 21 | ENG+SUP | Sky (Fin) says a reset link was sent when Forgot Password's hourly cap blocks it | Done | Deployed 02eb4b9; Intercom times out at 15 s, Sky now answers within 10 s (merged, reviewer signed off) |
| 22 | ENG | Checkout sticky pay bar slimmer on phones; shorter cookie banner on phones | Todo | Owner to decide |
| 23 | DES | Public and checkout phone boards in step with main | Done | Canvas 1798076704-ea45 |
| 24 | DES | Rebuild or remove old CheckoutApp screens (You're In, Buy Credits, Reset, Receipts, Sign In) | Doing | Designer |
| 25 | SUP | Help Center 'Resetting Your Password' (18695639): add 3 reset emails an hour, newest link works; Fin guidance: on ok:false read the action's message, never say sent | Done | Article and Fin guidance updated Dec 23 |
| 26 | MKT | Swipe hint on stats tiles (phones) | Done | Deployed 02eb4b9 |
| 27 | ENG+DES | Mobile pixel-perfect audit of every public page and checkout (6 QA agents), then fixes | Doing | Brief: /tmp/team/mobile-qa/BRIEF.md |
| 28 | MKT | Blog: publish perps articles; old futures draft 'essential-prime-or-instant-which-plan' to retire | Todo | Check what live shows |
| 29 | ENG+SUP | Review Intercom's 'needs attention' security flags on the 8 Sky data connectors | Todo | Chat-collected data and a request header flagged; owner to look in Intercom › Data connectors |
| 30 | ENG | /leaderboard uses the policy-page header (no menu or theme toggle) | Todo | Give it the site header |
| 31 | ENG+MKT | Should Get the Bundle preselect five accounts in checkout? | Todo | Owner decision |
| 32 | DES | Gold kept on competitions closing card and affiliate Gold tier (both have trophies) | Todo | Owner/DES to confirm |
| 33 | DES | Some two-word headings wrap one word per line on narrow phones | Todo | e.g. Frequently / Asked Questions |
| 34 | DES | Canvas: rebuild phone checkout, cookie banner, WelcomePopup, auth and /rules boards after the mobile pass | Todo | Public boards refreshed (canvas 1798081643-c35f); rest after QA frees the local copy |
| 35 | SUP | Help Center spacing standard applied to all 69 live articles | Done | Rule in docs/departments/support.md |
| 36 | DES | Canvas boards and Help Center header image: centred logo badge | Done | Help Center live; canvas 1798132501-2c24 (no old badge styles left); visual check of boards still to do |
| 37 | ENG | Reset page offers "$0 / Reset for Free" on a FundedSky Trade evaluation (/reset?acct=FS-50K-2353 locally) but the server refuses: "FundedSky Trade evaluations cannot be reset". Hide reset for these accounts (senior-dev, checkout) | Open | senior-dev |

## From the Trade 2 "Easy To Trade" risk review (2026-12-26, /tmp/team/trade2/easy/risk-review.md)
- [ENG/RISK] `server/riskscan.js` roundTrips counts a chain of Reverse flips as one round trip, hiding fast flips from the `latency` detector. Split flips before Reverse goes live (server/, reviewer sign-off).
- [ENG] Live engine: check that the old stop and take profit rows are removed after a position flip.
- [done] Trade 2 mock dayRoll already uses max(balance, equity) (ledger.js:612).
- [ENG] Real Trade 2 adapter must send the trailed Max Loss floor and allow a null `dailyLoss`.
- [RISK] After launch, watch the `latency`/`hft` alert and payout-hold rate (one-click, hotkeys, Reverse).
- [LEG/owner] For the lawyer (Trade 2 easy-trading round, /tmp/team/trade2/easy/leg-review.md): (1) can a sizing helper coexist with Terms 4.3 line 93 ("risking most of the allowed loss on a single trade"), and what share is safe (default set to 40% of today's loss room); (2) is any "safe" label acceptable (renamed to "Max Size Inside Limits"); (3) is a One-Click note that the first order ends the 14-day refund option needed; (4) Terms line 5 says "Florida limited liability company" but the company is MEGATRADER HOLDINGS INC.
- [SUP] Help article "Trading Faster On FundedSky Trade" (one-click, hotkeys, Max Size Inside Limits; fast tools don't change the rules) once Trade 2 wording is final. Add Stop Market and Stop Limit to "Funding, Fees and Orders".
- [ENG] Reverse as one order in the live engine (Risk + LEG), before Reverse goes live.
- [LEG/lawyer] Trade 2 share card and logos (/tmp/team/trade2/easy/g/leg-review.md): L1 does CFTC 17 CFR 4.41(b) simulated-performance statement reach a trader's share card; L2 FundedSky liability for traders' posts made with its branded card; L3 nominative use of coin logos (not just names) in the app and on the card.
- [MKT] No rewards for sharing P&L cards and no reposting trader cards until LEG/lawyer answer L2; never reward only winning cards; reposts need the trader's permission (Terms line 143) and a "generally expected results" disclosure.
- [RISK] Define exactly how a "profitable day" is counted for payouts (after fees? balance or equity?) so the Portfolio calendar hint is exact.

## Trade 2 go-live (plan: /tmp/team/trade2/live/plan.md, owner chose "replace it, staff first" 2026-12-27)
- [ENG] Trade 2 for everyone: Stop-Market/Stop-Limit entry orders, IOC/Post Only, Isolated margin (needs a schema change). Hidden while staff-only.
- [ENG] Older candles on scroll for Trade 2 live; error codes from the trade API.
- [LEG/owner] Before switching Trade 2 to all traders: Max Size Inside Limits 40% vs Terms 4.3 line 93 (hide for traders until answered), One-Click refund note, share card L1-L3 (card off for traders until answered), Terms line 5 company name, TradingView licence.
- [RISK] Watch latency/hft alerts after the Trade 2 switch.
- [SUP/LEG] Status wording for closed, liquidated and competition accounts in Trade 2; the simulated-trading disclosure line.
- [ENG] Trade engine: a full close also cancels the waiting TP/SL of other resting entries on that market (pre-existing; found in Trade 2 go-live lane 1).
- [ENG] Back Office Recent Control Changes: include trade.v2.mode switches.
- [ENG] Trade API error codes are derived from message text (api.js codeOf): put a code on HttpError (util.js) and h() (index.js) so rewording can't change codes; CSRF 403 has no code.
- [ENG] Hyperliquid margin tiers for mmr (hl.js + engine.js); older candles beyond the 500-bar cache (feed.js).
- [ENG] trade_fills ALTERs: move to a lock_timeout step like qtyNumeric (reviewer note 1).
- [ENG] Automated test for version.decide and POST /api/admin/trade/v2 in trade_adminapi.test.js.
- [RISK] Riskscan flip split (Reverse) goes live with the next deploy for ALL prop accounts: expect new `latency` payout holds; review the hold queue after deploy.
- [SUP] After the next deploy, the old platform also cancels a position's old TP/SL when the position flips ("Position flipped").
- [ENG] Trade 2 live: list route could send tradingDays/dayStartEquity/margin per account; specific codes for position limit and too many orders; Portfolio empty rules card on Practice.
- [ENG] Before trade.v2 = all: hide Max Size Inside Limits and the share card for traders until the lawyer answers (server-sent feature flags in /api/trade/boot).
- [RISK/owner] Crossing-limit hotfix: on production, find open limit orders placed before the fix whose price is >5% from the mid (e.g. sells resting near $1) and cancel them with an audit reason; and run /tmp/team/trade2/live/risk_cross_limit.sql (read-only) to check for past abuse. Needs the owner (Railway Postgres query tab).
- [ENG] engine.js placeOrder: refuse with 409 when q.mid is missing instead of leaving a typed price unbounded; price improvement for resting fills.
- [SUP] Tell the trader when a limit priced far through the market is saved at the 5% slippage bound (order reason / ticket hint / Help Center line).
- [QA/ENG] Crawler: app Resources "Buy" reaches checkout with a 400 on /api/cart/price (seen in Trade 2 QA 2026-12-27; re-check; checkout is off with no processor).
- [ENG] Low: a resting limit whose partial fill flattens the position still loses its own TP/SL (engine can't tell if the rest keeps resting).
- [ENG] Trade 2: editing TP/SL on a resting (unfilled) limit order needs a server route; server-written messages may contain raw market ids.
- [ENG] Trade 2: Undo of a sized (partial) TP/SL restores it as whole-position, replacing the existing TP/SL of that kind (toast says so).

## External trading engine (PTE) integration (plan: /tmp/team/pte/plan.md, docs /tmp/team/pte/, started 2026-12-27)
- [ENG] PTE lanes 1-21 in three waves (wave 1 running: client, fake engine core + streams, schema, plan-to-config map, settings, webhook receiver, WebSocket).
- [owner] Send the engine team the questions (URLs, key + secret via secure channel, webhooks, IPs, limits, instruments, rule semantics, missing endpoints); enter key + secret in Back Office › Settings › Integrations › Trading Engine.
- [LEG/SUP] Wording differences once the engine team answers (price source, funding interval, slippage bound, halted markets, daily loss base, funded trailing). Publish only when traders move.
- [FIN] Payout split in our ledger (profitShareRate 1); Balance Card mode. [RISK] Engine risk flags vs riskscan.
- [ENG] Trading Engine page: Reconciliation panel (kv pte.reconcile.report) + Run Check Now admin route (reconcile.nightly()).
- [RISK/ENG] Engine Risk Flag row: lock "What It Does" (server forces Alert Only); feed PTE positions to the leverage/OI detectors; decide what a pause rule does during a payout lock (today: skipped); test the uncertain-answer path of the PTE pause.
- [FIN/RISK] Choose pte.cardMode (KEEP_LIMITS default / SCALE_LIMITS) and pte.staffAdjustMode (KEEP_LIMITS default / SCALE_LIMITS / COUNT_AS_PROFIT; our engine today effectively counts staff credit as profit).
- [ENG] Non-PTE staff adjust sends two bells (admin.js + bridge 'adjusted'). Engine team: does a refused adjustmentId count as used?
- [ENG] PTE WebSocket host only checked before connecting (not at connect time; needs ws package or undici Agent).
- [FIN/ENG] Decide a separate, audited path to record a hand-sent PTE payout the engine never approved (today the send gate blocks it).
- [ENG] PTE follow-ups from review: prune pte_inbox; payquote should count PTE positions (engine refuses with open positions today -> staff deny); a timed-out payout POST the trader cancels can leave the engine in PAYOUT_REVIEW (reconcile catches it nightly); integrations.pteTest uses plain fetch after a DNS check; confirm with the engine team that trader tokens are scoped by traderId; build trade_fills_ext_one CONCURRENTLY if trade_fills is large; run pte_proxy test (needs PTE_FAKE + local server) before mode staff.
- [DES/owner] 100K size badge uses sizeart.js "gold" tier, but gold is for trophies only; it now also shows in Trade 2.
- [SUP/LEG] Review new Trade 2 engine-account sentences: IOC/post-only not filled, engine halt, engine cancel reasons (server/pte/tradeapi.js).
- [ENG/engine team] trailingLockProfit meaning (our line copies the fake: min(peak - rate*limitBase, initial + lock)); replay journals for any engine accounts created before the floor fix (check count of engine='pte' on production first).
- [SUP/LEG] Word the payout refusal bell ("Payout X could not be requested ... because ...").
- [ENG] PTE: payouts review_refused not retried with backoff (sweep alerts every 10 s until staff deny); tradeapi TIF_IN own-key check; move cancelPayout comment (core.js) back above cancelPayout.
- [SUP/LEG] Engine-refused payout: bell text, and whether an email is wanted (today bell only + "Trading resumed" bell).
- [RISK] Confirm the real engine raises the trailing peak on balance adjustments (our mirror does, which errs safe).
- [ENG] PTE instruments.js: require QUOTES.includes(quote) when base/quote come from the instrument object (inverse perp guard), after the real engine's quote values are known from diagnostics.
- [DES/owner] Logo source for newer coins (SUI, HYPE, PEPE, WIF, TON...) and stocks/indices (trademarks): paid licensed logo service vs official press kits vs keep letter badges.
- [SUP/LEG] Help Center and rules text: trading fees now differ by market class (crypto 0.045%/0.015%, stocks/indices/commodities 0.020%/0.005%). [ENG] Engine (PTE) accounts: no separate stocks fee; market rows show trade.cfg rate not the account's own.
- [ENG][RISK] Engine team answers (Roman, Dec 28 19:11 ET): daily loss = max(SOD balance, SOD equity) minus allowance from initial size, 00:00 UTC, breach at <= (matches ours: update server/pte/config.js dailyLossBase note to "matches"). Halts: checks and liquidations suspended for holders during an explicit halt; stale data skipped, last valid mark kept. Per-instrument max leverage exists (effective = min(account, instrument); CRWD/NET 3x, WTIOIL 10x, SP500 20x). Funded: EOD_TRAILING (EOD closed-balance HWM, lock at configurable profit) exists; ours trails per closed trade with lock at start -> asked Roman; owner may choose EOD instead. Fees: account-level only (per-class on roadmap). OI: not available (fixed cap fallback for 28 engine-only pairs). Limits: REST 20 rps per subject (configurable), WS 200 accounts/connection, 20 connections; no IP allowlist needed. Partial TP/SL via reduce-only OCO with quantity -> wire TP levels on engine accounts. Not yet: Stop Limit, trailing stop, leverage change. Open: payout deduction vs daily loss.
- [ENG][owner] Roman has the engine rules doc (https://claude.ai/artifact/BNnzUqrVP1aGBKxaLfeTxV), answers expected Dec 29-30. When they arrive: map engine field names for start-of-day equity / max-loss level / peak (server/pte/live.js dayBase/withEngineMax, Q-E2); confirm day-roll for idle accounts (Q-E1, else "Updating" all day); engine defaults for unsent rules (provision.js compare, reconcile config defaults, Q-E3); /stats funding sign and gross before/after fees (analytics.js, reconcile.js); trading-days definition; per-trade closed-balance trailing with lock at start (funded move); per-class fees; OI per instrument. Also: run Run Check Now on prod once (owner's PC was off Dec 29).

## From the Roman API v1 adoption (Dec 31)
- [owner] Send Roman the question list (COUNT_AS_PROFIT floor, refused adjustmentId, WS cap ≥36, EVALUATION_V1 per plan, thin list refresh, RISK_FLAG/DAILY_REPORT/PING schemas, funding, trading hours, min order, cross_hedge, pauseReason values, max-trades event, open position when a market max drops).
- [LEG/lawyer] Terms 4.4 bundle: leverage ceilings, payout hold + post-payout room, staff rule-change grounds/notice, Risk Settings paragraph, order-types sentence, ID check timing (docs/legal/drafts/).
- [SUP] Help Center: engine notes (order types, halts, payouts, funded promotion), new Risk Settings article, "FundedSky Trade" → SkyX in ~15 articles; publish 18695761 when the owner asks.
- [ENG] Back Office saved copies: leverage FAQ (Content) and blog post "Leverage Limits by Market" (Blog) need the "up to" text.
- [ENG] Picker leverage on our-engine accounts should use the account cap; "winning day" wording in rules.js:382 / Daily Payouts add-on; dc_giveaway test date-dependent; test for a rule change on a closed-balance funded account.
- [RISK] Engine vs our-feed OI precedence; offer history-sensitive rule changes (migrateTerms)?
- [FIN] Engine daily reports show payouts under balanceAdjustments.

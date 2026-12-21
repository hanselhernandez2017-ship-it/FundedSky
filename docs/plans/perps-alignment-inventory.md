# Perps alignment inventory: pricing, competitions, affiliates, packs and rewards (eng-lead audit, 2026-12-21)
Repo /home/claude/fundedsky @ bb67855 (main, clean). Local copy on port 80 (I started it with tools/dev/up.sh because nothing was running).
Screenshots: /tmp/team/audit/shots/ (pricing-{dark,light}-{d,m}.png, pricing-funded-dark-d.png, pricing-funded-light-m.png, *-full.png).
Rendered page text: /tmp/team/audit/text/*.txt. Priority: P1 = wrong or broken for traders or money, P2 = futures-shaped or inconsistent, P3 = cleanup.

## 1. Landing-page pricing table (home #plans)
How it is built: markup web/landing2/HeroT.dc.html:4433-4459 (section.pc2); data in the `pc` builder HeroT:5608-5633. Plans and prices come from
window.__LP.CAT (server/landing.js:146, from publicCatalog in server/index.js:206-209, which is rulesFor output in the old futures shape:
contracts, ddType, news, closeAt, instant*, resetPct). Plan pills (3), then one card per size (6) with 7 evaluation rows or 8 funded rows (flip).
Prices and target/daily/max match server/catalog.js PERPS and /rules (checked 50K Classic: $399, $5,000 / $1,500 / $3,000).
- P1 Funded view is incomplete versus /rules (server/rulespage.js:44-53): no best-day limit (40% of window profit), no 0.5% minimum per profitable
  day, no "one new profitable day between payouts", no Fee Back. HeroT:5627. Rows should read from CAT.rules[..].funded (consistency=40,
  winDayMin) the way rulespage does.
- P1 Add-ons are not shown anywhere in the pricing section (90% Split +20%, Fee Back +15%, CAT.addons). Only checkout shows them.
- P2 Hard-coded values: "Up to 10x" leverage for every plan and size (HeroT:5626; catalog has per-class lev: 10/5/3/4/8/off), "(90% Add-On)"
  (HeroT:5627, should come from addons.split90.split), "Payouts 1 to 3" (should use capFirstN), PTAG/PCT fallbacks (HeroT:5308-5309).
- P2 Futures leftovers: "Activation Fee: None" row on every card (HeroT:5626) and the whole activation logic ACTP/fromAct/fundFrom/noActTxt
  (HeroT:5316-5367); `kind: 'Instant Funding'` and `instant` branches (HeroT:5325, 5429). Replace the dead rows with perps facts
  (Weekends tradable / 24/7, pass when flat at target, markets).
- P2 "Most Popular" pill hard-coded on 50K (HeroT:5615, 4439) while the plan badge says "Recommended": two promo labels, and "Most Popular" is
  an unbacked claim (area rule: no made-up social proof). Use the catalog badge or a size flag in the catalog.
- P2 "Keep up to 80% of the profit" (lv.split = min funded split, HeroT:5347; used in footer 5241, competitions/packs pages) contradicts
  "90% with the add-on" elsewhere. Say "80%, or 90% with the add-on".
- P2 Funded flip keeps the evaluation price header ("200K Funded $1,499 one-time payment"): reads as if a funded account is sold.
- Layout 1440x900 (both themes, pricing-*-d.png): 6 cards in a 3x2 grid (HeroT:2040), ~1,000 px of cards; 4 of 7 rows identical on all 6 cards
  (Time Limit, Minimum Days, Activation Fee, Leverage); "one-time payment" printed twice per card; mono font puts a visible gap in "$1,499".
- Layout 390x844 (pricing-*-m.png): plan pills scroll and the third ("Wide") is cut off; the target/daily/max line under each plan is hidden on
  phone (HeroT:4215); size cards scroll from 5K, so the highlighted 50K is the 4th swipe.
- P3 Dead CSS: the old `.x-pricing .pr-*` block HeroT:557-697 is not used by any markup. Public /api/catalog still returns retired add-ons
  (reset, daily, split100 with Prime/Instant pricing), resetPct and instant* blocks.
- Recommendation: owner wants "something different" here, so design-lead should show options on the canvas (e.g. a single comparison table with
  sizes as columns like /rules, a plan × size price grid with shared rules once, or one card with plan and size pickers), then a developer
  builds the chosen one reading every number from the catalog.

## 2. Competitions (server/comps.js, admin competitions, public /competitions, dashboard, Discord, emails)
Format today: free practice account per competition, opened as kind 'comp' on FundedSky Trade with the rules of planFor(): the comp's own
`plan` if set, else Classic (comps.js:138-143). There is no plan picker in the admin form, so every comp runs Classic (3% daily, 6% max, no target).
Ranking: realized balance (closed profit) on the live board; end() closes open positions at mark before the final ranking (matches owner decision).
Prizes: funded / eval / credits / cash per place (comps.js:37-70). Emails compend/compwin are clean of futures text.
- P1 Live data: production kept C-08 (ended, 1 real entrant) and C-09 (live, Dec 1-31, 3 real entrants) (perps-conversion.md deploy record).
  C-08 1st prize is a "$150K Funded Account": no 150K perps size, so sendPrize fails (comps.js:512 "There is no $150K account"). C-09 started
  Dec 1 before the deploy, so its entrants' accounts may be futures accounts now frozen (SIM_FEED=off; bridge.openMissing only opens untouched
  perps accounts). Read-only check on production needed; owner decides the C-08 prize substitute and C-09 handling.
- P1 Retired-plan sizes accepted: admin SIZES (web/admin/pages/competitions.js:136) and server validation (comps.js:117,128) take sizes from all
  plans including retired ones, so $150K can be picked. planFor then silently opens a $100K Classic account (nearest size), and a $150K prize
  only fails at send time. Filter to active, for-sale plans.
- P1 Prize plan is undefined: "$50K Funded Account" is created on planFor(cat, size) without the comp's plan (comps.js:512); "Free $25K
  Evaluation" is a free_eval coupon with size only (comps.js:523), which core.priceCart (core.js:138) applies to ANY plan, so a winner can take
  Wide ($279) instead of Sprint ($115). Pass meta.plan (core already supports it, as dc_giveaway does) and name the plan in labels.
- P2 Rules shown to entrants never say which loss limits apply, that a breach ends the entry, leverage caps, or that ranking is on closed profit
  with open positions closed at mark at the end: RULES_TEXT comps.js:96-100, FAQ HeroT:5552-5555, "The leaderboard moves as you trade" HeroT:5547.
- P2 Free-text "How to Win" rule (comps.js:108,132 `rule`) can promise what the engine does not do (mock M-2 "no day above 30% of total"); the board
  only ranks by profit. Make it a fixed choice or a hint.
- P2 "Every time is Eastern Time." while the schedule shows UTC: HeroT:4955.
- P2 Discord: daily leaderboard posts after 5:00 PM ET with an ET date (discord.js:682-684) although comp days are UTC; /rules in Discord shows the
  comp end at ET midnight (dc_account.js:172 etAt(...)) and defaults the ranking to "Best return".
- P2 Home hero dashboard mock says "Dec 1 December Consistency Challenge starts. $100K practice account" (HeroT:4346, static text on live).
- P3 Canvas sample comps (HeroT:5460-5464, 5560-5561) and admin cert sample (rewards.js:159) use $150K prizes/sizes.
- Rank tiers (comps.js:74-77: 6/12/18/24% of size) still fit Classic rules; no change needed.

## 3. Affiliates (server/affiliates.js, admin page, public /affiliates, dashboard, emails)
Commission basis: rate% of every paid order total except reset and credits orders (affiliates.js:54,109-112), so add-ons are included; tiers
Bronze 10%/5%, Silver 12%/8%, Gold 15%/10%; Rise, 30-day hold. Emails affapplied/affok/commission/affstatement/affpaid are clean.
- P1 Dashboard share text still says futures: "Share your link with friends who trade futures." (web/src/tr_pages2.js:68) and share message/title
  "Trade futures with FundedSky." / "FundedSky: trade futures with our capital" (tr_pages2.js:76). Goes out to the public via share buttons.
- P2 Owner decision: commission is paid on the full order incl. the Fee Back add-on, and Fee Back later returns the evaluation fee with the first
  payout. Decide whether commission is clawed back when Fee Back pays (money: senior-dev + reviewer).
- P2 Public calculator (HeroT:5420-5430) defaults to the $10K column (afSz ?? 1, HeroT:5425) so the example earnings read $4.20; Plan rows say "Evaluation"
  only; it ignores add-ons. Default to $50K/Classic and mention add-ons count.
- P3 Canvas fallback sizes [25K..150K] HeroT:5425; affiliate legal text is clean.

## 4. Packs and rewards
Cards active per rarity after the retirements (packs.js:22-58, RETIRED_FX :59): Common c5 Extra 5% Off; Uncommon u10 Extra 10% Off; Rare r15 Extra
15% Off; Epic esplit Split Boost +5% (to max 90); Legendary l100 90% Split; Mythic mcash $500 Balance Card. One card per rarity, 6 in all; three
rarities are plain coupons, so Scalper (60% Common) is almost always "5% off". Retired 10 (cday, crs, cnews, ucons, uidle, rreset, rcons, e25,
l50, m150). Odds (live = DEF): Scalper 60.025/30/7.5/2/0.45/0.025, Day Trader 50.075/35/11/3/0.85/0.075, Swing 42.2/36/15/5/1.6/0.2,
Sniper 0/62.4/28/7/2.2/0.4, Mastermind 0/0/84.5/12/3/0.5 (Mastermind is 84.5% the 15% coupon).
- P1 Card numbers say "/16" (web/runtime/packart.js:109) while pages say "6 Cards to collect": visible on public and dashboard packs pages.
- P1 eligible('eval') and 'any' accept competition accounts (packs.js:397-403: comp accounts are kind evaluation). Harmless today (no active eval
  cards), but any new eval balance/rule card must exclude a.comp first.
- P2 Overlap: Legendary 90% Split card and Epic +5% are useless on an account that bought the 90% Split add-on; Rewards r5 "Payout Split Up to
  90%" (content-seed.json rewards) overlaps both.
- P2 Rewards: r4 "Free $25K Evaluation, any plan" costs $115 to $279 depending on plan (name the plan); r2 15% for 3,000 vs r3 25% for 4,000 credits
  is an odd ladder; admin reward drawer still offers "Also Works on Resets" (web/admin/pages/rewards.js:183) and defaults a split reward to 95
  (rewards.js:211, then rejected by the 90 cap); content.js:38 keeps the free_reset type label; staff can still issue free_reset coupons
  (server/admin.js:1753).
- P3 DEF ladder (packs.js:52-55: 3 accounts = 2 Scalper, 5 = all five packs) differs from live (3 = Day Trader, 5 = Swing + Day Trader); align DEF.
  AdminPacks.dc.html:331-355 still lists retired effect types (marked retired).
Supported fx today with no new code (perps-safe): coupon (any %), account (free evaluation of any on-sale plan and size, e.g. Free $5K Sprint,
Free $10K Classic; acctOnSale + createAccount open it on FundedSky Trade), balance on funded (smaller +$50/$100/$250 cards), split add/to (capped 90).
Possible with care: balance on an evaluation (head start; goes through engine.adjust with shiftDay; must exclude comp accounts; can tip an account
to its target). New code needed: credits-back card, free add-on at checkout (90% Split / Fee Back: priceCart), Fee Back attach-after-purchase,
payout-cap boost, faster first payout (2 profitable days), best-day relief for one payout (payquote), free competition re-entry. Leverage boosts not
recommended (risk).

## 5. Other visible futures leftovers (quick sweep)
- P1 /blog eyebrow "Guides for Futures Traders" (HeroT:5695), on live after the blog swap.
- P1 (not perps, standing area rule) "As Seen On" press logos (Investing.com, Benzinga, Business Insider, Stocktwits, Yahoo Finance, AP) are shown
  to every visitor on home, packs, competitions and affiliates (HeroT:4421, 4692, 4897, 5057; gated by `yes: true`, HeroT:5574). The
  public-checkout brief forbids invented "As Seen On" logos unless real. Owner to confirm.
- P2 Dashboard Resources keeps a "News Calendar" tab and "Next High-Impact News" (tr_pages2.js:88-103, ET), and the dashboard home "News Calendar";
  perps has no news rule (admin side was renamed Macro Events).
- P3 Old futures branches remain in dashboard for legacy accounts (tr_pages1.js:42 "6:00 PM ET", tr_pages2.js:102-108 platforms/hours): fine only
  while futures accounts exist; live has none, so they can go in the futures cleanup.

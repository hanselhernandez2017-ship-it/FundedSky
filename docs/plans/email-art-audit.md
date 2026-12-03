# Email Art Audit

Every email in `server/emaildefs.json` (87) plus the two campaign layouts, checked one by one for a mismatch between what the email is about and its hero object, tone, sender and labels. Triggered by the owner's note: the "Did We Solve It?" support email showed the blue trader card, which looks like a credit card.

## Cause

`heroOf()` in `server/mail.js` picked the object by family. The "updates" family (welcome, support, identity, platforms, appeals, affiliates) and the milestone `affok` had no object of their own, so they fell through to `return 'card'`, the blue trader card. Some marketing emails without an offer got the gift card, and a few alerts got a gauge that reads as a risk limit.

## Objects (one per topic)

| Object | Topic | Emails |
|---|---|---|
| `padlock` | Security; an account locked | confirm, pwreset, pwchanged, newlogin, twofa, twofaoff, emailchg, delreq, export, suspended |
| `receipt-plain` | Money records, open or failed | payfail, cardfail, actfee, renewsoon, renewfail1, renewfail2, renewpause, cardexp, paydeny, payretry |
| `receipt` | Money records, done | order, refund, resetdone, payreq, payok, renewok, subcancel, commission, affstatement |
| `hourglass` | Account decisions; time running out | inactive1, breach, fbreach, banned, acctclosed, appeal |
| `dial-amber` | Risk warnings | dailywarn, ddwarn, consistency, inactive2, strategy |
| `gift` | Offers with a code or percent | abandon1, abandon2, sale, listwelcome, campaign-promo |
| `card` | A trading account | firstbuy, ready, resetoffer, reinstated |
| `clipboard` | Paperwork: rules to read, a form, an agreement, payout setup (new) | firstday, agreement, risesetup, taxform |
| `chat` | Support tickets (new) | ticket, reply, closed |
| `idcard` | Identity check (new) | kyc, kycmore, kycno |
| `newspaper` | Briefs, product news, news-only campaigns (new) | brief, product, campaign-news |
| `target` | The profit target, another shot (new) | halfway, target, winback |
| `calendar` | Market hours, news times | news, holiday |
| `certificate` | Certificates | certificate, paycert |
| `envelope` | A message from the team; also the neutral fallback for any email not mapped (new) | appealdec, notice |
| `key` | Getting in: welcome, account unlocked (new) | welcome, unlocked |
| `link` | Affiliate program (new) | affapplied, affok |
| `magnifier` | Something under review (new) | payhold, review |
| `payslip` | Money sent to you | paysent, affpaid |
| `screen` | Trading platforms: a move, an incident (new) | platswitch, outage |
| `card-funded` | The funded account | funded |
| `clock` | Maintenance | maint |
| `coins` | Payout available | eligible |
| `idcard-ok` | Identity verified (new) | kycok |
| `medal` | Competitions | compend |
| `medal-silver` | Competition place (by place) | compwin |
| `rating` | Asking for a review (new) | reviewask |
| `trophy` | Evaluation passed | passed |

`dial-blue` is no longer used by any email (kept for the info alert level). `medal-gold` and `medal-bronze` show for 1st and 3rd place.

## Summary

- Emails checked: 87 + 2 campaign layouts.
- Hero object changed: 37 (36 emails + the news-only campaign).
- Other fixes: affok, banned, kycno, newlogin, outage, paydeny, target (see the verdicts).
- OK as they were: 52 (hero kept).

## Per Email

Tone and sender are after the change. Stats: the big-figure labels (STATS), shown only when the value holds a digit.

| Id | Name | Flow | Sender | Subject | Family / Tone | Figures | Object (before → after) | Verdict |
|---|---|---|---|---|---|---|---|---|
| `confirm` | Confirm Your Email (required) | signup | FundedSky Security | Your FundedSky code: {code} | security / blue | - | `padlock` | OK. A sign-up code: the padlock fits; no figures. |
| `welcome` | Welcome to FundedSky | signup | FundedSky | Welcome to FundedSky, {first_name} | updates / blue | - | `card` → **`key`** | Mismatch: the trader card (looks like a payment card) on a welcome sent before anything is bought. Now the key: "You're In". |
| `firstbuy` | Pick Your First Evaluation (marketing) | signup | FundedSky | Still deciding, {first_name}? | offers / blue | - | `gift` → **`card`** | Mismatch: the gift card, but this email has no code or discount (it compares sizes). Now the trader card: choosing an account. |
| `order` | Order Confirmed (required) | orders | FundedSky Billing | Order confirmed: {plan} {size} | receipts / blue | Total Paid, {plan} | `receipt` | OK. Receipt with the check seal. |
| `ready` | Your Evaluation Is Ready (required) | orders | FundedSky | Your {size} {acct_kind} is ready to trade | updates / blue | {acct_kind} Account | `card` | OK. The trader card stands for the new trading account and its login. |
| `firstday` | Your First Trading Day | orders | FundedSky | Before your first trade, {first_name} | updates / blue | - | `card` → **`clipboard`** | Mismatch: trader card on an email about three rules. Now the clipboard (rules to read). |
| `payfail` | Payout Could Not Be Sent (required) | payouts | FundedSky Payouts | Your {amount} payout could not be sent | receipts / amber | Came Back | `receipt-plain` | OK. Plain receipt, amber callout. |
| `cardfail` | Payment Didn't Go Through (required) | orders | FundedSky Billing | Your payment didn't go through | receipts / amber | Not Charged | `receipt-plain` | OK. Plain receipt, amber callout. |
| `refund` | Refund on Its Way (required) | orders | FundedSky Billing | Your refund of {amount} is on its way | receipts / blue | Refunded | `receipt` | OK. Receipt with the check seal. |
| `abandon1` | Your Account Is Still Waiting (marketing) | abandon | FundedSky | Your {size} account is still waiting | offers / blue | Off With Your Code, Hours to Use It | `gift` | OK. Gift card: it carries a code and a percent. |
| `abandon2` | Last Chance: Code Ends Tonight (marketing) | abandon | FundedSky | Your {pct} code ends soon | offers / blue | Off With Your Code | `gift` | OK. Gift card: the code is ending. |
| `halfway` | Halfway to Your Target | progress | FundedSky | You're halfway to your target | updates / blue | Profit So Far, Profit Target | `card` → **`target`** | Mismatch: trader card on progress toward the profit target. Now the target. |
| `target` | Target Reached | progress | FundedSky | Target hit. {days} more trading day{days_s} to go. | updates / blue | More Day{days_s} to Trade, Trading Days So Far | `card` → **`target`** | Mismatch: trader card. Now the target. Also fixed the heading "2 More DayS." (the plural s was title-cased) to "2 More Days." in render. |
| `dailywarn` | Close to Your Daily Loss Limit (required) | progress | FundedSky Risk | You're at 80% of today's loss limit | alerts / amber | Left Before the Limit, Lost Today, Daily Loss Limit | `dial-amber` | OK. Amber gauge with the limit bar. |
| `ddwarn` | Close to Your Max Drawdown (required) | progress | FundedSky Risk | You are {left} from your drawdown floor | alerts / amber | Left Before Your Floor, Balance, Your Floor | `dial-amber` | OK. Amber gauge with the limit bar. |
| `consistency` | Consistency Rule Check | progress | FundedSky Risk | One day is carrying most of your profit | alerts / amber | From Your Best Day, Most Allowed | `dial-amber` | OK. Amber gauge for a rule that is being measured. |
| `inactive1` | We Haven't Seen You Trade | progress | FundedSky | Your account closes after {idle_limit} without a trade | updates / blue | Without a Trade, Before It Closes | `card` → **`hourglass`** | Mismatch: trader card on "your account has been quiet". Now the hourglass (time running out), blue tone kept. |
| `inactive2` | Account Closing for Inactivity (required) | progress | FundedSky Risk | {account} closes in {idle_in} | alerts / amber | Until It Closes, Closing Date | `dial-amber` | OK. Amber gauge: the warning before it closes. |
| `breach` | Your Account Was Closed (required) | breach | FundedSky Risk | Your {size} evaluation has ended | alerts / calm | - | `hourglass` | OK. Calm hourglass for an account decision (the owner's design for closures). |
| `resetoffer` | Reset Reminder (marketing) | breach | FundedSky | Reset {account} and start fresh | offers / blue | To Start Again | `gift` → **`card`** | Mismatch: the gift card, but there is no discount (full reset price). Now the trader card: resetting the account. |
| `winback` | Ready for Another Shot? (marketing) | breach | FundedSky | Ready for another shot, {first_name}? | offers / blue | - | `gift` → **`target`** | Mismatch: the gift card with no offer in it. Now the target ("another shot"). |
| `resetdone` | Your Account Is Reset (required) | breach | FundedSky Billing | {account} is reset and ready | receipts / blue | Paid | `receipt` | OK. Receipt with the check seal (paid reset). |
| `passed` | You Passed (required) | funded | FundedSky | You passed the {size} evaluation | milestones / green | Evaluation Passed | `trophy` | OK. Gold trophy (gold allowed: a trophy). |
| `kyc` | Verify Your Identity (required) | funded | FundedSky Security | Verify your identity to get paid | updates / blue | - | `card` → **`idcard`** | Mismatch: trader card on an identity check. Now the identity card. |
| `kycok` | Identity Verified (required) | funded | FundedSky Security | You're verified, {first_name} | updates / blue | - | `card` → **`idcard-ok`** | Mismatch: trader card. Now the identity card with the blue check seal. |
| `kycmore` | We Need One More Document (required) | funded | FundedSky Security | We need one more document | updates / amber | - | `card` → **`idcard`** | Mismatch: trader card. Now the identity card (amber tone kept). |
| `kycno` | We Couldn't Verify Your Identity (required) | funded | FundedSky Security | We couldn't verify your identity | alerts / calm | - | `hourglass` → **`idcard`** | Mismatch by topic: the closure hourglass. Now the identity card (calm tone kept). Preview sample also showed "Declined by the bank" as the reason; added a KYC sample reason (preview only). |
| `agreement` | Sign Your Funded Agreement (required) | funded | FundedSky | Your funded agreement is ready to sign | updates / blue | Profit Split | `card` → **`clipboard`** | Mismatch: trader card on an agreement to sign. Now the clipboard with a pen. |
| `actfee` | Activation Fee Due (required) | funded | FundedSky Billing | Activate your funded account | receipts / blue | Activation Fee | `receipt-plain` | OK. Plain receipt: a fee to pay. |
| `funded` | Your Funded Account Is Live (required) | funded | FundedSky | Your funded account is live | milestones / green | Profit Split | `card-funded` | OK. Trader card marked Funded. |
| `certificate` | Your Funded Certificate (marketing) | funded | FundedSky | Your FundedSky certificate | milestones / green | - | `certificate` | OK. Framed certificate. |
| `fbreach` | Your Funded Account Was Closed (required) | funded | FundedSky Risk | Your funded account has been closed | alerts / calm | - | `hourglass` | OK. Calm hourglass. |
| `eligible` | You Can Request a Payout | payouts | FundedSky Payouts | Your first payout is ready to request | milestones / green | Available, Your Split | `coins` | OK. Silver coins: money available. |
| `payreq` | Payout Request Received (required) | payouts | FundedSky Payouts | We got your payout request | receipts / blue | Requested | `receipt` | OK. Receipt for the request. |
| `payok` | Payout Approved (required) | payouts | FundedSky Payouts | Your {amount} payout is approved | receipts / blue | Approved | `receipt` | OK. Receipt with the check seal. |
| `paysent` | Payout Sent (required) | payouts | FundedSky Payouts | {amount} is on its way to you | milestones / green | Sent to You | `payslip` | OK. Payout slip with the green sent seal. |
| `paycert` | Share Your Payout Certificate (marketing, off by default) | payouts | FundedSky | Your payout certificate is ready | milestones / green | First Payout | `payslip` → **`certificate`** | Mismatch: the payout slip (same as "Payout Sent") on a certificate email. Now the framed certificate. |
| `payhold` | Payout On Hold (required) | payouts | FundedSky Risk | Payout {payout} needs a closer look | alerts / amber | On Hold | `dial-amber` → **`magnifier`** | Mismatch: the gauge reads as a risk limit. "Needs a closer look": now the magnifying glass (amber tone kept). |
| `risesetup` | Set Up Payouts with Rise (required) | payouts | FundedSky Payouts | Set up Rise to get paid | receipts / blue | - | `receipt-plain` → **`clipboard`** | Mismatch: a receipt slip, but nothing was paid; it asks the trader to finish Rise onboarding. Now the clipboard. |
| `taxform` | Tax Form Needed (required) | payouts | FundedSky Payouts | One form before your first payout | receipts / blue | - | `receipt-plain` → **`clipboard`** | Mismatch: a receipt slip for a tax form. Now the clipboard (a form to fill in). |
| `renewsoon` | Renews in 3 Days (hidden) | billing | FundedSky Billing | Your {plan} renews on Nov 25 | receipts / blue | - | `receipt-plain` | OK (hidden). Plain receipt. |
| `renewok` | Renewal Receipt (required, hidden) | billing | FundedSky Billing | Receipt: {plan} renewal | receipts / blue | - | `receipt` | OK (hidden). Receipt with the check seal. |
| `renewfail1` | Renewal Payment Failed (required, hidden) | billing | FundedSky Billing | Your renewal didn't go through | receipts / amber | - | `receipt-plain` | OK (hidden). Plain receipt, amber. |
| `renewfail2` | Second Try Failed (required, hidden) | billing | FundedSky Billing | Second try failed: update your card | receipts / calm | - | `receipt-plain` | OK (hidden). Plain receipt, calm. |
| `renewpause` | Account Paused for Payment (required, hidden) | billing | FundedSky Billing | {account} is paused | receipts / blue | - | `receipt-plain` | OK (hidden). Plain receipt. See concerns: blue tone for a paused account. |
| `subcancel` | Subscription Cancelled (required, hidden) | billing | FundedSky Billing | Your subscription is cancelled | receipts / blue | - | `receipt` | OK (hidden). Receipt with the check seal. |
| `cardexp` | Card Expiring Soon (hidden) | billing | FundedSky Billing | Your card on file expires this month | receipts / blue | - | `receipt-plain` | OK (hidden). Plain receipt. |
| `pwreset` | Reset Your Password (required) | security | FundedSky Security | Reset your FundedSky password | security / blue | - | `padlock` | OK. Padlock. |
| `pwchanged` | Password Changed (required) | security | FundedSky Security | Your password was changed | security / blue | - | `padlock` | OK. Padlock. |
| `newlogin` | New Login to Your Account (required) | security | FundedSky Security | New login from {device} | security / blue | - | `padlock` | OK. Padlock. Subject was "New Login From {device}" (the only Title Case subject); now "New login from {device}" like every other subject. |
| `twofa` | Two-Step Login Turned On (required) | security | FundedSky Security | Two-step login is on | security / blue | - | `padlock` | OK. Padlock. |
| `twofaoff` | Two-Step Login Turned Off (required) | security | FundedSky Security | Two-step login is off | security / blue | - | `padlock` | OK. Padlock. |
| `emailchg` | Email Address Changed (required) | security | FundedSky Security | Your FundedSky email was changed | security / blue | - | `padlock` | OK. Padlock. |
| `delreq` | Account Deletion Requested (required) | security | FundedSky Security | We got your request to delete your account | security / blue | - | `padlock` | OK. Padlock (privacy, from Security). |
| `export` | Your Data Export Is Ready (required) | security | FundedSky Security | Your data export is ready | security / blue | - | `padlock` | OK. Padlock (privacy, from Security). |
| `review` | Trades Under Review (required) | rules | FundedSky Risk | Some of your trades are under review | alerts / blue | - | `dial-blue` → **`magnifier`** | Mismatch: a gauge for "trades under review". Now the magnifying glass. |
| `strategy` | Prohibited Strategy Warning (required, hidden) | rules | FundedSky Risk | A warning about your recent trades | alerts / amber | - | `dial-amber` | OK (hidden). Amber gauge for a warning. |
| `suspended` | Account Locked (required) | rules | FundedSky Risk | {account} is locked | alerts / calm | - | `hourglass` → **`padlock`** | Mismatch: the closure hourglass on "Your Account Is Locked" (nothing is closed). Now the padlock (calm tone kept). |
| `unlocked` | Account Unlocked (required) | rules | FundedSky Risk | Your FundedSky account is unlocked | updates / blue | - | `card` → **`key`** | Mismatch: trader card. Now the key. |
| `banned` | Account Closed by FundedSky (required) | rules | FundedSky Risk | Your FundedSky account is closed | alerts / calm | - | `hourglass` | OK. Calm hourglass. Row label "Trading accounts closed" fixed to Title Case "Trading Accounts Closed". |
| `reinstated` | Account Reinstated (required) | rules | FundedSky Risk | {account} is active again | updates / blue | - | `card` | OK. Trader card: the account is active again. |
| `acctclosed` | Account Closed After Review (required) | rules | FundedSky Risk | {account} has been closed | alerts / calm | - | `hourglass` | OK. Calm hourglass. |
| `appeal` | Appeal Received (required) | rules | FundedSky Risk | We got your appeal | updates / blue | - | `card` → **`hourglass`** | Mismatch: trader card. Now the hourglass (a decision pending). |
| `appealdec` | Appeal Decision (required) | rules | FundedSky Risk | The decision on your appeal | updates / blue | - | `card` → **`envelope`** | Mismatch: trader card. Now the envelope: a letter with the decision, which can go either way. |
| `news` | High-Impact News Tomorrow | rules | FundedSky Risk | Tomorrow 8:30 AM ET: CPI release | alerts / blue | - | `dial-blue` → **`calendar`** | Mismatch: a gauge on a news-time rule. Now the calendar (its button is "See the Calendar"). |
| `holiday` | Holiday Trading Hours | rules | FundedSky | {holiday} trading hours | updates / blue | - | `calendar` | OK. Calendar. |
| `platswitch` | Platform Change | platforms | FundedSky | {acct_subj} moving to {platform} | updates / blue | - | `card` → **`screen`** | Mismatch: trader card on a platform move. Now the trading screen. |
| `maint` | Scheduled Maintenance | platforms | FundedSky | Planned maintenance on Sunday | updates / blue | - | `clock` | OK. Desk clock. |
| `outage` | Platform Issue Update | platforms | FundedSky | Update: an issue with {platform} | alerts / blue | - | `dial-blue` → **`screen`** | Mismatch: a gauge on a platform incident. Now the trading screen. Sender was FundedSky Risk; now FundedSky (hello@) like the rest of the Platforms flow (an incident notice is not a risk action). |
| `affapplied` | Affiliate Application Received | affiliates | FundedSky Partners | We got your affiliate application | updates / blue | - | `card` → **`link`** | Mismatch: trader card on an affiliate application. Now the chain link. |
| `affok` | Affiliate Application Approved (required) | affiliates | FundedSky Partners | You're a FundedSky affiliate | milestones / green | Commission, Trader Discount | `card` → **`link`** | Mismatch: trader card. Now the chain link. Heading "You're in." fixed to "You're In.". |
| `commission` | Commission Earned | affiliates | FundedSky Partners | You earned {amount} | receipts / blue | You Earned | `receipt` | OK. Receipt with the check seal (a commission record). |
| `affstatement` | Monthly Affiliate Statement (required) | affiliates | FundedSky Partners | Your {month} statement | receipts / blue | Owed to You | `receipt` | OK. Receipt with the check seal (a statement). |
| `affpaid` | Commission Paid (required) | affiliates | FundedSky Partners | {amount} commission sent | receipts / blue | On Its Way | `receipt` → **`payslip`** | Mismatch: a receipt for money being sent. Now the payout slip, like "Payout Sent". |
| `ticket` | We Got Your Message (required) | support | FundedSky Support | [#{ticket}] We got your message | updates / blue | - | `card` → **`chat`** | Mismatch: trader card on a support ticket. Now the chat bubbles. |
| `reply` | New Reply from Support (required) | support | FundedSky Support | [#{ticket}] New reply from {agent} | updates / blue | - | `card` → **`chat`** | Mismatch: trader card. Now the chat bubbles. |
| `closed` | Was This Solved? | support | FundedSky Support | [#{ticket}] Was this solved? | updates / blue | - | `card` → **`chat`** | Mismatch (the owner's complaint): the card on "Did We Solve It?". Now the chat bubbles. |
| `notice` | Message from Our Team | support | FundedSky Support | {title} | updates / blue | - | `card` → **`envelope`** | Mismatch: trader card on a message from staff. Now the envelope. |
| `brief` | Weekly Futures Brief (marketing) | marketing | FundedSky | This week: CPI, Fed speakers, and holiday hours | offers / blue | - | `card` → **`newspaper`** | Mismatch: trader card on the weekly brief. Now the newspaper. |
| `sale` | Sale Announcements (marketing) | marketing | FundedSky | {sale_name}: {pct} off {sale_what} | offers / blue | - | `gift` | OK. Gift card with the percent as live text. |
| `product` | Product Updates (marketing, off by default) | marketing | FundedSky | What's new at FundedSky | offers / blue | - | `card` → **`newspaper`** | Mismatch: trader card on product news. Now the newspaper. |
| `reviewask` | Leave a Review (marketing) | payouts | FundedSky | How was your first payout? | offers / blue | - | `card` → **`rating`** | Mismatch: trader card on a review request. Now the review card with blue stars (no score). |
| `paydeny` | Payout Not Approved (required) | payouts | FundedSky Risk | Your {amount} payout was not approved | alerts / amber | Back in Your Balance | `dial-amber` → **`receipt-plain`** | Mismatch: a risk gauge on a payout decision. Now the plain receipt (the payout record; amber tone kept). Preview sample reason was "Declined by the bank"; added a payout sample reason (preview only). |
| `payretry` | Payout Sent Again (required) | payouts | FundedSky Payouts | We're sending your {amount} payout again | receipts / blue | Being Sent Again | `receipt-plain` | OK. Plain receipt. |
| `compend` | Competition Ended | competitions | FundedSky | {competition} has ended | competitions / blue | - | `medal` | OK. Plain medal. |
| `compwin` | You Won a Competition Prize (required) | competitions | FundedSky | You won {won} | competitions / blue | {competition} | `medal-silver` | OK. Medal by place (gold 1st only). |
| `listwelcome` | Email List Welcome (marketing) | marketing | FundedSky | Your {pct}% off code is inside | offers / blue | - | `gift` | OK. Gift card (welcome code). |
| `campaign-news` | Campaign | marketing | FundedSky | (staff written) | offers / blue | code, last day | `card` → **`newspaper`** | Not in emaildefs: a campaign from Checkout Catalog > Campaigns without a promo. Mismatch: trader card. Now the newspaper. |
| `campaign-promo` | Campaign | marketing | FundedSky | (staff written) | offers / blue | code, last day | `gift` | Campaign with a promo: OK, gift card. |

## Wording and Content Concerns (not changed)

1. **Fixed sample content in templates.** `brief` (CPI on Tuesday, Fed speakers, Thanksgiving hours), `news` (CPI, Nov 23, 8:30 AM ET),
   `maint` (Sun, Nov 29), `product` (Rithmic accounts, faster payouts) and the hidden renewal emails (`$119.00`, `Visa ending 4242`,
   Nov 25 / Dec 25) have dates and facts written into the template. No code sends `brief`, `news`, `maint` or `product` today, and the
   renewals are hidden, but they need merge values (or staff editing on the board) before anyone sends them.
2. **`sale` preview without a live sale:** the board preview shows "Works on ." and the sign-up code `482913` as the sale code,
   because the shared sample has no `sale_what` / `sale_on` and no sale is running in the local data. Live sends get the campaign's
   values. A `SAMPLE_FOR.sale` entry would fix the preview; left for the owner to word.
3. **`welcome` hard-codes "keep 90% of the profit".** If a plan's split differs, this is wrong; consider `{split}`.
4. **Step titles are sentence case** ("Pick an evaluation", "CPI on Tuesday") in every email while headings and buttons are Title Case.
   Consistent across all emails, so left; the owner may want them in Title Case.
5. **Sign-off "The FundedSky team"** (lowercase "team") on every email; a signature, not a heading, so left.
6. **Identity emails (`kyc`, `kycok`, `kycmore`, `kycno`) come from FundedSky Security.** Plausible (identity), but they are about
   getting paid; FundedSky Payouts would also fit. Left as is.
7. **Tones left as designed:** `outage` is an info alert (blue) although its callout is a warning; `appealdec` is blue whatever the
   decision; hidden `renewpause` ("Your Account Is Paused") is blue, amber may fit better.
8. **The trader card itself** ("Trader Account", "FS •••• ••••", a chip) still reads like a payment card. It now appears only on
   account emails (`ready`, `reinstated`, `firstbuy`, `resetoffer`, and the Funded variant on `funded`). If the owner dislikes the
   card look there too, redraw it as an account badge.
9. **Board preview samples:** `notice` and `reply` previews quote a support reply in straight quotes; fine for a preview.
10. **Unused older assets:** `web/runtime/mail/e/*.png` (tools/mail/icons.py), `web/runtime/mail/mailh-*.jpg`, `web/runtime/mail/j/` and the stale fragment `web/admin/boards/em_data.js` (an old copy of the email list, still "FundedSky Risk" for outage, loaded by nothing)
    are not used by `server/mail.js` any more. Candidates for a clean-up; not touched.

## How It Was Checked

- `tools/mail/sheet.py` renders every email through the Back Office preview (`POST /api/admin/emails/preview`, the exact HTML that
  is sent, light only as sent) plus two campaign previews, at 600 px and 375 px, on the `mailart` lane (port 8104). Nothing is sent.
- `tools/mail/contact.py` builds the sheets locally (generated, not kept in the repo; tonight's copy is in `/tmp/team/mailart/contact/`): `changed-*.png` (before 600 | after 600 | after 375 for each
  changed email), `all-*.png` (every email after, desktop and phone), `index.html` (links the full-size screenshots in
  `/tmp/team/mailart/before` and `/tmp/team/mailart/after`).
- `node --test tools/qa/mail_hero.test.js`: every email is mapped on purpose (none falls to the envelope by accident), the card only on
  account emails, the gift only where there is a code or percent, support emails never show a card, gift or receipt, every object has
  a 1200 px JPG under 120 KB and alt text, gold medal for 1st only, the "Days" heading.

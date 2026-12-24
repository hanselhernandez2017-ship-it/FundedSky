# Sky Bot Data Connector (Intercom Fin)

Sky Bot, the Fin AI agent in Intercom, can look up the **signed-in trader's own** account data through an Intercom Data connector,
and do a few low-risk tasks for that trader (see **Sky Bot Actions** below). Code: `server/finconn.js`. Panel: Back Office › Settings ›
Integrations › Connected Services › **Sky Bot Data Connector** (admins only).

## What Sky Bot gets
`GET https://fundedsky.com/api/intercom/fin/summary?user_id=<Intercom User ID>` returns one trader's:
- **accounts**: code, plan, size, kind, status with a plain reason, balance, start balance, profit, profit target and progress,
  max loss (type, floor, room left), daily loss limit and what is used today, trading days, consistency, contract limit,
  platform, created date. All numbers come from the same code the dashboard uses.
- **payouts**: for each funded account, whether a payout can be requested now and, if not, every reason; amount available,
  split, pending payouts; the last 10 payouts (status, amount, dates; never where the money goes).
- **identity**: status only (not started, in review, approved, action needed) and a plain line.
- **orders**: the last 10 orders, resets and refunds (items, amounts, discount code, status, dates).

It never sends email, phone, address, IP, card or payout destination details, identity documents, names, dates of birth,
tokens, staff notes, risk flags or anything about another user. Every call is written to the audit log (user ID and result
code only).

## Before you start
1. **Messenger Security must be enforced.** In Back Office › Settings › Integrations › Intercom the Messenger Security Secret
   is saved, Enforce is on in Intercom (Settings › Workspace › Security › Messenger), and **Messenger Security Enforced** is
   set to **Yes**. Until then the connector answers 503 and Sky Bot gets nothing. This is what stops a chat from claiming another
   trader's account.
2. In the **Sky Bot Data Connector** panel, click **Generate Token**. Copy the token from the window. It is shown once and
   FundedSky only keeps a fingerprint of it. Keep it only in Intercom (do not paste it into chat, email or documents).
   Copy the **Endpoint URL** from the same panel.

## Set it up in Intercom
Menu and field names below are as Intercom described them when this was written. Where marked *(check in Intercom)*, the
exact label may differ; pick the closest match.

Settings › Integrations › **Data connectors** › **New** › **Create from scratch** *(check in Intercom)*.

1. **Name:** `FundedSky Trader Account`
2. **Description** (Fin reads this to decide when to use it):
   `Use when the trader asks about their own accounts, balance, max loss, daily loss, progress, payouts, identity verification or orders.`
3. **Data inputs:** add one input named `user_id`, type text, taken from the **People attribute "User ID"** (not asked of the
   customer, not typed by Fin) *(check in Intercom)*.
4. **API request:**
   - Method: **GET**
   - URL: the Endpoint URL from the panel with the input at the end:
     `https://fundedsky.com/api/intercom/fin/summary?user_id=` then insert the `user_id` input (Intercom shows inputs as a
     placeholder, possibly `{{user_id}}`) *(check in Intercom)*.
   - Header: `Authorization` = `Bearer ` followed by the token. If Intercom offers to store the token as a secure
     authentication token, use that instead of typing it into the header field *(check in Intercom)*.
   - No body.
5. **Data / Response tab:** run the test request with your own trader profile only (see Testing below). You should see JSON
   starting with `generatedAt`, `notes`, `accounts`, `payouts`, `identity`, `orders`. Keep the whole response available to Fin.
6. **Fin tab:** let Fin use this connector **only in the Messenger (web chat) channel** *(check in Intercom)*. Do not make it
   available in email, SMS, WhatsApp, social or any other channel: there a sender can be spoofed or matched to a trader by an
   email address or phone number, which is not proof of who they are. In Fin's guidance it helps to add: "Rule definitions come
   from the Help Center; this connector gives only the trader's own numbers."
7. **Security tab:** require **JWT-authenticated users only** (identity verified by Messenger Security) and set the audience to
   **logged-in users** *(check in Intercom)*. Together with step 6, Sky Bot only ever looks up the trader who is signed in to
   fundedsky.com and chatting in the Messenger. Intercom requires JWT authentication before the connector can go live.
8. Save and set it live.

## Testing
- **Do not create a test trader on the live site** (no new mock data on live). Test with **your own trader profile**: sign in to
  fundedsky.com with it, open the chat, and ask Sky Bot about your accounts. For Intercom's test request, use that profile's
  trader ID (like `T-12345`, shown in the back office user profile) in `user_id`. A trader profile that already exists and is
  owned by staff works too. Never use a customer's ID.
- Expected answers: **200** with the summary; **404** for an unknown ID, a staff profile or a closed profile;
  **401** for a wrong or missing token; **503** when no token is set or Messenger Security is not enforced;
  **429** when calls come too fast: 20 a minute per trader, 600 a minute per calling address. Wrong tokens never block the
  right one: after 10 wrong tokens in a minute from one address, only further wrong ones from it get 429.
- The panel shows the last call's time and result.

## Changing or removing the token
- **Rotate Token** makes a new one; the old one stops working at once. Paste the new one into the connector in Intercom
  straight after, or Sky Bot's lookups fail with 401 until you do.
- **Remove Token** switches the connector off (503) until a new token is made.
- Turning Intercom off in Connected Services, or setting Messenger Security Enforced back to No, also stops the connector.

## Sky Bot Actions
Seven tasks Sky Bot can do for the signed-in trader, each as its own Data connector in Intercom. They use the **same token** and the
same checks as the summary (Messenger Security enforced, the trader found by User ID, staff, banned and closed profiles never
found). None of them changes an email address, a password, a payout method, money or trading rules. Emails go only to the
address on file and Sky Bot is only ever told it masked (like `a***@gmail.com`).

**Each action is off until you switch it on** in the Sky Bot Data Connector panel (Actions list, admins only). While it is off,
FundedSky answers **403** "This action is turned off.", even if the connector is live in Intercom. Switch one on here only once
its connector is set up and tested in Intercom; switch it off here to stop it at once.

### What is the same for every action
Settings › Integrations › **Data connectors** › **New** › **Create from scratch** *(check in Intercom)*, then:
- **Method:** POST. **URL:** `https://fundedsky.com/api/intercom/fin/actions/<name>` (the panel shows the address; add the name).
- **Header:** `Authorization` = `Bearer ` followed by the same token as the summary connector (or Intercom's stored token).
  Header `Content-Type: application/json`.
- **Body:** JSON with the inputs, for example `{"user_id": "{{user_id}}", "order_code": "{{order_code}}"}` *(check in Intercom
  how it writes input placeholders)*.
- **Inputs:** `user_id` is always taken from the **People attribute "User ID"**, never asked or typed by Fin. Every other input:
  **Let Fin collect** (Fin asks the trader).
- **Description:** what is written for each action below. Every one tells Fin to **confirm with the trader before calling**.
- **Fin tab:** **Messenger (web chat) only**. **Security tab:** **JWT-authenticated users only**, audience logged-in users.
  The same reasons as the summary: elsewhere a sender can be spoofed.
- **Response:** short JSON: `ok` (true or false), `result` (a short code), `message` (one plain sentence Sky Bot can say), and a few
  fields per action. Keep the whole response available to Fin. Expected answers: **200** (also for "already sent", "already on"
  and limits: read `ok` and `message`), **400** (a missing input), **403** (action off, or not allowed for this profile),
  **404** (no trader for that user, or an order not on their profile), **401**, **429** (more than 20 action calls a minute for
  one trader), **503** (as for the summary).
- **Repeats are safe.** Each action has its own cooldown; inside it Sky Bot gets a friendly "already sent" (`result: already_sent`)
  and nothing is sent twice.
- **"Sent" means sent.** An email action answers `result: sent` only when the email went out (`queued` when it will go out by
  itself shortly). When a limit or a failure stopped it, `ok` is false and the message says so with the real wait:
  `limit` (a cap), `not_sent` (the email could not be sent), `test_mode` (email is in test mode, or a demo account). A send that
  did not happen does not count toward the action's cooldown, so asking again is checked again rather than told "already sent".
- **Slow email: an answer within 10 seconds.** Intercom allows a connector 15 seconds in all, so an email action answers within
  10 seconds of the request. If the email is still being sent by then (or the email service timed out and may still deliver it),
  the answer is `ok: false`, `result: slow` ("The email is taking longer than usual. Please check your inbox in a few minutes
  before asking again."), never "sent". That send goes on by itself. It still counts toward the cooldown while it may arrive, and
  is given back only if it surely did not go out. Asking again inside the cooldown while it may still be on its way answers
  `ok: false`, `result: still_sending` with the wait, not "already sent". When the late send ends, its outcome is written to the
  audit log as `intercom.fin.action.late`.
- **Suspended traders** can only use: Resend a Receipt, Password Reset Email, Resend Email Verification and Open a Support
  Ticket. The others answer 403 with a line offering a teammate.
- **Audit:** every call is written to the audit log as `intercom.fin.action` with the trader ID, the action, the result and,
  where there is one, the order code, ticket number or switch changed. Never what the trader or Sky Bot wrote.

### 1. Resend a Receipt (`resend-receipt`)
- **Name:** `FundedSky Resend Receipt`. **URL:** `…/api/intercom/fin/actions/resend-receipt`.
- **Inputs:** `user_id` (People attribute "User ID"); `order_code` (text, Let Fin collect; like `FS-ORD-12345`, shown in
  Dashboard › Billing and in the summary's `orders`).
- **Description:** `Use when the trader asks for a receipt for one of their orders to be emailed again. Ask which order (the
  order code, like FS-ORD-12345) and confirm with the trader that they want it sent to the email on their profile before calling.`
- **What it does:** the same receipt email as after payment, marked as a copy, for a **paid** order of this trader only. Another
  trader's order is "not found". Refunded, unpaid and free orders get a plain answer instead. Once per order every 10 minutes,
  5 receipts an hour per trader. Follows Finance › Invoices and Receipts (receipt emails off: nothing is sent). If the email
  rules hold it for later, the answer is `result: queued` ("queued and will arrive shortly").

### 2. Password Reset Email (`password-reset`)
- **Name:** `FundedSky Password Reset`. **URL:** `…/actions/password-reset`. **Inputs:** `user_id` only.
- **Description:** `Use when the trader cannot log in or wants to change a forgotten password. Confirm with the trader that they
  want a reset link sent to the email on their profile before calling. Never ask for or accept a password in the chat.`
- **What it does:** the public Forgot Password flow itself (same link, same 30-minute expiry, and the same limit of **3 reset
  emails an hour per address**, which counts requests from the Forgot Password page too). Sky Bot waits for the send, so:
  - `sent`: the link went out. Only the newest link works.
  - `already_sent`: Sky Bot sent one in the last 15 minutes. The wait given is the longer of those 15 minutes and the hourly limit.
  - `limit` (`ok: false`): the hourly limit was reached, so nothing was sent; the message tells the trader to check their inbox and
    spam folder for the newest link and when they can ask again ("in about N minutes").
  - `not_sent` or `test_mode` (`ok: false`): nothing went out.

### 3. Resend Email Verification (`resend-verification`)
- **Name:** `FundedSky Resend Verification`. **URL:** `…/actions/resend-verification`. **Inputs:** `user_id` only.
- **Description:** `Use when the trader says they did not get the email confirmation code or it expired. Confirm with the trader
  before calling. If the answer says the email is already confirmed, tell them nothing else is needed.`
- **What it does:** the dashboard's own Resend Code (a new 6-digit code, older ones stop working, 30 minutes). Already confirmed:
  says so and sends nothing. Once every 15 minutes. `sent` only when the code went out; otherwise `not_sent` or `test_mode`.

### 4. Identity Verification Link (`identity-link`)
- **Name:** `FundedSky Identity Verification Link`. **URL:** `…/actions/identity-link`. **Inputs:** `user_id` only.
- **Description:** `Use when the trader asks how to verify their identity (KYC) or where to continue it. Confirm with the trader
  before calling, then share the link from the answer.`
- **What it does:** returns `link` to Dashboard › Settings › Identity (they must be signed in), with the status in `result`:
  `link` (not started), `in_review`, `action_needed` (the details must be sent again) or `already_verified` (no link). Sends no email.

### 5. Open a Support Ticket (`open-ticket`)
- **Name:** `FundedSky Open Ticket`. **URL:** `…/actions/open-ticket`.
- **Inputs:** `user_id` (People attribute); `subject` (text, Let Fin collect: a short title); `summary` (text, Let Fin collect:
  a summary of the problem in the trader's words); `category` (optional, Let Fin collect: one of Payouts, Breach Dispute,
  Billing and Refunds, Identity Check, Platform and Login, Rules Question, Account Changes, Affiliates, General).
- **Description:** `Use when the trader's question needs our team (a decision, a review, or something you cannot answer).
  Write a short subject and a clear summary, read them back to the trader and confirm before calling. Give the trader the
  ticket number from the answer.`
- **What it does:** opens a ticket in our own Support inbox, the same one the trader sees in Dashboard › Support › Tickets, with
  channel **Sky Bot chat** and an internal note for staff that Sky Bot opened it. The usual "we got your message" email and staff alert
  follow. Subject up to 120 characters on one line, summary up to 2,000; angle brackets are removed. Unknown category: General.
  Returns `ticket.code` (like `#1234`) and `ticket.link`. 3 tickets an hour per trader.

### 6. Two-Step Login Reminder (`two-step-reminder`)
- **Name:** `FundedSky Two-Step Login`. **URL:** `…/actions/two-step-reminder`. **Inputs:** `user_id` only.
- **Description:** `Use when the trader asks about two-step login (2FA) or securing their account. Confirm with the trader before
  calling, then share the link from the answer if there is one.`
- **What it does:** two-step login off: returns `link` to Dashboard › Settings › Security. On: says so. Sends no email.

### 7. Email Notification Switches (`email-notifications`)
- **Name:** `FundedSky Email Notifications`. **URL:** `…/actions/email-notifications`.
- **Inputs:** `user_id` (People attribute); `type` (optional, Let Fin collect: progress, news, competitions or offers);
  `on` (optional, Let Fin collect: true or false).
- **Description:** `Use when the trader wants to see, stop or start optional FundedSky emails. Without type and on it lists them.
  Confirm the exact change with the trader before switching anything. Receipts, payout and security emails cannot be turned
  off; say so if asked.`
- **What it does:** the same switches as Dashboard › Settings › Notifications: Progress Emails, News Reminders, Competitions,
  Offers and Sales (`notifications` lists each with `on`). Asking to stop receipts, payout or security emails answers
  `result: required` and changes nothing. 20 changes an hour per trader.
- **What the switches really cover** (Sky Bot's answers say this too):
  - **Always on:** receipts and billing emails, payout emails, and security emails (password resets, sign-in alerts, two-step
    login and email codes). No switch affects them.
  - **Progress Emails** is the switch for every other optional account email except news and offers: the welcome email,
    trading progress and inactivity reminders, "you can request a payout", holiday, platform, maintenance and outage notices,
    affiliate application and commission emails, competition results, "was this solved?" after a ticket, and messages from our
    team. Its `covers` field lists them by template name.
  - **Competitions:** the notice when a new competition opens, and the competition result email (which also needs Progress
    Emails on). **News Reminders:** the evening-before news email. **Offers and Sales:** marketing, off unless switched on.

### Testing the actions
Test with **your own trader profile** only, as for the summary. Switch on one action at a time in the panel, use Intercom's
test request with your trader ID in `user_id`, and check the result: the email in Back Office › Emails (outbox), the ticket in
Support, the switch in your dashboard's Settings › Notifications. Switch it off again if you are not going live with it yet.

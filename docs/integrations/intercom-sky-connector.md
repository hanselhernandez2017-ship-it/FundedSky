# Sky Data Connector (Intercom Fin)

Sky, the Fin AI agent in Intercom, can look up the **signed-in trader's own** account data through an Intercom Data connector.
It is read only. Code: `server/finconn.js`. Panel: Back Office › Settings › Integrations › Connected Services › **Sky Data Connector** (admins only).

## What Sky gets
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
   set to **Yes**. Until then the connector answers 503 and Sky gets nothing. This is what stops a chat from claiming another
   trader's account.
2. In the **Sky Data Connector** panel, click **Generate Token**. Copy the token from the window. It is shown once and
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
   **logged-in users** *(check in Intercom)*. Together with step 6, Sky only ever looks up the trader who is signed in to
   fundedsky.com and chatting in the Messenger. Intercom requires JWT authentication before the connector can go live.
8. Save and set it live.

## Testing
- **Do not create a test trader on the live site** (no new mock data on live). Test with **your own trader profile**: sign in to
  fundedsky.com with it, open the chat, and ask Sky about your accounts. For Intercom's test request, use that profile's
  trader ID (like `T-12345`, shown in the back office user profile) in `user_id`. A trader profile that already exists and is
  owned by staff works too. Never use a customer's ID.
- Expected answers: **200** with the summary; **404** for an unknown ID, a staff profile or a closed profile;
  **401** for a wrong or missing token; **503** when no token is set or Messenger Security is not enforced;
  **429** when calls come too fast: 20 a minute per trader, 600 a minute per calling address. Wrong tokens never block the
  right one: after 10 wrong tokens in a minute from one address, only further wrong ones from it get 429.
- The panel shows the last call's time and result.

## Changing or removing the token
- **Rotate Token** makes a new one; the old one stops working at once. Paste the new one into the connector in Intercom
  straight after, or Sky's lookups fail with 401 until you do.
- **Remove Token** switches the connector off (503) until a new token is made.
- Turning Intercom off in Connected Services, or setting Messenger Security Enforced back to No, also stops the connector.

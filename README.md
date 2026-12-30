# Tayyar: WhatsApp order desk

Customers order inside a WhatsApp chat. Staff answer with one tap. Each restaurant runs everything from one dashboard, and you can host many restaurants in one system.

**Customers:** menu and search, sizes, extras, kitchen note, pickup or delivery by area, cash / bank transfer / online payment, order again, cancel before it is accepted, talk to a person. English, Arabic and Urdu.

**Staff and riders, in WhatsApp:** Accept, Reject, Ready, Send with rider, Delivered, Mark paid, and Reply to customers. If nobody answers in 5 minutes (adjustable), or WhatsApp could not deliver the message, the order moves to the next person and finally the owner.

**Dashboard:** live order board, chats, menu and stock, team, opening hours, delivery areas with fees and minimums, reports, CSV download for Excel, receipts, separate logins, delivery failure warnings.

**Platform admin:** add, pause and open restaurants. Each has its own menu, orders, customers, WhatsApp number, payment key and logins.

## Requirements

| For | You need |
|---|---|
| Demo on a computer | Node.js 22.13 or newer. No install step, no accounts |
| Live use | Cloudflare account, a Meta developer app with WhatsApp Cloud API, one phone number per restaurant |
| Automatic online payment | A Moyasar account (optional) |

## Run the demo

```
git clone https://github.com/Ali-1999/tayyar-order-desk
cd tayyar-order-desk
npm run demo
```

Open http://localhost:8787 and choose **Try it**. Nothing is sent to WhatsApp. Delete `tayyar-demo.db` to start fresh.

## Show it to a client

On a live system, sign in as admin and choose **Restaurants > Load demo restaurant**. You get a practice restaurant with an invented menu, team, chats and two weeks of orders, plus the **Try it** tab. Nothing in it is sent to WhatsApp. Load it again for fresh data, or remove it at any time.

## Go live

1. In Cloudflare open **Workers & Pages**, create a **Worker** from this GitHub repository (not a Pages project) and name it `tayyar-order-desk`
2. Leave the build command empty and use `npx wrangler deploy` as the deploy command. The database and its tables are created for you
3. Or from a computer: `npm install`, `npx wrangler login`, `npm run deploy`
4. In the Worker open **Settings > Variables and Secrets** and add each of these as a **Secret** (or run `npx wrangler secret put NAME`):
   - `ADMIN_PASSWORD`: long and random. Sign in with the email `admin`
   - `MASTER_KEY`: 32 or more random characters. It protects sessions and encrypts saved tokens. **Keep a copy; if it changes, saved tokens must be entered again**
   - `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`
   - `WHATSAPP_TOKEN`: optional shared token, if one token covers every restaurant
5. Set `PUBLIC_URL` in `wrangler.toml` to your address and push
6. In the Meta app set the webhook to `https://<your-address>/webhook/whatsapp`, use the same verify token, and subscribe to `messages`
7. Sign in, open **Restaurants**, and add each one with its WhatsApp phone number ID
8. Test every step with your own phone before giving it to a restaurant

## Know before going live

- **Not yet tested with a real WhatsApp number or a real Moyasar account.** The tests use stand-ins for both. Start with a Moyasar test key.
- **24-hour rule:** WhatsApp only delivers normal messages to people who wrote in the last 24 hours. Staff and riders should send "hi" at the start of a shift, or set up an approved template with one body variable (the order number) and enter its name in Settings.
- **Payments:** Moyasar orders are marked paid only after the server checks with Moyasar. Cash, transfers and your own payment link are marked by hand. Refunds are made in your bank or Moyasar; the dashboard only records them.
- **VAT:** receipts include the basic invoice QR code. This is not connected to ZATCA's Fatoora platform (phase 2 e-invoicing). Ask an accountant what your restaurant needs.
- **Arabic and Urdu texts** should be read by a native speaker first. They are all in `src/i18n.mjs`. Menu names appear as you type them, and the dashboard is in English.
- **Privacy:** chat messages are deleted after 90 days (`KEEP_MESSAGES_DAYS`). Orders are kept.
- Currencies with three decimals (KWD, BHD, OMR) are not supported.
- Costs: check current Cloudflare, Meta and Moyasar pricing.

## How it stays fast, safe and reliable

| Goal | How it works here |
|---|---|
| Caching | Menu browsing is kept in memory for up to 30 seconds and cleared on a change. Prices, stock and opening status are always read fresh for an order. No Redis is used |
| Fewer requests | Search waits until typing stops; an unchanged dashboard is not downloaded again |
| Long lists | Orders, chats and messages load in parts; photos load when they come into view |
| Quick feel | Loading placeholders, and actions show at once and are undone if the server refuses |
| Passwords | Argon2id (19 MiB, 2 passes). Older logins are upgraded at the next sign-in |
| Roles | Platform admin, manager, and staff (orders, chats and stock only), checked on the server |
| Limits | Sign-in tries, messages per phone, and dashboard requests |
| Heavy traffic | Cloudflare spreads visitors over its own network |
| Background work | WhatsApp gets its answer at once; the work waits in a database queue and is tried up to 5 times |
| Outages | Every outside call has a time limit. After 5 failures in a row a service is left alone for a minute, and messages are sent when it is back |
| Double taps | Every dashboard change carries a one-time key, so it cannot happen twice |
| Backups | D1 Time Travel is always on. Also: Settings > Backup, or `npm run backup` for the whole database |
| Bad updates | Tests run before each Cloudflare deploy. Automatic rollback needs the setup below |

**Restore the database** to an earlier time: `npx wrangler d1 time-travel restore tayyar-db --timestamp=2026-12-30T10:00:00Z`. This replaces everything newer.

**Turn on automatic rollback:** in GitHub open Settings > Secrets and variables > Actions. Add the variable `APP_URL` (your live address) and the secrets `CLOUDFLARE_API_TOKEN` (template "Edit Cloudflare Workers") and `CLOUDFLARE_ACCOUNT_ID`. A rollback brings back the code, not the data.

**Free plan note:** Argon2id uses more processor time than Cloudflare's free plan promises per request. If managers or staff see an error while signing in, move to the paid Workers plan.

## Tests

`npm test`

QR codes use [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase (MIT).

The interface uses IBM Plex Sans and IBM Plex Sans Arabic (SIL Open Font License, see `public/fonts/LICENSE.txt`).

Password hashing uses [argon2-wasm-edge](https://github.com/ComicScrip/hash-wasm-edge) (MIT, see `src/vendor/argon2/LICENSE`).

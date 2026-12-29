# Tayyar: WhatsApp order desk

Customers order inside a WhatsApp chat. Staff answer with one tap. The owner sees everything on one screen.

- **Customer:** sends "hi", browses or searches the menu, picks size and quantity, edits the cart, chooses pickup or delivery, then cash, bank transfer or payment link. Gets a message at every step.
- **Staff:** each order arrives with Accept / Reject, then Ready, then Picked up or Delivered, plus Mark paid.
- **Nobody answers?** After 5 minutes (adjustable) the order moves to the next person, and finally to the owner.
- **Owner dashboard:** live order board, order details and history, menu, stock switch, staff order, payment and delivery settings, open/closed switch.

## Requirements

| For | You need |
|---|---|
| Demo on a computer | Node.js 22.13 or newer. No install step, no accounts |
| Live use | A Cloudflare account, a Meta developer app with WhatsApp Cloud API, and a phone number for it |

## Run the demo

```
git clone https://github.com/Ali-1999/tayyar-order-desk
cd tayyar-order-desk
npm run demo
```

Open http://localhost:8787 and choose **Try it**: customer, staff and owner phones side by side. Nothing is sent to WhatsApp. Delete `tayyar.db` to start fresh.

## Go live

1. `npm install`, then `npx wrangler login`
2. `npx wrangler d1 create tayyar-db` and put the ID in `wrangler.toml`
3. `npm run db:migrate`
4. Run `npx wrangler secret put NAME` for each of: `ADMIN_PASSWORD` (long and random), `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`
5. `npm run deploy`
6. In the Meta app set the webhook to `https://<your-worker>/webhook/whatsapp` with the same verify token, and subscribe to `messages`
7. Sign in to the dashboard and add your menu, staff and settings

## Know before going live

- **24-hour rule:** WhatsApp only allows normal messages to someone who wrote to you in the last 24 hours. Staff should send "hi" at the start of each shift. Or create an approved template with one body variable (the order code) and set its name as the secret `STAFF_TEMPLATE`; staff reply to it to see the order.
- **Payments:** there is no gateway integration. The app sends your transfer details or link, and a person presses Mark paid after checking the money arrived.
- **Costs:** Cloudflare has a free tier and Meta may charge for some messages. Check current pricing for both.
- **Not yet tested with a real WhatsApp number.** The tests cover the logic, not Meta's servers. Try it with your own phone first.
- Keep `DEMO_MODE` set to `"false"` when live. Never commit tokens.

## Tests

`npm test`

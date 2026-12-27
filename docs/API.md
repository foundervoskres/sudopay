# API

Base URL: your SudoPay address, for example `https://pay.example.com/v1`.

- **Key:** `Authorization: Bearer sk_...`. Create it in the admin: API in the menu. There is one key; a new one replaces the old one.
- **Money** is sent and returned as strings: `"149.00"`. Amounts are in USD; payments also carry the amount in the coin. Prices can be [in other currencies](#other-currencies).
- **Errors:** `{ "error": { "code": "amount_too_small", "message": "Minimum amount is $5.00" } }`.
- **Retries:** send an `Idempotency-Key` header (any unique string, such as your order id and the attempt number) when you create something. The same key with the same body returns the first answer instead of creating a second invoice. Keys live for 24 hours or until the invoice is closed: after an expired or cancelled one the same key makes a new invoice (before 1.3.1 it didn't, so a new key per attempt is safer).

## Invoices

### Create: `POST /v1/invoices`

```bash
curl https://pay.example.com/v1/invoices \
  -H "Authorization: Bearer $SUDOPAY_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1042-1" \
  -d '{ "amount": "149.00", "order_id": "1042", "success_url": "https://shop.example.com/thanks" }'
```

| Field | | |
|---|---|---|
| `amount` | required | like `"149.00"` |
| `currency` | | what `amount` is in, like `"EUR"`; default is `"USD"` |
| `order_id` | | your order number, up to 128 characters |
| `description` | | shown to the customer, up to 500 characters |
| `metadata` | | any JSON object up to 16,000 characters, returned as is |
| `networks` | | limits the choice: `usdt_trc20`, `usdt_bep20`, `btc`, `ltc` |
| `expires_in` | | seconds to pay, from 300 to 604800; default is the timer from the payment rules (30 minutes) |
| `success_url`, `cancel_url` | | where the "Back to the shop" button leads: the first after payment, the second from an expired or cancelled invoice. The customer presses it, there is no automatic redirect |

Send the customer to `checkout_url` from the answer:

```json
{
  "id": "inv_Em38Wn0dJsuWpiK0",
  "status": "new",
  "testnet": false,
  "amount": "149.00",
  "currency": "USD",
  "price": null,
  "received": "0.00",
  "overpaid_amount": "0.00",
  "late": false,
  "order_id": "1042",
  "link_id": null,
  "description": null,
  "metadata": null,
  "networks": ["usdt_trc20", "usdt_bep20"],
  "checkout_url": "https://pay.example.com/pay/inv_Em38Wn0dJsuWpiK0",
  "success_url": "https://shop.example.com/thanks",
  "cancel_url": null,
  "created_at": "2026-12-12T08:40:00.000Z",
  "expires_at": "2026-12-12T09:10:00.000Z",
  "late_until": "2026-12-13T09:10:00.000Z",
  "paid_at": null,
  "addresses": [],
  "payments": []
}
```

`addresses` fills up as the customer picks networks, `payments` as money arrives:

```json
{
  "payment_id": "usdt_bep20:0x61e2…eb75:0",
  "network": "usdt_bep20",
  "tx_hash": "0x61e2…eb75",
  "amount": "149.00",
  "value_usd": "149.00",
  "status": "confirmed",
  "confirmations": 20,
  "seen_at": "2026-12-12T08:47:04.000Z"
}
```

### Other currencies

Send the price as your shop shows it: `"amount": "19.99", "currency": "EUR"`. SudoPay converts it once, when the invoice is made, and counts everything in USD. So in the answer and in webhooks `amount`, `received` and the rest are in USD, and what you sent is in `price`:

```json
{
  "amount": "21.33",
  "currency": "USD",
  "price": { "amount": "19.99", "currency": "EUR", "rate": "1.06690196716" }
}
```

The customer sees the price in your currency. `GET /v1/currencies` lists about 150 currencies that can be used right now, with `usd_rate` (USD for one unit). Rates update every hour from two independent sources; a currency they don't agree on is left out, and asking for it is `rate_unavailable`.

### Read: `GET /v1/invoices/:id`, `GET /v1/invoices`

The list takes `status` (several with commas), `order_id`, `limit` (up to 100, default 20) and `before`. It answers `{ "data": [...], "next": "inv_..." }`: pass `next` as `before` to get the following page; `null` means there is nothing more.

### Cancel: `POST /v1/invoices/:id/cancel`

Works until money arrives. Calling it twice is harmless.

### Statuses

| Status | Meaning |
|---|---|
| `new` | created, the customer hasn't picked a network |
| `pending` | an address is given out, waiting for the transfer (or for the rest of it) |
| `detected` | the transfer is seen, waiting for confirmations |
| **`paid`** | **paid in full; final. Fulfil the order** |
| `underpaid` | the time for late payments (24 hours, or what the owner set) is over and less than needed arrived; you decide in the admin |
| `expired` | nothing arrived in time |
| `review` | held by the AML check (if you turned it on); you decide in the admin. If the invoice was already `paid` before, `invoice.paid` is not sent again |
| `refunded` | you returned the money and recorded it |
| `cancelled` | cancelled before any payment |

An `expired` invoice can still become `paid`: transfers that arrive within 24 hours after the timer are counted, with `late: true`. `overpaid_amount` shows how much came on top.

## Reusable invoices (links)

`POST /v1/links` makes a page at `/l/<slug>`; every customer who presses "Pay" gets their own invoice with this `link_id`.

```json
{ "title": "Consultation, 1 hour", "amount": "60.00", "slug": "consultation" }
```

Only `title` is required. Without `amount` the customer types it; with `currency` the price is in that currency, converted at a fresh rate for every payment; without `slug` you get a random one. `success_url` is optional. `GET /v1/links` returns them all with `paid_count` and `paid_total`. In the admin they are in Invoices → Reusable, with a switch for each.

## Deposits

A permanent address for topping up a balance: one per customer and network.

```bash
curl https://pay.example.com/v1/deposits \
  -H "Authorization: Bearer $SUDOPAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "customer_id": "user-1042", "network": "usdt_trc20" }'
```

```json
{
  "id": "dep_PfiQe3hEISB-2T7F",
  "customer_id": "user-1042",
  "network": "usdt_trc20",
  "testnet": false,
  "address": "THiDULYZm8NzwjeEYXbrCSf3Y9zCx2u1Ci",
  "url": "https://pay.example.com/d/dep_PfiQe3hEISB-2T7F",
  "min_amount": "5.00",
  "network_fee": "0.00",
  "created_at": "2026-12-12T08:40:00.000Z"
}
```

Calling it again returns the same address. Show the address in your app or send the customer to `url`, a ready page with a QR code. Every confirmed transfer is credited once and arrives as a `deposit` webhook. If you use your own page, show `min_amount` and `network_fee` on it.

## Networks

`GET /v1/networks` lists the networks that are on, with `min_amount` and `network_fee` (what the customer pays on top, `"0.00"` when you pay it).

## Webhooks

Set the URL and copy the secret on the same API page. SudoPay sends a POST:

```json
{
  "id": "evt_kCH48U9Eh6LHQd6T",
  "type": "invoice.paid",
  "created_at": "2026-12-12T08:47:06.000Z",
  "data": { "invoice": { "id": "inv_Em38Wn0dJsuWpiK0", "status": "paid", "testnet": false, "order_id": "1042" } }
}
```

`data.invoice` is the whole invoice, the same as in `GET /v1/invoices/:id` but without `checkout_url`.

| Type | When |
|---|---|
| `invoice.detected` | the transfer is seen, not final yet |
| **`invoice.paid`** | **fulfil the order** |
| `invoice.underpaid`, `invoice.expired`, `invoice.review`, `invoice.refunded`, `invoice.cancelled` | the status changed |
| `deposit` | a top-up is credited: add `data.deposit.credited` (USD) to the balance of `data.deposit.customer_id` |

What to do in the handler:

1. **Check the signature.** The `SudoPay-Signature` header looks like `t=1797036424,v1=5f2b…`. `v1` is the hex HMAC-SHA256 of `<t>.<raw body>` with your secret. Reject it when `t` is more than 5 minutes away.
2. **Don't take test coins for money.** `testnet: true` in `data.invoice` or `data.deposit` means it was paid with free test coins: count it only where you test. See [Test mode](#test-mode).
3. **Compare the amount and the currency.** `amount` (or `price.amount` and `price.currency`, if the price isn't in USD) is what the invoice was made for. If your order's total or currency has changed since, don't fulfil it: ask the customer for the rest or return the money.
4. **Skip repeats.** The same event can arrive more than once; remember `id`. Fulfil an order once, even if two of its invoices get paid.
5. **Answer 2xx within 10 seconds.** Otherwise SudoPay repeats for 24 hours: after 10 seconds, 30 seconds, 1, 5, 15, 30 and 60 minutes, then every 2 hours. A redirect (301, 302) is not a 2xx: the event would arrive without its body, so set the final address. "Send again" is in the admin.

Events of one invoice come strictly in order.

One SudoPay serves one shop: it has one key and one webhook URL. Two shops on it have orders with the same numbers, and a payment for one would look like a payment for the other.

Ready receivers without dependencies: [Node](../examples/webhook.mjs), [Python](../examples/webhook.py), [PHP](../examples/webhook.php).

## Test mode

The switch is in the admin, in Wallet, and works for the whole server: the key, the webhook URL and the secret stay the same. An invoice remembers the mode it was made in:

- `testnet: false`: only real money pays it. Test coins sent to its address are ignored.
- `testnet: true`: only test coins pay it, and they are free for anyone. Never ship an order or add to a balance for it on a live site.

Deposits have the same field. In test mode a customer gets a separate address, so ask for it again after a switch and don't keep the one from test mode. In a `deposit` event `testnet` tells which coins came.

After a switch no addresses are given out for invoices of the other mode (`network_unavailable`): make a new invoice. Test invoices still open when you go live are cancelled. Servers before 1.3.1 don't send the field.

## Error codes

| Code | |
|---|---|
| `unauthorized` (401) | wrong or missing key |
| `not_found` (404) | no such invoice |
| `invalid_request`, `invalid_amount` | the body doesn't match this page; `message` says where |
| `amount_too_small` | below the minimum of every network |
| `rate_unavailable` | there is no reliable exchange rate for this `currency` right now |
| `network_disabled`, `network_unavailable` | the network is off in the admin or not set up, or the invoice is of the [other mode](#test-mode) |
| `not_cancellable` | money has already arrived |
| `paused` | hosted shops only: the hosting is not paid for, so no new invoices or addresses |
| `slug_taken` | another link uses this address |
| `idempotency_conflict` (409) | this `Idempotency-Key` was used with a different body |

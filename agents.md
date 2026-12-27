# SudoPay for AI agents

You are adding crypto payments to someone's project with a running SudoPay server. Full reference: [docs/API.md](docs/API.md).

## Ask the owner for

- the server address, like `https://pay.example.com`;
- the API key (`sk_...`) and the webhook secret (`whsec_...`) from the API page of the admin. Put them in environment variables, never in code or in the browser.

## Orders

1. Server side: `POST /v1/invoices` with `amount` (a string, `"149.00"`), `currency` if the price isn't in USD, `order_id` and `Idempotency-Key: <order id>-<attempt>`. If the order's last invoice is still `new` or `pending` for the same total, send the customer to it; if it expired or was cancelled, create a new one with the next attempt number.
2. Redirect the customer to `checkout_url`. Don't build your own payment page: the checkout handles networks, timers, underpayments and late payments.
3. Receive webhooks at one URL. Start from [examples/](examples/) (Node, Python, PHP).
4. Mark the order paid **only** on `invoice.paid`, found by `data.invoice.order_id`, and only if `amount` (or `price.amount` and `price.currency`, when it isn't in USD) equals the order's total and currency: the order may have changed since the invoice was made.

## Balances (games, bots, subscriptions)

1. `POST /v1/deposits` with `customer_id` and `network`; the answer is the same every time.
2. Show `address` with a QR code, or link to `url`.
3. On the `deposit` event add `data.deposit.credited` to the balance of `data.deposit.customer_id`.

## Rules

- Verify `SudoPay-Signature` against the **raw** body before parsing it.
- Deduplicate by event `id`, in the same database transaction that changes the order or the balance.
- `success_url` only means the customer came back. It proves nothing about the payment.
- `invoice.detected` is not a payment yet.
- `invoice.expired` can be followed by `invoice.paid` within 24 hours: keep the order reopenable.
- `testnet: true` in an invoice or a deposit means free test coins. On a live site never ship or credit for it; count it only behind a setting that is off by default.
- Compare money as strings or decimals, never as floats.
- There is no refund or payout call: the owner sends refunds from their own wallet and records them in the admin.

## Test it

In the admin open Wallet and switch to Test mode. The banner on top shows where to get free test coins. Pay an invoice in TRON Nile or BSC testnet and check that your handler gets `invoice.detected`, then `invoice.paid`, both with `testnet: true`. Switch back when done: test mode is for the whole server, and a live site would sell for free coins.

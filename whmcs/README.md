# SudoPay for WHMCS

Clients pay invoices in USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay. No percentage fee.

The client presses "Pay Now" on the invoice, pays on the SudoPay page, and the invoice is marked paid by itself.

SudoPay is an open-source payment gateway. This module connects WHMCS to it.

## Where the money goes

- Bitcoin and Litecoin go straight to your wallet. The server only has your public key.
- USDT arrives at an address on the SudoPay server and is then forwarded to your wallet.

## What it costs

- This module and SudoPay on your own server are free, with no percentage fee.
- No server? SudoPay can be hosted for you at [sudopay.app](https://sudopay.app): free until the first payment and for 30 days after it, then $29 a month. There, USDT passes through our server on its way to you.
- Forwarding USDT costs network gas: less than $0.01 on BNB Chain, about 7.5 TRX on TRON.

## Install

1. Have a SudoPay: [install it](https://github.com/foundervoskres/sudopay#install) on your own server, or open a shop at [sudopay.app](https://sudopay.app).
2. Download `sudopay-whmcs-<version>.zip` from [Releases](https://github.com/foundervoskres/sudopay/releases) and unpack it into the WHMCS folder. It adds:
   ```
   modules/gateways/sudopay.php
   modules/gateways/sudopay/              logo and description
   modules/gateways/callback/sudopay.php
   ```
3. In WHMCS open Configuration → System Settings → Payment Gateways, find SudoPay under "All Payment Gateways" and activate it.
4. In SudoPay open "API & webhooks" and create a key. Paste the address of your SudoPay, the key and the signing secret into the module settings, and save.
5. Copy the webhook URL shown under "Signing secret" into SudoPay: "API & webhooks" → Webhook URL. It is your WHMCS address followed by `/modules/gateways/callback/sudopay.php`.
6. Change "Display Name" to what clients should see, like "Crypto (USDT, BTC, LTC)". Leave "Convert To For Processing" empty: SudoPay converts prices itself.

To try it with test coins, switch SudoPay to test mode first. The Gateway Log will show the payment, but the invoice stays unpaid: test coins are free for anyone. This needs SudoPay 1.3.1 or newer.

## Settings

| Setting | What to paste |
|---|---|
| SudoPay address | Where you open your SudoPay admin, like `https://pay.example.com` |
| API key | `sk_...` from "API & webhooks" → Create a new key |
| Signing secret | `whsec_...` from the same page |

## What happens to an invoice

- **The client presses Pay:** the module makes a SudoPay invoice for the balance due, in the invoice's currency, and sends the client to its page. Pressing Pay again while that invoice is open gives the same one.
- **The transfer is seen:** nothing changes in WHMCS yet; the Gateway Log says "Seen, waiting for confirmations". Pressing Pay again leads to the same page, which says the payment is on its way, so nobody pays twice.
- **Paid in full:** the payment is added with the SudoPay invoice id as the transaction id. WHMCS marks the invoice paid and does what it always does after a payment.
- **Paid more than needed:** the invoice amount is recorded; the extra is in the Gateway Log (`overpaid_usd`). Return it or add it as credit yourself.
- **Paid less than needed:** nothing is recorded; the Gateway Log says "Underpaid: decide in SudoPay". Accept the payment there and the full amount is recorded, or return the money.
- **Not paid in time:** the invoice stays unpaid and the client can press Pay again. Money that arrives within a day after that still counts.
- **Paid twice** (two SudoPay invoices, or crypto after another way to pay): recorded once; the Gateway Log says "Paid twice: check whether to return it".
- **The invoice grew after the client pressed Pay:** what the client paid is recorded and the rest stays due.
- **The payment doesn't belong to the invoice** (it was made in another currency, or by another WHMCS on the same SudoPay): nothing is recorded, and the Gateway Log says why. If you changed the WHMCS address or the client's currency in between, record it by hand.

## What the module sends and receives

The module talks to one service: the SudoPay server whose address you enter in the settings, your own or one hosted at sudopay.app. Without it there is nothing to pay with.

- **When a client presses Pay,** it asks SudoPay for the open invoices of this WHMCS invoice, and if there is none for the same amount, creates one with: the balance due and its currency, the WHMCS invoice id (as `order_id` and in `metadata`), the text "Invoice #1042", and links back to the invoice.
- **SudoPay calls the webhook URL** when the invoice changes. The module believes only calls signed with your signing secret (`SudoPay-Signature`: HMAC-SHA256 of the body, at most 5 minutes old), and records a payment only on `invoice.paid`, for this WHMCS and in the invoice's currency. A call without a valid signature gets `400` and a line in the Gateway Log.

The client's name, email and address are not sent. The client pays on a page of that SudoPay server. Code and documentation: [github.com/foundervoskres/sudopay](https://github.com/foundervoskres/sudopay). For the hosted version: [terms](https://sudopay.app/terms), [privacy](https://sudopay.app/privacy).

## Good to know

- Invoices in SudoPay are in USD. If an invoice is in another currency, SudoPay converts the price at a fresh rate (needs SudoPay 1.3.0 or newer). When it has no reliable rate for the currency, the client sees "Crypto payment is not available right now".
- Refunds are sent by you from your own wallet. The module can't return money: mark the refund in SudoPay and record it in WHMCS without processing.
- Use one SudoPay for one shop: it has one webhook URL, so a second shop on it never hears of its payments.
- Needs WHMCS 8 or newer and PHP 7.4 or newer with curl.

## Questions

**The invoice isn't marked paid.** Look at Billing → Gateway Log. "Bad signature" means the signing secret in the module is not the one in SudoPay. No lines at all: check the webhook URL in SudoPay; what SudoPay sent and what WHMCS answered is in "API & webhooks" → Delivery log. A firewall or bot protection in front of WHMCS must let POST requests to the webhook URL through.

**The client sees "Crypto payment is not available right now".** The Gateway Log line "No SudoPay invoice made" says why: a wrong address or key, a currency without a rate, or SudoPay not answering.

## Build the zip

```bash
whmcs/build.sh    # makes whmcs/dist/sudopay-whmcs-<version>.zip
```

## License

MIT

# SudoPay for Paymenter

Clients pay invoices in USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay. No percentage fee.

The client picks SudoPay on the invoice, pays on the SudoPay page, and the invoice is marked paid by itself.

SudoPay is an open-source payment gateway. This extension connects [Paymenter](https://paymenter.org) to it.

## Where the money goes

- Bitcoin and Litecoin go straight to your wallet. The server only has your public key.
- USDT arrives at an address on the SudoPay server and is then forwarded to your wallet.

## What it costs

- This extension and SudoPay on your own server are free, with no percentage fee.
- No server? SudoPay can be hosted for you at [sudopay.app](https://sudopay.app): free until the first payment and for 30 days after it, then $29 a month. There, USDT passes through our server on its way to you.
- Forwarding USDT costs network gas: less than $0.01 on BNB Chain, about 7.5 TRX on TRON.

## Requirements

- Paymenter 1.3 or newer (tested on 1.6.1). Nothing else to install: the extension uses what Paymenter already has.
- A SudoPay: [your own](https://github.com/foundervoskres/sudopay#install) or one at [sudopay.app](https://sudopay.app). For invoices in a currency other than USD, SudoPay 1.3.0 or newer.

## Install

1. Have a SudoPay: [install it](https://github.com/foundervoskres/sudopay#install) on your own server, or open a shop at [sudopay.app](https://sudopay.app).
2. Download `sudopay-paymenter-<version>.zip` from [Releases](https://github.com/foundervoskres/sudopay/releases). In the Paymenter admin open Extensions → Available Extensions → Ready to Install / Upload, press "Upload Extension" and choose the zip.
   Or unpack it into the `extensions/Gateways/` folder of Paymenter (with Docker: the `extensions` folder next to `docker-compose.yml`), so that you get `extensions/Gateways/SudoPay/SudoPay.php`.
3. Open Extensions → Gateways → New gateway. Name: what clients should see, like "Crypto (USDT, BTC, LTC)". Gateway: SudoPay.
4. In SudoPay open "API & webhooks" and create a key. Paste the address of your SudoPay, the key and the signing secret into the gateway settings, and save.
5. Copy the webhook URL shown in the gateway settings into SudoPay: "API & webhooks" → Webhook URL. It is your Paymenter address followed by `/extensions/sudopay/webhook`.

To try it with test coins, switch SudoPay to test mode first. The log will show the payment, but the invoice stays unpaid: test coins are free for anyone. This needs SudoPay 1.3.1 or newer.

## Settings

| Setting | What to paste |
|---|---|
| SudoPay address | Where you open your SudoPay admin, like `https://pay.example.com` |
| API key | `sk_...` from "API & webhooks" → Create a new key |
| Signing secret | `whsec_...` from the same page |

## What happens to an invoice

- **The client pays with SudoPay:** the extension makes a SudoPay invoice for the amount due, in the invoice's currency, and sends the client to its page. Paying again while that invoice is open gives the same one.
- **The transfer is seen:** nothing changes in Paymenter yet; the log says "seen, waiting for confirmations". Paying again leads to the same page, which says the payment is on its way, so nobody pays twice.
- **Paid in full:** a payment is added with the SudoPay invoice id as the transaction id. Paymenter marks the invoice paid and does what it always does after a payment.
- **Paid more than needed:** the invoice amount is recorded; the extra is in the log (`overpaid_usd`). Return it or add it as credit yourself.
- **Paid less than needed:** nothing is recorded; the log says "underpaid: decide in SudoPay". Accept the payment there and the full amount is recorded, or return the money.
- **Not paid in time:** the invoice stays unpaid and the client can pay again. Money that arrives within a day after that still counts.
- **Paid twice** (two SudoPay invoices, or crypto after another way to pay): recorded once; the log says "paid twice, check whether to return it".
- **The invoice grew after the client pressed Pay:** what the client paid is recorded and the rest stays due.
- **The payment doesn't belong to the invoice** (it was made in another currency, or by another Paymenter on the same SudoPay): nothing is recorded, and the log says why. If you changed the Paymenter address in between, record it by hand.

The log is Paymenter's own: `storage/logs/laravel-<date>.log`, lines starting with `SudoPay:`.

## What the extension sends and receives

The extension talks to one service: the SudoPay server whose address you enter in the settings, your own or one hosted at sudopay.app. Without it there is nothing to pay with.

- **When a client pays,** it asks SudoPay for the open invoices of this Paymenter invoice, and if there is none for the same amount, creates one with: the amount due and its currency, the Paymenter invoice id (as `order_id` and in `metadata`), the text "Invoice #1042", and links back to the invoice.
- **SudoPay calls the webhook URL** when the invoice changes. The extension believes only calls signed with your signing secret (`SudoPay-Signature`: HMAC-SHA256 of the body, at most 5 minutes old), and records a payment only on `invoice.paid`, with the amount from that signed call. A call without a valid signature gets `400` and a line in the log.

The client's name, email and address are not sent. The client pays on a page of that SudoPay server. Code and documentation: [github.com/foundervoskres/sudopay](https://github.com/foundervoskres/sudopay). For the hosted version: [terms](https://sudopay.app/terms), [privacy](https://sudopay.app/privacy).

## Refunds

Refunds are sent by you from your own wallet. The extension can't return money: mark the refund in SudoPay, then press Refund on the payment in the invoice's transactions in Paymenter. It is recorded there without contacting SudoPay.

## Good to know

- Invoices in SudoPay are in USD. If an invoice is in another currency, SudoPay converts the price at a fresh rate (needs SudoPay 1.3.0 or newer). When it has no reliable rate for the currency, the client sees "Crypto payment is not available right now".
- Use one SudoPay for one shop: it has one webhook URL, so a second shop on it never hears of its payments.
- Paymenter's checkout lists SudoPay for any amount. Below the smallest amount your SudoPay takes, the client sees SudoPay's message about the minimum.

## Questions

**The invoice isn't marked paid.** Look for `SudoPay:` lines in the Paymenter log. "bad signature" means the signing secret in Paymenter is not the one in SudoPay. No lines at all: check the webhook URL in SudoPay; what SudoPay sent and what Paymenter answered is in "API & webhooks" → Delivery log. A firewall or bot protection in front of Paymenter must let POST requests to the webhook URL through.

**The client sees "Crypto payment is not available right now".** The log line "no SudoPay invoice made" says why: a wrong address or key, a currency without a rate, or SudoPay not answering.

## Build the zip

```bash
paymenter/build.sh    # makes paymenter/dist/sudopay-paymenter-<version>.zip
```

## License

MIT

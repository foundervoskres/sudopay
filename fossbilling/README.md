# SudoPay for FOSSBilling

Clients pay invoices in USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay. No percentage fee.

The client picks SudoPay on the invoice, pays on the SudoPay page, and the invoice is marked paid by itself.

SudoPay is an open-source payment gateway. This extension connects [FOSSBilling](https://fossbilling.org) to it.

## Where the money goes

- Bitcoin and Litecoin go straight to your wallet. The server only has your public key.
- USDT arrives at an address on the SudoPay server and is then forwarded to your wallet.

## What it costs

- This extension and SudoPay on your own server are free, with no percentage fee.
- No server? SudoPay can be hosted for you at [sudopay.app](https://sudopay.app): free until the first payment and for 30 days after it, then $29 a month. There, USDT passes through our server on its way to you.
- Forwarding USDT costs network gas: less than $0.01 on BNB Chain, about 7.5 TRX on TRON.

## Requirements

- FOSSBilling 0.8.9 or newer.
- A SudoPay 1.3.1 or newer: [your own](https://github.com/foundervoskres/sudopay#install) or one at [sudopay.app](https://sudopay.app). Older versions don't tell free test coins from real ones.

## Install

1. In the FOSSBilling admin open System → Payment Gateways → Install from the Extension Directory and install SudoPay. If it is not listed there, copy the folder [fossbilling/Sudopay](https://github.com/foundervoskres/sudopay/tree/main/fossbilling/Sudopay) into `library/Payment/Adapter/` of your FOSSBilling, so that you get `library/Payment/Adapter/Sudopay/Sudopay.php`.
2. On the same page, under New Payment Gateway, find Sudopay and install it. Add it once: one is enough.
3. Open its settings. Fill in the SudoPay address, the API key (in SudoPay: API & webhooks, Create a new key) and the signing secret (same page). The key is shown once, and a new key turns off the old one.
4. Copy the IPN Callback URL of the gateway (it ends with `ipn.php?gateway_id=...`) into SudoPay: API & webhooks, Webhook URL.
5. Give it a title clients understand, like "Crypto (USDT, BTC, LTC)", turn on Allow One Time Payments and Enabled, and save.
6. Open an unpaid invoice and choose it: you should get to the SudoPay page. Saving the settings doesn't check the address or the key.

To try it without real money, switch SudoPay to test mode and turn on Enable Test Mode of the gateway. While both are on, anyone can pay your invoices with free test coins, so don't do it in a working shop. Turn both off before you go live.

## What happens to a payment

- **The client pays with SudoPay:** the extension makes a SudoPay invoice for the amount due, in the invoice's currency. Paying again while it is open gives the same one.
- **The transfer is seen:** the invoice stays unpaid until the network confirms it. If the client presses Pay again, they are told not to pay twice.
- **Paid in full:** the payment is in the invoice's transactions with the SudoPay invoice id, and the invoice is paid.
- **Paid more than needed:** the invoice amount is recorded; the extra is in the log. Return it or add it as credit yourself.
- **Paid less than needed:** nothing is recorded, and the client can send the rest. A day after the time to pay ends, SudoPay lets you accept it (the full amount is recorded) or return it. By default a shortfall of up to 1%, at most $1, counts as paid in full.
- **Not paid in time:** the invoice stays unpaid and the client can pay again. Money that arrives within a day after that still counts; later money shows only in SudoPay.
- **Below the smallest amount** of your SudoPay ($1 by default, $5 for USDT on TRON): the client is told the minimum.
- **Paid twice** (two SudoPay invoices, or crypto after another way to pay), or **the invoice grew** after the client pressed Pay: the money goes to the client's balance in FOSSBilling. A client whose balance was below zero covers that first, so the invoice can stay unpaid.
- **Test coins while the gateway is not in test mode, another currency, or another FOSSBilling on the same SudoPay:** nothing is recorded. The transaction is listed with an error that says why.

## What the extension sends and receives

The extension talks to one service: the SudoPay server whose address you enter.

- **When a client pays,** it sends the amount due and its currency, the invoice number and id, a fingerprint of the invoice, and links back to it, which contain the invoice's access code. Before that it asks SudoPay for the payments of this invoice. The client's name, email and address are not sent.
- **SudoPay calls the callback URL** when the invoice changes. The extension believes only calls signed with your signing secret (`SudoPay-Signature`: HMAC-SHA256 of the body, at most 5 minutes old), and records a payment only on `invoice.paid`.

Code and documentation: [github.com/foundervoskres/sudopay](https://github.com/foundervoskres/sudopay). For the hosted version: [terms](https://sudopay.app/terms), [privacy](https://sudopay.app/privacy).

## Good to know

- Refunds are sent by you from your own wallet. Record them both in SudoPay and in FOSSBilling: the extension does neither.
- Subscriptions are not supported: a crypto payment can't be charged again by itself.
- Use one SudoPay for one shop: it has one webhook URL.

## Questions

**The invoice isn't marked paid.** Look in Invoices → Transactions in the FOSSBilling admin.

- **There is a transaction with an error, or one that is stuck:** the error says why. "Bad signature" means the signing secret is not the one in SudoPay: paste the right one, then press Process on that transaction. If the secret is right, the clock of your server is more than 5 minutes off: set it, then send the call again as below.
- **There is no transaction:** check the webhook URL in SudoPay, then find `invoice.paid` in API & webhooks → Delivery log and press Send again. It can't be recorded twice. SudoPay repeats a failed call for 24 hours by itself; a call made while no URL was set is not repeated.
- **SudoPay says "Delivered", but nothing is recorded:** on many servers FOSSBilling answers before it processes the call, so look at the transactions, not at the answer.
- A firewall in front of FOSSBilling must let POST requests to `ipn.php` through.

**The client sees "Crypto payment is not available right now".** The line "SudoPay: no SudoPay invoice made" in the FOSSBilling log (Activity → System Activity) says why: a wrong address or key, a currency without a rate, test mode, or SudoPay not answering.

**How do I update?** Replace the files in `library/Payment/Adapter/Sudopay/` with the new ones. The settings stay. Don't delete the gateway.

**How do I remove it?** Turn the gateway off and wait a day for payments on the way. Then delete the gateway in FOSSBilling, and only after that the folder: without its files an enabled gateway breaks the invoice pages. If FOSSBilling doesn't let you delete a gateway that has invoices, leave it off and keep the files.

**Something else?** Write in [GitHub issues](https://github.com/foundervoskres/sudopay/issues) or to hello@sudopay.app.

## License

MIT

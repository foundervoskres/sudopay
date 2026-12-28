=== SudoPay – Crypto Payments for WooCommerce ===
Contributors: moway
Tags: crypto, usdt, bitcoin, payment gateway, woocommerce
Requires at least: 6.6
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 1.0.3
License: MIT
License URI: https://opensource.org/license/mit

Accept USDT (TRON, BNB Chain), Bitcoin and Litecoin through your own SudoPay. No percentage fee.

== Description ==

The customer picks crypto at checkout, pays on the SudoPay page, and the order becomes "Processing" by itself.

SudoPay is an open-source payment gateway. This plugin connects your shop to it.

= Where the money goes =

* Bitcoin and Litecoin go straight to your wallet. The server only has your public key.
* USDT arrives at an address on the SudoPay server and is then forwarded to your wallet.

= What it costs =

* This plugin and SudoPay on your own server are free, with no percentage fee.
* No server? SudoPay can be hosted for you at [sudopay.app](https://sudopay.app): free until the first payment and for 30 days after it, then $29 a month. There, USDT passes through our server on its way to you.
* Forwarding USDT costs network gas: less than $0.01 on BNB Chain, about 7.5 TRX on TRON.

= What happens to an order =

* The transfer is seen: "On hold" while the network confirms it.
* Paid in full: "Processing", or "Completed" if there is nothing to ship.
* Paid less than needed: "On hold" with a note; you decide in SudoPay.
* Not paid in time: the order stays unpaid and the customer can try again. Money that arrives within a day after that still counts.

= Good to know =

* Invoices are in USD. If your shop uses another currency, SudoPay converts the price at a fresh rate (needs SudoPay 1.3.0 or newer). When it has no reliable rate for the currency, crypto is hidden at checkout.
* Refunds are sent by you from your own wallet. The plugin can't return money.
* Works with both the block checkout and the classic one.

== Installation ==

1. Have a SudoPay: [install it](https://github.com/foundervoskres/sudopay#install) on your own server, or open a shop at [sudopay.app](https://sudopay.app).
2. In SudoPay open "API & webhooks" and create a key.
3. In WordPress open WooCommerce → Settings → Payments → SudoPay. Paste the address of your SudoPay and the key, and save.
4. Copy the webhook URL from the same page into SudoPay: "API & webhooks" → Webhook URL.

To try it with test coins, switch SudoPay to test mode first. The payment appears in the order notes, but the order stays unpaid: test coins are free for anyone.

== Frequently Asked Questions ==

= The order isn't marked paid =

Look at the webhook line in the plugin settings: it shows when SudoPay last called your shop. If there were no calls, check the address in SudoPay. What SudoPay sent and what your shop answered is in "API & webhooks" → Delivery log.

= The payment method isn't shown at checkout =

It is hidden until the address and the key are filled in. If the shop's currency is not USD, it is also hidden while SudoPay has no exchange rate for that currency: save the plugin settings to see whether it does.

== External services ==

The plugin talks to one service: the SudoPay server whose address you enter in the settings, your own or one hosted at sudopay.app. Without it there is nothing to pay with.

* When a customer places an order with this payment method, the plugin sends the amount in USD, the order number, the shop's name and the links back to the shop (they contain the order key).
* When SudoPay reports a change, and when the customer comes back from paying, the plugin asks for the status of that invoice.
* When you save the settings, it asks for the list of networks to check the key.
* If your shop's currency is not USD, it asks once an hour which currencies SudoPay can convert.

The customer's name, email and address are not sent. The customer pays on a page of that SudoPay server. Code and documentation: [github.com/foundervoskres/sudopay](https://github.com/foundervoskres/sudopay). For the hosted version: [terms](https://sudopay.app/terms), [privacy](https://sudopay.app/privacy).

== Changelog ==

= 1.0.3 =
* If the customer presses Pay again at the moment the shop hears that the previous invoice has expired, the new invoice stays in the order and its payment is recorded.

= 1.0.2 =
* If the order's currency changes after the customer pressed Pay, the payment no longer completes the order by itself: it goes "On hold" with a note.

= 1.0.1 =
* Payments with test coins (SudoPay in test mode) no longer mark an order paid: they only leave a note. This check needs SudoPay 1.3.1 or newer.

= 1.0.0 =
* First version.

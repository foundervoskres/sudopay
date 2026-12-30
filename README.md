![SudoPay: root access to your own money](docs/brand/cover.png)

# SudoPay

Self-hosted crypto payment gateway. **0% fee. No middleman. Your keys.**
Accept USDT (TRON, BNB Chain), BTC and LTC on your own server.

### [Try the live demo →](https://demo.sudopay.app)

Pay as the customer, look around as the owner. No password, no sign-up, test coins only.

No server? [We host it for you](https://sudopay.app): free until your first payment and for 30 days after it, then $29 a month.

| What your customer sees | What you see |
|---|---|
| [![Checkout: the amount, the QR code and the address](docs/screenshots/checkout.png)](docs/screenshots/checkout.png) | [![Admin: money received and payments that need a decision](docs/screenshots/admin.png)](docs/screenshots/admin.png) |

The [demo](https://demo.sudopay.app) is the same SudoPay you'd install, with a sample shop inside. Pay an invoice there with testnet coins (TRON Nile, BSC testnet) and watch it reach "Paid".

## WE NEVER TOUCH YOUR MONEY

SudoPay is a program on your server, not a company that holds your balance. The authors have no access to your server, your payments or your wallet.

That is about SudoPay on your own server. [On our hosting](https://sudopay.app) the server is ours: BTC and LTC still go straight to your wallet, and USDT passes through a receiving wallet on our server on its way to you.

- **Where does the money go?** To your own wallet. BTC and LTC go there straight from the customer. USDT lands on a one-time address on your server, and the server sends it on to your wallet right after the payment.
- **Will it ask for my seed phrase?** No, never. You paste your wallet's addresses, and for BTC and LTC a public key: it can receive money but can't spend it. If the setup wizard makes a new wallet for you, its phrase is made in your browser and is never sent to the server.
- **What if SudoPay shuts down?** Nothing changes for you. Your server keeps working: it has no license to check and no server of ours to call.
- **What if my server is hacked?** The money already in your wallet is safe. At risk are the USDT not yet sent on, the gas, and new payments until you notice. [How to protect the server](#security).
- **Why should I believe this?** You don't have to. The code is open: read it, try the demo with test coins, then pay yourself a couple of dollars and see them arrive in your wallet.

## Why SudoPay

- **0% fee.** You pay only the network's gas. There is no SudoPay account and no one in between.
- **One server, one command.** A single process and a single database file. No node to sync, no paid services needed.

Four ways to get paid: an invoice over the API, an invoice made by hand in the admin, a reusable invoice anyone can pay, and a permanent address for each customer to top up a balance.

## Install

You need a Linux server (1 vCPU, 2 GB RAM is enough) and a domain.

1. Add an A record for a subdomain, like `pay.example.com`, pointing to the server's IP.
2. Run on the server as root:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/foundervoskres/sudopay/main/install.sh | sh -s -- --domain pay.example.com
   ```

   It installs Docker if it's missing, downloads SudoPay and gets an HTTPS certificate.
3. Open the domain, enter the install code the command printed, and follow the wizard: login, networks, your wallet addresses.

No domain yet? Run the same command without `--domain` and open `http://IP:8080`. Connect a domain later by running it again with `--domain`; the data stays.

<details>
<summary>With Docker, without the installer</summary>

The image is `ghcr.io/foundervoskres/sudopay`, for amd64 and arm64. Tags: the release, like `1.3.4` or `1.3`, and `latest`.

```bash
docker run -d --name sudopay --restart unless-stopped -p 8080:8080 -v sudopay-data:/data \
  -e SUDOPAY_PUBLIC_URL=http://localhost:8080 ghcr.io/foundervoskres/sudopay
docker logs sudopay   # the install code
```

Open http://localhost:8080. Everything is kept in the `/data` volume: to update, pull the new image, remove the container and run the same command.

Behind your own HTTPS proxy (Caddy, Traefik, Dokploy, Coolify), set `SUDOPAY_PUBLIC_URL` to the public address, like `https://pay.example.com`, and add `-e SUDOPAY_TRUST_PROXY=1`. The proxy has to be on the same server or private network.
</details>

Want to try it without real money? Turn on test networks in the wizard.

## How the money moves

```
customer ──► one-time address on your server ──► your wallet        USDT
customer ──────────────────────────────────────► your wallet        BTC, LTC
```

**USDT.** Every payment gets its own address. Right after the payment SudoPay moves the money to your wallet. The transfer costs gas: less than $0.01 on BNB Chain, about 7.5 TRX on TRON. Keep a little BNB and TRX on the gas wallet, or let the customer pay for it. [More about gas](docs/GUIDE.md#gas).

**BTC and LTC.** You give SudoPay the public key (xpub) of your wallet, such as Electrum or Sparrow. Payments land in it directly, and the server cannot spend them.

## Connect your shop

**Without code:** press "Create invoice" in the admin and send the link to the customer. For a price on your site or a donation, pick "Many times" there: one link, any number of payments.

**Optional wallet funding:** Settings → Payment page has a disabled-by-default Bitpont funding option for unpaid mainnet USDT invoices. The payer can independently open a swap or bridge market for the selected network if their own wallet lacks USDT. Bitpont is an external service and may charge fees; the SudoPay payment, recipient and fee remain unchanged. No invoice or wallet details are passed to Bitpont. The payer must check the actual quote, gas and invoice expiry, fund their own wallet and pay the invoice separately. Testnet, expired and partially paid invoices do not show this option.

**WooCommerce:** [a plugin](woocommerce/readme.txt) adds crypto to the checkout. Get it [from WordPress.org](https://wordpress.org/plugins/sudopay-crypto-payments-for-woocommerce/), or search for "SudoPay" in WordPress: Plugins → Add.

**WHMCS:** [a payment gateway module](whmcs/README.md) lets clients pay their invoices in crypto. Unpack it into the WHMCS folder and activate SudoPay in Payment Gateways.

**Paymenter:** [an extension](paymenter/README.md) does the same for Paymenter. [Download it](https://github.com/foundervoskres/sudopay/releases/tag/paymenter-v1.0.3) and upload it in the Paymenter admin: Extensions → Upload Extension.

**FOSSBilling:** [an extension](fossbilling/README.md) does the same for FOSSBilling. Copy the folder `fossbilling/Sudopay` into `library/Payment/Adapter/` of your FOSSBilling and add the gateway in Payment Gateways.

**With code:** create an invoice and redirect the customer to `checkout_url`.

```bash
curl https://pay.example.com/v1/invoices \
  -H "Authorization: Bearer $SUDOPAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "amount": "149.00", "order_id": "1042" }'
```

Prices not in dollars? Add `"currency": "EUR"`, or any of about 150 others: SudoPay converts them at a fresh rate.

When the money arrives, SudoPay calls your webhook with `invoice.paid`. Check the signature, find the order, compare the amount with its total and fulfil it, unless `testnet` says the coins were test ones:

```js
import crypto from "node:crypto";

function verify(secret, rawBody, header) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex"));
  const given = Buffer.from(v1);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
```

Complete receivers: [Node](examples/webhook.mjs), [Python](examples/webhook.py), [PHP](examples/webhook.php). Everything else is in the [API reference](docs/API.md). Using an AI agent? Give it [agents.md](agents.md).

## When something goes wrong

The customer paid less, late or to the wrong network, gas ran out, you forgot the password, the server died: [what to do in each case](docs/GUIDE.md#what-to-do-if).

## Security

- **What a break-in can cost.** Someone who takes over the server can reach the USDT that isn't collected yet (usually the last few minutes) and the gas wallet, and can point new payments elsewhere until you notice. Money already in your wallet is out of reach, BTC and LTC included.
- **Turn on 2FA.** Whoever learns the admin password can change where new payments are collected. With 2FA they also need your phone. Any change of that address is reported to Telegram at once.
- **Download the backup file and write down the receiving wallet's words** (Settings → Backup). Without one of them, uncollected USDT can't be recovered.
- **What is stored where.** Everything is in one Docker volume: the database, and the key to the receiving addresses (the receiving wallet's words) in a separate file. The password is stored as an argon2 hash.
- **No telemetry.** The server talks only to public blockchain sources, exchanges and an open currency list for rates, your webhook, GitHub (once a day it looks whether a new version is out, and sends nothing about you), and to Telegram, Cloudflare R2, Didit or the energy service if you connect them.

## Maintenance

- **Update:** run the install command again, no options needed: it takes the latest [release](https://github.com/foundervoskres/sudopay/releases). Your version is at the bottom of the admin menu; the Overview page and Telegram tell you when a new one is out. Nothing updates by itself. The database is copied before it changes.
- **Backups:** a copy is made every day and kept for 14 days on the server. They are lost together with the server, so turn on a daily backup in Settings → Backup: to Telegram, or to your own Cloudflare R2 bucket (30 days are kept). Or download the file there and keep it somewhere else. It's encrypted with your admin password at that moment.
- **Telegram:** connect a bot in Settings → Telegram to hear about payments, decisions, low gas, silent networks, and to get a daily summary.

## What has been checked

With real money: an invoice paid in each of the four coins on a live server. The BTC and LTC landed on the wallet's own addresses, the USDT was collected to it.

On real test networks, not mocks: payments in full, in parts, late, twice and in two networks; collection to the merchant's wallet, a restart in the middle of it, a data source going down; permanent addresses topped up and collected repeatedly; recovery with only the receiving wallet's words. TRON Nile and BSC testnet for USDT, testnet4 for BTC. LTC has no public testnet source: it runs on the same code as BTC, checked by reading real payments from the main network. How to repeat it: [scripts/testnet](scripts/testnet/README.md).

## Limits

- One server serves one merchant.
- Only the networks above. No payouts and no automatic refunds: the server can't spend from your wallet.
- Prices are in USD.

## License

[MIT](LICENSE). Made by [MOWAY](https://moway.dev/en/): we build fintech, Web3 and AI products.

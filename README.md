# SudoPay

> Root access to your own money.

Self-hosted crypto payment gateway. **0% fee. No middleman. Your keys.**
Accept USDT (TRON, BNB Chain), BTC and LTC on your own server.

## WE NEVER TOUCH YOUR MONEY

SudoPay is a program on your server, not a company that holds your balance. The authors have no access to your server, your payments or your wallet.

- **Where does the money go?** To your own wallet. BTC and LTC go there straight from the customer. USDT lands on a one-time address on your server, and the server sends it on to your wallet right after the payment.
- **Will it ask for my seed phrase?** No, never. You paste your wallet's addresses, and for BTC and LTC a public key: it can receive money but can't spend it. If the setup wizard makes a new wallet for you, its phrase is made in your browser and is never sent to the server.
- **What if SudoPay shuts down?** Nothing changes for you. Your server keeps working: it has no license to check and no server of ours to call.
- **What if my server is hacked?** The money already in your wallet is safe. At risk are the USDT not yet sent on, the gas, and new payments until you notice. [How to protect the server](#security).
- **Why should I believe this?** You don't have to. The code is open: read it, try the demo with test coins, then pay yourself a couple of dollars and see them arrive in your wallet.

![Checkout](docs/screenshots/checkout.png)

![Admin](docs/screenshots/admin.png)

**Try it now:**

- [Checkout](https://sudopay-demo.onrender.com/demo/pay): a fresh test invoice. Pay it with testnet coins (TRON Nile, BSC testnet) and watch it reach "Paid".
- [Admin](https://sudopay-demo.onrender.com/login): no password, a test shop with invoices in every state.

It's the real SudoPay in demo mode: dangerous actions are off and the data resets daily. The free instance sleeps when idle, so the first open can take up to a minute.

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

   It installs Docker if it's missing, builds SudoPay and gets an HTTPS certificate.
3. Open the domain, enter the install code the command printed, and follow the wizard: login, networks, your wallet addresses.

No domain yet? Run the same command without `--domain` and open `http://IP:8080`. Connect a domain later by running it again with `--domain`; the data stays.

<details>
<summary>On your own computer, with Docker</summary>

```bash
git clone https://github.com/foundervoskres/sudopay.git
cd sudopay
docker compose up -d
docker logs sudopay   # the install code
```

Open http://localhost:8080.
</details>

Want to try it without real money? Turn on test networks in the wizard.

## How the money moves

```
customer ──► one-time address on your server ──► your wallet        USDT
customer ──────────────────────────────────────► your wallet        BTC, LTC
```

**USDT.** Every payment gets its own address. Right after the payment SudoPay moves the money to your wallet. The transfer costs gas, so keep a little TRX and BNB on the gas wallet (Wallet → Top up shows its address):

| Network | One collection | |
|---|---|---|
| BNB Chain | less than $0.01 | 0.01 BNB lasts for months |
| TRON | about 7.5 TRX, or about 3 TRX with rented energy | rental: your own CatFee or TronPool account |

The first collection on TRON costs about 14 TRX: the network charges almost double when the receiving wallet holds no USDT. Keep at least 0.01 USDT in your wallet and it stays at 7.5. The admin shows how many collections the gas wallet still covers.

You can make the customer pay for it: Settings → Payment rules adds the cost to the invoice as a network fee.

**BTC and LTC.** You give SudoPay the public key (xpub) of your wallet, such as Electrum or Sparrow. Payments land in it directly, and the server cannot spend them.

## Connect your shop

**Without code:** press "Create invoice" in the admin and send the link to the customer. For a price on your site or a donation, pick "Many times" there: one link, any number of payments.

**With code:** create an invoice and redirect the customer to `checkout_url`.

```bash
curl https://pay.example.com/v1/invoices \
  -H "Authorization: Bearer $SUDOPAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "amount": "149.00", "order_id": "1042" }'
```

When the money arrives, SudoPay calls your webhook with `invoice.paid`. Check the signature, find the order, fulfil it:

```js
import crypto from "node:crypto";

function verify(secret, rawBody, header) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return v1.length === expected.length && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
}
```

Complete receivers: [Node](examples/webhook.mjs), [Python](examples/webhook.py), [PHP](examples/webhook.php). Everything else is in the [API reference](docs/API.md). Using an AI agent? Give it [agents.md](agents.md).

## What to do if…

| | |
|---|---|
| **The customer paid less** | Until the timer ends they see how much is left and can add it. After that the invoice waits for you: accept it as paid, or agree with the customer. |
| **The customer paid late** | Transfers within 24 hours after the timer are counted as usual, marked "late". Later ones appear in the admin as "Payment without invoice": fulfil the order or refund, then press "Done with it". |
| **The customer used another network or coin** | Such a transfer isn't seen. Each address works only for the coin and network written above it. |
| **You need to refund** | Send the money from your wallet, then press "Record a refund" in the invoice and paste the transaction hash. |
| **A payment is "in review"** | You turned on the AML check, and the sender's risk is above your threshold. Credit it, or refund it. The money isn't collected until you decide. |
| **A collection is "under review"** | Press "Check again": the server finds the transfer on chain or sends it once more. The money never goes twice. |
| **Gas ran out** | Customers can still pay, and the money waits on its addresses. Top up the gas wallet and collection goes on by itself. |
| **You forgot the password** | `docker exec sudopay reset-password` on the server. |
| **You need all the money out now** | "Withdraw everything to my wallet" in Settings → Backup, or `docker exec sudopay rescue` on the server. |
| **The server died or you're moving** | Install SudoPay on the new server and pick "Restore from backup" on the first screen. |
| **The server died and there is no backup** | Install again, finish the wizard and run `docker exec -it sudopay rescue words` with the server's recovery words. It collects the USDT left on the old addresses. |

## Security

- **What a break-in can cost.** Someone who takes over the server can reach the USDT that isn't collected yet (usually the last few minutes) and the gas wallet, and can point new payments elsewhere until you notice. Money already in your wallet is out of reach, BTC and LTC included.
- **Turn on 2FA.** Whoever learns the admin password can change where new payments are collected. With 2FA they also need your phone. Any change of that address is reported to Telegram at once.
- **Download the backup file and write down the recovery words** (Settings → Backup). Without one of them, uncollected USDT can't be recovered.
- **What is stored where.** Everything is in one Docker volume: the database, and the key to the receiving addresses (the recovery words) in a separate file. The password is stored as an argon2 hash.
- **No telemetry.** The server talks only to public blockchain sources, exchanges for rates, your webhook, and to Telegram, Didit or the energy service if you connect them.

## Maintenance

- **Update:** run the install command again, no options needed: it takes the latest [release](https://github.com/foundervoskres/sudopay/releases). Your version is at the bottom of the admin menu. The database is copied before it changes.
- **Backups:** a copy is made every day and kept for 14 days on the server. They are lost together with the server, so turn on the daily backup to Telegram in Settings → Backup (the bot sends the full file once a day), or download it there and keep it somewhere else. It's encrypted with your admin password at that moment.
- **Telegram:** connect a bot in Settings → Telegram to hear about payments, decisions, low gas, silent networks, and to get a daily summary.

## What has been checked

On real test networks, not mocks: payments in full, in parts, late, twice and in two networks; collection to the merchant's wallet, a restart in the middle of it, a data source going down; permanent addresses topped up and collected repeatedly; recovery with only the recovery words. TRON Nile and BSC testnet for USDT, testnet4 for BTC. LTC has no public testnet source: it runs on the same code as BTC, checked by reading real payments from the main network. How to repeat it: [scripts/testnet](scripts/testnet/README.md).

## Limits

- One server serves one merchant.
- Only the networks above. No payouts and no automatic refunds: the server can't spend from your wallet.
- Prices are in USD.

## License

[MIT](LICENSE)

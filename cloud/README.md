# SudoPay cloud

The sign-up service: email, a letter, a shop of one's own. Every shop is the ordinary SudoPay image in its own
container with its own volume; this folder only starts it, tells it whether it is paid for and watches over it.

| | |
|---|---|
| `front.ts` | the front page: what it is, the sign-up form, the way to the demo |
| `app.ts` | the other pages: sign-up, the link from the letter, password reset, paying, the cashier's webhook |
| `compare.ts` | pages that compare SudoPay with BTCPay Server, NOWPayments and Cryptomus, in English; each claim's source is linked on the page |
| `docker.ts` | containers, Caddy sites, the off-server backup |
| `billing.ts` | free month from the first real payment, 5 days' notice, 7 days of grace, pause |
| `watch.ts` | every 5 minutes: pay state, first payment, stuck USDT, gas, shops that don't answer |
| `gas.ts` | fills the shops' BNB gas wallets |
| `report.ts` | to us in Telegram every Monday, in Russian: sign-ups, money, backups, problems |
| `docker-compose.yml` | Caddy, this service, the live demo at `demo.`, our own SudoPay that takes the $29 at `pay.` |
| `restore.sh` | everything or one shop back from the backup |

## Install

A Linux server with Docker, and DNS: `example.com` and `*.example.com` point to it.

```bash
git clone https://github.com/foundervoskres/sudopay && cd sudopay
docker build -t sudopay:1.3.1 .
cp cloud/.env.example cloud/.env   # fill it in
docker compose -f cloud/docker-compose.yml up -d --build
```

Keep `.env` somewhere else too: without `RESTIC_PASSWORD` the backup can't be opened.

- **Update:** build the new image, put its tag into `CLOUD_IMAGE`, then the last command above again. Shops move over one by one.
- **The server is gone:** on a new one build the image and put the same `.env` back, but instead of the last command run `cd cloud && ./restore.sh`: it starts everything itself. Started empty, the cloud would send an empty copy, and that one would be restored.
- **A shop owner lost the 2FA phone:** make sure the letter is from the shop's email, then `docker exec shop-<name> reset-2fa`.
- **Telegram tells us at once** (in Russian): a new shop, its first real payment, a pause, trouble. Link the cashier to the same bot, and it tells about every $29.
- **Let's Encrypt** gives 50 new certificates a week per domain; ask them for more before it gets tight.

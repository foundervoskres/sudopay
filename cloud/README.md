# SudoPay cloud

The sign-up service: email, a letter, a shop of one's own. Every shop is the ordinary SudoPay image in its own
container with its own volume; this folder only starts it, tells it whether it is paid for and watches over it.

| | |
|---|---|
| `app.ts` | pages: sign-up, the link from the letter, password reset, paying, the cashier's webhook |
| `docker.ts` | containers, Caddy sites, the off-server backup |
| `billing.ts` | free month from the first real payment, 5 days' notice, 7 days of grace, pause |
| `watch.ts` | every 5 minutes: pay state, first payment, stuck USDT, gas, shops that don't answer |
| `gas.ts` | fills the shops' BNB gas wallets |
| `restore.sh` | everything or one shop back from the backup |

## Install

A Linux server with Docker, and DNS: `example.com` and `*.example.com` point to it.

```bash
git clone https://github.com/foundervoskres/sudopay && cd sudopay
docker build -t sudopay:1.1.2 .
cp cloud/.env.example cloud/.env   # fill it in
docker compose -f cloud/docker-compose.yml up -d --build
```

Keep `.env` somewhere else too: without `RESTIC_PASSWORD` the backup can't be opened.

- **Update:** build the new image, put its tag into `CLOUD_IMAGE`, `docker compose up -d cloud`. Shops move over one by one.
- **The server is gone:** install on a new one with the same `.env`, then `./restore.sh`.
- **Let's Encrypt** gives 50 new certificates a week per domain: that is the limit on new shops a week.

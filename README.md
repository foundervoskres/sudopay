# SudoPay

> Root access to your own money.

Self-hosted crypto payment gateway. **0% fee. No middleman. Your keys.**
Accept USDT (TRON, BNB Chain), BTC and LTC on your own server. The keys to your wallet never touch it.

![Checkout](docs/screenshots/checkout.png)

![Admin](docs/screenshots/admin.png)

## Live demo

- **Checkout:** [sudopay-demo.onrender.com/demo/pay](https://sudopay-demo.onrender.com/demo/pay): a fresh test invoice; pay it with testnet coins (TRON Nile, BSC testnet) and watch it reach "Paid".
- **Admin:** [sudopay-demo.onrender.com/login](https://sudopay-demo.onrender.com/login): no password, a test shop with invoices in every state.

It's the real SudoPay in demo mode (`SUDOPAY_DEMO=1`): dangerous actions are off and the data resets daily. The free instance sleeps when idle, so the first open can take up to a minute.

## Run your own

```bash
git clone https://github.com/foundervoskres/sudopay.git
cd sudopay
SUDOPAY_PUBLIC_URL=https://pay.example.com docker compose up -d
docker logs sudopay   # the one-time install code
```

Open the public URL, enter the install code and follow the setup wizard.

## License

MIT

# Testnet checks

Real chains only (TRON Nile, BSC testnet). The test wallet lives in `data-testnet/` (gitignored):
its gas wallet pays the invoices and funds the sweeps.

| Script | What it proves |
|---|---|
| `tron-encoding.ts` | Our TRON transaction bytes equal what the node builds (TRX and USDT transfers) |
| `e2e.ts <network> <amount>` | invoice → address → real USDT payment → seen → paid (second-source check) → swept to the merchant |
| `scenarios.ts <network> [filter]` | underpay + top-up, paid twice (overpaid_amount), late payment, one invoice paid in two networks, dead first source, restart mid-sweep |
| `deposit-e2e.ts <network>` | a customer's permanent address topped up twice: credited once each, one webhook each, collected twice; then a cancelled invoice gets paid |
| `recheck.ts <sweep id>` | "Check again" on a collection stuck in review: it restarts and finishes |
| `deploy-test-usdt.ts` / `deploy-test-usdt-tron.ts` | A test USDT when the faucet gives none |

Last runs (2026-12-11):
- BSC testnet, 1.50 USDT: paid 6 s after the transfer, swept in 16 s, gas 0.0000068 BNB.
- TRON Nile, 5 USDT: paid after solidification (~1 min), swept in 2 min, gas 3.88 TRX.

- Permanent address, two top-ups in a row (2026-12-12): BSC testnet and Nile. The Nile run caught a missing bandwidth cost: the second
  collection from one address within a day has no free bandwidth left.
- Recovery with only the recovery words, `rescue words` (2026-12-12): 2 USDT found and collected on BSC testnet, 6 USDT on Nile.

Scenarios (2026-12-11): all 6 pass on BSC testnet and on Nile.

Test tokens in use: BSC `0x6f7b4360a821ece949ecfb04e2b12b57a63b21a6` (18 decimals),
Nile `TYWzZAZHRrsVBJsgwdBE6iDiCbaQyNbNmA` hex `0xf755b0319c7c404e920d5ec3c0ada475848c8c23` (6 decimals). Pass them with
`SUDOPAY_TESTNET_BSC_TOKEN` / `SUDOPAY_TESTNET_TRON_TOKEN`.

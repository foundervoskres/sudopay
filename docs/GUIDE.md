# Running SudoPay

What you need after the [installation](../README.md#install): what to do when something goes wrong, and how gas works.

## What to do if

| | |
|---|---|
| **The customer paid less** | Until the timer ends they see how much is left and can add it. After that the invoice waits for you: accept it as paid, or agree with the customer. |
| **The customer paid late** | Transfers within 24 hours after the timer are counted as usual, marked "late". Later ones appear in the admin as "Payment without invoice": fulfil the order or refund, then press "Done with it". |
| **The customer used another network or coin** | Such a transfer isn't seen. Each address works only for the coin and network written above it. |
| **You need to refund** | Send the money from your wallet, then press "Record a refund" in the invoice and paste the transaction hash. |
| **A payment is "in review"** | You turned on the AML check, and the sender's risk is above your threshold. Credit it, or refund it. The money isn't collected until you decide. |
| **A collection is "under review"** | Press "Check": the server finds the transfer on chain or sends it once more. The money never goes twice. |
| **Gas ran out** | Customers can still pay, and the money waits on its addresses. Top up the gas wallet and collection goes on by itself. |
| **You forgot the password** | `docker exec sudopay reset-password` on the server. |
| **You lost the phone with the 2FA codes** | `docker exec sudopay reset-2fa` on the server, then turn 2FA on again in Settings → Access. |
| **You need all the money out now** | "Withdraw everything to my wallet" in Settings → Backup, or `docker exec sudopay rescue` on the server. |
| **The server died or you're moving** | Turn the old server off if it still runs, install SudoPay on the new one and pick "Restore from backup" on the first screen. |
| **The server died and there is no backup** | Install again, finish the wizard and run `docker exec -it sudopay rescue words` with the old receiving wallet's words. It collects the USDT left on the old addresses. |

## Gas

USDT lands on a one-time address on your server, and the server sends it on to your wallet. That transfer is called a collection, and the network charges gas for it. Keep a little TRX and BNB on the gas wallet: Wallet → Top up shows its address.

| Network | One collection | |
|---|---|---|
| BNB Chain | less than $0.01 | 0.01 BNB lasts for months |
| TRON | about 7.5 TRX, or about 3 TRX with rented energy | rental: your own CatFee, TronPool or Tronergy account |

The first collection on TRON costs about 14 TRX: the network charges almost double when the receiving wallet holds no USDT. Keep at least 0.01 USDT in your wallet and it stays at 7.5. The admin shows how many collections the gas wallet still covers.

You can make the customer pay for it: Settings → Payment rules adds the cost to the invoice as a network fee.

BTC and LTC need no gas: the customer pays straight to your wallet.

Sending USDT on from your own wallet costs gas too, and the network takes it from that wallet: keep $1 of BNB there, or enough TRX for a transfer. An address at an exchange doesn't need it.

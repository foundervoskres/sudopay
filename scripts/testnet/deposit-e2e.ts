/**
 * Permanent addresses on a real testnet: the same customer tops up twice, each transfer is credited
 * once with its own `deposit` webhook, and the money is collected both times. Then a cancelled
 * invoice gets paid: the invoice stays cancelled and the payment waits for the merchant.
 *   npx tsx scripts/testnet/deposit-e2e.ts usdt_bep20|usdt_trc20
 */
import { TokenWatcher } from "../../src/chain/watcher.js";
import { depositAddress, listDeposits, ORPHAN_SQL, resolvePayment, settlePayments } from "../../src/invoices/deposits.js";
import { issueAddress } from "../../src/invoices/addresses.js";
import { cancelInvoice, createInvoice, getInvoiceRow } from "../../src/invoices/service.js";
import { EvmSweeper } from "../../src/sweep/evm.js";
import { TronSweeper } from "../../src/sweep/tron.js";
import { log, pay, setup, until, type Net } from "./lib.js";

const network = (process.argv[2] ?? "usdt_bep20") as Net;
const { db, keyring } = setup();
const watcher = new TokenWatcher(db, network, log);
const sweeper = network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log);
const usd = network === "usdt_trc20" ? 6 : 2;
const units = BigInt(usd) * 10n ** (network === "usdt_trc20" ? 6n : 18n);
const tick = async () => {
  await watcher.tick();
  settlePayments(db);
};
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  log(`ok: ${what}`);
};

await tick();
const customerId = `e2e-${Date.now()}`;
const d = depositAddress(db, keyring, customerId, network);
check(depositAddress(db, keyring, customerId, network).address === d.address, `one address per customer: ${d.address}`);

for (const n of [1, 2]) {
  log(`top-up ${n}: ${await pay(db, keyring, network, d.address, units)}`);
  await until(`top-up ${n} credited`, async () => {
    await tick();
    return listDeposits(db, { customerId, limit: 10 }).filter((p) => p.status === "credited").length === n;
  });
  const [last] = listDeposits(db, { customerId, limit: 1 });
  check(last!.value_usd === `${usd}.00`, `credited $${last!.credited} of $${last!.value_usd}, network fee $${last!.network_fee}`);
  const events = db.prepare("SELECT COUNT(*) FROM webhook_events WHERE type = 'deposit' AND payload LIKE ?").pluck().get(`%${customerId}%`);
  check(events === n, `${n} deposit webhook(s) queued`);
  await until(`collection ${n}`, async () => {
    await sweeper.tick();
    const s = db.prepare("SELECT status, error FROM sweeps WHERE address = ?").all(d.address) as { status: string; error: string | null }[];
    if (s.some((x) => x.status === "review")) throw new Error(`sweep in review: ${JSON.stringify(s)}`);
    return s.filter((x) => x.status === "done").length === n;
  });
  check(true, `collection ${n} done`);
}

const inv = createInvoice(db, { amountCents: usd * 100, networks: [network] });
const address = issueAddress(db, keyring, inv.id, network);
cancelInvoice(db, inv.id);
log(`paying a cancelled invoice: ${await pay(db, keyring, network, address, units)}`);
const orphan = () => db.prepare(`SELECT p.id ${ORPHAN_SQL} AND i.id = ?`).pluck().get(inv.id) as string | undefined;
await until("payment without an invoice", async () => {
  await tick();
  return !!orphan();
});
check(getInvoiceRow(db, inv.id)!.status === "cancelled", "the invoice stays cancelled, the payment waits for the merchant");
resolvePayment(db, orphan()!, false);
check(!orphan(), "marked as handled");
console.log("DEPOSIT E2E OK");
process.exit(0);

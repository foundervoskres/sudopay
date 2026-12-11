/**
 * Payment scenarios on a real testnet (no mocks). Each one creates its own invoice.
 *   npx tsx scripts/testnet/scenarios.ts usdt_bep20
 *   npx tsx scripts/testnet/scenarios.ts usdt_trc20
 * Needs the test token overrides (see README) when faucet USDT is not used.
 */
import { TokenWatcher } from "../../src/chain/watcher.js";
import { RpcPool } from "../../src/chain/rpc.js";
import { tokenChain } from "../../src/chain/chains.js";
import { createInvoice, getInvoiceRow, invoiceToApi } from "../../src/invoices/service.js";
import { issueAddress } from "../../src/invoices/addresses.js";
import { EvmSweeper } from "../../src/sweep/evm.js";
import { TronSweeper } from "../../src/sweep/tron.js";
import { openSweeps } from "../../src/sweep/common.js";
import { log, pay, setup, sleep, until, type Net } from "./lib.js";

const network = (process.argv[2] ?? "usdt_bep20") as Net;
/** Optional filter: run only scenarios whose name contains this text. */
const only = process.argv[3];
const other: Net = network === "usdt_bep20" ? "usdt_trc20" : "usdt_bep20";
const { db, keyring } = setup();
const watchers = { usdt_bep20: new TokenWatcher(db, "usdt_bep20", log), usdt_trc20: new TokenWatcher(db, "usdt_trc20", log) };
const newSweeper = () => (network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log));
const results: [string, boolean, string][] = [];
const minUsd = network === "usdt_trc20" ? 5 : 1;

async function tickAll() {
  await watchers.usdt_bep20.tick();
  await watchers.usdt_trc20.tick();
}

function newInvoice(usd: number, networks: Net[] = [network]) {
  const inv = createInvoice(db, { amountCents: usd * 100, networks });
  return inv.id;
}

function due(id: string, net: Net): { address: string; units: bigint } {
  const row = db.prepare("SELECT address, amount_due FROM invoice_addresses WHERE invoice_id = ? AND network = ?").get(id, net) as {
    address: string;
    amount_due: string;
  };
  return { address: row.address, units: BigInt(row.amount_due) };
}

const status = (id: string) => getInvoiceRow(db, id)!.status;

async function scenario(name: string, fn: () => Promise<string>) {
  if (only && !name.includes(only)) return;
  log(`--- ${name}`);
  try {
    results.push([name, true, await fn()]);
  } catch (err) {
    results.push([name, false, (err as Error).message]);
  }
}

await tickAll(); // cursors at head before paying

await scenario("underpay, then top up within the timer", async () => {
  const id = newInvoice(minUsd * 2);
  issueAddress(db, keyring, id, network);
  const d = due(id, network);
  await pay(db, keyring, network, d.address, (d.units * 6n) / 10n);
  await until("partial seen", async () => (await tickAll(), getInvoiceRow(db, id)!.received_cents > 0));
  if (status(id) !== "pending") throw new Error(`after 60%: ${status(id)}, expected pending`);
  await pay(db, keyring, network, d.address, d.units - (d.units * 6n) / 10n);
  await until("paid", async () => (await tickAll(), status(id) === "paid"));
  return `pending at 60%, paid after top-up, received $${invoiceToApi(db, id).received}`;
});

await scenario("paid twice: still paid, overpaid_amount shows the extra", async () => {
  const id = newInvoice(minUsd);
  issueAddress(db, keyring, id, network);
  const d = due(id, network);
  await pay(db, keyring, network, d.address, d.units);
  await sleep(4_000); // a TRON tx is identified by its content: the second one needs a newer ref block
  await pay(db, keyring, network, d.address, d.units);
  await until("both confirmed", async () => (await tickAll(), invoiceToApi(db, id).payments.filter((p) => p.status === "confirmed").length === 2));
  const api = invoiceToApi(db, id);
  if (api.status !== "paid" || api.overpaid_amount !== `${minUsd}.00`) throw new Error(`${api.status}, overpaid ${api.overpaid_amount}`);
  return `paid, overpaid_amount ${api.overpaid_amount}`;
});

await scenario("late payment (after the timer, inside the late window)", async () => {
  const id = newInvoice(minUsd);
  issueAddress(db, keyring, id, network);
  // Pull the deadline into the past: the payment now arrives after the timer by chain time.
  db.prepare("UPDATE invoices SET expires_at = ? WHERE id = ?").run(Date.now() - 60_000, id);
  await tickAll();
  const before = status(id);
  const d = due(id, network);
  await pay(db, keyring, network, d.address, d.units);
  await until("paid", async () => (await tickAll(), status(id) === "paid"));
  if (!getInvoiceRow(db, id)!.late) throw new Error("late flag not set");
  return `${before} -> paid with late=true`;
});

await scenario("paid in two networks: amounts add up in USD", async () => {
  const id = newInvoice(Math.max(minUsd, 5) * 2, ["usdt_trc20", "usdt_bep20"]);
  issueAddress(db, keyring, id, network);
  issueAddress(db, keyring, id, other);
  const a = due(id, network);
  const b = due(id, other);
  await pay(db, keyring, network, a.address, a.units / 2n);
  await pay(db, keyring, other, b.address, b.units - b.units / 2n);
  await until("paid", async () => (await tickAll(), status(id) === "paid"), 15 * 60_000);
  return `paid from two networks, received $${invoiceToApi(db, id).received}`;
});

await scenario("source failover: a dead first source does not stop the watcher", async () => {
  const chain = tokenChain(db, network);
  const pool = new RpcPool([{ name: "dead", url: "https://127.0.0.1:9/rpc", minIntervalMs: 0 }, ...chain.endpoints]);
  const w = new TokenWatcher(db, network, log, pool);
  const r = await w.tick();
  return `ticked to block ${r.scannedTo} through the backup source`;
});

await scenario("restart in the middle of a sweep", async () => {
  // Let the sweeper start (sign + send the gas step), drop it, continue with a fresh instance.
  const first = newSweeper();
  await first.tick();
  const open = openSweeps(db, network);
  if (!open.length) return "nothing open to interrupt (all swept already)";
  const fresh = newSweeper();
  await until("all swept", async () => (await fresh.tick(), openSweeps(db, network).length === 0), 15 * 60_000);
  const bad = db.prepare("SELECT COUNT(*) AS n FROM sweeps WHERE network = ? AND status = 'review'").get(network) as { n: number };
  if (bad.n) throw new Error(`${bad.n} sweep(s) in review`);
  return `${open.length} sweep(s) finished after restart, none in review`;
});

console.log("\nRESULTS");
for (const [name, ok, note] of results) console.log(`${ok ? "OK  " : "FAIL"} ${name}: ${note}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);

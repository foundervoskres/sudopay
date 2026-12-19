import { beforeEach, expect, it } from "vitest";
import type { RpcPool } from "../src/chain/rpc.js";
import { TRANSFER_TOPIC, TokenWatcher } from "../src/chain/watcher.js";
import { builtinChain } from "../src/chain/chains.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { createInvoice, getInvoiceRow } from "../src/invoices/service.js";

const MIN = 60_000;
const T0 = Date.parse("2026-12-18T08:00:00Z");
const ADDRESS = "0x00000000000000000000000000000000000000AA";
const TOKEN = builtinChain("usdt_bep20", false).token;
const START = 1_000_000;
const pad = (hex: string) => `0x${hex.replace(/^0x/, "").toLowerCase().padStart(64, "0")}`;
const hex = (n: number | bigint) => `0x${n.toString(16)}`;
/** 120 blocks a minute. */
const timeOf = (block: number) => T0 + (block - START) * 500;

let db: DB;
let invoice: string;
let head: number;
let latest: number;
let logs: { block: number; tx: string; usd: number }[];
/** What each source doesn't have yet. */
let lagging: { logs: boolean; receipts: Set<string> };
let watcher: TokenWatcher;

const log = (l: (typeof logs)[number]) => ({
  address: TOKEN,
  topics: [TRANSFER_TOPIC, pad("bb"), pad(ADDRESS)],
  data: hex(BigInt(l.usd) * 10n ** 18n),
  blockNumber: hex(l.block),
  blockTimestamp: hex(timeOf(l.block) / 1000),
  transactionHash: pad(l.tx),
  logIndex: "0x0",
});
function ask(source: string, method: string, params: any[]): unknown {
  if (method === "eth_blockNumber") return hex(latest);
  if (method === "eth_getBlockByNumber") {
    const n = params[0] === "finalized" ? head : Number(params[0]);
    return { number: hex(n), timestamp: hex(Math.floor(timeOf(n) / 1000)), hash: "0x" };
  }
  if (method === "eth_getLogs") {
    const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string };
    return lagging.logs ? [] : logs.filter((l) => l.block >= Number(fromBlock) && l.block <= Number(toBlock)).map(log);
  }
  if (method === "eth_getTransactionReceipt") {
    const l = logs.find((x) => pad(x.tx) === params[0]);
    return l && !lagging.receipts.has(source) ? { status: "0x1", blockNumber: hex(l.block), logs: [log(l)] } : null;
  }
  throw new Error(method);
}
const pool = {
  endpoints: [{ name: "a" }, { name: "b" }],
  call: async (method: string, params: unknown[]) => ({ result: ask("a", method, params), source: "a" }),
  callSource: async (name: string, method: string, params: unknown[]) => ask(name, method, params),
} as unknown as RpcPool;

/** The finalized chain moves to this block, and the server looks at it. */
async function pass(block: number, tail = 0) {
  head = block;
  latest = block + tail;
  await watcher.tick(timeOf(block));
}
const payment = () => db.prepare("SELECT status FROM payments").pluck().get();
const status = () => getInvoiceRow(db, invoice)!.status;

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  logs = [];
  lagging = { logs: false, receipts: new Set() };
  watcher = new TokenWatcher(db, "usdt_bep20", () => {}, pool);
  await pass(START);
  invoice = createInvoice(db, { amountCents: 1000 }, T0).id;
  db.prepare(
    `INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at)
     VALUES (?, 'usdt_bep20', ?, 0, '1', 0, 1000, '10', ?)`,
  ).run(invoice, ADDRESS, T0);
  db.prepare("UPDATE invoices SET status = 'pending' WHERE id = ?").run(invoice);
});

it("a payment missing from a lagging node's logs is found on a later pass", async () => {
  logs.push({ block: START + 50, tx: "01", usd: 10 });
  lagging.logs = true;
  await pass(START + 60);
  expect(status()).toBe("pending");
  lagging.logs = false;
  await pass(START + 120);
  expect(status()).toBe("paid");
  await pass(START + 180);
  expect(db.prepare("SELECT COUNT(*) FROM payments").pluck().get()).toBe(1);
});

it("a payment already seen is not dropped because the logs lag: its receipt confirms it", async () => {
  logs.push({ block: START + 50, tx: "01", usd: 10 });
  await pass(START + 40, 15);
  expect([payment(), status()]).toEqual(["detected", "detected"]);
  lagging.logs = true;
  await pass(START + 60);
  expect([payment(), status()]).toEqual(["confirmed", "paid"]);
});

it("a payment only one source knows waits for the second one", async () => {
  logs.push({ block: START + 50, tx: "01", usd: 10 });
  await pass(START + 40, 15);
  lagging = { logs: true, receipts: new Set(["b"]) };
  await pass(START + 60);
  expect(payment()).toBe("detected");
  lagging.receipts.clear();
  await pass(START + 70);
  expect(payment()).toBe("confirmed");
});

it("a payment no source knows any more is dropped", async () => {
  logs.push({ block: START + 50, tx: "01", usd: 10 });
  await pass(START + 40, 15);
  logs = [];
  await pass(START + 60);
  expect([payment(), status()]).toEqual(["dropped", "pending"]);
});

it("an invoice left open by a long outage is closed, however late the server comes back", async () => {
  const late = getInvoiceRow(db, invoice)!.late_until;
  const after = START + Math.ceil((late - T0 + 120 * MIN) / 500);
  // The network is read up to now, the invoice itself was never judged since.
  db.prepare("UPDATE chain_cursors SET block = ?, block_time = ?").run(after - 10, timeOf(after - 10));
  await pass(after);
  expect(status()).toBe("expired");
});

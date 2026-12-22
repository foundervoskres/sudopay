import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { builtinChain } from "../src/chain/chains.js";
import { Keyring } from "../src/chain/keys.js";
import { RpcPool } from "../src/chain/rpc.js";
import { TRANSFER_TOPIC, TokenWatcher } from "../src/chain/watcher.js";
import { applyPendingRestore, dropTriggers, newLock, packBackup, skipAddressIndexes, stageRestore, unpackBackup } from "../src/db/archive.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { issueAddress } from "../src/invoices/addresses.js";
import { depositAddress, settlePayments } from "../src/invoices/deposits.js";
import { createInvoice, getInvoiceRow, recomputeInvoice } from "../src/invoices/service.js";

/** What a customer, a lying data source or an accident could do to the money. */

const WORDS = "test test test test test test test test test test test junk";
const keys = new Keyring(WORDS);
const pad = (h: string) => `0x${h.replace(/^0x/, "").toLowerCase().padStart(64, "0")}`;
const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const usd = (n: number) => BigInt(n) * 10n ** 18n;
const T0 = Date.now() - 3_600_000;
const START = 1_000_000;
const timeOf = (block: number) => T0 + (block - START) * 500;
interface Sent {
  block: number;
  tx: string;
  to: string;
  units: bigint;
  index?: number;
}

/** One chain read through two sources. Like the real ones, they refuse a range with too many logs. */
function network() {
  const c = { head: START, sent: [] as Sent[], receipts: 0, maxLogs: 20_000, lie: null as Sent | null };
  const log = (s: Sent) => ({
    address: builtinChain("usdt_bep20", false).token,
    topics: [TRANSFER_TOPIC, pad("bb"), pad(s.to)],
    data: hex(s.units),
    blockNumber: hex(s.block),
    blockTimestamp: hex(Math.floor(timeOf(s.block) / 1000)),
    transactionHash: pad(s.tx),
    logIndex: hex(s.index ?? 0),
  });
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    if (method === "eth_blockNumber") return Response.json({ result: hex(c.head) });
    if (method === "eth_getBlockByNumber") {
      const n = params[0] === "finalized" ? c.head : Number(params[0]);
      return Response.json({ result: { number: hex(n), timestamp: hex(Math.floor(timeOf(n) / 1000)), hash: "0x" } });
    }
    if (method === "eth_getLogs") {
      const { fromBlock, toBlock, topics } = params[0];
      const all = c.lie && url.includes("//first") ? [...c.sent, c.lie] : c.sent;
      const found = all.filter((s) => s.block >= Number(fromBlock) && s.block <= Number(toBlock) && topics[2].includes(pad(s.to)));
      return Response.json(found.length > c.maxLogs ? { error: { code: -32602, message: `query exceeds max results ${c.maxLogs}, retry with the range 1-2` } } : { result: found.map(log) });
    }
    c.receipts++;
    const inTx = c.sent.filter((s) => pad(s.tx) === params[0]);
    return Response.json({ result: inTx.length ? { status: "0x1", blockNumber: hex(inTx[0]!.block), logs: inTx.map(log) } : null });
  }) as unknown as typeof fetch;
  const watch = async (db: DB, head: number) => {
    c.head = head;
    const pool = new RpcPool(["first", "second"].map((name) => ({ name, url: `http://${name}/`, minIntervalMs: 0 })), { fetchImpl });
    await new TokenWatcher(db, "usdt_bep20", () => {}, pool).tick(timeOf(head));
  };
  return { c, watch };
}

let db: DB;
let net: ReturnType<typeof network>;
beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  setSetting(db, "webhook_url", "https://shop.example/hook");
  net = network();
  await net.watch(db, START);
});
const order = (usdCents: number) => {
  const { id } = createInvoice(db, { amountCents: usdCents }, T0);
  return { id, address: issueAddress(db, keys, id, "usdt_bep20", T0) };
};
const status = (id: string) => getInvoiceRow(db, id)!.status;

it("thousands of tiny transfers to one address don't hold up the others", async () => {
  const [evil, honest] = [order(1000), order(1000)];
  net.c.maxLogs = 500;
  for (let i = 0; i < 3000; i++) net.c.sent.push({ block: START + 10 + (i % 50), tx: `d${i % 50}`, to: evil.address, units: 1n, index: i });
  // Not dust either: one transaction is asked about once, however many transfers it holds.
  for (let i = 0; i < 200; i++) net.c.sent.push({ block: START + 100, tx: "ee", to: evil.address, units: usd(1) / 100n, index: i });
  net.c.sent.push({ block: START + 101, tx: "01", to: honest.address, units: usd(10) });
  await net.watch(db, START + 200);
  expect(status(honest.id)).toBe("paid");
  expect(net.c.receipts).toBe(2);
  expect(db.prepare("SELECT COUNT(*) FROM payments").pluck().get()).toBe(201);
});

it("one source can't pass someone else's transfer off as a payment", async () => {
  const { id, address } = order(50_000);
  const real = { block: START + 100, tx: "77", to: "0x00000000000000000000000000000000000000cc", units: usd(500) };
  net.c.sent.push(real);
  net.c.lie = { ...real, to: address };
  await expect(net.watch(db, START + 200)).rejects.toThrow("not confirmed by a second source");
  expect(status(id)).toBe("pending");
});

it("a little money in a free network doesn't take the fee off the one really used", () => {
  const { id } = createInvoice(db, { amountCents: 500 }, T0);
  const add = db.prepare("INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at) VALUES (?, ?, ?, ?, '1', ?, ?, '0', ?)");
  add.run(id, "usdt_bep20", "bsc", 900, 0, 500, T0);
  add.run(id, "usdt_trc20", "tron", 901, 240, 740, T0 + 1);
  const pay = (tx: string, net: string, cents: number, at: number) =>
    db.prepare("INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml) VALUES (?, ?, ?, ?, ?, 0, '1', ?, 'confirmed', ?, 1, ?, ?, 'off')").run(tx, id, net, net, tx, cents, at, at, at);
  pay("a", "usdt_bep20", 1, T0 + 2);
  pay("b", "usdt_trc20", 499, T0 + 3);
  expect(recomputeInvoice(db, id, T0 + 4, T0 + 4).status).not.toBe("paid");
  pay("c", "usdt_trc20", 240, T0 + 5);
  expect(recomputeInvoice(db, id, T0 + 6, T0 + 6).status).toBe("paid");
});

it("after a restore the shop gets the same event ids, so nothing is credited or shipped twice", async () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-restore-"));
  const { id, address } = order(1000);
  const deposit = depositAddress(db, keys, "user-1", "usdt_bep20", T0);
  db.exec("CREATE TRIGGER sneaky AFTER INSERT ON settings BEGIN DELETE FROM settings; END");
  const from = dir();
  fs.writeFileSync(path.join(from, "receiving-seed.txt"), `${WORDS}\n`);
  const copy = await packBackup(db, from, newLock("pw"));

  net.c.sent.push({ block: START + 50, tx: "01", to: deposit.address, units: usd(1000) }, { block: START + 51, tx: "02", to: address, units: usd(10) });
  const events = async (d: DB) => {
    await net.watch(d, START + 100);
    settlePayments(d);
    expect(getInvoiceRow(d, id)!.status).toBe("paid");
    return d.prepare("SELECT id, type FROM webhook_events WHERE type IN ('deposit', 'invoice.paid') ORDER BY type").all() as { id: string; type: string }[];
  };
  db.exec("DROP TRIGGER sneaky");
  const before = await events(db);
  expect(before.map((e) => e.type)).toEqual(["deposit", "invoice.paid"]);
  expect(before[0]!.id).toMatch(/^evt_[\w-]{16}$/);
  expect(before[0]!.id).not.toBe(before[1]!.id);

  const to = dir();
  const file = path.join(to, "sudopay.db");
  stageRestore(to, file, unpackBackup(copy, "pw"));
  expect(applyPendingRestore(to, file, path.join(to, "backups"))).toBe(true);
  const restored = openDb(file);
  dropTriggers(restored);
  expect(restored.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger'").pluck().get()).toBe(0);
  migrate(restored);
  skipAddressIndexes(restored);
  expect(await events(restored)).toEqual(before);
  restored.close();
});

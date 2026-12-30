import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { builtinChain } from "../src/chain/chains.js";
import { checkSession, createOwner, createSession } from "../src/auth/owner.js";
import { Keyring, loadOrCreateMnemonic } from "../src/chain/keys.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { RpcPool } from "../src/chain/rpc.js";
import { TRANSFER_TOPIC, TokenWatcher } from "../src/chain/watcher.js";
import { afterRestore, applyPendingRestore, dropTriggers, newLock, packBackup, skipAddressIndexes, stageRestore, unpackBackup } from "../src/db/archive.js";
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
  const c = { head: START, fin: 0, down: false, sent: [] as Sent[], receipts: 0, maxLogs: 20_000, lie: null as Sent | null };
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
    if (c.down) throw new Error("down");
    if (method === "eth_blockNumber") return Response.json({ result: hex(c.head) });
    if (method === "eth_getBlockByNumber") {
      const n = params[0] === "finalized" ? c.fin || c.head : Number(params[0]);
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

/** The finalized chain may hold another transfer under the id of one seen before: another fork, or a lie of the only source asked. */
it("the amount confirmed is the final one, not the one seen before it was final", async () => {
  const { id, address } = order(50_000);
  const d = depositAddress(db, keys, "u", "usdt_bep20", T0);
  net.c.fin = START + 5;
  net.c.sent = [{ block: START + 10, tx: "77", to: address, units: usd(500) }];
  const cent = { block: START + 10, tx: "78", to: d.address, units: usd(1) / 100n };
  net.c.lie = { ...cent, units: usd(1000) }; // the first source alone says so
  await net.watch(db, START + 12);
  expect(status(id)).toBe("detected");
  net.c.sent = [{ block: START + 11, tx: "77", to: address, units: usd(1) / 100n }, cent];
  net.c.lie = null;
  net.c.fin = START + 20;
  await net.watch(db, START + 20);
  settlePayments(db);
  expect(status(id)).toBe("pending");
  expect(getInvoiceRow(db, id)!.received_cents).toBe(1);
  expect(db.prepare("SELECT credited_cents FROM payments WHERE deposit_id = ?").pluck().get(d.id)).toBe(1);
});

it("the money goes to whom the final transfer names", async () => {
  const [a, b] = [order(50_000), order(50_000)];
  net.c.fin = START + 5;
  net.c.sent = [{ block: START + 10, tx: "77", to: a.address, units: usd(500) }];
  await net.watch(db, START + 12);
  net.c.sent = [{ block: START + 11, tx: "77", to: b.address, units: usd(500) }];
  net.c.fin = START + 20;
  await net.watch(db, START + 20);
  expect([status(a.id), status(b.id)]).toEqual(["pending", "paid"]);
});

it("a payment made before any source answered for the first time is found", async () => {
  db = openDb(":memory:");
  migrate(db);
  const { id, address } = order(1000);
  net.c.down = true;
  await expect(net.watch(db, START + 10)).rejects.toThrow();
  net.c.sent = [{ block: START + 50, tx: "01", to: address, units: usd(10) }];
  net.c.down = false;
  await net.watch(db, START + 2400);
  expect(status(id)).toBe("paid");
});

it("an invoice paid just before weeks without reading is still found", async () => {
  const { id, address } = order(1000);
  net.c.sent = [{ block: START + 50, tx: "01", to: address, units: usd(10) }];
  await net.watch(db, START + 40 * 86_400 * 2);
  expect(status(id)).toBe("paid");
});

it("a spare source doesn't confirm its own transfer while another one can be asked", async () => {
  const { address } = order(50_000);
  const made = { block: START + 5, tx: "77", to: address, units: usd(500) };
  const said = (via: string, receipt: unknown) => (async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    if (url.includes("first")) throw new Error("down");
    const n = params[0] === "finalized" || method === "eth_blockNumber" ? START + 50 : Number(params[0]);
    const log = { address: builtinChain("usdt_bep20", false).token, topics: [TRANSFER_TOPIC, pad("bb"), pad(made.to)], data: hex(made.units), blockNumber: hex(made.block), blockTimestamp: hex(Math.floor(timeOf(made.block) / 1000)), transactionHash: pad(made.tx), logIndex: "0x0" };
    if (method === "eth_getBlockByNumber") return Response.json({ result: { number: hex(n), timestamp: hex(Math.floor(timeOf(n) / 1000)), hash: "0x" } });
    if (method === "eth_getLogs") return Response.json({ result: [log] });
    return Response.json({ result: url.includes(via) ? { status: "0x1", blockNumber: hex(made.block), logs: [log] } : receipt });
  }) as unknown as typeof fetch;
  const tick = (names: string[], f: typeof fetch) => new TokenWatcher(db, "usdt_bep20", () => {}, new RpcPool(names.map((name) => ({ name, url: `http://${name}/`, minIntervalMs: 0 })), { fetchImpl: f })).tick(timeOf(START + 50));
  await expect(tick(["first", "second", "third"], said("second", null))).rejects.toThrow("not confirmed by a second source");
  // With nobody else to ask the shop goes on: two sources, the first one is down.
  expect((await tick(["first", "second"], said("second", null))).confirmed).toBe(1);
});

it("a start that fails after a restore doesn't give the same addresses out again, and ended sessions stay ended", async () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-restore-"));
  const [from, to] = [dir(), dir()];
  /** The order of main(). */
  const start = (at: string, migrations = MIGRATIONS) => {
    const file = path.join(at, "sudopay.db");
    const restored = applyPendingRestore(at, file, path.join(at, "backups"));
    const d = openDb(file);
    if (restored) afterRestore(d);
    migrate(d, { migrations });
    return d;
  };
  const old = start(from);
  const seed = new Keyring(loadOrCreateMnemonic(from));
  await createOwner(old, "owner", "first password 1");
  const stolen = createSession(old);
  const copy = await packBackup(old, from, newLock("first password 1"));
  const ann = depositAddress(old, seed, "ann", "usdt_bep20");
  old.close();
  stageRestore(to, path.join(to, "sudopay.db"), unpackBackup(copy, "first password 1"));
  expect(() => start(to, MIGRATIONS.slice(0, -1))).toThrow("newer"); // an older version of SudoPay
  const db2 = start(to);
  expect(depositAddress(db2, new Keyring(loadOrCreateMnemonic(to)), "bob", "usdt_bep20").address).not.toBe(ann.address);
  expect(checkSession(db2, stolen)).toBeFalsy();
  db2.close();
}, 30_000);

it("thousands of cent transfers, each in its own transaction, don't hold up the others", async () => {
  const [evil, honest] = [order(1000), order(1000)];
  for (let i = 0; i < 100; i++) net.c.sent.push({ block: START + 10 + (i % 50), tx: `d${i.toString().padStart(4, "0")}`, to: evil.address, units: usd(1) / 100n });
  net.c.sent.push({ block: START + 101, tx: "01", to: honest.address, units: usd(10) });
  await net.watch(db, START + 200);
  expect(status(honest.id)).toBe("paid");
  expect(net.c.receipts).toBeLessThanOrEqual(20);
  // What wasn't looked at stays, and is counted on the next passes, also after its blocks aren't read again.
  for (let i = 1; i <= 10; i++) await net.watch(db, START + 200 + i * 700);
  expect(db.prepare("SELECT COUNT(*) FROM payments WHERE status = 'confirmed'").pluck().get()).toBe(101);
  expect(getInvoiceRow(db, evil.id)!.received_cents).toBe(100);
});

it("a transfer only one source has seen isn't confirmed by that source when the others don't know it", async () => {
  const { id, address } = order(50_000);
  const lie = { block: START + 10, tx: "77", to: address, units: usd(500) };
  const log = { address: builtinChain("usdt_bep20", false).token, topics: [TRANSFER_TOPIC, pad("bb"), pad(lie.to)], data: hex(lie.units), blockNumber: hex(lie.block), blockTimestamp: hex(Math.floor(timeOf(lie.block) / 1000)), transactionHash: pad(lie.tx), logIndex: "0x0" };
  let fin = START + 5;
  let head = START + 12;
  let firstDown = false;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    const liar = url.includes("second");
    if (method === "eth_blockNumber") return Response.json({ result: hex(head) });
    if (method === "eth_getBlockByNumber") {
      const n = params[0] === "finalized" ? fin : Number(params[0]);
      return Response.json({ result: { number: hex(n), timestamp: hex(Math.floor(timeOf(n) / 1000)), hash: "0x" } });
    }
    if (method === "eth_getLogs") return !liar && firstDown ? Response.json({ error: { code: -32000, message: "try later" } }) : Response.json({ result: liar && Number(params[0].toBlock) >= lie.block ? [log] : [] });
    return Response.json({ result: liar ? { status: "0x1", blockNumber: hex(lie.block), logs: [log] } : null });
  }) as unknown as typeof fetch;
  const pool = new RpcPool(["first", "second"].map((name) => ({ name, url: `http://${name}/`, minIntervalMs: 0 })), { fetchImpl });
  const w = new TokenWatcher(db, "usdt_bep20", () => {}, pool);
  await w.tick(timeOf(head));
  firstDown = true; // the liar answers for the newest blocks
  fin = START + 6;
  await w.tick(timeOf(head));
  expect(status(id)).toBe("detected");
  firstDown = false;
  [fin, head] = [START + 20, START + 22];
  await w.tick(timeOf(head));
  expect(status(id)).not.toBe("paid");
});

it("an address given out again after a restore isn't paid by what came to it before", async () => {
  const { id, address } = order(1000);
  const deposit = depositAddress(db, keys, "user-1", "usdt_bep20", T0);
  // Read again from the time of the copy, days before these addresses were given out.
  const later = T0 + 3 * 86_400_000;
  db.prepare("UPDATE invoice_addresses SET created_at = ?").run(later);
  db.prepare("UPDATE deposit_addresses SET created_at = ?").run(later);
  db.prepare("UPDATE invoices SET created_at = ?, expires_at = ?, late_until = ?").run(later, later + 1_800_000, later + 86_400_000);
  net.c.sent.push({ block: START + 50, tx: "01", to: address, units: usd(10) }, { block: START + 51, tx: "02", to: deposit.address, units: usd(1000) });
  await net.watch(db, START + 100);
  settlePayments(db);
  expect(status(id)).toBe("pending");
  expect(db.prepare("SELECT COUNT(*) FROM webhook_events").pluck().get()).toBe(0);
  // Still ours to collect, and the invoice's own payment counts.
  expect(db.prepare("SELECT invoice_id, deposit_id, status FROM payments").all()).toEqual(Array(2).fill({ invoice_id: null, deposit_id: null, status: "confirmed" }));
  const block = START + (later - T0) / 500 + 100;
  net.c.sent.push({ block, tx: "03", to: address, units: usd(10) });
  await net.watch(db, block + 100);
  expect(status(id)).toBe("paid");
});

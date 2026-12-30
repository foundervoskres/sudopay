import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOwner, createSession, rotateApiKey } from "../src/auth/owner.js";
import { Keyring } from "../src/chain/keys.js";
import { markCheckoutOpen } from "../src/chain/open-checkouts.js";
import { ownedAddresses, ownerOf } from "../src/chain/owned.js";
import type { EsploraPool } from "../src/chain/utxo-sources.js";
import { UtxoWatcher } from "../src/chain/utxo-watcher.js";
import { observedUntilFor, TokenWatcher } from "../src/chain/watcher.js";
import type { RpcPool } from "../src/chain/rpc.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { settlePayments } from "../src/invoices/deposits.js";
import { getInvoiceRow, invoiceToApi, recomputeInvoice } from "../src/invoices/service.js";

/** Test coins cost nothing and USDT addresses are the same in both modes: nothing real may be paid with them. */

const KEYRING = new Keyring("test test test test test test test test test test test junk");
const NET = "usdt_bep20";
const MIN = 60_000;
let db: DB;
let app: FastifyInstance;
let cookies: Record<string, string>;
let auth: Record<string, string>;
let now: number;

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  now = Date.now();
  app = await buildApp({ db, keyring: KEYRING, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-data-")), publicUrl: "https://pay.example.com", now: () => now });
  await createOwner(db, "owner", "correct horse battery");
  cookies = { [SESSION_COOKIE]: createSession(db) };
  auth = { authorization: `Bearer ${rotateApiKey(db)}` };
  setSetting(db, "webhook_url", "https://shop.example.com/hook");
  read("mainnet");
});
afterEach(() => app.close());

/** The watchers have read this network up to now. */
const read = (mode: "mainnet" | "testnet", block = 1000) =>
  db.prepare("INSERT OR REPLACE INTO chain_cursors (network, mode, block, block_time, updated_at) VALUES (?, ?, ?, ?, ?)").run(NET, mode, block, now, now);
const v1 = async (method: "GET" | "POST", url: string, payload?: object, headers = {}) =>
  (await app.inject({ method, url: `/v1${url}`, headers: { ...auth, ...headers }, ...(payload ? { payload } : {}) })).json();
async function mode(testnet: boolean) {
  const res = await app.inject({ method: "PUT", url: "/api/admin/networks", cookies, payload: { testnet } });
  expect(res.statusCode).toBe(200);
  read(testnet ? "testnet" : "mainnet");
}
const pick = (id: string) => app.inject({ method: "POST", url: `/api/pay/${id}/network`, payload: { network: NET } });
async function invoice(): Promise<{ id: string; address: string }> {
  const { id } = await v1("POST", "/invoices", { amount: "49.00", order_id: "1042" });
  return { id, address: (await pick(id)).json().addresses[0].address };
}

let n = 0;
/** A confirmed transfer, the way a watcher writes it; `watched`: only if the watcher of this mode looks at the address. */
function pay(address: string, testnet: boolean, status = "confirmed"): string {
  const o = ownerOf(db, NET, address)!;
  const id = `${NET}:0x${++n}:0`;
  db.prepare(
    `INSERT INTO payments (id, invoice_id, deposit_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, block_height, confirmations, confirmed_at, created_at, aml, testnet)
     VALUES (?, ?, ?, ?, ?, ?, 0, '49000000000000000000', 4900, ?, ?, 500, 1, ?, ?, 'off', ?)`,
  ).run(id, o.invoice_id, o.deposit_id, NET, address, `0x${n}`, status, now, now, now, Number(testnet));
  if (o.invoice_id) recomputeInvoice(db, o.invoice_id, observedUntilFor(db, o.invoice_id, now), now);
  settlePayments(db, now);
  return id;
}
const events = () => (db.prepare("SELECT type, payload FROM webhook_events ORDER BY rowid").all() as { type: string; payload: string }[]).map((e) => ({ type: e.type, ...JSON.parse(e.payload).data }));
const status = (id: string) => getInvoiceRow(db, id)!.status;

describe("invoices", () => {
  it("a real invoice is not paid with test coins, and real money still pays it later", async () => {
    const inv = await invoice();
    await mode(true);
    pay(inv.address, true);
    expect(await v1("GET", `/invoices/${inv.id}`)).toMatchObject({ status: "pending", received: "0.00", testnet: false, payments: [] });
    expect(events()).toEqual([]);
    await mode(false);
    pay(inv.address, false);
    expect(await v1("GET", `/invoices/${inv.id}`)).toMatchObject({ status: "paid", received: "49.00", testnet: false });
    expect(events().map((e) => e.type)).toEqual(["invoice.paid"]);
  });

  it("the test networks are read only for what was made in test mode", async () => {
    const real = await invoice();
    const deposit = await v1("POST", "/deposits", { customer_id: "7", network: NET });
    await mode(true);
    const test = await invoice();
    expect(ownedAddresses(db, NET, now)).toEqual([test.address]);
    await mode(false);
    // Real money sent to a test address by mistake has to be seen.
    expect(ownedAddresses(db, NET, now).sort()).toEqual([real.address, test.address, deposit.address].sort());
  });

  it("a test invoice is paid with test coins as before, and says so everywhere", async () => {
    await mode(true);
    const inv = await invoice();
    pay(inv.address, true);
    expect(await v1("GET", `/invoices/${inv.id}`)).toMatchObject({ status: "paid", testnet: true });
    expect(events()).toMatchObject([{ type: "invoice.paid", invoice: { id: inv.id, testnet: true } }]);
    await mode(false);
    expect((await app.inject({ url: `/api/pay/${inv.id}` })).json().shop.testnet).toBe(true);
  });

  it("open test invoices are cancelled when the shop goes live, so shops don't send customers to them", async () => {
    const real = await invoice();
    await mode(true);
    const [open, paid] = [await invoice(), await invoice()];
    pay(paid.address, true);
    await mode(false);
    expect([open, paid, real].map((i) => status(i.id))).toEqual(["cancelled", "paid", "pending"]);
    expect(events().at(-1)).toMatchObject({ type: "invoice.cancelled", invoice: { id: open.id, testnet: true } });
  });

  it("going live for the first time starts at the head of the network, not weeks back", async () => {
    const cursor = () => db.prepare("SELECT block FROM chain_cursors WHERE mode = 'mainnet'").pluck().get();
    await mode(true);
    await invoice();
    await app.inject({ method: "PUT", url: "/api/admin/networks", cookies, payload: { testnet: false } });
    expect(cursor()).toBeUndefined();
    // Real addresses are out: a payment may have come to them meanwhile, so nothing is skipped.
    read("mainnet", 2000);
    await invoice();
    await mode(true);
    await app.inject({ method: "PUT", url: "/api/admin/networks", cookies, payload: { testnet: false } });
    expect(cursor()).toBe(2000);
  });

  it("real money sent to a test invoice doesn't pay it and waits for the owner", async () => {
    await mode(true);
    const inv = await invoice();
    await mode(false);
    const payment = pay(inv.address, false);
    expect(status(inv.id)).toBe("cancelled");
    const attention = async () => (await app.inject({ url: "/api/admin/overview", cookies })).json().attention;
    expect(await attention()).toMatchObject([{ kind: "payment_without_invoice", id: payment }]);
    expect((await app.inject({ method: "POST", url: `/api/admin/payments/${payment}/handled`, cookies })).statusCode).toBe(200);
    expect(await attention()).toEqual([]);
  });

  it("real money on top of a test payment is not lost in a paid test invoice", async () => {
    await mode(true);
    const inv = await invoice();
    pay(inv.address, true);
    await mode(false);
    const payment = pay(inv.address, false);
    expect(await v1("GET", `/invoices/${inv.id}`)).toMatchObject({ status: "paid", received: "49.00", testnet: true });
    expect((await app.inject({ url: "/api/admin/overview", cookies })).json().attention).toMatchObject([{ kind: "payment_without_invoice", id: payment }]);
  });

  it("gives out no addresses for an invoice of the other mode", async () => {
    const real = await v1("POST", "/invoices", { amount: "49.00" });
    await mode(true);
    const test = await v1("POST", "/invoices", { amount: "49.00" });
    expect((await pick(real.id)).json().error.code).toBe("network_unavailable");
    await mode(false);
    expect((await pick(test.id)).json().error.code).toBe("invoice_closed");
    expect((await pick(real.id)).statusCode).toBe(200);
  });

  it("time of a real invoice stands still in test mode, a test one ends by the clock", async () => {
    const real = await invoice();
    await mode(true);
    const test = await invoice();
    now += 48 * 60 * MIN;
    db.prepare("UPDATE chain_cursors SET block_time = ? WHERE mode = 'testnet'").run(now);
    const judge = (id: string) => recomputeInvoice(db, id, observedUntilFor(db, id, now), now).status;
    expect(judge(real.id)).toBe("pending"); // nobody has read the real network since: it may be paid
    db.prepare("UPDATE chain_cursors SET block_time = 0 WHERE mode = 'testnet'").run();
    setSetting(db, "testnet", false);
    expect(judge(real.id)).toBe("pending");
    expect(judge(test.id)).toBe("expired"); // nobody will read the test network
  });

  it("a request repeated after the switch gets an invoice of the new mode", async () => {
    const make = () => v1("POST", "/invoices", { amount: "49.00" }, { "idempotency-key": "order-1" });
    expect(await make()).toMatchObject({ testnet: false });
    await mode(true);
    const test = await make();
    expect(test.testnet).toBe(true);
    expect((await make()).id).toBe(test.id);
    await mode(false);
    expect(await make()).toMatchObject({ testnet: false });
  });
});

describe("deposits", () => {
  const address = () => v1("POST", "/deposits", { customer_id: "7", network: NET });

  it("a customer has a separate address in test mode", async () => {
    const real = await address();
    await mode(true);
    const test = await address();
    expect([real.testnet, test.testnet]).toEqual([false, true]);
    expect(test.address).not.toBe(real.address);
    expect((await address()).id).toBe(test.id);
    await mode(false);
    expect((await address()).id).toBe(real.id);
    expect((await app.inject({ url: `/api/deposit/${test.id}` })).json().shop.testnet).toBe(true);
  });

  it("test coins on a real address are not credited; on a test one they are, marked as test", async () => {
    const real = await address();
    await mode(true);
    pay(real.address, true);
    expect(events()).toEqual([]);
    pay((await address()).address, true);
    expect(events()).toMatchObject([{ type: "deposit", deposit: { customer_id: "7", credited: "49.00", testnet: true } }]);
  });

  it("real money on a test address is the customer's money", async () => {
    await mode(true);
    const test = await address();
    await mode(false);
    pay(test.address, false);
    expect(events()).toMatchObject([{ type: "deposit", deposit: { customer_id: "7", credited: "49.00", testnet: false } }]);
  });
});

describe("what the owner sees", () => {
  it("test sales are not counted as money", async () => {
    await mode(true);
    const link = await v1("POST", "/links", { title: "Tips", amount: "49.00" });
    const id = (await app.inject({ method: "POST", url: `/api/link/${link.slug}` })).json().invoice_id;
    pay((await pick(id)).json().addresses[0].address, true);
    const seen = async () => {
      const o = (await app.inject({ url: "/api/admin/overview", cookies })).json();
      return [o.counts.paid_today, o.volume_today, (await v1("GET", "/links")).data[0].paid_count];
    };
    expect(await seen()).toEqual([1, "49.00", 1]);
    await mode(false);
    expect(await seen()).toEqual([0, "0.00", 0]);
  });
});

describe("the watchers leave payments of the other mode alone", () => {
  it("USDT: a transfer seen on the real network is not dropped because the test one doesn't know it", async () => {
    const inv = await invoice();
    const id = pay(inv.address, false, "detected");
    await mode(true);
    const rpc = {
      endpoints: [{ name: "a" }, { name: "b" }],
      call: async (method: string) => ({ result: method === "eth_getBlockByNumber" ? { number: "0x7d0", timestamp: `0x${Math.floor(now / 1000).toString(16)}` } : method === "eth_blockNumber" ? "0x7d0" : [] }),
      callSource: async () => null, // no such transaction here
    };
    await new TokenWatcher(db, NET, undefined, rpc as unknown as RpcPool).tick(now);
    expect(db.prepare("SELECT status FROM payments WHERE id = ?").pluck().get(id)).toBe("detected");
  });

  it("USDT: a pass that began before the switch still reads real addresses", async () => {
    await invoice();
    const asked: string[] = [];
    const rpc = {
      endpoints: [{ name: "a" }, { name: "b" }],
      call: async (method: string) => {
        asked.push(method);
        if (method !== "eth_getBlockByNumber") return { result: [] };
        setSetting(db, "testnet", true); // the owner presses the switch while the node answers
        return { result: { number: "0x7d0", timestamp: `0x${Math.floor(now / 1000).toString(16)}` } };
      },
    };
    await new TokenWatcher(db, NET, undefined, rpc as unknown as RpcPool).tick(now);
    expect(db.prepare("SELECT block FROM chain_cursors WHERE mode = 'mainnet'").pluck().get()).toBe(2000);
    expect(asked).toContain("eth_getLogs"); // the blocks it has passed were looked through
  });

  it("BTC: real payments on their way are neither dropped nor confirmed by the test network", async () => {
    const add = (id: string, height: number | null, testnet: number) =>
      db.prepare(
        `INSERT INTO payments (id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, block_height, confirmations, created_at, aml, testnet)
         VALUES (?, 'btc', 'bc1', ?, 0, '1', 4900, 'detected', 1, ?, 0, 1, 'off', ?)`,
      ).run(id, id, height, testnet);
    add("real-mempool", null, 0);
    add("real-mined", 99_000, 0);
    add("test-mempool", null, 1);
    add("test-mined", 99_000, 1);
    setSetting(db, "testnet", true);
    db.prepare("INSERT INTO chain_cursors (network, mode, block, block_hash, block_time, updated_at) VALUES ('btc', 'testnet', 100000, 'hash', 1, 1)").run();
    const pool = {
      sources: [{ name: "a" }],
      text: async (p: string) => (p === "/blocks/tip/height" ? "100000" : "hash"),
      json: async (p: string) => {
        if (p.startsWith("/tx/")) throw Object.assign(new Error("404"), { status: 404 });
        return p === "/fee-estimates" ? { 6: 1 } : { timestamp: 1 };
      },
    };
    await new UtxoWatcher(db, "btc", undefined, pool as unknown as EsploraPool).tick(now);
    expect(db.prepare("SELECT status FROM payments ORDER BY id").pluck().all()).toEqual(["detected", "detected", "dropped", "confirmed"]);
  });

  it("BTC: a reorganized test network doesn't undo real payments, an open page of the other mode doesn't stop it", async () => {
    const add = (id: string, height: number, testnet: number) =>
      db.prepare(
        `INSERT INTO payments (id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, block_height, confirmations, confirmed_at, created_at, aml, testnet)
         VALUES (?, 'btc', 'bc1', ?, 0, '1', 4900, 'confirmed', 1, ?, 2, 1, 1, 'off', ?)`,
      ).run(id, id, height, testnet);
    add("real", 900_000, 0);
    add("test", 100_000, 1);
    // A customer keeps a page with a real address open.
    db.prepare("INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES ('dep_x', '7', 'btc', 'x', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 0, 1)").run();
    markCheckoutOpen("dep_x", now);
    setSetting(db, "testnet", true);
    db.prepare("INSERT INTO chain_cursors (network, mode, block, block_hash, block_time, updated_at) VALUES ('btc', 'testnet', 100000, 'old', 1, 1)").run();
    const header = Buffer.alloc(80); // its parent is not the block we read last
    const pool = {
      sources: [{ name: "a" }, { name: "b" }],
      behind: new Map(),
      textFrom: async () => null,
      text: async (p: string) => (p === "/blocks/tip/height" ? "100001" : "hash"),
      bytes: async () => Buffer.concat([header, Buffer.from([0])]),
      json: async (p: string) => {
        if (p.startsWith("/tx/")) throw Object.assign(new Error("404"), { status: 404 });
        return p.startsWith("/block/") ? { timestamp: 1 } : p === "/fee-estimates" ? { 6: 1 } : [];
      },
    };
    await new UtxoWatcher(db, "btc", undefined, pool as unknown as EsploraPool).tick(now);
    const statuses = db.prepare("SELECT id, status FROM payments ORDER BY id").all();
    expect(statuses).toEqual([{ id: "real", status: "confirmed" }, { id: "test", status: "dropped" }]);
  });
});

describe("a database from before", () => {
  function before(testnet: boolean) {
    const old = new Database(":memory:") as DB;
    migrate(old, { migrations: MIGRATIONS.filter((m) => m.version <= 7) });
    if (testnet) setSetting(old, "testnet", true);
    old.prepare("INSERT INTO chain_cursors (network, mode, block, block_time, updated_at) VALUES ('usdt_bep20', 'mainnet', 1, 1, 1000)").run();
    const add = (id: string, state: string, at: number, coins: number[]) => {
      old.prepare("INSERT INTO invoices (id, status, amount_cents, networks, created_at, expires_at, late_until, updated_at) VALUES (?, ?, 4900, '[]', ?, 1, 1, 1)").run(id, state, at);
      coins.forEach((t, i) =>
        old.prepare(
          `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, created_at, testnet)
           VALUES (?, ?, 'usdt_bep20', 'a', ?, 0, '1', 4900, 'confirmed', 1, 1, ?)`,
        ).run(`${id}${i}`, id, id, t),
      );
    };
    add("paid-real", "paid", 500, [0]);
    add("paid-test", "paid", 500, [1]); // the hole: closed by test coins
    add("paid-both", "paid", 500, [0, 1]);
    add("open-before", "pending", 500, []);
    add("open-after", "pending", 2000, []);
    old.prepare("INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES ('d1', '1', 'usdt_bep20', 'evm', 'x', 1, 500), ('d2', '2', 'usdt_bep20', 'evm', 'y', 2, 2000)").run();
    old.prepare("INSERT INTO sweeps (id, network, address, derivation_index, destination, amount, status, created_at, updated_at) VALUES ('s-real', 'usdt_bep20', 'r', 0, 'x', '1', 'gas', 2, 2), ('s-test', 'usdt_bep20', 't', 0, 'x', '1', 'done', 2, 2)").run();
    for (const [address, testnet] of [["r", 0], ["t", 1]] as const) {
      const paid = "INSERT INTO payments (id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, created_at, testnet) VALUES (?, 'usdt_bep20', ?, ?, 0, '1', 4900, 'confirmed', 1, ?, ?)";
      old.prepare(paid).run(address, address, address, 1, testnet);
      old.prepare(paid).run(`${address}-later`, address, `${address}-later`, 3, 1 - testnet); // came after the collection
    }
    migrate(old);
    return {
      sweeps: old.prepare("SELECT id FROM sweeps WHERE testnet = 1").pluck().all(),
      invoices: old.prepare("SELECT id FROM invoices WHERE testnet = 1 ORDER BY id").pluck().all(),
      deposits: old.prepare("SELECT id, family FROM deposit_addresses WHERE testnet = 1").all(),
    };
  }

  it("marks what test coins alone have closed; the rest stays real", () => {
    expect(before(false)).toEqual({ sweeps: ["s-test"], invoices: ["paid-test"], deposits: [] });
  });
  it("in test mode also what was made since the real network was last read", () => {
    expect(before(true)).toEqual({ sweeps: ["s-test"], invoices: ["open-after", "paid-test"], deposits: [{ id: "d2", family: "evm:testnet" }] });
  });
});

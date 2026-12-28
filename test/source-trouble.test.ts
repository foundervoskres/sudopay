import { beforeEach, expect, it } from "vitest";
import { builtinChain } from "../src/chain/chains.js";
import { Keyring } from "../src/chain/keys.js";
import { RpcPool } from "../src/chain/rpc.js";
import { TRANSFER_TOPIC, TokenWatcher } from "../src/chain/watcher.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { issueAddress } from "../src/invoices/addresses.js";
import { depositAddress, settlePayments } from "../src/invoices/deposits.js";
import { createInvoice, getInvoiceRow } from "../src/invoices/service.js";

/** Sources that lag, forget or refuse: an honest payment is confirmed in the end, whatever they do meanwhile. */

const keys = new Keyring("test test test test test test test test test test test junk");
const pad = (h: string) => `0x${h.replace(/^0x/, "").toLowerCase().padStart(64, "0")}`;
const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const usd = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n;
const START = 1_000_000;
let T0 = 0;
const timeOf = (b: number) => T0 + (b - START) * 450;
interface Sent { block: number; tx: string; to: string; units: bigint }
interface Src { name: string; depth?: number; logs?: () => "ok" | "err" | "empty"; receipt?: (s: Sent | undefined) => "ok" | "null" | "err" }
let sent: Sent[]; let db: DB;
const log = (s: Sent) => ({ address: builtinChain("usdt_bep20", false).token, topics: [TRANSFER_TOPIC, pad("bb"), pad(s.to)], data: hex(s.units), blockNumber: hex(s.block), blockTimestamp: hex(Math.floor(timeOf(s.block) / 1000)), transactionHash: pad(s.tx), logIndex: "0x0" });
const err = () => Response.json({ error: { code: -32000, message: "try later" } });
async function pass(srcs: Src[], f: number, h = f, now = timeOf(h)) {
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body));
    const src = srcs.find((s) => url.includes(`//${s.name}/`))!;
    if (method === "eth_blockNumber") return Response.json({ result: hex(h) });
    if (method === "eth_getBlockByNumber") { const n = params[0] === "finalized" ? f : Number(params[0]); return Response.json({ result: { number: hex(n), timestamp: hex(Math.floor(timeOf(n) / 1000)), hash: "0x" } }); }
    if (method === "eth_getLogs") {
      const m = src.logs?.() ?? "ok"; if (m === "err") return err(); if (m === "empty") return Response.json({ result: [] });
      const { fromBlock, toBlock, topics } = params[0];
      return Response.json({ result: sent.filter((s) => s.block >= Number(fromBlock) && s.block <= Number(toBlock) && topics[2].includes(pad(s.to))).map(log) });
    }
    const s = sent.find((x) => pad(x.tx) === params[0]);
    const m = src.receipt?.(s) ?? "ok"; if (m === "err") return err();
    return Response.json({ result: s && m === "ok" ? { status: "0x1", blockNumber: hex(s.block), logs: [log(s)] } : null });
  }) as unknown as typeof fetch;
  const pool = new RpcPool(srcs.map((s) => ({ name: s.name, url: `http://${s.name}/`, minIntervalMs: 0, logDepthSec: s.depth })), { fetchImpl });
  try { await new TokenWatcher(db, "usdt_bep20", () => {}, pool).tick(now); return true; } catch { return false; }
}
const order = (cents: number, now = T0) => { const { id } = createInvoice(db, { amountCents: cents }, now); return { id, address: issueAddress(db, keys, id, "usdt_bep20", now) }; };
const status = (id: string) => getInvoiceRow(db, id)!.status;
beforeEach(async () => { T0 = Date.now() - 3_600_000; sent = []; db = openDb(":memory:"); migrate(db); await pass([{ name: "a" }], START); });

it("a payment one source still has isn't dropped because two others don't know it", async () => {
  const o = order(1000);
  sent.push({ block: START + 10, tx: "01", to: o.address, units: usd(10) });
  await pass([{ name: "a" }, { name: "b" }, { name: "c" }], START + 5, START + 12);
  expect(status(o.id)).toBe("detected");
  await pass([{ name: "a", logs: () => "err" }, { name: "b", logs: () => "empty", receipt: () => "null" }, { name: "c", receipt: () => "null" }], START + 800);
  await pass([{ name: "a" }, { name: "b" }, { name: "c" }], START + 1500); // its block isn't read again any more
  expect(status(o.id)).toBe("paid");
});

it("a server whose clock runs hours ahead still gets its payments", async () => {
  const ahead = 3 * 3_600_000;
  const o = order(1000, T0 + ahead);
  const d = depositAddress(db, keys, "u", "usdt_bep20", T0 + ahead);
  sent.push({ block: START + 50, tx: "01", to: o.address, units: usd(10) }, { block: START + 51, tx: "02", to: d.address, units: usd(10) });
  await pass([{ name: "a" }, { name: "b" }], START + 100, START + 100, timeOf(START + 100) + ahead);
  settlePayments(db);
  expect(status(o.id)).toBe("paid");
  expect(db.prepare("SELECT credited_cents FROM payments WHERE deposit_id = ?").pluck().get(d.id)).toBe(1000);
});

it("after two days off, a source that has forgotten the old transactions doesn't stop the network", async () => {
  T0 = Date.now() - 40 * 3_600_000;
  db = openDb(":memory:");
  migrate(db);
  await pass([{ name: "a" }], START);
  const o = order(1000);
  sent.push({ block: START + 50, tx: "01", to: o.address, units: usd(10) });
  const sources: Src[] = [{ name: "a", depth: 20 * 3600, receipt: () => "null" }, { name: "b" }];
  for (let i = 0; i < 3; i++) await pass(sources, START + 250_000 + i * 100);
  expect(status(o.id)).toBe("paid");
});

it("a flood is worked off while the second source is down for hours, and nothing is lost", async () => {
  const [evil, o] = [order(1000), order(100)];
  for (let i = 0; i < 60; i++) sent.push({ block: START + 100, tx: `d0${i.toString(16).padStart(2, "0")}`, to: evil.address, units: usd(5) });
  sent.push({ block: START + 100, tx: "01", to: o.address, units: usd(1) });
  await pass([{ name: "a" }, { name: "b" }], START + 200);
  for (let i = 1; i < 20; i++) await pass([{ name: "a" }, { name: "b", logs: () => "err", receipt: () => "err" }], START + 200 + i * 900);
  for (let i = 0; i < 10; i++) await pass([{ name: "a" }, { name: "b" }], START + 30_000 + i * 100);
  expect(db.prepare("SELECT status, COUNT(*) AS n FROM payments GROUP BY status").all()).toEqual([{ status: "confirmed", n: 61 }]);
  expect(status(o.id)).toBe("paid");
});

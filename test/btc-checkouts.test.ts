import { beforeEach, expect, it } from "vitest";
import { base58check } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { addressScript } from "../src/chain/xpub.js";
import { Keyring } from "../src/chain/keys.js";
import { markCheckoutOpen } from "../src/chain/open-checkouts.js";
import { EsploraPool, utxoChain } from "../src/chain/utxo-sources.js";
import { UtxoWatcher } from "../src/chain/utxo-watcher.js";
import { setXpub } from "../src/chain/merchant-xpub.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { issueAddress } from "../src/invoices/addresses.js";
import { depositAddress, settlePayments } from "../src/invoices/deposits.js";
import { saveRules } from "../src/invoices/rules.js";
import { createInvoice, getInvoiceRow, invoiceToApi } from "../src/invoices/service.js";

/** Bitcoin checkouts against a small chain of our own: closed pages, many pages at once, a source that refuses. */

const keys = new Keyring("test test test test test test test test test test test junk");
const T0 = Date.parse("2026-12-15T08:00:00Z");
const MIN = 60_000;
const ZPUB = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
/** The very same key as Sparrow shows it: another prefix. */
const XPUB = (() => {
  const raw = base58check(sha256).decode(ZPUB);
  raw.set([0x04, 0x88, 0xb2, 0x1e], 0);
  return base58check(sha256).encode(raw);
})();
const hashOf = (h: number) => h.toString(16).padStart(64, "0");
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
interface Tx { address: string; sats: number; seen: number; block?: number }

let db: DB;
let asked: string[];
let now: number;
const c = { tip: 100, times: {} as Record<number, number>, txs: [] as Tx[] };
const rawTx = (t: Tx) => {
  const script = Buffer.from(addressScript("btc", false, t.address), "hex");
  return Buffer.concat([u32(2), Buffer.from([1]), Buffer.alloc(36, 7), Buffer.from([0]), u32(0), Buffer.from([1]), u64(t.sats), Buffer.from([script.length]), script, u32(0)]);
};
const txid = (t: Tx) => Buffer.from(sha256(sha256(rawTx(t)))).reverse().toString("hex");
const net = (async (url: string) => {
  const path = new URL(url).pathname.replace("/api", "");
  asked.push(path);
  const json = (t: Tx) => ({ txid: txid(t), status: t.block && t.block <= c.tip ? { confirmed: true, block_height: t.block } : { confirmed: false }, vout: [{ scriptpubkey: addressScript("btc", false, t.address), value: t.sats }] });
  const height = /^\/block-height\/(\d+)$/.exec(path)?.[1];
  if (path === "/blocks/tip/height") return new Response(String(c.tip));
  if (height) return new Response(hashOf(Number(height)));
  if (path.endsWith("/raw")) {
    const h = parseInt(path.split("/")[2]!, 16);
    const head = Buffer.alloc(80);
    Buffer.from(hashOf(h - 1), "hex").reverse().copy(head, 4);
    head.writeUInt32LE((c.times[h] ?? T0) / 1000, 68);
    const txs = c.txs.filter((t) => t.block === h);
    return new Response(Buffer.concat([head, Buffer.from([txs.length]), ...txs.map(rawTx)]) as unknown as BodyInit);
  }
  if (path.startsWith("/block/")) return Response.json({ timestamp: T0 / 1000 });
  if (path.startsWith("/tx/")) { const t = c.txs.find((x) => txid(x) === path.slice(4)); return t ? Response.json(json(t)) : new Response(null, { status: 404 }); }
  const addr = /^\/address\/([^/]+)\/txs\/mempool$/.exec(path)?.[1];
  if (addr) return Response.json(c.txs.filter((t) => t.address === addr && t.seen <= now && !(t.block && t.block <= c.tip)).map(json));
  return Response.json({ "6": 2 });
}) as typeof fetch;
const watcher = (via = net) => new UtxoWatcher(db, "btc", () => {}, new EsploraPool(utxoChain("btc", false)!.sources.map((s) => ({ ...s, minIntervalMs: 0 })), via));
const rate = (usd: string, at: number) => db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES ('BTC', ?, '{}', ?) ON CONFLICT(asset) DO UPDATE SET usd = excluded.usd, updated_at = excluded.updated_at").run(usd, at);
const mine = (at: number) => (c.times[++c.tip] = at);

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  saveRules(db, { enabledNetworks: ["btc"] });
  setXpub(db, "btc", ZPUB);
  asked = [];
  Object.assign(c, { tip: 100, times: { 100: T0 }, txs: [] });
  rate("100000", T0);
});

const tick = async (w: UtxoWatcher, at: number) => w.tick((now = at));
const invoice = () => {
  const inv = createInvoice(db, { amountCents: 50_000 }, T0); // $500, 30 minutes
  return { id: inv.id, address: issueAddress(db, keys, inv.id, "btc", T0) };
};

it("sent in time counts at the locked rate, also when the page is closed and the block is late", async () => {
  const w = watcher();
  await tick(w, T0);
  const { id, address } = invoice();
  markCheckoutOpen(id, T0);
  c.txs.push({ address, sats: Number(db.prepare("SELECT amount_due FROM invoice_addresses").pluck().get()), seen: T0 + 5 * MIN, block: 101 });
  for (let m = 1; m <= 30; m++) await tick(w, T0 + m * MIN - 5000);
  rate("99500", T0 + 34 * MIN);
  mine(T0 + 35 * MIN);
  await tick(w, T0 + 36 * MIN);
  mine(T0 + 45 * MIN);
  await tick(w, T0 + 46 * MIN);
  expect(invoiceToApi(db, id)).toMatchObject({ status: "paid", received: "500.00", late: false });
});

it("one visitor with hundreds of open pages doesn't hold up the others", async () => {
  const w = watcher();
  await tick(w, T0);
  const all = Array.from({ length: 100 }, invoice);
  for (const { id } of all) markCheckoutOpen(id, T0 + 10 * MIN);
  asked = [];
  await tick(w, T0 + 10 * MIN);
  const first = asked.filter((p) => p.endsWith("/txs/mempool"));
  expect(first).toHaveLength(20);
  // Not the same ones every time.
  asked = [];
  for (let i = 1; i <= 5; i++) await tick(w, T0 + 10 * MIN + i * 5000);
  expect(new Set(asked.filter((p) => p.endsWith("/txs/mempool"))).size).toBeGreaterThan(20);
});

it("closed for good: the page still open is not a reason to ask", async () => {
  const w = watcher();
  await tick(w, T0);
  const { id } = invoice();
  const at = T0 + 26 * 60 * MIN;
  db.prepare("UPDATE invoices SET status = 'expired' WHERE id = ?").run(id);
  markCheckoutOpen(id, at);
  asked = [];
  await tick(w, at);
  expect(asked.filter((p) => p.endsWith("/txs/mempool"))).toEqual([]);
});

it("a confirmed payment closes the invoice even if the mempool can't be asked", async () => {
  await tick(watcher(), T0);
  const { id, address } = invoice();
  c.txs.push({ address, sats: 500_000, seen: T0 + MIN, block: 101 });
  mine(T0 + 2 * MIN);
  mine(T0 + 3 * MIN);
  markCheckoutOpen(id, T0 + 5 * MIN);
  const limited = (async (url: string) => (String(url).endsWith("/txs/mempool") ? new Response(null, { status: 429 }) : net(url))) as typeof fetch;
  await expect(tick(watcher(limited), T0 + 5 * MIN)).rejects.toThrow();
  expect(getInvoiceRow(db, id)!.status).toBe("paid");
});

it("the same wallet key pasted in its other format goes on with fresh addresses", async () => {
  const given = [invoice().address, invoice().address];
  setXpub(db, "btc", XPUB, "p2wpkh");
  given.push(invoice().address, depositAddress(db, keys, "user-1", "btc", T0).address);
  expect(new Set(given).size).toBe(4);
});

it("switched to test mode in the middle of a pass: the block it reads still counts", async () => {
  let w = watcher();
  await tick(w, T0);
  const { address } = invoice();
  c.txs.push({ address, sats: 500_000, seen: T0 + MIN, block: 101 });
  mine(T0 + 2 * MIN);
  w = watcher((async (url: string) => (setSetting(db, "testnet", true), net(url))) as typeof fetch);
  await tick(w, T0 + 3 * MIN);
  expect(db.prepare("SELECT block FROM chain_cursors WHERE mode = 'mainnet'").pluck().get()).toBe(101);
  expect(db.prepare("SELECT address FROM payments").pluck().all()).toEqual([address]);
});

it("a transfer that waited for days to be mined is worth what the coin is worth now", async () => {
  const w = watcher();
  await tick(w, T0);
  const { id, address } = invoice();
  const dep = depositAddress(db, keys, "u", "btc", T0);
  markCheckoutOpen(id, T0 + MIN); markCheckoutOpen(dep.id, T0 + MIN);
  c.txs.push({ address, sats: 500_000, seen: T0 + MIN }, { address: dep.address, sats: 500_000, seen: T0 + MIN });
  await tick(w, T0 + MIN);
  const D = 5 * 24 * 60 * MIN;
  rate("70000", T0 + D);
  c.txs.forEach((t) => (t.block = 101));
  mine(T0 + D); mine(T0 + D + MIN);
  await tick(w, T0 + D + 2 * MIN);
  settlePayments(db);
  const inv = invoiceToApi(db, id);
  expect([inv.status, inv.received]).toEqual(["underpaid", "350.00"]);
  expect(db.prepare("SELECT credited_cents FROM payments WHERE deposit_id IS NOT NULL").pluck().get()).toBe(35_000);
});

it("a payment made before any source answered for the first time is found", async () => {
  const { id, address } = invoice();
  await expect(tick(watcher((async () => { throw new Error("down"); }) as typeof fetch), T0)).rejects.toThrow();
  c.txs.push({ address, sats: 500_000, seen: T0 + MIN, block: 101 });
  mine(T0 + 5 * MIN); mine(T0 + 10 * MIN);
  const w = watcher();
  await tick(w, T0 + 11 * MIN);
  for (let i = 1; i < 5; i++) { mine(T0 + (10 + i) * MIN); await tick(w, T0 + (11 + i) * MIN); }
  mine(T0 + 26 * 60 * MIN); await tick(w, T0 + 26 * 60 * MIN);
  expect(getInvoiceRow(db, id)!.status).toBe("paid");
});

it("an unconfirmed transfer in a free network doesn't take the fee off the confirmed one", async () => {
  saveRules(db, { enabledNetworks: ["btc", "usdt_trc20"], clientPaysNetworkFee: true, networkFeeOverride: { btc: "0", usdt_trc20: "8" } });
  db.prepare("INSERT INTO rates VALUES ('TRX','0.3','{}',?)").run(T0);
  const w = watcher();
  await tick(w, T0);
  const { id } = createInvoice(db, { amountCents: 500 }, T0);
  const tron = issueAddress(db, keys, id, "usdt_trc20", T0);
  const btc = issueAddress(db, keys, id, "btc", T0 + 1);
  db.prepare("INSERT INTO chain_cursors (network, mode, block, block_time, updated_at) VALUES ('usdt_trc20','mainnet',1,?,?)").run(T0, T0);
  db.prepare("INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml) VALUES ('t', ?, 'usdt_trc20', ?, 't', 0, '5000000', 500, 'confirmed', ?, 1, ?, ?, 'off')").run(id, tron, T0 + MIN, T0 + MIN, T0 + MIN);
  await tick(w, T0 + MIN);
  markCheckoutOpen(id, T0 + 2 * MIN);
  c.txs.push({ address: btc, sats: 5_100, seen: T0 + 2 * MIN });
  await tick(w, T0 + 2 * MIN);
  expect(getInvoiceRow(db, id)!.status).not.toBe("paid");
});

it("a flood of small outputs is asked about a little at a time, and the biggest payment first", async () => {
  const w = watcher();
  await tick(w, T0);
  const [evil, honest] = [invoice(), invoice()];
  for (let i = 0; i < 100; i++) c.txs.push({ address: evil.address, sats: 300 + i, seen: T0 + MIN, block: 101 });
  c.txs.push({ address: evil.address, sats: 0, seen: T0 + MIN, block: 101 }); // worth nothing: not kept
  c.txs.push({ address: honest.address, sats: 500_000, seen: T0 + MIN, block: 101 });
  mine(T0 + 2 * MIN);
  mine(T0 + 3 * MIN);
  asked = [];
  await tick(w, T0 + 5 * MIN);
  expect(getInvoiceRow(db, honest.id)!.status).toBe("paid");
  expect(new Set(asked.filter((p) => p.startsWith("/tx/"))).size).toBe(20);
  expect(db.prepare("SELECT COUNT(*) FROM payments").pluck().get()).toBe(101);
  for (let i = 1; i <= 8; i++) await tick(w, T0 + 5 * MIN + i * 5000);
  expect(db.prepare("SELECT COUNT(*) FROM payments WHERE status = 'detected'").pluck().get()).toBe(0);
});

it("many outputs of one transaction that left the mempool are dropped after one question", async () => {
  const w = watcher();
  await tick(w, T0);
  const { id, address } = invoice();
  const add = db.prepare("INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, created_at) VALUES (?, ?, 'btc', ?, 'gone', ?, '300', 30, 'detected', ?, ?)");
  for (let i = 0; i < 500; i++) add.run(`btc:gone:${i}`, id, address, i, T0, T0);
  asked = [];
  await tick(w, T0 + 11 * MIN);
  expect(new Set(asked.filter((p) => p === "/tx/gone")).size).toBe(1);
  expect(asked.filter((p) => p === "/tx/gone").length).toBeLessThanOrEqual(3); // at most once per source
  expect(db.prepare("SELECT DISTINCT status FROM payments").pluck().all()).toEqual(["dropped"]);
});

it("a late payment confirmed after a long outage closes the invoice even if the pass is cut off right then", async () => {
  await tick(watcher(), T0);
  const { id, address } = invoice();
  mine(T0 + 40 * MIN);
  await tick(watcher(), T0 + 41 * MIN);
  expect(getInvoiceRow(db, id)!.status).toBe("expired");
  const late = getInvoiceRow(db, id)!.late_until;
  c.txs.push({ address, sats: 600_000, seen: T0 + 120 * MIN, block: 102 });
  mine(T0 + 120 * MIN);
  mine(late + 60 * MIN);
  rate("100000", late + 120 * MIN);
  const w = watcher();
  (w as unknown as { mempool: () => Promise<void> }).mempool = () => new Promise(() => {}); // the server stops here
  void tick(w, late + 120 * MIN);
  await new Promise((r) => setTimeout(r, 200));
  expect(getInvoiceRow(db, id)!.status).toBe("paid");
});

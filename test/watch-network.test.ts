import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addressScript } from "../src/chain/xpub.js";
import { saveSources } from "../src/chain/sources.js";
import { EsploraPool, utxoChain } from "../src/chain/utxo-sources.js";
import { UtxoWatcher } from "../src/chain/utxo-watcher.js";
import { watchNetwork } from "../src/chain/watch-network.js";
import { markCheckoutOpen } from "../src/chain/open-checkouts.js";
import { setXpub } from "../src/chain/merchant-xpub.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { getSetting } from "../src/db/settings.js";
import { saveRules } from "../src/invoices/rules.js";
import { neededAssets } from "../src/rates/rates.js";

const T0 = Date.parse("2026-12-15T08:00:00Z");
const ZPUB = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
const ADDRESS = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const SCRIPT = addressScript("btc", false, ADDRESS);
const hashOf = (h: number) => h.toString(16).padStart(64, "0");
const MINED = "11".repeat(32);
const PENDING = "22".repeat(32);
let db: DB;

/** An empty block: an 80-byte header naming its parent, then zero transactions. */
function rawBlock(height: number): Uint8Array {
  const b = new Uint8Array(81);
  b.set(Buffer.from(hashOf(height - 1), "hex").reverse(), 4);
  new DataView(b.buffer).setUint32(68, T0 / 1000, true);
  return b;
}

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  saveRules(db, { enabledNetworks: ["btc"] });
  setXpub(db, "btc", ZPUB);
});
afterEach(() => vi.unstubAllGlobals());

it("a block announced but not served yet does not hold up the rest of the pass", async () => {
  let tip = 100;
  let served = { hash: 100, raw: 100 };
  const net = (async (url: string) => {
    const path = new URL(url).pathname.replace("/api", "");
    const out = { txid: MINED, status: { confirmed: true, block_height: 100 }, vout: [{ scriptpubkey: SCRIPT, value: 5000 }] };
    const height = Number(/^\/block-height\/(\d+)$/.exec(path)?.[1]);
    if (path === "/blocks/tip/height") return new Response(String(tip));
    if (height) return height <= served.hash ? new Response(hashOf(height)) : new Response(null, { status: 404 });
    if (path.endsWith("/raw")) {
      const h = parseInt(path.split("/")[2]!, 16);
      return h <= served.raw ? new Response(rawBlock(h) as BodyInit) : new Response(null, { status: 404 });
    }
    if (path.startsWith("/block/")) return Response.json({ timestamp: T0 / 1000 });
    if (path === `/tx/${MINED}`) return Response.json(out);
    if (path.endsWith("/txs/mempool")) return Response.json([{ ...out, txid: PENDING, status: { confirmed: false } }]);
    return Response.json({ "6": 2 });
  }) as typeof fetch;
  const sources = utxoChain("btc", false)!.sources.map((s) => ({ ...s, minIntervalMs: 0 }));
  const watcher = new UtxoWatcher(db, "btc", () => {}, new EsploraPool(sources, net));
  const cursor = () => db.prepare("SELECT block FROM chain_cursors WHERE network = 'btc'").pluck().get();
  const payment = (tx: string) => db.prepare("SELECT status, confirmations FROM payments WHERE tx_hash = ?").get(tx);
  await watcher.tick(T0);

  db.prepare(
    `INSERT INTO invoices (id, status, amount_cents, networks, created_at, expires_at, late_until, updated_at)
     VALUES ('inv_1', 'pending', 1000, '["btc"]', ?, ?, ?, ?)`,
  ).run(T0, T0 + 3_600_000, T0 + 90_000_000, T0);
  db.prepare(
    `INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at)
     VALUES ('inv_1', 'btc', ?, 0, '60000', 0, 1000, '16667', ?)`,
  ).run(ADDRESS, T0);
  db.prepare(
    `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, block_height, confirmations, created_at)
     VALUES (?, 'inv_1', 'btc', ?, ?, 0, '5000', 300, 'detected', ?, 100, 0, ?)`,
  ).run(`btc:${MINED}:0`, ADDRESS, MINED, T0, T0);
  markCheckoutOpen("inv_1", T0 + 1000);

  for (const s of [{ hash: 100, raw: 100 }, { hash: 101, raw: 100 }]) {
    tip = 101;
    served = s;
    db.prepare("DELETE FROM payments WHERE tx_hash = ?").run(PENDING);
    await watcher.tick(T0 + 1000);
    expect(cursor()).toBe(100);
    expect(payment(PENDING)).toMatchObject({ status: "detected" }); // the customer sees it at once
    expect(payment(MINED)).toMatchObject({ status: "detected", confirmations: 1 }); // an unread block confirms nothing
  }

  served = { hash: 101, raw: 101 };
  await watcher.tick(T0 + 2000);
  expect(cursor()).toBe(101);
  expect(payment(MINED)).toMatchObject({ status: "confirmed" });
});

it("failing sources are asked every 30 seconds, not on every pass", async () => {
  let asked = 0;
  vi.stubGlobal("fetch", async () => (asked++, new Response(null, { status: 403 })));
  // One source, so the test does not wait out the pauses between requests.
  saveSources(db, "btc", false, { order: [], off: ["blockstream", "emzy"], custom: [] });
  // A test payment nobody watches since the shop went live.
  db.prepare("INSERT INTO invoices (id, status, amount_cents, networks, created_at, expires_at, late_until, updated_at, testnet) VALUES ('test', 'detected', 1, '[]', 1, 1, 1, 1, 1)").run();
  const perPass: number[] = [];
  const start = T0 + 3_600_000; // the checkout opened in the test above is closed by then
  for (const s of [0, 5, 10, 25, 30]) {
    asked = 0;
    await watchNetwork(db, "btc", () => {}, start + s * 1000);
    perPass.push(asked);
  }
  expect(perPass[0]).toBeGreaterThan(0);
  expect(perPass.slice(1, 4)).toEqual([0, 0, 0]);
  expect(perPass[4]).toBeGreaterThan(0);
});

it("BTC and LTC read at the same time keep both fee rates", async () => {
  const release: (() => void)[] = [];
  const net = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/tip/height")) return new Response("100");
    if (path.includes("/block-height/")) return new Response(hashOf(100));
    if (path.includes("/block/")) return Response.json({ timestamp: T0 / 1000 });
    await new Promise<void>((r) => release.push(r)); // both wait for the fee at once
    return Response.json({ "6": 2 });
  }) as typeof fetch;
  const pair = (["btc", "ltc"] as const).map(
    (coin) => new UtxoWatcher(db, coin, () => {}, new EsploraPool([{ ...utxoChain(coin, false)!.sources[0]!, minIntervalMs: 0 }], net)),
  );
  for (const w of pair) await w.tick(T0);
  const done = pair.map((w) => w.tick(T0 + 1000));
  await vi.waitFor(() => expect(release).toHaveLength(2));
  release.forEach((r) => r());
  await Promise.all(done);
  expect(Object.keys(getSetting<object>(db, "utxo_fee_rates")!).sort()).toEqual(["btc", "ltc"]);
});

it("a late Bitcoin payment waits for a fresh rate instead of being valued at an old one", async () => {
  const net = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/tip/height")) return new Response("100");
    if (path.includes("/block-height/")) return new Response(hashOf(100));
    if (path.includes("/block/")) return Response.json({ timestamp: T0 / 1000 });
    if (path.endsWith("/txs/mempool")) return Response.json([{ txid: PENDING, status: { confirmed: false }, vout: [{ scriptpubkey: SCRIPT, value: 100_000 }] }]);
    return Response.json({ "6": 2 });
  }) as typeof fetch;
  const watcher = new UtxoWatcher(db, "btc", () => {}, new EsploraPool([{ ...utxoChain("btc", false)!.sources[0]!, minIntervalMs: 0 }], net));
  await watcher.tick(T0);
  const now = T0 + 5 * 3_600_000;
  db.prepare(
    `INSERT INTO invoices (id, status, amount_cents, networks, created_at, expires_at, late_until, updated_at)
     VALUES ('inv_late', 'expired', 6000, '["btc"]', ?, ?, ?, ?)`,
  ).run(T0, T0 + 3_600_000, T0 + 90_000_000, T0);
  db.prepare(
    `INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at)
     VALUES ('inv_late', 'btc', ?, 0, '50000', 0, 6000, '120000', ?)`,
  ).run(ADDRESS, T0);
  markCheckoutOpen("inv_late", now);
  db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES ('BTC', '50000', '{}', ?)").run(T0);
  await expect(watcher.tick(now)).rejects.toThrow("no exchange rate yet");
  db.prepare("UPDATE rates SET usd = '60000', updated_at = ?").run(now);
  await watcher.tick(now);
  expect(db.prepare("SELECT usd_cents FROM payments WHERE tx_hash = ?").pluck().get(PENDING)).toBe(6000);

  // Switched off, Bitcoin is still watched for such payments, so its rate stays fresh.
  saveRules(db, { enabledNetworks: ["usdt_trc20"] });
  expect(neededAssets(db, now)).toContain("BTC");
});

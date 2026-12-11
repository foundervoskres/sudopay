/**
 * Admin demo: starts the real server on a throwaway data dir with an owner, a shop, rules and a
 * few dozen invoices in every state, plus collections, webhook events and one skipped block range.
 * Prints the login and a generated password. Nothing touches a chain.
 *
 *   pnpm build:web && pnpm tsx scripts/demo-admin.ts [--port 8092] [--lang ru|en] [--testnet]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp } from "../src/http/app.js";
import { Keyring } from "../src/chain/keys.js";
import { createOwner } from "../src/auth/owner.js";
import { issueAddress } from "../src/invoices/addresses.js";
import { createInvoice, recomputeInvoice } from "../src/invoices/service.js";
import { saveRules } from "../src/invoices/rules.js";
import { initialAml } from "../src/aml/didit.js";
import { createSweep, setCollectAddress, updateSweep } from "../src/sweep/common.js";
import { enqueueEvent } from "../src/webhooks/outbox.js";
import { NETWORKS, type NetworkId } from "../src/money/networks.js";

const { values: args } = parseArgs({
  options: {
    port: { type: "string", default: "8092" },
    lang: { type: "string", default: "ru" },
    testnet: { type: "boolean", default: false },
  },
});
const port = Number(args.port);
const base = `http://localhost:${port}`;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-admin-demo-"));
const db = openDb(path.join(dataDir, "sudopay.db"));
migrate(db);
const keyring = new Keyring("test test test test test test test test test test test junk");

const password = crypto.randomBytes(15).toString("base64url");
await createOwner(db, "demo", password);

setSetting(db, "shop", { name: "Lumen Store", language: args.lang === "en" ? "en" : "ru", support: "@lumen_support", color: "#4F46E5" });
if (args.testnet) setSetting(db, "testnet", true);
saveRules(db, { enabledNetworks: ["usdt_trc20", "usdt_bep20"], clientPaysNetworkFee: true });
setCollectAddress(db, "usdt_trc20", "TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW");
setCollectAddress(db, "usdt_bep20", "0x9f2C4bE0a1D7e3F5b6c8A9d0E1f2a3B4c5D6e7F8");
setSetting(db, "webhook_url", "https://lumen.example/hooks/sudopay");

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const putRate = db.prepare("INSERT OR REPLACE INTO rates (asset, usd, sources, updated_at) VALUES (?, ?, ?, ?)");
putRate.run("TRX", "0.2335", JSON.stringify({ binance: "0.2334", okx: "0.2336", bybit: "0.2335" }), NOW - 2 * MIN);
putRate.run("BNB", "612.40", JSON.stringify({ binance: "612.38", okx: "612.45" }), NOW - 2 * MIN);
putRate.run("BTC", "97250.10", JSON.stringify({ binance: "97249.00", okx: "97251.20" }), NOW - 2 * MIN);
putRate.run("LTC", "104.18", JSON.stringify({ binance: "104.17", okx: "104.20" }), NOW - 2 * MIN);

const PRODUCTS: [string, number][] = [
  ["Pro-тариф, 1 год", 14900],
  ["Стартовый тариф, 1 месяц", 1900],
  ["Командный тариф, 3 месяца", 44700],
  ["Консультация, 1 час", 6000],
  ["Пакет иконок Lumen", 2900],
  ["Шаблон лендинга", 4900],
  ["Продление домена", 1200],
  ["Pro-тариф, 1 месяц", 1490],
];
let orderNo = 1040;
let pick = 0;

function invoice(at: number, opts: { ttlMin?: number; product?: [string, number]; noOrder?: boolean } = {}) {
  const [description, amountCents] = opts.product ?? PRODUCTS[pick++ % PRODUCTS.length]!;
  return createInvoice(
    db,
    { amountCents, description, ...(opts.noOrder ? {} : { orderId: String(++orderNo) }), expiresInSec: (opts.ttlMin ?? 30) * 60 },
    at,
  );
}

function address(id: string, network: NetworkId, at: number) {
  issueAddress(db, keyring, id, network, at);
  return db.prepare("SELECT address, amount_due FROM invoice_addresses WHERE invoice_id = ? AND network = ?").get(id, network) as {
    address: string;
    amount_due: string;
  };
}

let txNo = 0;
function pay(id: string, network: NetworkId, units: bigint, at: number, confirmed = true) {
  const a = db.prepare("SELECT address FROM invoice_addresses WHERE invoice_id = ? AND network = ?").get(id, network) as { address: string };
  const h = crypto.createHash("sha256").update(`demo-tx-${++txNo}`).digest("hex");
  const hash = network === "usdt_bep20" ? `0x${h}` : h;
  const cents = Number(units / 10n ** BigInt(NETWORKS[network].decimals - 2));
  db.prepare(
    `INSERT INTO payments (id, invoice_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status,
       seen_at, confirmations, confirmed_at, created_at, aml)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `${network}:${hash}:0`,
    id,
    network,
    a.address,
    network === "usdt_bep20" ? "0x4b8e1D7a2C3f9E0b5A6d7C8e9F0a1B2c3D4e5F6a" : "TXk8rQS2mVfTUxjVbdD7PqmGjVJvE3qwhR",
    hash,
    units.toString(),
    cents,
    confirmed ? "confirmed" : "detected",
    at,
    confirmed ? 20 : 0,
    confirmed ? at + MIN : null,
    at,
    initialAml(db),
  );
  return hash;
}

const coin = (network: NetworkId, usd: string) => {
  const [i, f = ""] = usd.split(".");
  const d = NETWORKS[network].decimals;
  return BigInt(i!) * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d));
};
const recompute = (id: string, observed = NOW) => recomputeInvoice(db, id, observed, observed).status;
const net = (i: number): NetworkId => (i % 3 === 0 ? "usdt_bep20" : "usdt_trc20");
const counts: Record<string, number> = {};
const seen = (status: string) => (counts[status] = (counts[status] ?? 0) + 1);

// Paid invoices over the last 10 days, a few today. Each one also gets a "done" collection and a delivered webhook.
for (let i = 0; i < 18; i++) {
  const at = i < 4 ? NOW - (i + 1) * 47 * MIN : NOW - (i - 2) * 0.55 * DAY - 3 * HOUR;
  const inv = invoice(at);
  const n = net(i);
  const a = address(inv.id, n, at + MIN);
  const extra = i === 5 ? coin(n, "2.10") : 0n;
  pay(inv.id, n, BigInt(a.amount_due) + extra, at + 6 * MIN);
  seen(recompute(inv.id));
  if (i % 2 === 0 && i > 0) {
    const s = createSweep(db, { network: n, address: a.address, derivation_index: i, destination: "collect", amount: a.amount_due, status: "done" }, at + 12 * MIN);
    updateSweep(
      db,
      s.id,
      {
        destination: n === "usdt_trc20" ? "TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW" : "0x9f2C4bE0a1D7e3F5b6c8A9d0E1f2a3B4c5D6e7F8",
        gas_tx: crypto.createHash("sha256").update(`gas-${i}`).digest("hex"),
        transfer_tx: crypto.createHash("sha256").update(`transfer-${i}`).digest("hex"),
        gas_spent: n === "usdt_trc20" ? "7.42" : "0.00004",
        finished_at: at + 14 * MIN,
      },
      at + 14 * MIN,
    );
  }
}

// Paid late (inside the late window).
{
  const t0 = NOW - 5 * HOUR;
  const inv = invoice(t0);
  const a = address(inv.id, "usdt_trc20", t0 + MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), NOW - 2 * HOUR);
  seen(recompute(inv.id));
}

// Waiting: no network yet, address issued, transfer seen but not final.
for (let i = 0; i < 3; i++) seen(invoice(NOW - (i + 1) * 4 * MIN).status);
for (let i = 0; i < 3; i++) {
  const inv = invoice(NOW - (i + 2) * 5 * MIN);
  address(inv.id, net(i + 1), NOW - (i + 1) * 4 * MIN);
  seen(recompute(inv.id));
}
{
  const inv = invoice(NOW - 9 * MIN);
  const a = address(inv.id, "usdt_trc20", NOW - 8 * MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), NOW - 40_000, false);
  seen(recompute(inv.id));
}

// Expired, with and without a network.
for (let i = 0; i < 5; i++) {
  const t0 = NOW - (i + 1) * 0.9 * DAY;
  const inv = invoice(t0);
  if (i % 2 === 0) address(inv.id, net(i), t0 + 2 * MIN);
  seen(recompute(inv.id));
}

// Underpaid for good: the late window is over. One gets a failed webhook.
for (let i = 0; i < 2; i++) {
  const t0 = NOW - (30 + i * 20) * HOUR;
  const inv = invoice(t0, { product: PRODUCTS[0] });
  address(inv.id, "usdt_trc20", t0 + MIN);
  pay(inv.id, "usdt_trc20", coin("usdt_trc20", i === 0 ? "120" : "146.50"), t0 + 10 * MIN);
  seen(recompute(inv.id));
  if (i === 0)
    db.prepare("UPDATE webhook_events SET status = 'failed', attempts = 12, last_status = 502, last_error = 'HTTP 502 Bad Gateway' WHERE invoice_id = ?").run(inv.id);
}

// In review (AML hit) — waits for a decision, not collected.
{
  const t0 = NOW - 3 * HOUR;
  const inv = invoice(t0, { product: PRODUCTS[2] });
  const a = address(inv.id, "usdt_bep20", t0 + MIN);
  pay(inv.id, "usdt_bep20", BigInt(a.amount_due), t0 + 8 * MIN);
  recompute(inv.id);
  db.prepare("UPDATE invoices SET status = 'review' WHERE id = ?").run(inv.id);
  db.prepare("UPDATE payments SET aml = 'hit' WHERE invoice_id = ?").run(inv.id);
  seen("review");
}

// Refunded, cancelled via API.
{
  const t0 = NOW - 4 * DAY;
  const inv = invoice(t0);
  const a = address(inv.id, "usdt_trc20", t0 + MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), t0 + 5 * MIN);
  recompute(inv.id);
  db.prepare("UPDATE invoices SET status = 'refunded', refund_tx = ? WHERE id = ?").run("9c".padStart(64, "e4"), inv.id);
  seen("refunded");
}
for (let i = 0; i < 2; i++) {
  const inv = invoice(NOW - (i + 2) * DAY, { noOrder: i === 1 });
  db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(inv.id);
  seen("cancelled");
}

// Payment without an invoice: money arrived on an expired invoice after its late window.
{
  const t0 = NOW - 3 * DAY;
  const inv = invoice(t0);
  const a = address(inv.id, "usdt_trc20", t0 + MIN);
  recompute(inv.id, t0 + 2 * HOUR);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), NOW - 6 * HOUR);
  seen(recompute(inv.id));
}

// Collections in flight and one under review.
{
  const rows = db.prepare("SELECT address, amount_due, network FROM invoice_addresses WHERE network = 'usdt_trc20' LIMIT 3 OFFSET 2").all() as {
    address: string;
    amount_due: string;
    network: NetworkId;
  }[];
  const [gas, review, skipped] = rows;
  if (gas) createSweep(db, { network: gas.network, address: gas.address, derivation_index: 101, destination: "TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW", amount: gas.amount_due, status: "gas" }, NOW - 20 * MIN);
  if (review) {
    const s = createSweep(db, { network: review.network, address: review.address, derivation_index: 102, destination: "TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW", amount: review.amount_due, status: "transfer" }, NOW - 3 * HOUR);
    updateSweep(db, s.id, { status: "review", transfer_tx: "c3".padStart(64, "d9"), error: "transaction expired before it was seen" }, NOW - 2 * HOUR);
  }
  if (skipped) createSweep(db, { network: skipped.network, address: skipped.address, derivation_index: 103, destination: "TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW", amount: "1200000", status: "skipped" }, NOW - DAY);
}

// One block range the public source did not return.
{
  const ids = (db.prepare("SELECT id FROM invoices WHERE status = 'expired' LIMIT 2").all() as { id: string }[]).map((r) => r.id);
  setSetting(db, "chain_gaps", [{ network: "usdt_bep20", from: 45_118_220, to: 45_118_740, invoices: ids, at: NOW - 5 * HOUR }]);
}
// Events the status changes above queued: delivered, dated by the invoice; one stays queued.
db.prepare(
  `UPDATE webhook_events SET status = 'delivered', attempts = 1, last_status = 200,
     created_at = (SELECT COALESCE(paid_at, expires_at, created_at) FROM invoices WHERE id = invoice_id),
     delivered_at = (SELECT COALESCE(paid_at, expires_at, created_at) FROM invoices WHERE id = invoice_id) + 2000
   WHERE status = 'pending'`,
).run();
db.prepare("UPDATE webhook_events SET created_at = MIN(created_at, ?) WHERE status = 'failed'").run(NOW - 5 * HOUR);
// A queued webhook.
{
  const id = (db.prepare("SELECT id FROM invoices WHERE status = 'pending' LIMIT 1").get() as { id: string } | undefined)?.id ?? null;
  enqueueEvent(db, { type: "invoice.pending", invoiceId: id, data: { id } }, NOW - MIN);
}

const app = await buildApp({ db: db as DB, keyring, dataDir, publicUrl: base });
await app.listen({ port, host: "127.0.0.1" });
const total = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`SudoPay admin demo on ${base}/login   (data: ${dataDir})`);
console.log(`login: demo   password: ${password}`);
console.log(`${total} invoices: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}`);

const stop = async () => {
  await app.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

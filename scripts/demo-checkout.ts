/**
 * Checkout demo: starts the real server on a throwaway data dir and SQLite file, seeds one
 * invoice per checkout state and prints their /pay/<id> links. Nothing touches a chain.
 *
 *   pnpm build:web && pnpm tsx scripts/demo-checkout.ts [--lang en|ru] [--shop-pays] [--port 8091]
 *
 * "live" starts as pending and moves on by itself: a payment is seen after 20 s, confirmed after 40 s.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp } from "../src/http/app.js";
import { Keyring } from "../src/chain/keys.js";
import { issueAddress } from "../src/invoices/addresses.js";
import { createInvoice, recomputeInvoice } from "../src/invoices/service.js";
import { saveRules } from "../src/invoices/rules.js";
import { initialAml } from "../src/aml/didit.js";
import { NETWORKS, type NetworkId } from "../src/money/networks.js";

const { values: args } = parseArgs({
  options: {
    lang: { type: "string", default: "ru" },
    "shop-pays": { type: "boolean", default: false },
    port: { type: "string", default: "8091" },
  },
});
const port = Number(args.port);
const base = `http://localhost:${port}`;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-demo-"));
const db = openDb(path.join(dataDir, "sudopay.db"));
migrate(db);
const keyring = new Keyring("test test test test test test test test test test test junk");

setSetting(db, "shop", {
  name: "Lumen Store",
  language: args.lang === "en" ? "en" : "ru",
  support: "@lumen_support",
  color: "#4F46E5",
});
saveRules(db, { clientPaysNetworkFee: !args["shop-pays"] });
// Rates for the network fee (8 TRX ≈ $1.87).
const putRate = db.prepare("INSERT OR REPLACE INTO rates (asset, usd, sources, updated_at) VALUES (?, ?, '{}', ?)");
putRate.run("TRX", "0.2335", Date.now());
putRate.run("BNB", "612.40", Date.now());

const NOW = Date.now();
const MIN = 60_000;
const back = { successUrl: `${base}/healthz?back=success`, cancelUrl: `${base}/healthz?back=cancel` };
let orderNo = 1040;

function invoice(opts: { at?: number; ttlMin?: number; description?: string; urls?: boolean } = {}) {
  const at = opts.at ?? NOW;
  return createInvoice(
    db,
    {
      amountCents: 14900,
      orderId: String(++orderNo),
      description: opts.description ?? (args.lang === "en" ? "Pro plan, 1 year" : "Pro-тариф, 1 год"),
      expiresInSec: (opts.ttlMin ?? 30) * 60,
      ...(opts.urls === false ? {} : back),
    },
    at,
  );
}

function address(id: string, network: NetworkId, at = NOW) {
  issueAddress(db, keyring, id, network, at);
  return db.prepare("SELECT address, amount_due, total_cents FROM invoice_addresses WHERE invoice_id = ? AND network = ?").get(id, network) as {
    address: string;
    amount_due: string;
    total_cents: number;
  };
}

let txNo = 0;
function pay(id: string, network: NetworkId, units: bigint, opts: { at?: number; confirmed?: boolean } = {}) {
  const a = db.prepare("SELECT address FROM invoice_addresses WHERE invoice_id = ? AND network = ?").get(id, network) as { address: string };
  const at = opts.at ?? NOW - MIN;
  const confirmed = opts.confirmed ?? true;
  const hash = network === "usdt_bep20" ? `0x${(++txNo).toString(16).padStart(64, "5d1e")}` : `${(++txNo).toString(16).padStart(64, "7f3a9c")}`;
  const cents = Number(units / 10n ** BigInt(NETWORKS[network].decimals - 2));
  db.prepare(
    `INSERT INTO payments (id, invoice_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status,
       seen_at, confirmations, confirmed_at, created_at, aml)
     VALUES (?, ?, ?, ?, 'TSender', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `${network}:${hash}:0`,
    id,
    network,
    a.address,
    hash,
    units.toString(),
    cents,
    confirmed ? "confirmed" : "detected",
    at,
    confirmed ? 1 : 0,
    confirmed ? at : null,
    at,
    initialAml(db),
  );
}

const recompute = (id: string, observed = NOW) => recomputeInvoice(db, id, observed, observed).status;
const coin = (network: NetworkId, usd: string) => {
  const [i, f = ""] = usd.split(".");
  const d = NETWORKS[network].decimals;
  return BigInt(i!) * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d));
};

const seeded: [string, string, string][] = [];
const add = (name: string, id: string, note = "") => seeded.push([name, id, note]);

// new: the customer has not picked a network
add("new", invoice().id, "network picker");

// pending: address issued, waiting
{
  const inv = invoice({ ttlMin: 30 });
  address(inv.id, "usdt_trc20", NOW - 6 * MIN);
  add("pending", inv.id, "TRC20, timer running");
}

// pending on BEP20 (EVM address)
{
  const inv = invoice();
  address(inv.id, "usdt_bep20", NOW - 2 * MIN);
  add("pending-bep20", inv.id, "BEP20 address");
}

// underpaid while the timer runs: 120 USDT of the total arrived
{
  const inv = invoice();
  address(inv.id, "usdt_trc20", NOW - 12 * MIN);
  pay(inv.id, "usdt_trc20", coin("usdt_trc20", "120"), { at: NOW - 3 * MIN });
  add("underpaid-topup", inv.id, `status ${recompute(inv.id)}, 120 USDT arrived`);
}

// detected: everything seen, waiting for finality
{
  const inv = invoice();
  const a = address(inv.id, "usdt_trc20", NOW - 8 * MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), { at: NOW - 20_000, confirmed: false });
  add("detected", inv.id, `status ${recompute(inv.id)}`);
}

// paid
{
  const inv = invoice();
  const a = address(inv.id, "usdt_trc20", NOW - 10 * MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), { at: NOW - 2 * MIN });
  add("paid", inv.id, `status ${recompute(inv.id)}, returns to success_url in 5 s`);
}

// paid + overpaid by $2.10
{
  const inv = invoice();
  const a = address(inv.id, "usdt_bep20", NOW - 10 * MIN);
  pay(inv.id, "usdt_bep20", BigInt(a.amount_due) + coin("usdt_bep20", "2.10"), { at: NOW - 2 * MIN });
  add("paid-overpaid", inv.id, `status ${recompute(inv.id)}`);
}

// paid late: arrived after the timer, inside the late window
{
  const t0 = NOW - 3 * 60 * MIN;
  const inv = invoice({ at: t0 });
  const a = address(inv.id, "usdt_trc20", t0 + MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), { at: NOW - 60 * MIN });
  add("paid-late", inv.id, `status ${recompute(inv.id)}`);
}

// paid, no success_url (no return button, no countdown)
{
  const inv = invoice({ urls: false });
  const a = address(inv.id, "usdt_trc20", NOW - 10 * MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), { at: NOW - 2 * MIN });
  add("paid-no-return", inv.id, `status ${recompute(inv.id)}`);
}

// expired with an address: the late window is still open
{
  const t0 = NOW - 90 * MIN;
  const inv = invoice({ at: t0 });
  address(inv.id, "usdt_trc20", t0 + 2 * MIN);
  add("expired", inv.id, `status ${recompute(inv.id)}, late window open`);
}

// expired before a network was picked
{
  const t0 = NOW - 90 * MIN;
  const inv = invoice({ at: t0 });
  add("expired-no-network", inv.id, `status ${recompute(inv.id)}`);
}

// underpaid for good: late window over, 120 of the total arrived
{
  const t0 = NOW - 30 * 60 * MIN;
  const inv = invoice({ at: t0 });
  address(inv.id, "usdt_trc20", t0 + MIN);
  pay(inv.id, "usdt_trc20", coin("usdt_trc20", "120"), { at: t0 + 10 * MIN });
  add("underpaid-final", inv.id, `status ${recompute(inv.id)}`);
}

// review, cancelled, refunded
{
  const inv = invoice();
  const a = address(inv.id, "usdt_trc20", NOW - 10 * MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), { at: NOW - 2 * MIN });
  recompute(inv.id);
  db.prepare("UPDATE invoices SET status = 'review' WHERE id = ?").run(inv.id);
  add("review", inv.id);
}
{
  const inv = invoice();
  db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(inv.id);
  add("cancelled", inv.id);
}
{
  const inv = invoice();
  const a = address(inv.id, "usdt_trc20", NOW - 10 * MIN);
  pay(inv.id, "usdt_trc20", BigInt(a.amount_due), { at: NOW - 2 * MIN });
  recompute(inv.id);
  db.prepare("UPDATE invoices SET status = 'refunded' WHERE id = ?").run(inv.id);
  add("refunded", inv.id);
}

// live: pending -> detected (20 s) -> paid (40 s), to watch the page poll
const live = invoice();
const liveAddr = address(live.id, "usdt_trc20", NOW - MIN);
add("live", live.id, "moves to detected in 20 s, paid in 40 s");
setTimeout(() => {
  pay(live.id, "usdt_trc20", BigInt(liveAddr.amount_due), { at: Date.now(), confirmed: false });
  console.log(`live: ${recompute(live.id, Date.now())}`);
}, 20_000);
setTimeout(() => {
  db.prepare("UPDATE payments SET status = 'confirmed', confirmations = 1, confirmed_at = ? WHERE invoice_id = ?").run(Date.now(), live.id);
  console.log(`live: ${recompute(live.id, Date.now())}`);
}, 40_000);

const app = await buildApp({ db: db as DB, keyring, dataDir, publicUrl: base });
await app.listen({ port, host: "127.0.0.1" });
console.log(`SudoPay checkout demo on ${base} (data: ${dataDir})\n`);
for (const [name, id, note] of seeded) console.log(`${name.padEnd(20)} ${base}/pay/${id}${note ? `   ${note}` : ""}`);

const stop = async () => {
  await app.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

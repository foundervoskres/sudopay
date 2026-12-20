/**
 * Demo data: a shop, rules and a few dozen invoices in every state, plus collections, webhook events and
 * one skipped block range. Used by `SUDOPAY_DEMO=1` (the public live demo) and `scripts/demo-admin.ts`.
 * Nothing touches a chain: payments and transactions are made up.
 */
import crypto from "node:crypto";
import type { DB } from "./db/index.js";
import { setSetting } from "./db/settings.js";
import type { Keyring } from "./chain/keys.js";
import { issueAddress } from "./invoices/addresses.js";
import { depositAddress, settlePayments } from "./invoices/deposits.js";
import { createLink, setLinkActive } from "./invoices/links.js";
import { createInvoice, recomputeInvoice } from "./invoices/service.js";
import { saveRules } from "./invoices/rules.js";
import { initialAml } from "./aml/didit.js";
import { createSweep, setCollectAddress, updateSweep } from "./sweep/common.js";
import { enqueueEvent } from "./webhooks/outbox.js";
import { NETWORKS, type NetworkId } from "./money/networks.js";

export const DEMO_PRODUCTS: Record<"en" | "ru", [string, number][]> = {
  en: [
    ["Pro plan, 1 year", 14900],
    ["Starter plan, 1 month", 1900],
    ["Team plan, 3 months", 44700],
    ["Consultation, 1 hour", 6000],
    ["Lumen icon pack", 2900],
    ["Landing page template", 4900],
    ["Domain renewal", 1200],
    ["Pro plan, 1 month", 1490],
  ],
  ru: [
    ["Pro-тариф, 1 год", 14900],
    ["Стартовый тариф, 1 месяц", 1900],
    ["Командный тариф, 3 месяца", 44700],
    ["Консультация, 1 час", 6000],
    ["Пакет иконок Lumen", 2900],
    ["Шаблон лендинга", 4900],
    ["Продление домена", 1200],
    ["Pro-тариф, 1 месяц", 1490],
  ],
};

/** Fills an empty database with the demo shop. Returns invoice counts by status. */
export function seedDemo(
  db: DB,
  keyring: Keyring,
  opts: { lang: "en" | "ru"; testnet: boolean; now?: number },
): Record<string, number> {
  const { lang } = opts;
  const now = opts.now ?? Date.now();
  setSetting(db, "shop", { name: "Lumen Store", language: "auto", support: "@lumen_support", color: "#4F46E5" });
  if (opts.testnet) setSetting(db, "testnet", true);
  saveRules(db, { enabledNetworks: ["usdt_trc20", "usdt_bep20"], clientPaysNetworkFee: true });
  setCollectAddress(db, "usdt_trc20", "TJCnKsPa7y5okkXvQAidZBzqx3QyQ6sxMW");
  setCollectAddress(db, "usdt_bep20", "0x9f2C4bE0a1D7e3F5b6c8A9d0E1f2a3B4c5D6e7F8");
  setSetting(db, "webhook_url", "https://lumen.example/hooks/sudopay");

  const NOW = now;
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const putRate = db.prepare("INSERT OR REPLACE INTO rates (asset, usd, sources, updated_at) VALUES (?, ?, ?, ?)");
  putRate.run("TRX", "0.2335", JSON.stringify({ binance: "0.2334", okx: "0.2336", bybit: "0.2335", kraken: "0.2335" }), NOW - 2 * MIN);
  putRate.run("BNB", "612.40", JSON.stringify({ binance: "612.38", okx: "612.45", bybit: "612.40" }), NOW - 2 * MIN);
  putRate.run("BTC", "97250.10", JSON.stringify({ binance: "97249.00", okx: "97251.20", bybit: "97248.60", kraken: "97253.40", coinbase: "97255.10", bitstamp: "97247.00" }), NOW - 2 * MIN);
  putRate.run("LTC", "104.18", JSON.stringify({ binance: "104.17", okx: "104.20", bybit: "104.16", kraken: "104.19", coinbase: "104.21", bitstamp: "104.15" }), NOW - 2 * MIN);

  const PRODUCTS = DEMO_PRODUCTS[lang];
  let orderNo = 1040;
  let pick = 0;

  function invoice(at: number, opts: { ttlMin?: number; product?: [string, number]; noOrder?: boolean; linkId?: string } = {}) {
    const [description, amountCents] = opts.product ?? PRODUCTS[pick++ % PRODUCTS.length]!;
    return createInvoice(
      db,
      { amountCents, description, linkId: opts.linkId, ...(opts.noOrder ? {} : { orderId: String(++orderNo) }), expiresInSec: (opts.ttlMin ?? 30) * 60 },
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
    return transfer({ invoice_id: id, deposit_id: null }, network, a.address, units, at, confirmed);
  }
  function transfer(to: { invoice_id: string | null; deposit_id: string | null }, network: NetworkId, address: string, units: bigint, at: number, confirmed: boolean) {
    const h = crypto.createHash("sha256").update(`demo-tx-${++txNo}`).digest("hex");
    const hash = network === "usdt_bep20" ? `0x${h}` : h;
    const cents = Number(units / 10n ** BigInt(NETWORKS[network].decimals - 2));
    db.prepare(
      `INSERT INTO payments (id, invoice_id, deposit_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status,
         seen_at, confirmations, confirmed_at, created_at, aml, testnet)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `${network}:${hash}:0`,
      to.invoice_id,
      to.deposit_id,
      network,
      address,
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
      opts.testnet ? 1 : 0,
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

  // Payment links: a fixed price, a donation and one switched off. Invoices made through them are paid.
  {
    const title = (en: string, ru: string) => (lang === "ru" ? ru : en);
    const consult = createLink(db, { title: title("Consultation, 1 hour", "Консультация, 1 час"), amountCents: 6000, slug: "consultation" }, NOW - 9 * DAY);
    const tips = createLink(db, { title: title("Support the project", "Поддержать проект"), slug: "support" }, NOW - 8 * DAY);
    const old = createLink(db, { title: title("Early-bird webinar", "Вебинар, ранняя цена"), amountCents: 2500, slug: "webinar" }, NOW - 10 * DAY);
    setLinkActive(db, old.id, false);
    for (const [i, l] of [consult, tips, consult, old].entries()) {
      const at = NOW - (i + 1) * 1.3 * DAY;
      const inv = invoice(at, { product: [l.title, l.amount_cents ?? 1500], noOrder: true, linkId: l.id });
      const a = address(inv.id, net(i), at + MIN);
      pay(inv.id, net(i), BigInt(a.amount_due), at + 4 * MIN);
      seen(recompute(inv.id));
    }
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
    setSetting(db, "chain_gaps", [{ network: "usdt_bep20", from: NOW - 9 * HOUR, to: NOW - 5 * HOUR, invoices: ids, at: NOW - 5 * HOUR }]);
  }
  // Events the status changes above queued: delivered, dated by the invoice; one stays queued.
  db.prepare(
    `UPDATE webhook_events SET status = 'delivered', attempts = 1, last_status = 200,
       created_at = (SELECT COALESCE(paid_at, expires_at, created_at) FROM invoices WHERE id = invoice_id),
       delivered_at = (SELECT COALESCE(paid_at, expires_at, created_at) FROM invoices WHERE id = invoice_id) + 2000
     WHERE status = 'pending'`,
  ).run();
  db.prepare("UPDATE webhook_events SET created_at = MIN(created_at, ?) WHERE status = 'failed'").run(NOW - 5 * HOUR);
  // Permanent addresses: top-ups credited over the last days and one waiting for confirmations.
  {
    const top = (who: string, network: NetworkId, usd: string, at: number, confirmed = true) => {
      const d = depositAddress(db, keyring, who, network, at - DAY);
      transfer({ invoice_id: null, deposit_id: d.id }, network, d.address, coin(network, usd), at, confirmed);
      if (confirmed) settlePayments(db, at + 2 * MIN);
    };
    top("user-1042", "usdt_trc20", "50", NOW - 4 * DAY);
    top("user-877", "usdt_bep20", "25", NOW - 2.5 * DAY);
    top("user-1042", "usdt_trc20", "100", NOW - 26 * HOUR);
    top("user-1193", "usdt_trc20", "30", NOW - 3 * HOUR);
    top("user-877", "usdt_bep20", "12.5", NOW - MIN, false);
    db.prepare("UPDATE webhook_events SET status = 'delivered', attempts = 1, last_status = 200, delivered_at = created_at + 2000 WHERE type = 'deposit'").run();
  }
  // Made-up gas balances; dated far ahead, so nothing re-reads them from a chain.
  setSetting(db, "gas_balances", {
    testnet: opts.testnet,
    at: NOW + 3650 * DAY,
    list: [
      { network: "usdt_trc20", address: keyring.gas("tron").address, coin: "TRX", balance: "186.42", low: false, lasts: 20, per: "8.9", first: null },
      { network: "usdt_bep20", address: keyring.gas("evm").address, coin: "BNB", balance: "0.0118", low: false, lasts: 295, per: "0.00004", first: null },
    ],
  });
  // A queued webhook.
  {
    const id = (db.prepare("SELECT id FROM invoices WHERE status = 'pending' LIMIT 1").get() as { id: string } | undefined)?.id ?? null;
    enqueueEvent(db, { type: "invoice.pending", invoiceId: id, data: { id } }, NOW - MIN);
  }

  return counts;
}

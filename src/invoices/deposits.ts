import type { DB } from "../db/index.js";
import type { Keyring } from "../chain/keys.js";
import { randomToken } from "../auth/tokens.js";
import { isTestnet } from "../chain/chains.js";
import { getXpub, getXpubText, xpubFamily } from "../chain/merchant-xpub.js";
import { deriveAddress } from "../chain/xpub.js";
import { formatCents, fromUnits } from "../money/decimal.js";
import { NETWORKS, type NetworkId } from "../money/networks.js";
import { notify } from "../notify/telegram.js";
import { closedInvoice, topUp } from "../notify/messages.js";
import { explorerUrl } from "../chain/explorer.js";
import { enqueueEvent } from "../webhooks/outbox.js";
import { familyOf, nextAddress } from "./addresses.js";
import { customerFeeCents } from "./network-fee.js";
import { networkAvailable } from "../chain/available.js";
import { getRules } from "./rules.js";
import { assertNotPaused, InvoiceError } from "./service.js";

/**
 * Deposits: one permanent address per customer and network, for services with a balance.
 * Every confirmed payment to it is credited once and sent to the shop as a `deposit` webhook.
 */

export interface DepositAddress {
  id: string;
  customer_id: string;
  network: NetworkId;
  address: string;
  /** Made in test mode: only such addresses are credited for test coins. */
  testnet: 0 | 1;
  created_at: number;
}

/** The customer's address on this network; the same one on every call. Test mode has its own: test coins must not reach a real balance. */
export function depositAddress(db: DB, keyring: Keyring, customerId: string, network: NetworkId, now = Date.now()): DepositAddress {
  return db.transaction(() => {
    if (!getRules(db).enabledNetworks.includes(network)) {
      throw new InvoiceError("network_disabled", `Network not enabled: ${network}`);
    }
    if (!networkAvailable(db, network)) throw new InvoiceError("network_unavailable", `Network ${network} is not set up`);
    const testnet = isTestnet(db) ? 1 : 0;
    const keys = familyOf(network);
    const coin = network === "btc" || network === "ltc" ? network : null;
    const counter = keys ?? xpubFamily(coin!, getXpubText(db, coin!)!.xpub);
    const family = keys && testnet ? `${keys}:testnet` : counter; // the xpub is another one in test mode anyway
    const existing = db
      .prepare("SELECT id, customer_id, network, address, testnet, created_at FROM deposit_addresses WHERE customer_id = ? AND network = ? AND family = ?")
      .get(customerId, network, family) as DepositAddress | undefined;
    if (existing) return existing;
    assertNotPaused(db);

    const xpub = keys ? null : getXpub(db, coin!)!;
    const { index, address } = nextAddress(db, network, counter, (i) => (keys ? keyring.receiving(keys, i).address : deriveAddress(xpub!, i)));
    const row: DepositAddress = { id: `dep_${randomToken(12)}`, customer_id: customerId, network, address, testnet, created_at: now };
    db.prepare(
      `INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, testnet, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(row.id, customerId, network, family, address, index, testnet, now);
    return row;
  })();
}

export function getDepositAddress(db: DB, id: string): DepositAddress | undefined {
  return db.prepare("SELECT id, customer_id, network, address, testnet, created_at FROM deposit_addresses WHERE id = ?").get(id) as
    | DepositAddress
    | undefined;
}

export function depositAddressToApi(db: DB, d: DepositAddress, publicUrl: string) {
  return {
    id: d.id,
    customer_id: d.customer_id,
    network: d.network,
    testnet: d.testnet === 1,
    address: d.address,
    /** A ready page with the address and QR to send the customer to. */
    url: `${publicUrl}/d/${d.id}`,
    min_amount: formatCents(getRules(db).minAmountCents[d.network]),
    network_fee: formatCents(customerFeeCents(db, d.network)),
    created_at: new Date(d.created_at).toISOString(),
  };
}

interface DepositPaymentRow {
  id: string;
  deposit_id: string;
  customer_id: string;
  network: NetworkId;
  address: string;
  tx_hash: string;
  amount: string;
  usd_cents: number;
  status: "detected" | "confirmed" | "dropped";
  aml: string | null;
  fee_cents: number | null;
  credited_cents: number | null;
  handled_at: number | null;
  confirmations: number;
  seen_at: number;
  testnet: 0 | 1;
}

/** detected -> credited, or review -> credited | rejected; dropped = vanished from the network. */
export type DepositStatus = "detected" | "credited" | "review" | "rejected" | "dropped";

function depositStatus(p: DepositPaymentRow): DepositStatus {
  if (p.credited_cents !== null) return "credited";
  if (p.status === "dropped") return "dropped";
  if (p.handled_at !== null) return "rejected";
  return p.status === "confirmed" && (p.aml === "hit" || p.aml === "error") ? "review" : "detected";
}

export function depositToApi(p: DepositPaymentRow) {
  return {
    payment_id: p.id,
    deposit_id: p.deposit_id,
    customer_id: p.customer_id,
    network: p.network,
    /** Test coins: worth nothing. */
    testnet: p.testnet === 1,
    address: p.address,
    tx_hash: p.tx_hash,
    amount: fromUnits(BigInt(p.amount), NETWORKS[p.network].decimals),
    value_usd: formatCents(p.usd_cents),
    network_fee: formatCents(p.fee_cents ?? 0),
    /** USD to add to the customer's balance. */
    credited: p.credited_cents === null ? null : formatCents(p.credited_cents),
    status: depositStatus(p),
    confirmations: p.confirmations,
    seen_at: new Date(p.seen_at).toISOString(),
  };
}

const PAYMENT_SQL = `SELECT p.id, p.deposit_id, d.customer_id, p.network, p.address, p.tx_hash, p.amount, p.usd_cents, p.status, p.aml,
  p.fee_cents, p.credited_cents, p.handled_at, p.confirmations, p.seen_at, p.testnet
  FROM payments p JOIN deposit_addresses d ON d.id = p.deposit_id`;

/** Newest first; `before` is the payment id the previous page ended with. */
export function listDeposits(db: DB, f: { customerId?: string; depositId?: string; before?: string; limit: number }) {
  const where: string[] = ["p.usd_cents > 0"]; // dust someone sprinkled on the address is not a top-up
  const args: (string | number)[] = [];
  if (f.customerId) (where.push("d.customer_id = ?"), args.push(f.customerId));
  if (f.depositId) (where.push("p.deposit_id = ?"), args.push(f.depositId));
  if (f.before) (where.push("(p.seen_at, p.id) < (SELECT seen_at, id FROM payments WHERE id = ?)"), args.push(f.before));
  const rows = db.prepare(`${PAYMENT_SQL} WHERE ${where.join(" AND ")} ORDER BY p.seen_at DESC, p.id DESC LIMIT ?`).all(...args, f.limit) as DepositPaymentRow[];
  return rows.map(depositToApi);
}

/**
 * Run after the watchers: credits confirmed deposits, and tells the merchant about money that came
 * to an invoice no longer waiting for it. Each payment is settled once, in one transaction with its event.
 */
export function settlePayments(db: DB, now = Date.now()): void {
  const deposits = db
    .prepare(`${PAYMENT_SQL} WHERE p.status = 'confirmed' AND p.settled_at IS NULL AND p.handled_at IS NULL AND p.aml IN ('off', 'clear', 'accepted') AND p.testnet <= d.testnet`)
    .all() as DepositPaymentRow[];
  for (const p of deposits) db.transaction(() => credit(db, p, now))();

  const orphans = db
    .prepare(`SELECT p.id, p.network, p.amount, p.invoice_id, i.order_id, i.description ${ORPHAN_SQL} AND p.settled_at IS NULL`)
    .all() as { id: string; network: NetworkId; amount: string; invoice_id: string; order_id: string | null; description: string | null }[];
  for (const p of orphans) {
    db.prepare("UPDATE payments SET settled_at = ? WHERE id = ?").run(now, p.id);
    notify(db, closedInvoice, { invoice: { id: p.invoice_id, order_id: p.order_id, description: p.description }, payment: p });
  }
}

/** Money for an invoice past its late window, cancelled, or made in test mode: the invoice doesn't change. Test coins on a real one are not money. */
export const ORPHAN_SQL = `FROM payments p JOIN invoices i ON i.id = p.invoice_id
  WHERE p.status = 'confirmed' AND p.usd_cents > 0 AND p.handled_at IS NULL AND p.testnet <= i.testnet
    AND (p.seen_at > i.late_until OR i.status = 'cancelled' OR p.testnet < i.testnet)`;

function credit(db: DB, p: DepositPaymentRow, now: number): void {
  const fee = Math.min(customerFeeCents(db, p.network), p.usd_cents);
  const credited = p.usd_cents - fee;
  db.prepare("UPDATE payments SET fee_cents = ?, credited_cents = ?, settled_at = ? WHERE id = ?").run(fee, credited, now, p.id);
  if (p.usd_cents === 0) return;
  const deposit = depositToApi({ ...p, fee_cents: fee, credited_cents: credited });
  enqueueEvent(db, { type: "deposit", invoiceId: null, paymentId: p.id, data: { deposit } }, now);
  notify(db, topUp, { customerId: p.customer_id, creditedCents: credited, payment: p, testnet: p.testnet === 1, txUrl: explorerUrl(db, p.network, p.tx_hash, p.testnet === 1) });
}

/**
 * The merchant decided on a payment that waited for them. `credit`: a held deposit is credited;
 * otherwise it's closed as dealt with by hand (and the money is collected as usual).
 */
export function resolvePayment(db: DB, id: string, credit: boolean, now = Date.now()): void {
  db.transaction(() => {
    const p = db.prepare("SELECT deposit_id, aml, credited_cents FROM payments WHERE id = ? AND status = 'confirmed' AND handled_at IS NULL").get(id) as
      | { deposit_id: string | null; aml: string | null; credited_cents: number | null }
      | undefined;
    const held = p?.deposit_id && p.credited_cents === null && (p.aml === "hit" || p.aml === "error");
    const orphan = !p?.deposit_id && db.prepare(`SELECT 1 ${ORPHAN_SQL} AND p.id = ?`).get(id);
    if (!p || (!held && !orphan) || (credit && !held)) throw new InvoiceError("not_found", "No such payment waiting for a decision");
    if (credit) db.prepare("UPDATE payments SET aml = 'accepted' WHERE id = ?").run(id);
    else db.prepare("UPDATE payments SET handled_at = ? WHERE id = ?").run(now, id);
    if (credit) settlePayments(db, now);
  })();
}

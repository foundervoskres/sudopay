import type { DB } from "../db/index.js";
import { randomToken } from "../auth/tokens.js";
import { formatCents, fromUnits } from "../money/decimal.js";
import { NETWORKS, type NetworkId } from "../money/networks.js";
import { getSetting } from "../db/settings.js";
import { enqueueEvent } from "../webhooks/outbox.js";
import { notify } from "../notify/telegram.js";
import { paid, underpaid } from "../notify/messages.js";
import { explorerUrl } from "../chain/explorer.js";
import { EVENT_STATUSES, evaluate, type InvoiceStatus, type PaymentFact } from "./lifecycle.js";
import { getRules } from "./rules.js";
import { networkAvailable } from "../chain/available.js";
import { isTestnet } from "../chain/chains.js";

export interface InvoiceRow {
  id: string;
  status: InvoiceStatus;
  amount_cents: number;
  order_id: string | null;
  description: string | null;
  metadata: string | null;
  networks: string;
  success_url: string | null;
  cancel_url: string | null;
  created_at: number;
  expires_at: number;
  late_until: number;
  paid_at: number | null;
  late: number;
  received_cents: number;
  refund_tx: string | null;
  accepted_manually: number;
  /** The payment link it was made from. */
  link_id: string | null;
  /** The price in the shop's currency; null when it is in USD. */
  price: string | null;
  currency: string | null;
  price_rate: string | null;
  /** Made in test mode: only test coins pay it, and only it is paid with them. */
  testnet: 0 | 1;
  updated_at: number;
}

interface AddressRow {
  network: NetworkId;
  address: string;
  rate: string;
  network_fee_cents: number;
  total_cents: number;
  amount_due: string;
  created_at: number;
}

interface PaymentRow {
  id: string;
  network: NetworkId;
  address: string;
  tx_hash: string;
  amount: string;
  usd_cents: number;
  status: PaymentFact["status"];
  seen_at: number;
  confirmations: number;
  confirmed_at: number | null;
  aml: string | null;
}

export interface CreateInvoiceInput {
  amountCents: number;
  /** From priceToCents(), when the price isn't in USD. */
  price?: { amount: string; currency: string; rate: string };
  orderId?: string;
  description?: string;
  metadata?: Record<string, unknown>;
  networks?: NetworkId[];
  expiresInSec?: number;
  successUrl?: string;
  cancelUrl?: string;
  linkId?: string;
}

export class InvoiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Set by the hosting (see hosted.ts): nothing new is handed out, what is already out keeps working. */
export function assertNotPaused(db: DB): void {
  if (getSetting<boolean>(db, "paused")) throw new InvoiceError("paused", "This shop is paused and does not take new payments");
}

export function createInvoice(db: DB, input: CreateInvoiceInput, now = Date.now()): InvoiceRow {
  assertNotPaused(db);
  const rules = getRules(db);
  const networks = input.networks?.length ? [...new Set(input.networks)] : rules.enabledNetworks.filter((n) => networkAvailable(db, n));
  const disabled = networks.filter((n) => !rules.enabledNetworks.includes(n));
  if (disabled.length) throw new InvoiceError("network_disabled", `Networks not enabled: ${disabled.join(", ")}`);
  const off = networks.filter((n) => !networkAvailable(db, n));
  if (off.length || !networks.length) {
    throw new InvoiceError("network_unavailable", `No network can take payments now${off.length ? `: ${off.join(", ")}` : ""}`);
  }
  // Only networks whose minimum the amount reaches are offered.
  const usable = networks.filter((n) => input.amountCents >= rules.minAmountCents[n]);
  if (!usable.length) {
    const min = Math.min(...networks.map((n) => rules.minAmountCents[n]));
    throw new InvoiceError("amount_too_small", `Minimum amount is $${formatCents(min)}`);
  }
  const ttl = input.expiresInSec ? input.expiresInSec * 1000 : rules.timerMinutes * 60_000;
  const expiresAt = now + ttl;
  const row: InvoiceRow = {
    id: `inv_${randomToken(12)}`,
    status: "new",
    amount_cents: input.amountCents,
    order_id: input.orderId ?? null,
    description: input.description ?? null,
    metadata: input.metadata ? JSON.stringify(input.metadata) : null,
    networks: JSON.stringify(usable),
    success_url: input.successUrl ?? null,
    cancel_url: input.cancelUrl ?? null,
    created_at: now,
    expires_at: expiresAt,
    late_until: expiresAt + rules.lateWindowHours * 3_600_000,
    paid_at: null,
    late: 0,
    received_cents: 0,
    refund_tx: null,
    accepted_manually: 0,
    link_id: input.linkId ?? null,
    price: input.price?.amount ?? null,
    currency: input.price?.currency ?? null,
    price_rate: input.price?.rate ?? null,
    testnet: isTestnet(db) ? 1 : 0,
    updated_at: now,
  };
  db.prepare(
    `INSERT INTO invoices (id, status, amount_cents, order_id, description, metadata, networks, success_url,
       cancel_url, created_at, expires_at, late_until, paid_at, late, received_cents, link_id, price, currency, price_rate, testnet, updated_at)
     VALUES (@id, @status, @amount_cents, @order_id, @description, @metadata, @networks, @success_url,
       @cancel_url, @created_at, @expires_at, @late_until, @paid_at, @late, @received_cents, @link_id, @price, @currency, @price_rate, @testnet, @updated_at)`,
  ).run(row);
  return row;
}

export function getInvoiceRow(db: DB, id: string): InvoiceRow | undefined {
  return db.prepare("SELECT * FROM invoices WHERE id = ?").get(id) as InvoiceRow | undefined;
}

export interface ListFilter {
  status?: InvoiceStatus;
  orderId?: string;
  limit: number;
  /** Return invoices created before this invoice id (cursor pagination). */
  before?: string;
}

export function listInvoiceRows(db: DB, f: ListFilter): InvoiceRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.status) {
    // "underpaid,review": several statuses at once (the admin's "needs a decision" tab).
    const list = String(f.status).split(",").map((x) => x.trim()).filter(Boolean);
    where.push(`status IN (${list.map(() => "?").join(", ")})`);
    args.push(...list);
  }
  if (f.orderId) (where.push("order_id = ?"), args.push(f.orderId));
  if (f.before) {
    const ref = getInvoiceRow(db, f.before);
    if (ref) (where.push("(created_at, id) < (?, ?)"), args.push(ref.created_at, ref.id));
  }
  const sql = `SELECT * FROM invoices ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
               ORDER BY created_at DESC, id DESC LIMIT ?`;
  return db.prepare(sql).all(...args, f.limit) as InvoiceRow[];
}

/** Cancels an invoice nothing has been paid to. */
export function cancelInvoice(db: DB, id: string, now = Date.now()): InvoiceRow {
  return db.transaction(() => {
    const inv = getInvoiceRow(db, id);
    if (!inv) throw new InvoiceError("not_found", "Invoice not found");
    if (inv.status === "cancelled") return inv;
    const paymentCount = paymentsOf(db, inv).filter((p) => p.status !== "dropped").length;
    if (!["new", "pending", "expired"].includes(inv.status) || paymentCount > 0) {
      throw new InvoiceError("not_cancellable", `Invoice is ${inv.status} and has payments; it cannot be cancelled`);
    }
    setStatus(db, inv, { status: "cancelled", receivedCents: 0, late: false, paidAt: null }, now);
    return getInvoiceRow(db, id)!;
  })();
}

/** The merchant returned the money from their own wallet and records it here. */
export function markRefunded(db: DB, id: string, txHash: string, now = Date.now()): InvoiceRow {
  return db.transaction(() => {
    const inv = getInvoiceRow(db, id);
    if (!inv) throw new InvoiceError("not_found", "Invoice not found");
    if (!["paid", "underpaid", "review"].includes(inv.status)) {
      throw new InvoiceError("not_refundable", `Invoice is ${inv.status}; only paid, underpaid or held invoices can be refunded`);
    }
    db.prepare("UPDATE invoices SET refund_tx = ? WHERE id = ?").run(txHash, id);
    setStatus(db, inv, { status: "refunded", receivedCents: inv.received_cents, late: inv.late === 1, paidAt: inv.paid_at }, now);
    return getInvoiceRow(db, id)!;
  })();
}

/** The merchant accepts an underpaid (or AML-held) invoice as paid. */
export function acceptInvoice(db: DB, id: string, now = Date.now()): InvoiceRow {
  return db.transaction(() => {
    const inv = getInvoiceRow(db, id);
    if (!inv) throw new InvoiceError("not_found", "Invoice not found");
    if (!["underpaid", "review"].includes(inv.status)) {
      throw new InvoiceError("not_acceptable", `Invoice is ${inv.status}; only underpaid or held invoices can be accepted`);
    }
    // Only a held payment was looked at and let through. An accepted underpayment says nothing about the next sender.
    if (inv.status === "review") db.prepare("UPDATE invoices SET accepted_manually = 1 WHERE id = ?").run(id);
    setStatus(db, inv, { status: "paid", receivedCents: inv.received_cents, late: inv.late === 1, paidAt: now }, now);
    return getInvoiceRow(db, id)!;
  })();
}

/**
 * Re-evaluates an invoice from its payments and the chain time the watchers have reached.
 * Writes the new status and its webhook event in one transaction.
 */
export function recomputeInvoice(db: DB, id: string, observedUntil: number, now = Date.now()): InvoiceRow {
  return db.transaction(() => {
    const inv = getInvoiceRow(db, id);
    if (!inv) throw new InvoiceError("not_found", "Invoice not found");
    const payments = paymentsOf(db, inv);
    const dueRow = dueAddress(addressesOf(db, id), payments);
    const result = evaluate({
      status: inv.status,
      expiresAt: inv.expires_at,
      lateUntil: inv.late_until,
      totalCents: dueRow ? dueRow.total_cents : null,
      // A payment waiting for its AML check counts as seen, not yet confirmed.
      payments: payments.map((p) => ({
        usdCents: p.usd_cents,
        status: p.status === "confirmed" && p.aml === null ? "detected" : p.status,
        seenAt: p.seen_at,
        confirmedAt: p.confirmed_at,
      })),
      observedUntil,
      rules: getRules(db),
    });
    // A held sender (AML hit, or the check kept failing) puts the invoice on review until the merchant decides.
    const held = payments.some((p) => p.status === "confirmed" && p.seen_at <= inv.late_until && (p.aml === "hit" || p.aml === "error"));
    if (held && !inv.accepted_manually && !["refunded", "cancelled"].includes(inv.status)) {
      result.status = "review";
    }
    if (
      result.status !== inv.status ||
      result.receivedCents !== inv.received_cents ||
      Number(result.late) !== inv.late
    ) {
      setStatus(db, inv, result, now);
    }
    return getInvoiceRow(db, id)!;
  })();
}

function setStatus(
  db: DB,
  inv: InvoiceRow,
  r: { status: InvoiceStatus; receivedCents: number; late: boolean; paidAt: number | null },
  now: number,
): void {
  db.prepare(
    "UPDATE invoices SET status = ?, received_cents = ?, late = ?, paid_at = COALESCE(paid_at, ?), updated_at = ? WHERE id = ?",
  ).run(r.status, r.receivedCents, Number(r.late), r.paidAt, now, inv.id);
  // Paid once is paid: a held payment on top reopens the invoice for the owner, but the shop must not ship twice.
  const again = r.status === "paid" && db.prepare("SELECT 1 FROM webhook_events WHERE invoice_id = ? AND type = 'invoice.paid'").get(inv.id);
  if (r.status !== inv.status && EVENT_STATUSES.has(r.status) && !again) {
    enqueueEvent(db, { type: `invoice.${r.status}`, invoiceId: inv.id, data: { invoice: invoiceToApi(db, inv.id) } }, now);
  }
  if (r.status !== inv.status) notifyStatus(db, inv, r);
}

/** The address whose total the customer owes: the network most of the money came through, so dust in a free one doesn't lift the fee. */
function dueAddress(addresses: AddressRow[], payments: PaymentRow[]): AddressRow | undefined {
  // One that isn't confirmed can still be taken back, so it doesn't choose while there are confirmed ones.
  const confirmed = payments.filter((p) => p.status === "confirmed");
  const main = (confirmed.length ? confirmed : payments.filter((p) => p.status !== "dropped")).sort((a, b) => b.usd_cents - a.usd_cents || a.seen_at - b.seen_at)[0];
  // Nothing paid yet: the network the customer picked last (addresses are ordered by issue time).
  return main ? addresses.find((a) => a.network === main.network) : addresses.at(-1);
}

function notifyStatus(db: DB, inv: InvoiceRow, r: { status: InvoiceStatus; receivedCents: number; late: boolean }): void {
  const payments = paymentsOf(db, inv).filter((p) => p.status !== "dropped");
  if (r.status === "paid") {
    const only = payments.length === 1 ? payments[0]! : null;
    notify(db, paid, { invoice: inv, amountCents: inv.amount_cents, price: priceOf(inv), late: r.late, payments, testnet: inv.testnet === 1, txUrl: only && explorerUrl(db, only.network, only.tx_hash, inv.testnet === 1) });
  } else if (r.status === "underpaid") {
    const totalCents = dueAddress(addressesOf(db, inv.id), payments)?.total_cents ?? inv.amount_cents;
    notify(db, underpaid, { invoice: inv, receivedCents: r.receivedCents, totalCents });
  }
}

function addressesOf(db: DB, id: string): AddressRow[] {
  return db
    .prepare(
      "SELECT network, address, rate, network_fee_cents, total_cents, amount_due, created_at FROM invoice_addresses WHERE invoice_id = ? ORDER BY created_at",
    )
    .all(id) as AddressRow[];
}

/** Payments of the invoice's own mode. USDT addresses are the same in both, so coins of the other one can come to it. */
function paymentsOf(db: DB, inv: InvoiceRow): PaymentRow[] {
  return db
    .prepare(
      "SELECT id, network, address, tx_hash, amount, usd_cents, status, seen_at, confirmations, confirmed_at, aml FROM payments WHERE invoice_id = ? AND testnet = ? ORDER BY seen_at",
    )
    .all(inv.id, inv.testnet) as PaymentRow[];
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** What the shop asked for, when it isn't in USD. */
export const priceOf = (inv: InvoiceRow) => (inv.price && inv.currency && inv.price_rate ? { amount: inv.price, currency: inv.currency, rate: inv.price_rate } : null);

/** Public API shape. Amounts are strings; coin amounts use the coin's own decimals. */
export function invoiceToApi(db: DB, id: string, checkoutBase?: string) {
  const inv = getInvoiceRow(db, id);
  if (!inv) throw new InvoiceError("not_found", "Invoice not found");
  const addresses = addressesOf(db, id);
  const payments = paymentsOf(db, inv);
  const due = dueAddress(addresses, payments);
  const overpaidCents = inv.status === "paid" && due ? Math.max(0, inv.received_cents - due.total_cents) : 0;
  return {
    id: inv.id,
    status: inv.status,
    testnet: inv.testnet === 1,
    amount: formatCents(inv.amount_cents),
    currency: "USD",
    price: priceOf(inv),
    received: formatCents(inv.received_cents),
    overpaid_amount: formatCents(overpaidCents),
    late: inv.late === 1,
    order_id: inv.order_id,
    link_id: inv.link_id,
    description: inv.description,
    metadata: inv.metadata ? (JSON.parse(inv.metadata) as Record<string, unknown>) : null,
    networks: JSON.parse(inv.networks) as NetworkId[],
    ...(checkoutBase ? { checkout_url: `${checkoutBase}/pay/${inv.id}` } : {}),
    success_url: inv.success_url,
    cancel_url: inv.cancel_url,
    created_at: iso(inv.created_at),
    expires_at: iso(inv.expires_at),
    late_until: iso(inv.late_until),
    paid_at: iso(inv.paid_at),
    addresses: addresses.map((a) => ({
      network: a.network,
      address: a.address,
      rate: a.rate,
      network_fee: formatCents(a.network_fee_cents),
      total: formatCents(a.total_cents),
      amount_due: fromUnits(BigInt(a.amount_due), NETWORKS[a.network].decimals),
    })),
    payments: payments.map((p) => ({
      payment_id: p.id,
      network: p.network,
      tx_hash: p.tx_hash,
      amount: fromUnits(BigInt(p.amount), NETWORKS[p.network].decimals),
      value_usd: formatCents(p.usd_cents),
      status: p.status,
      confirmations: p.confirmations,
      seen_at: iso(p.seen_at),
    })),
  };
}

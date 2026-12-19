import { toleranceCents, type Rules } from "./rules.js";

export type InvoiceStatus =
  | "new" // created, customer has not picked a network
  | "pending" // address issued, waiting for money (or for a top-up)
  | "detected" // enough money seen on chain, waiting for confirmations
  | "paid" // overpayment is still paid; the difference is reported as overpaid_amount
  | "underpaid" // timer and late window are over, less than due arrived
  | "expired" // nothing arrived (a late payment can still revive it inside the late window)
  | "review" // held by the AML check until the merchant decides
  | "refunded" // merchant marked a manual refund
  | "cancelled"; // cancelled via API before any money arrived

/** Statuses that never change again on their own. */
export const FINAL_STATUSES: ReadonlySet<InvoiceStatus> = new Set([
  "paid",
  "underpaid",
  "review",
  "refunded",
  "cancelled",
]);

/** Statuses that produce a webhook when entered. */
export const EVENT_STATUSES: ReadonlySet<InvoiceStatus> = new Set([
  "detected",
  "paid",
  "underpaid",
  "expired",
  "review",
  "refunded",
  "cancelled",
]);

export interface PaymentFact {
  usdCents: number;
  status: "detected" | "confirmed" | "dropped";
  /** Chain time the payment first appeared (mempool or block). */
  seenAt: number;
  confirmedAt: number | null;
}

export interface EvalInput {
  status: InvoiceStatus;
  expiresAt: number;
  lateUntil: number;
  /** What the customer owes for the network of the first payment; null while no address was issued. */
  totalCents: number | null;
  payments: PaymentFact[];
  /**
   * Chain time up to which the watchers have seen everything. Deadlines are judged by this,
   * not by the server clock: a server that was down for hours must not expire invoices
   * that were paid in time.
   */
  observedUntil: number;
  rules: Pick<Rules, "underpayTolerance">;
}

export interface EvalResult {
  status: InvoiceStatus;
  receivedCents: number;
  late: boolean;
  paidAt: number | null;
}

export function evaluate(inv: EvalInput): EvalResult {
  const counted = inv.payments.filter((p) => p.status !== "dropped" && p.seenAt <= inv.lateUntil);
  const confirmed = counted.filter((p) => p.status === "confirmed");
  const confirmedCents = sum(confirmed.map((p) => p.usdCents));
  const pendingCents = sum(counted.filter((p) => p.status === "detected").map((p) => p.usdCents));
  const late = counted.some((p) => p.seenAt > inv.expiresAt);
  const base = { receivedCents: confirmedCents, late, paidAt: null as number | null };

  if (FINAL_STATUSES.has(inv.status)) return { ...base, status: inv.status };
  // Closed for good, unless a payment made in time turned up only now (the network wasn't read then).
  if (inv.status === "expired" && inv.observedUntil >= inv.lateUntil && !counted.length) return { ...base, status: "expired" };

  if (inv.totalCents === null) {
    return { ...base, status: inv.observedUntil >= inv.expiresAt ? "expired" : "new" };
  }

  const due = inv.totalCents;
  const enough = due - toleranceCents(due, inv.rules);

  if (confirmedCents >= enough) {
    const paidAt = Math.max(...confirmed.map((p) => p.confirmedAt ?? p.seenAt));
    return { ...base, status: "paid", paidAt };
  }
  if (pendingCents > 0 && confirmedCents + pendingCents >= enough) return { ...base, status: "detected" };

  const anything = confirmedCents + pendingCents > 0;
  if (inv.observedUntil < inv.expiresAt) return { ...base, status: "pending" };
  if (inv.observedUntil < inv.lateUntil) return { ...base, status: anything ? "pending" : "expired" };
  // Late window is over.
  if (pendingCents > 0) return { ...base, status: "pending" }; // let the in-flight payment confirm
  return { ...base, status: confirmedCents > 0 ? "underpaid" : "expired" };
}

function sum(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

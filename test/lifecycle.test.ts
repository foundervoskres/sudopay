import { describe, expect, it } from "vitest";
import { evaluate, type EvalInput, type PaymentFact } from "../src/invoices/lifecycle.js";
import { DEFAULT_RULES } from "../src/invoices/rules.js";

const MIN = 60_000;
const base: EvalInput = {
  status: "pending",
  expiresAt: 30 * MIN,
  lateUntil: 30 * MIN + 24 * 60 * MIN,
  totalCents: 10000,
  payments: [],
  observedUntil: 0,
  rules: DEFAULT_RULES,
};
const pay = (usdCents: number, seenAt: number, status: PaymentFact["status"] = "confirmed"): PaymentFact => ({
  usdCents,
  seenAt,
  status,
  confirmedAt: status === "confirmed" ? seenAt + MIN : null,
});

describe("invoice lifecycle", () => {
  it("stays new until an address is issued, then expires", () => {
    expect(evaluate({ ...base, status: "new", totalCents: null }).status).toBe("new");
    expect(evaluate({ ...base, status: "new", totalCents: null, observedUntil: 31 * MIN }).status).toBe("expired");
  });

  it("goes detected -> paid", () => {
    const detected = evaluate({ ...base, payments: [pay(10000, MIN, "detected")], observedUntil: MIN });
    expect(detected.status).toBe("detected");
    const paid = evaluate({ ...base, payments: [pay(10000, MIN)], observedUntil: 2 * MIN });
    expect(paid).toMatchObject({ status: "paid", receivedCents: 10000, late: false, paidAt: 2 * MIN });
  });

  it("accepts a small underpayment within tolerance (1%, max $1)", () => {
    expect(evaluate({ ...base, payments: [pay(9901, MIN)], observedUntil: MIN }).status).toBe("paid");
    expect(evaluate({ ...base, payments: [pay(9899, MIN)], observedUntil: MIN }).status).toBe("pending");
  });

  it("treats an overpayment as paid and keeps the full amount received", () => {
    const r = evaluate({ ...base, payments: [pay(12000, MIN)], observedUntil: MIN });
    expect(r).toMatchObject({ status: "paid", receivedCents: 12000 });
  });

  it("sums a top-up", () => {
    const r = evaluate({ ...base, payments: [pay(6000, MIN), pay(4000, 5 * MIN)], observedUntil: 6 * MIN });
    expect(r.status).toBe("paid");
  });

  it("expires with nothing paid, and a late payment revives it with the late flag", () => {
    expect(evaluate({ ...base, observedUntil: 31 * MIN }).status).toBe("expired");
    const late = evaluate({ ...base, status: "expired", payments: [pay(10000, 40 * MIN)], observedUntil: 41 * MIN });
    expect(late).toMatchObject({ status: "paid", late: true });
  });

  it("partial payment becomes underpaid only after the late window", () => {
    const partial = [pay(5000, MIN)];
    expect(evaluate({ ...base, payments: partial, observedUntil: 31 * MIN }).status).toBe("pending");
    expect(evaluate({ ...base, payments: partial, observedUntil: base.lateUntil }).status).toBe("underpaid");
  });

  it("ignores payments after the late window and dropped ones", () => {
    const r = evaluate({
      ...base,
      status: "expired",
      payments: [pay(10000, base.lateUntil + 1), pay(10000, MIN, "dropped")],
      observedUntil: base.lateUntil + 2 * MIN,
    });
    expect(r.status).toBe("expired");
  });

  it("a payment made in the late window counts even when the network was read only after it", () => {
    const after = { ...base, status: "expired" as const, observedUntil: base.lateUntil + 60 * MIN };
    expect(evaluate({ ...after, payments: [pay(10000, 40 * MIN)] })).toMatchObject({ status: "paid", late: true });
    expect(evaluate({ ...after, payments: [pay(4000, 40 * MIN)] }).status).toBe("underpaid");
  });

  it("judges deadlines by chain time, not the wall clock", () => {
    // The server was down; chain shows the payment at minute 10, watchers have only reached minute 12.
    const r = evaluate({ ...base, payments: [pay(10000, 10 * MIN, "detected")], observedUntil: 12 * MIN });
    expect(r.status).toBe("detected");
  });

  it("never leaves a final status", () => {
    expect(evaluate({ ...base, status: "refunded", payments: [pay(10000, MIN)], observedUntil: MIN }).status).toBe(
      "refunded",
    );
  });
});

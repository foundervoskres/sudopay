import { beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { amlTick, initialAml, saveAml } from "../src/aml/didit.js";
import { acceptInvoice, createInvoice, getInvoiceRow, recomputeInvoice } from "../src/invoices/service.js";
import { sweepCandidates } from "../src/sweep/common.js";

let db: DB;
const T0 = Date.parse("2026-12-11T12:00:00Z");

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
});

/** An invoice with a TRON address and one confirmed payment from `from`. */
function paidInvoice(from: string): string {
  const inv = createInvoice(db, { amountCents: 1000 }, T0);
  db.prepare(
    `INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at)
     VALUES (?, 'usdt_trc20', ?, 0, '1', 0, 1000, '10000000', ?)`,
  ).run(inv.id, `T${inv.id}`, T0);
  db.prepare(
    `INSERT INTO payments (id, invoice_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status,
       seen_at, confirmations, confirmed_at, created_at, aml)
     VALUES (?, ?, 'usdt_trc20', ?, ?, ?, 0, '10000000', 1000, 'confirmed', ?, 1, ?, ?, ?)`,
  ).run(`p-${inv.id}`, inv.id, `T${inv.id}`, from, `tx-${inv.id}`, T0 + 1000, T0 + 1000, T0 + 1000, initialAml(db));
  recomputeInvoice(db, inv.id, T0 + 2000, T0 + 2000);
  return inv.id;
}

/** One cent more from a risky sender. */
const dirty = (id: string, at: number) =>
  db.prepare(
    `INSERT INTO payments (id, invoice_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml)
     VALUES ('dirty', ?, 'usdt_trc20', ?, 'TDirty', 'dirty', 0, '10000', 1, 'confirmed', ?, 1, ?, ?, NULL)`,
  ).run(id, `T${id}`, at, at, at);

const didit = (score: number, sanctions = false) =>
  (async () => new Response(JSON.stringify({ status: "SCREENED", risk_score: score, sanctions_hit: sanctions }))) as unknown as typeof fetch;

describe("AML via Didit", () => {
  it("is off by default: payments count right away", () => {
    const id = paidInvoice("TClean");
    expect(getInvoiceRow(db, id)!.status).toBe("paid");
  });

  it("holds the payment until the sender is screened, then credits a clean one", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TClean");
    expect(getInvoiceRow(db, id)!.status).toBe("detected");
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(0);
    await amlTick(db, { fetchImpl: didit(12), now: T0 + 3000 });
    expect(getInvoiceRow(db, id)!.status).toBe("paid");
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(1);
  });

  it("puts a risky sender on review, not collected until the merchant accepts", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TDirty");
    await amlTick(db, { fetchImpl: didit(10, true), now: T0 + 3000 });
    expect(getInvoiceRow(db, id)!.status).toBe("review");
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(0);
    acceptInvoice(db, id, T0 + 4000);
    expect(getInvoiceRow(db, id)!.status).toBe("paid");
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(1);
  });

  it("gives Didit an hour from its first failure, however old the payment is", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TSlow");
    const down = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    const start = T0 + 3 * 3_600_000; // a Bitcoin payment waits for its confirmations first
    await amlTick(db, { fetchImpl: down, now: start });
    await amlTick(db, { fetchImpl: down, now: start + 59 * 60_000 });
    expect(getInvoiceRow(db, id)!.status).toBe("detected");
    await amlTick(db, { fetchImpl: down, now: start + 61 * 60_000 });
    expect(getInvoiceRow(db, id)!.status).toBe("review");
  });

  it("nothing leaves the address while one more payment to it is not checked yet", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TClean");
    await amlTick(db, { fetchImpl: didit(1), now: T0 + 3000 });
    const second = (key: string, testnet: number) =>
      db.prepare(
        `INSERT INTO payments (id, invoice_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, created_at, testnet)
         VALUES (?, ?, 'usdt_trc20', ?, 'TDirty', ?, 0, '10000000', 1000, 'detected', ?, 0, ?, ?)`,
      ).run(key, id, `T${id}`, key, T0 + 4000, T0 + 4000, testnet);
    second("test-coins", 1);
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(1);
    second("real", 0);
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(0);
    db.prepare("UPDATE payments SET status = 'dropped' WHERE id = 'real'").run();
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(1);
  });

  it("turned off while a payment waits for its check: the payment counts", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TWaits");
    saveAml(db, { enabled: false });
    await amlTick(db, { now: T0 + 3000 });
    recomputeInvoice(db, id, T0 + 4000, T0 + 4000); // the watchers do it on every pass
    expect(getInvoiceRow(db, id)!.status).toBe("paid");
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(1);
  });

  it("a held payment on top of a paid invoice doesn't tell the shop \"paid\" twice", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TClean");
    await amlTick(db, { fetchImpl: didit(1), now: T0 + 3000 });
    db.prepare(
      `INSERT INTO payments (id, invoice_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml)
       VALUES ('cent', ?, 'usdt_trc20', ?, 'TDirty', 'cent', 0, '10000', 1, 'confirmed', ?, 1, ?, ?, NULL)`,
    ).run(id, `T${id}`, T0 + 4000, T0 + 4000, T0 + 4000);
    await amlTick(db, { fetchImpl: didit(99), now: T0 + 5000 });
    expect(getInvoiceRow(db, id)!.status).toBe("review");
    acceptInvoice(db, id, T0 + 6000);
    expect(getInvoiceRow(db, id)!.status).toBe("paid");
    const types = db.prepare("SELECT type FROM webhook_events ORDER BY rowid").pluck().all() as string[];
    expect(types.filter((t) => t === "invoice.paid")).toHaveLength(1);

    // Held from the start: "paid" is said when the owner accepts.
    const held = paidInvoice("TDirty2");
    await amlTick(db, { fetchImpl: didit(99), now: T0 + 7000 });
    acceptInvoice(db, held, T0 + 8000);
    expect(db.prepare("SELECT COUNT(*) FROM webhook_events WHERE invoice_id = ? AND type = 'invoice.paid'").pluck().get(held)).toBe(1);
  });

  it("an accepted underpayment doesn't let the next risky sender through", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TClean");
    await amlTick(db, { fetchImpl: didit(1), now: T0 + 3000 });
    db.prepare("UPDATE invoices SET status = 'underpaid' WHERE id = ?").run(id);
    acceptInvoice(db, id, T0 + 4000);
    expect(getInvoiceRow(db, id)!.status).toBe("paid");
    dirty(id, T0 + 5000);
    await amlTick(db, { fetchImpl: didit(99), now: T0 + 6000 });
    expect(getInvoiceRow(db, id)!.status).toBe("review");
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(0);
  });

  it("a risky payment after the late window doesn't reopen a paid invoice", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const id = paidInvoice("TClean");
    await amlTick(db, { fetchImpl: didit(1), now: T0 + 3000 });
    const after = getInvoiceRow(db, id)!.late_until + 1;
    dirty(id, after);
    await amlTick(db, { fetchImpl: didit(99), now: after + 1000 });
    expect(getInvoiceRow(db, id)!.status).toBe("paid");
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(0); // held all the same
  });

  it("checks a sender once a day (cache)", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    let calls = 0;
    const counting = (async () => {
      calls++;
      return new Response(JSON.stringify({ status: "SCREENED", risk_score: 5, sanctions_hit: false }));
    }) as unknown as typeof fetch;
    paidInvoice("TSame");
    paidInvoice("TSame");
    await amlTick(db, { fetchImpl: counting, now: T0 + 3000 });
    expect(calls).toBe(1);
  });
});

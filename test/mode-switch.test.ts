import { expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { createInvoice } from "../src/invoices/service.js";
import { createSweep, openSweeps, sweepCandidates } from "../src/sweep/common.js";

it("test coins are never collected with real gas, nor the other way round", () => {
  const db = openDb(":memory:");
  migrate(db);
  const pay = (id: string, testnet: 0 | 1) => {
    const inv = createInvoice(db, { amountCents: 4900 }, 1);
    db.prepare("INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES (?, ?, 'usdt_bep20', 'evm', ?, ?, 1)").run(id, id, id, testnet);
    db.prepare(
      `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml, testnet)
       VALUES (?, ?, 'usdt_bep20', ?, ?, 0, '1', 4900, 'confirmed', 1, 1, 1, 1, 'off', ?)`,
    ).run(id, inv.id, id, id, testnet);
  };
  pay("0xtest", 1);
  pay("0xreal", 0);
  const all = () => [sweepCandidates(db, "usdt_bep20").map((a) => a.address), openSweeps(db, "usdt_bep20").map((s) => s.address)];

  expect(all()).toEqual([["0xreal"], []]);
  setSetting(db, "testnet", true);
  expect(all()).toEqual([["0xtest"], []]);

  for (const address of ["0xtest", "0xreal"]) createSweep(db, { network: "usdt_bep20", address, derivation_index: 0, destination: "0x1", amount: "1", status: "gas" }, 2);
  expect(all()).toEqual([[], ["0xtest"]]);
  setSetting(db, "testnet", false);
  expect(all()).toEqual([[], ["0xreal"]]);
});

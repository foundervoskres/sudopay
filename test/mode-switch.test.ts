import { expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { gasSpentSince, recentGasAverage } from "../src/invoices/network-fee.js";
import { createInvoice } from "../src/invoices/service.js";
import { stuck } from "../src/notify/reports.js";
import { createSweep, openSweeps, sweepCandidates, updateSweep } from "../src/sweep/common.js";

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

  const open = (address: string) => createSweep(db, { network: "usdt_bep20", address, derivation_index: 0, destination: "0x1", amount: "1", status: "gas" }, 2);
  open("0xtest");
  setSetting(db, "testnet", false);
  open("0xreal");
  expect(all()).toEqual([[], ["0xreal"]]);
  setSetting(db, "testnet", true);
  expect(all()).toEqual([[], ["0xtest"]]);

  // Real USDT came to a test address: its test collection neither hides it nor takes it.
  db.prepare("UPDATE sweeps SET status = 'done'").run();
  pay("0xreal-to-test", 0);
  db.prepare("UPDATE payments SET address = '0xtest' WHERE id = '0xreal-to-test'").run();
  open("0xtest");
  setSetting(db, "testnet", false);
  expect(all()).toEqual([["0xtest"], []]);
});

it("the network fee, the costs and the warnings of one mode know nothing of the other", () => {
  const db = openDb(":memory:");
  migrate(db);
  setSetting(db, "testnet", true);
  const sweep = (address: string, status: "done" | "transfer" | "review", gas_spent: string | null = null) => {
    const s = createSweep(db, { network: "usdt_bep20", address, derivation_index: 0, destination: "0x1", amount: String(10n ** 18n), status }, 2);
    updateSweep(db, s.id, { gas_spent, finished_at: 10 }, 10);
  };
  sweep("0xa", "done", "0.2");
  sweep("0xb", "transfer");
  sweep("0xc", "review");
  const seen = () => [recentGasAverage(db, "usdt_bep20"), gasSpentSince(db, 0).length, stuck(db, 3_600_000).length];
  expect(seen()).toEqual(["0.2", 1, 1]);
  setSetting(db, "testnet", false);
  expect(seen()).toEqual([null, 0, 0]);
});

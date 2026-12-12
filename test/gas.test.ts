import { expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { gasSpentSince, networkFee } from "../src/invoices/network-fee.js";
import { lowGas } from "../src/notify/messages.js";
import { createSweep, updateSweep } from "../src/sweep/common.js";
import { collectionsLeft } from "../src/sweep/gas.js";

const trx = (n: number) => BigInt(Math.round(n * 1e6));

it("counts the collections a balance covers, the first one dearer", () => {
  expect(collectionsLeft(trx(1.2828), trx(8.9))).toBe(0);
  expect(collectionsLeft(trx(8.9), trx(8.9))).toBe(1);
  expect(collectionsLeft(trx(50), trx(8.9))).toBe(5);
  expect(collectionsLeft(trx(16.7), trx(8.9), trx(16.8))).toBe(0);
  expect(collectionsLeft(trx(50), trx(8.9), trx(16.8))).toBe(4);
});

it("sums what collections cost in the period, per network", () => {
  const db = openDb(":memory:");
  migrate(db);
  const add = (address: string, gas: string, at: number) => {
    const s = createSweep(db, { network: "usdt_trc20", address, derivation_index: 1, amount: "5000000", destination: "T", status: "gas" }, at);
    updateSweep(db, s.id, { status: "done", gas_spent: gas, finished_at: at }, at);
  };
  add("Told", "99", 1_000);
  add("Ta", "14.1285", 5_000);
  add("Tb", "7.5", 6_000);
  expect(gasSpentSince(db, 2_000)).toEqual([{ network: "usdt_trc20", collections: 2, gas: "21.6285", usd: null }]);
  db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES ('TRX', '0.25', '{}', 1)").run();
  expect(gasSpentSince(db, 2_000)[0]!.usd).toBe("5.40");
});

it("the dear first TRON collection to a wallet doesn't raise the customer's fee", () => {
  const db = openDb(":memory:");
  migrate(db);
  const add = (network: "usdt_trc20" | "usdt_bep20", destination: string, gas: string, at: number) => {
    const s = createSweep(db, { network, address: `a${at}`, derivation_index: at, amount: "5000000", destination, status: "gas" }, at);
    updateSweep(db, s.id, { status: "done", gas_spent: gas, finished_at: at }, at);
  };
  add("usdt_trc20", "T1", "14.1285", 1);
  expect(networkFee(db, "usdt_trc20")).toMatchObject({ gas: "8", source: "start" });
  add("usdt_trc20", "T1", "7.5", 2);
  expect(networkFee(db, "usdt_trc20")).toMatchObject({ gas: "7.5", source: "recent" });
  add("usdt_trc20", "T2", "14.1", 3); // the owner changed the wallet
  expect(networkFee(db, "usdt_trc20").gas).toBe("7.5");
  add("usdt_bep20", "0x1", "0.000004", 4); // BSC has no such surcharge
  expect(networkFee(db, "usdt_bep20").gas).toBe("0.000004");
});

it("the Telegram notice says how many collections are left", () => {
  const d = { network: "usdt_trc20" as const, balance: "20", coin: "TRX", address: "T" };
  expect(lowGas("ru", { ...d, lasts: 2 }).lines).toContain("Хватит примерно на 2 сбора");
  expect(lowGas("en", { ...d, lasts: 0 }).lines).toContain("Not enough for the next collection");
});

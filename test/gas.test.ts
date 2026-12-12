import { expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { gasSpentSince, networkFee } from "../src/invoices/network-fee.js";
import { lowGas } from "../src/notify/messages.js";
import { createSweep, updateSweep } from "../src/sweep/common.js";
import { saveEnergy } from "../src/sweep/energy.js";
import { collectionsLeft, transferCosts, type GasBalance } from "../src/sweep/gas.js";

const trx = (n: number) => BigInt(Math.round(n * 1e6));

it("counts the collections a balance covers, the first one dearer", () => {
  expect(collectionsLeft(trx(1.2828), trx(8.9))).toBe(0);
  expect(collectionsLeft(trx(8.9), trx(8.9))).toBe(1);
  expect(collectionsLeft(trx(50), trx(8.9))).toBe(5);
  expect(collectionsLeft(trx(16.7), trx(8.9), trx(16.8))).toBe(0);
  expect(collectionsLeft(trx(50), trx(8.9), trx(16.8))).toBe(4);
});

it("shows what a collection costs in each case and which one is next", () => {
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES ('TRX', '0.25', '{}', 1)").run();
  const tron: GasBalance = { network: "usdt_trc20", address: "T", coin: "TRX", balance: "20", low: false, lasts: 2, per: "8.9", first: null };
  const bsc: GasBalance = { network: "usdt_bep20", address: "0x", coin: "BNB", balance: "1", low: false, lasts: 99, per: "0.0000034", first: null };
  const next = (list: GasBalance[]) => transferCosts(db, list).filter((c) => c.now).map((c) => c.when);

  expect(transferCosts(db, [tron, bsc])).toEqual([
    { network: "usdt_trc20", when: "holds", coin: "TRX", gas: "7.5", usd: "1.87", need: "8.9", now: true },
    { network: "usdt_trc20", when: "empty", coin: "TRX", gas: "14.1", usd: "3.52", need: "16.8", now: false },
    { network: "usdt_trc20", when: "rent", coin: "TRX", gas: "3", usd: "0.75", need: "2.1", now: false },
    { network: "usdt_bep20", when: "any", coin: "BNB", gas: "0.0000034", usd: null, need: "0.0000034", now: true },
  ]);
  expect(next([{ ...tron, first: "16.8" }])).toEqual(["empty"]);
  saveEnergy(db, { enabled: true, apiKey: "k", apiSecret: "s" });
  expect(next([tron])).toEqual(["rent"]);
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

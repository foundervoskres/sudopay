import { expect, it } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { setSetting } from "../src/db/settings.js";
import { receivedOver, receivedTotals } from "../src/invoices/received.js";
import { createSweep } from "../src/sweep/common.js";

let n = 0;
function pay(db: DB, network: string, amount: string, cents: number, status = "confirmed", testnet?: number) {
  const cols = testnet === undefined ? "" : ", testnet";
  db.prepare(
    `INSERT INTO payments (id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, created_at${cols})
     VALUES (?, ?, 'a', ?, 0, ?, ?, ?, 1, 1${cols ? ", ?" : ""})`,
  ).run(`p${++n}`, network, `t${n}`, amount, cents, status, ...(testnet === undefined ? [] : [testnet]));
}

it("sums confirmed payments per network, real and test money apart", () => {
  const db = openDb(":memory:");
  migrate(db);
  pay(db, "usdt_bep20", "12000000000000000000", 1200);
  pay(db, "usdt_bep20", "990000000000000000", 99);
  pay(db, "usdt_trc20", "5000000", 500);
  pay(db, "usdt_trc20", "7000000", 700, "detected");
  pay(db, "btc", "8493", 826);
  pay(db, "btc", "100000000", 9_000_000, "confirmed", 1);
  const sweep = { network: "usdt_trc20" as const, derivation_index: 1, destination: "T" };
  createSweep(db, { ...sweep, address: "a", amount: "5000000", status: "transfer" });
  createSweep(db, { ...sweep, address: "b", amount: "900000", status: "done" });
  expect(receivedTotals(db)).toEqual([
    { network: "usdt_bep20", amount: expect.stringMatching(/^12\.990*$/), usd: "12.99", payments: 2, on_way: null },
    { network: "usdt_trc20", amount: expect.stringMatching(/^5\.0*$/), usd: "5.00", payments: 1, on_way: expect.stringMatching(/^5\.0*$/) },
    { network: "btc", amount: "0.00008493", usd: "8.26", payments: 1, on_way: null },
  ]);
  setSetting(db, "testnet", true);
  expect(receivedTotals(db)).toMatchObject([{ network: "btc", usd: "90000.00" }]);
});

it("splits the last days by day and compares them with the days before", () => {
  const DAY = 86_400_000;
  const now = 100 * DAY;
  const db = openDb(":memory:");
  migrate(db);
  const at = (days: number) => db.prepare("UPDATE payments SET confirmed_at = ? WHERE id = ?").run(now - days * DAY, `p${n}`);
  pay(db, "usdt_trc20", "5000000", 500);
  at(0.1);
  pay(db, "usdt_trc20", "1000000", 100);
  at(0.9);
  pay(db, "btc", "8493", 826);
  at(6.5);
  pay(db, "btc", "8493", 300);
  at(7.5);
  pay(db, "btc", "8493", 9999);
  at(15);
  pay(db, "usdt_trc20", "5000000", 700, "detected");
  pay(db, "usdt_trc20", "5000000", 700, "confirmed", 1);
  at(0.1);
  expect(receivedOver(db, 7, now)).toEqual({
    days: 7,
    total: "14.26",
    previous: "3.00",
    payments: 3,
    by_day: ["8.26", "0.00", "0.00", "0.00", "0.00", "0.00", "6.00"],
    networks: [
      { network: "usdt_trc20", usd: "6.00", payments: 2 },
      { network: "btc", usd: "8.26", payments: 1 },
    ],
  });
});

it("payments made before the upgrade get the mode the shop is in", () => {
  for (const [testnet, real] of [[true, 0], [false, 1]] as const) {
    const db = openDb(":memory:");
    migrate(db, { migrations: MIGRATIONS.filter((m) => m.version < 6) });
    setSetting(db, "testnet", testnet);
    pay(db, "usdt_trc20", "5000000", 500);
    migrate(db);
    expect(db.prepare("SELECT COUNT(*) AS n FROM payments WHERE testnet = 0").get()).toEqual({ n: real });
    expect(receivedTotals(db)).toHaveLength(1);
  }
});

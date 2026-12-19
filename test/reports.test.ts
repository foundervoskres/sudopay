import { beforeEach, expect, it } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { createInvoice } from "../src/invoices/service.js";
import { saveRules } from "../src/invoices/rules.js";
import { checkSources, checkStuck, dailySummary, stuck } from "../src/notify/reports.js";
import { createSweep, updateSweep } from "../src/sweep/common.js";
import { telegramTick } from "../src/notify/telegram.js";

const MIN = 60_000;
const T0 = Date.parse("2026-12-12T06:00:00Z");
let db: DB;

/** What the bot would send right now. */
async function sent(): Promise<string[]> {
  const out: string[] = [];
  await telegramTick(db, "https://pay.example.com", (async (_url: string, init: RequestInit) => {
    out.push(JSON.parse(String(init.body)).text);
    return new Response(JSON.stringify({ ok: true }));
  }) as typeof fetch);
  return out;
}
const read = (at: number) =>
  db.prepare("INSERT OR REPLACE INTO chain_cursors (network, mode, block, block_time, updated_at) VALUES ('usdt_trc20', 'mainnet', 1, ?, ?)").run(at, at);

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  saveRules(db, { enabledNetworks: ["usdt_trc20"] });
  setSetting(db, "telegram", { botToken: "1:x", botUsername: "b", chatId: 1, linkCode: null, user: { name: "", username: null } });
});

it("reports silent sources once, and their return once", async () => {
  read(T0);
  checkSources(db, T0, T0 + 10 * MIN);
  expect(await sent()).toEqual([]);
  checkSources(db, T0, T0 + 16 * MIN);
  checkSources(db, T0, T0 + 17 * MIN);
  expect(await sent()).toEqual([expect.stringContaining("No connection to TRON")]);
  // Restarted while still silent: no second message, and no false "back".
  checkSources(db, T0 + 18 * MIN, T0 + 18 * MIN);
  expect(await sent()).toEqual([]);
  read(T0 + 19 * MIN);
  checkSources(db, T0 + 18 * MIN, T0 + 19 * MIN);
  checkSources(db, T0 + 18 * MIN, T0 + 20 * MIN);
  expect(await sent()).toEqual([expect.stringContaining("TRON is connected again")]);
});

it("doesn't blame the sources for the time the server was off", async () => {
  read(T0);
  checkSources(db, T0 + 600 * MIN, T0 + 601 * MIN);
  expect(await sent()).toEqual([]);
});

it("tells once a day that USDT has not reached the wallet for half an hour", async () => {
  const s = createSweep(db, { network: "usdt_trc20", address: "TA", derivation_index: 0, destination: "TB", amount: "49000000", status: "gas" }, T0);
  checkStuck(db, T0 + 29 * MIN);
  expect(await sent()).toEqual([]);
  checkStuck(db, T0 + 30 * MIN);
  checkStuck(db, T0 + 40 * MIN);
  expect(await sent()).toEqual([expect.stringContaining("49.00 USDT · TRON has not reached your wallet")]);
  checkStuck(db, T0 + 25 * 60 * MIN);
  expect(await sent()).toHaveLength(1);
  // Left from trying it on test coins: not money.
  db.prepare("INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES ('d', 'u', 'usdt_trc20', 'tron', 'TA', 0, 1)").run();
  const pay = db.prepare("INSERT INTO payments (id, deposit_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, created_at, testnet) VALUES (?, 'd', 'usdt_trc20', 'TA', ?, 0, '1', 4900, 'confirmed', 1, 1, 1, ?)");
  pay.run("p1", "t1", 1);
  expect(stuck(db, T0 + 50 * 60 * MIN)).toEqual([]);
  pay.run("p2", "t2", 0);
  expect(stuck(db, T0 + 50 * 60 * MIN)).toEqual([{ network: "usdt_trc20", payments: 1, amount: "49000000" }]);
  updateSweep(db, s.id, { status: "done" });
  expect(stuck(db, T0 + 50 * 60 * MIN)).toEqual([]);
});

it("sends one summary a day, after 07:00 UTC, and none for a quiet day", async () => {
  dailySummary(db, T0 + 90 * MIN);
  expect(await sent()).toEqual([]);

  const next = T0 + 24 * 60 * MIN;
  const inv = createInvoice(db, { amountCents: 14900 }, next - 60 * MIN);
  db.prepare("UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ?").run(next - 30 * MIN, inv.id);
  const under = createInvoice(db, { amountCents: 5000 }, next - 60 * MIN);
  db.prepare("UPDATE invoices SET status = 'underpaid' WHERE id = ?").run(under.id);
  dailySummary(db, next);
  expect(await sent()).toEqual([]); // 06:00
  dailySummary(db, next + 61 * MIN);
  dailySummary(db, next + 62 * MIN);
  expect(await sent()).toEqual(["🔵 <b>Last 24 hours: $149.00</b>\nInvoices: 1, $149.00\nWaiting for your decision: 1"]);
});

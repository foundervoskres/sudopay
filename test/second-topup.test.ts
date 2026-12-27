import { markCheckoutOpen } from "../src/chain/open-checkouts.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { createSweep, sweepCandidates } from "../src/sweep/common.js";
import { TokenWatcher, TRANSFER_TOPIC } from "../src/chain/watcher.js";
import { Keyring } from "../src/chain/keys.js";
import { depositAddress } from "../src/invoices/deposits.js";
it("a second top-up found in the pass during which the first was collected is collected too", async () => {
  const db = openDb(":memory:"); migrate(db);
  const k = new Keyring("test test test test test test test test test test test junk");
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const T = Date.now();
  const a = depositAddress(db, k, "ann", "usdt_bep20", T - 1e6);
  db.prepare("INSERT INTO chain_cursors (network, mode, block, block_time, updated_at) VALUES ('usdt_bep20','mainnet',99,?,?)").run(T - 1000, T);
  const token = "0x55d398326f99059ff775485246999027b3197955";
  const log = (n: number) => ({ address: token, topics: [TRANSFER_TOPIC, "0x" + "11".repeat(32), "0x" + a.address.slice(2).toLowerCase().padStart(64, "0")], data: "0x" + (5n * 10n ** 18n).toString(16), blockNumber: "0x" + n.toString(16), blockTimestamp: "0x" + Math.floor(T / 1000).toString(16), transactionHash: "0x" + String(n).padStart(64, "0"), logIndex: "0x0" });
  let fin = 100, swept = false;
  const pool = { endpoints: [{ name: "a" }], call: async (m: string, p: any[]) => {
    if (m === "eth_getBlockByNumber") return { result: { number: "0x" + fin.toString(16), timestamp: "0x" + Math.floor(T / 1000).toString(16), hash: "0x1" } };
    if (m === "eth_blockNumber") return { result: "0x" + fin.toString(16) };
    if (m === "eth_getLogs") {
      const from = Number(p[0].fromBlock), to = Number(p[0].toBlock);
      return { result: [100, 101].filter((n) => n >= from && n <= to).map(log) };
    }
  } } as any;
  const w = new TokenWatcher(db, "usdt_bep20", () => {}, pool);
  await w.tick(T); // first payment confirmed
  expect(sweepCandidates(db, "usdt_bep20").length).toBe(1);
  // Next pass begins at T+5s (finalized head is still 100). While it reads, the sweeper collects the first payment
  // at T+6s; block 101 with Ann's second transfer appears at T+7s and is found in the unfinalized tail of the same pass.
  markCheckoutOpen(a.id, T + 5000);
  const call = pool.call;
  pool.call = async (m: string, p: any[]) => {
    if (m === "eth_blockNumber") {
      const s = createSweep(db, { network: "usdt_bep20", address: a.address, derivation_index: 0, amount: String(5n * 10n ** 18n), destination: "0x1", status: "gas" }, T + 6000);
      db.prepare("UPDATE sweeps SET status='done' WHERE id=?").run(s.id);
      vi.setSystemTime(T + 7000);
      return { result: "0x" + (101).toString(16) };
    }
    return call(m, p);
  };
  vi.setSystemTime(T + 5000);
  await w.tick(T + 5000);
  pool.call = call; fin = 101;
  vi.setSystemTime(T + 15000);
  await w.tick(T + 15000);
  expect(db.prepare("SELECT COUNT(*) FROM payments WHERE status = 'confirmed'").pluck().get()).toBe(2);
  expect(sweepCandidates(db, "usdt_bep20")).toHaveLength(1);
});

/**
 * "Check again" on a real stuck collection (status "review" in data-testnet): restarts it and
 * follows it to the end.
 *   npx tsx scripts/testnet/recheck.ts <sweep id>
 */
import { recheckSweep } from "../../src/sweep/common.js";
import { EvmSweeper } from "../../src/sweep/evm.js";
import { TronSweeper } from "../../src/sweep/tron.js";
import { log, setup, until } from "./lib.js";

const { db, keyring } = setup();
const id = process.argv[2] ?? "";
const row = () => db.prepare("SELECT network, status, error, gas_spent FROM sweeps WHERE id = ?").get(id) as { network: string; status: string; error: string | null; gas_spent: string | null };
const sweeper = row().network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log);
log(`before: ${JSON.stringify(row())}`);
recheckSweep(db, id);
await until("collection", async () => {
  await sweeper.advanceOpen();
  if (row().status === "review") throw new Error(`in review again: ${row().error}`);
  return row().status === "done";
});
log(`RECHECK OK: ${JSON.stringify(row())}`);
process.exit(0);

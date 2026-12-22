import type { DB } from "../db/index.js";
import { getRules } from "../invoices/rules.js";
import type { NetworkId } from "../money/networks.js";
import { isTestnet, TOKEN_NETWORKS } from "./chains.js";
import { openCheckouts } from "./open-checkouts.js";
import { ownedAddresses } from "./owned.js";
import { sourcesRev } from "./sources.js";
import { utxoChain } from "./utxo-sources.js";
import { UtxoWatcher } from "./utxo-watcher.js";
import { TokenWatcher } from "./watcher.js";

export const WATCHED_NETWORKS: NetworkId[] = [...TOKEN_NETWORKS, "btc", "ltc"];

const watchers = new Map<string, { watcher: TokenWatcher | UtxoWatcher; lastTry: number; rev: number }>();
const IDLE_POLL_MS = 30_000;

/**
 * One pass over one network: every call while someone is paying, every 30 s otherwise. Each
 * network has its own loop in main.ts, so one with hanging sources holds up only itself.
 */
export async function watchNetwork(db: DB, network: NetworkId, log: (m: string) => void, now = Date.now()): Promise<void> {
  // A network switched off still has addresses customers may pay to.
  if (!getRules(db).enabledNetworks.includes(network) && !ownedAddresses(db, network, now).length) return;
  const testnet = isTestnet(db);
  const key = `${network}:${testnet ? "testnet" : "mainnet"}`;
  const rev = sourcesRev(db, network, testnet);
  let w = watchers.get(key);
  if (!w || w.rev !== rev) {
    if ((network === "btc" || network === "ltc") && !utxoChain(network, testnet)) return;
    const watcher = network === "btc" || network === "ltc" ? new UtxoWatcher(db, network, log) : new TokenWatcher(db, network, log);
    w = { watcher, lastTry: 0, rev };
    watchers.set(key, w);
  }
  const open = db.prepare("SELECT 1 FROM invoices WHERE status IN ('pending', 'detected') AND testnet = ? LIMIT 1").get(Number(testnet)) || openCheckouts(now).length;
  if (!open && now - w.lastTry < IDLE_POLL_MS) return;
  w.lastTry = now; // a failed pass counts too: sources in trouble are not asked more often
  try {
    await w.watcher.tick(now);
  } catch (err) {
    log(`${network}: ${(err as Error).message}`);
  }
}

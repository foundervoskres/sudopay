import type { DB } from "../db/index.js";
import type { NetworkId } from "../money/networks.js";
import { isTestnet, tokenChain } from "./chains.js";
import { utxoChain } from "./utxo-sources.js";

/** Explorer prefix for a transaction hash in the current mode (real money or testnet). */
export function explorerPrefix(db: DB, network: NetworkId): string | null {
  return network === "btc" || network === "ltc" ? (utxoChain(network, isTestnet(db))?.explorerTx ?? null) : tokenChain(db, network).explorerTx;
}

export function explorerUrl(db: DB, network: NetworkId, txHash: string): string | null {
  const prefix = explorerPrefix(db, network);
  return prefix ? `${prefix}${txHash}` : null;
}

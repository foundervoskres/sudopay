import type { DB } from "../db/index.js";
import type { NetworkId } from "../money/networks.js";
import { builtinChain, isTestnet } from "./chains.js";
import { utxoChain } from "./utxo-sources.js";

/** Explorer prefix for a transaction hash, in the current mode unless told otherwise. */
export function explorerPrefix(db: DB, network: NetworkId, testnet = isTestnet(db)): string | null {
  return network === "btc" || network === "ltc" ? (utxoChain(network, testnet)?.explorerTx ?? null) : builtinChain(network, testnet).explorerTx;
}

export function explorerUrl(db: DB, network: NetworkId, txHash: string, testnet: boolean): string | null {
  const prefix = explorerPrefix(db, network, testnet);
  return prefix ? `${prefix}${txHash}` : null;
}

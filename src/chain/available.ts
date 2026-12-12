import type { DB } from "../db/index.js";
import type { NetworkId } from "../money/networks.js";
import { isTestnet } from "./chains.js";
import { getXpubText } from "./merchant-xpub.js";
import { utxoChain } from "./utxo-sources.js";

/** There is a data source for this network in the current mode (LTC has none on testnet). */
export function networkReadable(network: NetworkId, testnet: boolean): boolean {
  return network === "btc" || network === "ltc" ? !!utxoChain(network, testnet) : true;
}

/** Can give out addresses now: readable, and BTC/LTC have the merchant's xpub. */
export function networkAvailable(db: DB, network: NetworkId): boolean {
  if (!networkReadable(network, isTestnet(db))) return false;
  return network === "btc" || network === "ltc" ? !!getXpubText(db, network) : true;
}

export type NetworkId = "usdt_trc20" | "usdt_bep20" | "btc" | "ltc";
export type RateAsset = "BTC" | "LTC" | "TRX" | "BNB";

export interface NetworkInfo {
  id: NetworkId;
  chain: "tron" | "bsc" | "bitcoin" | "litecoin";
  asset: "USDT" | "BTC" | "LTC";
  title: string;
  decimals: number;
  /** null for stablecoins: valued at $1 */
  rateAsset: RateAsset | null;
  /** Coin that pays the sweep gas; null where nothing is swept (BTC, LTC). */
  gasAsset: RateAsset | null;
}

export const NETWORKS: Record<NetworkId, NetworkInfo> = {
  usdt_trc20: { id: "usdt_trc20", chain: "tron", asset: "USDT", title: "USDT · TRON (TRC20)", decimals: 6, rateAsset: null, gasAsset: "TRX" },
  usdt_bep20: { id: "usdt_bep20", chain: "bsc", asset: "USDT", title: "USDT · BNB Chain (BEP20)", decimals: 18, rateAsset: null, gasAsset: "BNB" },
  btc: { id: "btc", chain: "bitcoin", asset: "BTC", title: "Bitcoin", decimals: 8, rateAsset: "BTC", gasAsset: null },
  ltc: { id: "ltc", chain: "litecoin", asset: "LTC", title: "Litecoin", decimals: 8, rateAsset: "LTC", gasAsset: null },
};

export const NETWORK_IDS = Object.keys(NETWORKS) as NetworkId[];

export function isNetworkId(v: string): v is NetworkId {
  return v in NETWORKS;
}

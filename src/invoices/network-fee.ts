import type { DB } from "../db/index.js";
import { centsToUnits, formatCents, fromUnits, toUnits, unitsToCents } from "../money/decimal.js";
import { NETWORKS, type NetworkId, type RateAsset } from "../money/networks.js";
import { isTestnet } from "../chain/chains.js";
import { getRules } from "./rules.js";
import { utxoInputCost } from "../chain/utxo-watcher.js";

/**
 * Network fee = what collecting one payment costs, in the gas coin, × the current rate.
 * It follows both the coin's price (rate) and the real gas price (recent sweeps), so it never
 * needs manual updates.
 */

/** Starting sweep cost in the gas coin, used until the network has sweeps of its own. */
export const START_GAS: Record<NetworkId, string> = {
  usdt_trc20: "8", // TRX: energy burn + bandwidth + address activation
  usdt_bep20: "0.0001", // BNB: gas top-up + token transfer
  btc: "0.0000034", // BTC: one input (~68 vB) at ~5 sat/vB
  ltc: "0.0000068", // LTC: one input at ~10 lit/vB
};

const RECENT_SWEEPS = 20;
const CALC_DECIMALS = 18;

export interface NetworkFee {
  cents: number;
  gas: string;
  gasAsset: RateAsset;
  rate: string | null;
  source: "override" | "recent" | "estimate" | "start";
}

export function gasAssetOf(network: NetworkId): RateAsset {
  return NETWORKS[network].gasAsset ?? NETWORKS[network].rateAsset!;
}

export function networkFee(db: DB, network: NetworkId): NetworkFee {
  const rules = getRules(db);
  const gasAsset = gasAssetOf(network);
  const override = rules.networkFeeOverride[network];
  // USDT: what our sweeps actually cost lately. BTC/LTC: spending one input at today's fee rate.
  const utxo = network === "btc" || network === "ltc";
  const recent = override ? null : utxo ? utxoInputCost(db, network) : recentGasAverage(db, network);
  const gas = override ?? recent ?? START_GAS[network];
  const source = override ? "override" : recent ? (utxo ? "estimate" : "recent") : "start";
  // Last known rate, however old: a stale rate is better than breaking the checkout.
  const row = db.prepare("SELECT usd FROM rates WHERE asset = ?").get(gasAsset) as { usd: string } | undefined;
  const rate = row?.usd ?? null;
  return { cents: rate ? usdCentsUp(gas, rate) : 0, gas, gasAsset, rate, source };
}

/** Fee the customer pays on top, or 0 when the merchant pays it. */
export function customerFeeCents(db: DB, network: NetworkId): number {
  return getRules(db).clientPaysNetworkFee ? networkFee(db, network).cents : 0;
}

function usdCentsUp(coin: string, rate: string): number {
  const units = toUnits(coin, CALC_DECIMALS);
  const down = unitsToCents(units, rate, CALC_DECIMALS);
  return centsToUnits(down, rate, CALC_DECIMALS) < units ? down + 1 : down;
}

/**
 * Average gas actually spent by the last sweeps on this network, in coin; null if none yet.
 * TRON: the first sweep to a wallet is left out. It usually lands on a wallet without USDT and burns
 * almost double, so one such sweep would overcharge every next customer.
 */
export function recentGasAverage(db: DB, network: NetworkId): string | null {
  const rows = db
    .prepare(
      `SELECT gas_spent FROM sweeps s WHERE network = ? AND testnet = ? AND status = 'done' AND gas_spent IS NOT NULL
         AND (network <> 'usdt_trc20' OR EXISTS (SELECT 1 FROM sweeps e WHERE e.network = s.network AND e.testnet = s.testnet
              AND e.destination = s.destination AND e.status = 'done' AND e.finished_at < s.finished_at))
       ORDER BY finished_at DESC LIMIT ?`,
    )
    .all(network, Number(isTestnet(db)), RECENT_SWEEPS) as { gas_spent: string }[];
  if (!rows.length) return null;
  const total = rows.reduce((sum, r) => sum + toUnits(r.gas_spent, CALC_DECIMALS), 0n);
  const avg = total / BigInt(rows.length);
  const s = avg.toString().padStart(CALC_DECIMALS + 1, "0");
  const int = s.slice(0, -CALC_DECIMALS);
  const frac = s.slice(-CALC_DECIMALS).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

export interface GasSpent {
  network: NetworkId;
  collections: number;
  gas: string;
  /** At today's rate; null while there is none. */
  usd: string | null;
}

/** What the collections of the current mode finished since `since` cost, per network: gas and rented energy together. */
export function gasSpentSince(db: DB, since: number): GasSpent[] {
  const rows = db
    .prepare("SELECT network, gas_spent FROM sweeps WHERE testnet = ? AND status = 'done' AND gas_spent IS NOT NULL AND finished_at > ?")
    .all(Number(isTestnet(db)), since) as { network: NetworkId; gas_spent: string }[];
  return [...new Set(rows.map((r) => r.network))].map((network) => {
    const own = rows.filter((r) => r.network === network);
    const units = own.reduce((sum, r) => sum + toUnits(r.gas_spent, CALC_DECIMALS), 0n);
    const rate = db.prepare("SELECT usd FROM rates WHERE asset = ?").get(gasAssetOf(network)) as { usd: string } | undefined;
    return {
      network,
      collections: own.length,
      gas: fromUnits(units, CALC_DECIMALS, 0),
      usd: rate ? formatCents(unitsToCents(units, rate.usd, CALC_DECIMALS)) : null,
    };
  });
}

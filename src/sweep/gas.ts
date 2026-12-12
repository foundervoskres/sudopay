import type { DB } from "../db/index.js";
import type { Keyring } from "../chain/keys.js";
import { isTestnet, TOKEN_NETWORKS } from "../chain/chains.js";
import { getSetting, setSetting } from "../db/settings.js";
import { getRules } from "../invoices/rules.js";
import { fromUnits, toUnits } from "../money/decimal.js";
import { START_GAS, recentGasAverage } from "../invoices/network-fee.js";
import { notify } from "../notify/telegram.js";
import { lowGas as lowGasMessage } from "../notify/messages.js";
import { getCollectAddress } from "./common.js";
import { getEnergy } from "./energy.js";
import { EvmSweeper } from "./evm.js";
import { TronSweeper } from "./tron.js";

/** The gas wallet's balance per USDT network: shown in the admin, warned about when low. */
const GAS = {
  usdt_trc20: { family: "tron", coin: "TRX", decimals: 6 },
  usdt_bep20: { family: "evm", coin: "BNB", decimals: 18 },
} as const;

/**
 * TRX one collection takes from the gas wallet: energy at 100 SUN plus the 20% margin, and 1.1 TRX
 * to activate the address. A transfer takes ~65k energy, or ~131k when the receiving wallet holds
 * no USDT. With rental the address gets only 1 TRX, the energy is paid from the service's balance.
 */
const TRX_PER_COLLECTION = { burn: "8.9", burnToEmpty: "16.8", rent: "2.1" };
/** Warn when the gas wallet covers fewer collections than this. */
const LOW_COLLECTIONS = 3;

/** Collections `balance` covers when the next one costs `first` and the others `per`. */
export function collectionsLeft(balance: bigint, per: bigint, first = per): number {
  return balance < first ? 0 : 1 + Number((balance - first) / per);
}

export interface GasBalance {
  network: keyof typeof GAS;
  address: string;
  coin: string;
  /** In the coin; null when no source answered. */
  balance: string | null;
  low: boolean;
  /** Collections the balance covers, about; null when the balance is unknown. */
  lasts: number | null;
  /** What one collection takes from this wallet, in the coin. */
  per: string;
  /** The next collection costs more: the receiving wallet holds no USDT yet (TRON, no rental). */
  first: string | null;
}
interface Saved {
  testnet: boolean;
  at: number;
  list: GasBalance[];
}

const CACHE_MS = 30_000;
const WARN_EVERY_MS = 24 * 3_600_000;

/** Balances read in the last half a minute are reused, so opening admin pages costs nothing. */
export async function gasBalances(db: DB, keyring: Keyring, now = Date.now()): Promise<GasBalance[]> {
  const testnet = isTestnet(db);
  const saved = getSetting<Saved>(db, "gas_balances");
  const enabled = getRules(db).enabledNetworks;
  const networks = TOKEN_NETWORKS.filter((n) => enabled.includes(n));
  const fresh = saved && saved.testnet === testnet && now - saved.at < CACHE_MS;
  if (fresh && networks.every((n) => saved.list.some((g) => g.network === n))) return saved.list.filter((g) => enabled.includes(g.network));
  const list = await Promise.all(
    networks.map(async (network): Promise<GasBalance> => {
      const g = GAS[network];
      const address = keyring.gas(g.family).address;
      const tron = network === "usdt_trc20" ? new TronSweeper(db, keyring) : null;
      const units = await (tron ? tron.trxBalance(address) : new EvmSweeper(db, keyring).nativeBalance(address)).catch(() => null);
      let per = recentGasAverage(db, network) ?? START_GAS[network];
      let first: string | null = null;
      if (tron) {
        const rent = !!getEnergy(db);
        const collect = getCollectAddress(db, network);
        per = rent ? TRX_PER_COLLECTION.rent : TRX_PER_COLLECTION.burn;
        if (!rent && collect && (await tron.tokenBalance(collect).catch(() => null)) === 0n) first = TRX_PER_COLLECTION.burnToEmpty;
      }
      const lasts = units === null ? null : collectionsLeft(units, toUnits(per, g.decimals), toUnits(first ?? per, g.decimals));
      return { network, address, coin: g.coin, balance: units === null ? null : fromUnits(units, g.decimals, 0), low: lasts !== null && lasts < LOW_COLLECTIONS, lasts, per, first };
    }),
  );
  setSetting(db, "gas_balances", { testnet, at: now, list } satisfies Saved);
  return list;
}

/** Low balances from the last check, for the overview. */
export function lowGas(db: DB): GasBalance[] {
  const saved = getSetting<Saved>(db, "gas_balances");
  const enabled = getRules(db).enabledNetworks;
  return saved?.testnet === isTestnet(db) ? saved.list.filter((g) => g.low && enabled.includes(g.network)) : [];
}

/** Running low: one Telegram message a day per network. */
export async function checkGas(db: DB, keyring: Keyring, now = Date.now()): Promise<void> {
  for (const g of await gasBalances(db, keyring, now)) {
    const key = `low_gas_notified_${g.network}`;
    if (!g.low || now - (getSetting<number>(db, key) ?? 0) < WARN_EVERY_MS) continue;
    setSetting(db, key, now);
    notify(db, lowGasMessage, { network: g.network, balance: g.balance!, coin: g.coin, address: g.address, lasts: g.lasts ?? 0 });
  }
}

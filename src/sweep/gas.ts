import type { DB } from "../db/index.js";
import type { Keyring } from "../chain/keys.js";
import { isTestnet, TOKEN_NETWORKS } from "../chain/chains.js";
import { getSetting, setSetting } from "../db/settings.js";
import { getRules } from "../invoices/rules.js";
import { fromUnits } from "../money/decimal.js";
import { notify, say } from "../notify/telegram.js";
import { EvmSweeper } from "./evm.js";
import { TronSweeper } from "./tron.js";

/** The gas wallet's balance per USDT network: shown in the admin, warned about when low. */
const GAS = {
  usdt_trc20: { family: "tron", coin: "TRX", decimals: 6, min: 30_000_000n },
  usdt_bep20: { family: "evm", coin: "BNB", decimals: 18, min: 2_000_000_000_000_000n },
} as const;

export interface GasBalance {
  network: keyof typeof GAS;
  address: string;
  coin: string;
  /** In the coin; null when no source answered. */
  balance: string | null;
  low: boolean;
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
      const units = await (network === "usdt_trc20" ? new TronSweeper(db, keyring).trxBalance(address) : new EvmSweeper(db, keyring).nativeBalance(address)).catch(() => null);
      return { network, address, coin: g.coin, balance: units === null ? null : fromUnits(units, g.decimals, 0), low: units !== null && units < g.min };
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
    const have = `${g.balance} ${g.coin}`;
    notify(db, "low_gas", say(db, {
      en: `Gas wallet is low: ${have}. Top up ${g.address} or collections will stop.`,
      ru: `Мало газа: ${have}. Пополните ${g.address}, иначе сбор остановится.`,
    }));
  }
}

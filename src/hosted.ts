import type { DB } from "./db/index.js";
import { getOwner } from "./auth/owner.js";
import { isTestnet } from "./chain/chains.js";
import { getSetting, setSetting } from "./db/settings.js";
import { saveRules } from "./invoices/rules.js";
import { stuck, type Stuck } from "./notify/reports.js";
import { HOST_PAYS_GAS, lowGas } from "./sweep/gas.js";

/**
 * A shop that someone hosts for its owner (SUDOPAY_CLOUD_URL). The hosting talks to it only by
 * running `node dist/cli.js hosted '{"paused":false,"pay_before":null}'` in its container: that
 * says whether the shop takes new payments, and answers how the shop is doing.
 */

export interface HostedStatus {
  set_up: boolean;
  /** First real payment worth a dollar or more: the free month counts from it. */
  first_payment_at: number | null;
  stuck: Stuck[];
  /** Size of the database. */
  bytes: number;
  /** The BNB gas wallet, when it is running low. */
  gas: { address: string; balance: string | null } | null;
}

/** What the owner sees on the Subscription page. */
export interface Subscription {
  /** Null until the first real payment: nothing is counted yet. */
  paid_until: number | null;
  /** The free month: never paid for the hosting so far. */
  free: boolean;
  /** Prices in USD: "29". */
  month: string;
  year: string;
}

export function applyHosting(db: DB, order: { paused?: boolean; pay_before?: number | null; subscription?: Subscription }): HostedStatus {
  if (order.subscription) setSetting(db, "subscription", order.subscription);
  if (order.paused !== undefined) setSetting(db, "paused", order.paused);
  if (order.pay_before !== undefined) setSetting(db, "pay_before", order.pay_before);
  const first = db.prepare("SELECT MIN(seen_at) FROM payments WHERE status = 'confirmed' AND testnet = 0 AND usd_cents >= 100").pluck().get() as number | null;
  const gas = isTestnet(db) ? undefined : lowGas(db).find((g) => g.network === "usdt_bep20");
  return { set_up: !!getOwner(db), first_payment_at: first, stuck: isTestnet(db) ? [] : stuck(db), bytes: (db.pragma("page_count", { simple: true }) as number) * (db.pragma("page_size", { simple: true }) as number), gas: gas ? { address: gas.address, balance: gas.balance } : null };
}

/**
 * The hosting pays the BNB gas, so BNB Chain works at once. TRON needs the owner's own TRX and costs
 * dollars per payment: off until they turn it on, and then the customer pays that fee.
 */
export function hostedDefaults(db: DB): void {
  setSetting(db, HOST_PAYS_GAS, true);
  if (getSetting(db, "rules")) return;
  saveRules(db, { enabledNetworks: ["usdt_bep20", "btc", "ltc"], clientPaysNetworkFee: true, networkFeeOverride: { usdt_bep20: "0", btc: "0", ltc: "0" } });
}

/** On the owner's own server nobody else can pause the shop, even if it was paused when the backup was made. */
export function releaseFromHosting(db: DB): void {
  if (getSetting(db, HOST_PAYS_GAS)) setSetting(db, HOST_PAYS_GAS, false);
  if (getSetting(db, "paused")) setSetting(db, "paused", false);
  if (getSetting(db, "pay_before")) setSetting(db, "pay_before", null);
}

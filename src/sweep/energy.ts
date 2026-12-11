import crypto from "node:crypto";
import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { isTestnet } from "../chain/chains.js";

/**
 * Optional TRON energy rental (CatFee, the merchant's own account with a prepaid balance).
 * Off by default: the transfer then burns TRX for energy. When on, energy is rented for an
 * hour before each USDT transfer, but only if it is cheaper than burning and under the cap.
 * Any failure falls back to burning.
 */

export interface EnergySettings {
  enabled: boolean;
  apiKey: string;
  apiSecret: string;
  /** Most TRX to pay for one rental. */
  maxTrx: string;
}

const HOST = { mainnet: "https://api.catfee.io", testnet: "https://nile.catfee.io" };
/** CatFee's smallest order. */
export const MIN_RENT = 65_000;

export function getEnergy(db: DB): EnergySettings | null {
  const s = getSetting<EnergySettings>(db, "energy_rental");
  return s?.enabled && s.apiKey && s.apiSecret ? s : null;
}

export function saveEnergy(db: DB, patch: Partial<EnergySettings>): EnergySettings {
  const cur = getSetting<EnergySettings>(db, "energy_rental") ?? { enabled: false, apiKey: "", apiSecret: "", maxTrx: "5" };
  const next = { ...cur, ...patch };
  setSetting(db, "energy_rental", next);
  return next;
}

/** Energy to order: the estimate + 2%, at least the provider's minimum. */
export function rentAmount(energyNeeded: number): number {
  return Math.max(MIN_RENT, Math.ceil(energyNeeded * 1.02));
}

export type OrderState = "pending" | "delivered" | "failed";

export class CatFee {
  private readonly host: string;

  constructor(
    db: DB,
    private readonly s: EnergySettings,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.host = isTestnet(db) ? HOST.testnet : HOST.mainnet;
  }

  /** Price of `quantity` energy for 1 hour, SUN. */
  async quoteSun(quantity: number): Promise<bigint> {
    const data = await this.req<number | string>("GET", `/v1/estimate?quantity=${quantity}&duration=1h`);
    return BigInt(data);
  }

  /** Places (or, with the same client id, finds) an order. Returns the provider's order id. */
  async order(quantity: number, receiver: string, clientId: string): Promise<{ id: string; paidSun: bigint }> {
    const q = new URLSearchParams({ quantity: String(quantity), receiver, duration: "1h", client_order_id: clientId, activate: "false" });
    const d = await this.req<{ id: string; pay_amount_sun?: number | string }>("POST", `/v1/order?${q}`);
    return { id: String(d.id), paidSun: BigInt(d.pay_amount_sun ?? 0) };
  }

  async state(id: string): Promise<{ state: OrderState; detail: string }> {
    const d = await this.req<{ status?: string; confirm_status?: string }>("GET", `/v1/order/${encodeURIComponent(id)}`);
    const detail = `${d.status ?? "?"}/${d.confirm_status ?? "?"}`;
    if (d.confirm_status === "DELEGATION_CONFIRMED") return { state: "delivered", detail };
    if (["PAYMENT_SUCCESS", "DELEGATE_SUCCESS"].includes(d.status ?? "") && d.confirm_status === "UNCONFIRMED") {
      return { state: "pending", detail };
    }
    return { state: "failed", detail };
  }

  async balanceSun(): Promise<bigint> {
    const d = await this.req<{ balance?: number | string }>("GET", "/v1/account");
    return BigInt(d.balance ?? 0);
  }

  private async req<T>(method: "GET" | "POST", pathAndQuery: string): Promise<T> {
    const ts = new Date().toISOString();
    const sign = crypto.createHmac("sha256", this.s.apiSecret).update(ts + method + pathAndQuery).digest("base64");
    const res = await this.fetchImpl(this.host + pathAndQuery, {
      method,
      headers: {
        "content-type": "application/json",
        "CF-ACCESS-KEY": this.s.apiKey,
        "CF-ACCESS-SIGN": sign,
        "CF-ACCESS-TIMESTAMP": ts,
      },
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; data?: T };
    if (!res.ok || body.code !== 0) throw new Error(`CatFee ${pathAndQuery.split("?")[0]}: ${body.msg ?? `HTTP ${res.status}`}`);
    return body.data as T;
  }
}

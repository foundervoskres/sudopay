import crypto from "node:crypto";
import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { isTestnet } from "../chain/chains.js";
import { toUnits } from "../money/decimal.js";

/**
 * Optional TRON energy rental from the merchant's own account with a prepaid TRX balance:
 * CatFee (catfee.io, also has a Nile host) or TronPool (tronpoolenergy.com, mainnet only).
 * Off by default: the transfer then burns TRX for energy. When on, energy is rented for an hour
 * before each USDT transfer, but only if it is cheaper than burning and under the cap. Any
 * failure falls back to burning.
 */

export type EnergyProviderId = "catfee" | "tronpool";
export const ENERGY_PROVIDERS: EnergyProviderId[] = ["catfee", "tronpool"];

export interface EnergySettings {
  enabled: boolean;
  /** Missing in settings saved before TronPool was added: CatFee. */
  provider?: EnergyProviderId;
  apiKey: string;
  apiSecret: string;
  /** Most TRX to pay for one rental. */
  maxTrx: string;
}

export interface EnergyProvider {
  /** Price of `quantity` energy for 1 hour delivered to `receiver`, SUN. */
  quoteSun(quantity: number, receiver: string): Promise<bigint>;
  /** Places an order (`clientId` makes a retry safe where the provider supports it). */
  order(quantity: number, receiver: string, clientId: string): Promise<{ id: string; paidSun: bigint }>;
  balanceSun(): Promise<bigint>;
}

/** Smallest order across providers (CatFee 65k, TronPool 50k). */
export const MIN_RENT = 65_000;

export function providerOf(s: EnergySettings): EnergyProviderId {
  return s.provider ?? "catfee";
}

/** Whether a provider can be used on this server (TronPool has no testnet). */
export function providerAvailable(db: DB, id: EnergyProviderId): boolean {
  return id === "catfee" || !isTestnet(db);
}

/** Rental settings when rental can be used: turned on, keys present, provider works here. */
export function getEnergy(db: DB): EnergySettings | null {
  const s = getSetting<EnergySettings>(db, "energy_rental");
  return s?.enabled && s.apiKey && s.apiSecret && providerAvailable(db, providerOf(s)) ? s : null;
}

export function energyProvider(db: DB, s: EnergySettings, fetchImpl: typeof fetch = fetch): EnergyProvider {
  return providerOf(s) === "tronpool" ? new TronPool(s, fetchImpl) : new CatFee(db, s, fetchImpl);
}

export function saveEnergy(db: DB, patch: Partial<EnergySettings>): EnergySettings {
  const cur = getSetting<EnergySettings>(db, "energy_rental") ?? { enabled: false, provider: "catfee", apiKey: "", apiSecret: "", maxTrx: "5" };
  const next = { ...cur, ...patch };
  setSetting(db, "energy_rental", next);
  return next;
}

/** Energy to order: the estimate + 5%, at least the provider's minimum. */
export function rentAmount(energyNeeded: number): number {
  return Math.max(MIN_RENT, Math.ceil(energyNeeded * 1.05));
}

/** TRX as a decimal string (or number) → SUN. */
function trxToSun(v: unknown): bigint {
  const s = String(v ?? "");
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`TronPool: bad amount ${JSON.stringify(v)}`);
  const [i, f = ""] = s.split(".");
  return toUnits(`${i}.${f.slice(0, 6)}`.replace(/\.$/, ""), 6);
}

const TRONPOOL_HOST = "https://bot.tron-pool.com";

export class TronPool implements EnergyProvider {
  constructor(
    private readonly s: EnergySettings,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Price of `quantity` energy for 1 hour delivered to `receiver`, SUN. */
  async quoteSun(quantity: number, receiver: string): Promise<bigint> {
    const d = await this.req("GET", "/public/api/v1/team-energy/rent/calculate-energy-rent", {
      address: receiver,
      amount: String(quantity),
      period: "1h",
      rentBandwidth: "false",
    });
    // Our receiving addresses are already active: never pay for activation or bandwidth.
    if (trxToSun(d.activationPrice ?? 0) > 0n || trxToSun(d.bandwidthRentPrice ?? 0) > 0n) {
      throw new Error("TronPool quote includes activation or bandwidth");
    }
    return trxToSun(d.totalPrice);
  }

  /** Places an order. Returns the provider's order id and the TRX it charged. */
  async order(quantity: number, receiver: string, _clientId?: string): Promise<{ id: string; paidSun: bigint }> {
    const d = await this.req("POST", "/public/api/v1/team-energy/rent/energy", {}, {
      address: receiver,
      amount: quantity,
      period: "1h",
      rentBandwidth: false,
    });
    const o = d.energyOrder as { id?: string; priceInTrx?: unknown; address?: string } | undefined;
    if (!o?.id) throw new Error("TronPool: no order in the response");
    if (o.address && o.address !== receiver) throw new Error("TronPool: order is for another address");
    return { id: String(o.id), paidSun: trxToSun(o.priceInTrx ?? 0) };
  }

  async balanceSun(): Promise<bigint> {
    return trxToSun((await this.req("GET", "/public/api/v1/users/balance")).balance);
  }

  private async req(
    method: "GET" | "POST",
    path: string,
    query: Record<string, string> = {},
    payload?: unknown,
  ): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams(Object.entries(query).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))).toString();
    const ts = Math.floor(Date.now() / 1000).toString();
    const nonce = crypto.randomUUID();
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
    const sign = crypto.createHmac("sha256", this.s.apiSecret).update([method, path, qs, ts, nonce, bodyHash].join("\n")).digest("hex");
    const res = await this.fetchImpl(TRONPOOL_HOST + path + (qs ? `?${qs}` : ""), {
      method,
      ...(payload === undefined ? {} : { body }),
      redirect: "error",
      headers: {
        accept: "application/json",
        ...(payload === undefined ? {} : { "content-type": "application/json" }),
        "X-API-Key": this.s.apiKey,
        "X-Timestamp": ts,
        "X-Nonce": nonce,
        "X-Signature": sign,
      },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!res.ok || !data || typeof data !== "object") {
      const msg = (data as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
      throw new Error(`TronPool ${path}: ${msg}`);
    }
    return data as Record<string, unknown>;
  }
}

const CATFEE_HOST = { mainnet: "https://api.catfee.io", testnet: "https://nile.catfee.io" };

export class CatFee implements EnergyProvider {
  private readonly host: string;

  constructor(
    db: DB,
    private readonly s: EnergySettings,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.host = isTestnet(db) ? CATFEE_HOST.testnet : CATFEE_HOST.mainnet;
  }

  /** Price of `quantity` energy for 1 hour, SUN. */
  async quoteSun(quantity: number, _receiver?: string): Promise<bigint> {
    const data = await this.req<number | string>("GET", `/v1/estimate?quantity=${quantity}&duration=1h`);
    return BigInt(data);
  }

  /** Places (or, with the same client id, finds) an order. Returns the provider's order id. */
  async order(quantity: number, receiver: string, clientId: string): Promise<{ id: string; paidSun: bigint }> {
    const q = new URLSearchParams({ quantity: String(quantity), receiver, duration: "1h", client_order_id: clientId, activate: "false" });
    const d = await this.req<{ id: string; pay_amount_sun?: number | string }>("POST", `/v1/order?${q}`);
    return { id: String(d.id), paidSun: BigInt(d.pay_amount_sun ?? 0) };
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

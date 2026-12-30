// Public checkout API (src/http/checkout.ts). No auth: the invoice id is the capability.

export type Status =
  | "new"
  | "pending"
  | "detected"
  | "paid"
  | "underpaid"
  | "expired"
  | "review"
  | "refunded"
  | "cancelled";

export interface Shop {
  name: string;
  color: string | null;
  logo: string | null;
  /** null: by the customer's browser. */
  language: "en" | "ru" | null;
  support: string | null;
  /** Test mode: only testnet coins count. */
  testnet?: boolean;
  bitpontFunding?: boolean;
}

export interface NetworkOffer {
  id: string;
  title: string;
  asset: string;
  /** USD the customer pays on top for this network; "0.00" when the shop pays it. */
  network_fee: string;
}

export interface Address {
  network: string;
  address: string;
  network_fee: string;
  /** USD incl. network fee. */
  total: string;
  /** Coin units of the network's asset. */
  amount_due: string;
}

export interface Payment {
  network: string;
  /** Coin units. */
  amount: string;
  value_usd: string;
  status: "detected" | "confirmed";
  /** BTC/LTC: blocks so far / needed; null on USDT networks (they wait for finality). */
  confirmations: number | null;
  confirmations_required: number | null;
  /** When the network first saw the transfer. */
  seen_at: string;
  tx_hash: string;
  explorer_url: string | null;
}

export interface Invoice {
  id: string;
  shop: Shop;
  order_id: string | null;
  status: Status;
  amount: string;
  currency: string;
  /** What the shop asked for, when it isn't in USD. */
  price: { amount: string; currency: string } | null;
  received: string;
  overpaid_amount: string;
  late: boolean;
  description: string | null;
  expires_at: string;
  late_until: string;
  created_at: string;
  paid_at: string | null;
  success_url: string | null;
  cancel_url: string | null;
  networks: NetworkOffer[];
  addresses: Address[];
  payments: Payment[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, cache: "no-store", headers: { accept: "application/json", ...init?.headers } });
  const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  if (!res.ok) {
    const err = body?.error ? body.error : { code: "http_" + res.status, message: res.statusText };
    throw new ApiError(res.status, err.code, err.message);
  }
  return body as T;
}

export const getInvoice = (id: string) => call<Invoice>(`/api/pay/${encodeURIComponent(id)}`);

const postJson = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const chooseNetwork = (id: string, network: string) => call<Invoice>(`/api/pay/${encodeURIComponent(id)}/network`, postJson({ network }));

// ---- payment links (/l/:slug) ------------------------------------------------------

export interface PayLink {
  shop: Shop;
  title: string;
  /** null: the customer types the amount. */
  amount: string | null;
  currency: string;
  min_amount: string;
}

export const getLink = (slug: string) => call<PayLink>(`/api/link/${encodeURIComponent(slug)}`);
export const payLink = (slug: string, amount?: string) => call<{ invoice_id: string }>(`/api/link/${encodeURIComponent(slug)}`, postJson(amount ? { amount } : {}));

// ---- a customer's permanent address (/d/:id) ---------------------------------------

export interface DepositPage {
  shop: Shop;
  network: { id: string; title: string; asset: string };
  address: string;
  min_amount: string;
  network_fee: string;
  deposits: {
    amount: string;
    /** USD, once it's credited. */
    credited: string | null;
    status: "detected" | "credited" | "review" | "rejected" | "dropped";
    seen_at: string;
    tx_hash: string;
    explorer_url: string | null;
  }[];
}

export const getDeposit = (id: string) => call<DepositPage>(`/api/deposit/${encodeURIComponent(id)}`);

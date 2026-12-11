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
  language: "en" | "ru";
  support: string | null;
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

async function call(url: string, init?: RequestInit): Promise<Invoice> {
  const res = await fetch(url, { ...init, cache: "no-store", headers: { accept: "application/json", ...init?.headers } });
  const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | Invoice | null;
  if (!res.ok) {
    const err = body && "error" in body && body.error ? body.error : { code: "http_" + res.status, message: res.statusText };
    throw new ApiError(res.status, err.code, err.message);
  }
  return body as Invoice;
}

export const getInvoice = (id: string) => call(`/api/pay/${encodeURIComponent(id)}`);

export const chooseNetwork = (id: string, network: string) =>
  call(`/api/pay/${encodeURIComponent(id)}/network`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ network }),
  });

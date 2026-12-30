// Owner API (src/http/app.ts, src/http/admin.ts). Session cookie; JSON in and out.

export type NetworkId = "usdt_trc20" | "usdt_bep20" | "btc" | "ltc";
export type InvoiceStatus = "new" | "pending" | "detected" | "paid" | "underpaid" | "expired" | "review" | "refunded" | "cancelled";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Fired when the session is gone; the root sends the owner to /login. */
export const UNAUTHORIZED_EVENT = "sudopay:unauthorized";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "offline", "No connection to the server");
  }
  const data = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  if (!res.ok) {
    const err = data?.error ?? { code: `http_${res.status}`, message: res.statusText };
    if (res.status === 401 && err.code === "unauthorized") window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(res.status, err.code, err.message);
  }
  return data as T;
}

const get = <T>(url: string) => call<T>("GET", url);
const post = <T>(url: string, body: unknown = {}) => call<T>("POST", url, body);
const put = <T>(url: string, body: unknown) => call<T>("PUT", url, body);
const del = <T>(url: string) => call<T>("DELETE", url);

/** Dangerous actions: the 2FA code when 2FA is on, the password otherwise. */
export interface Reauth {
  password?: string;
  code?: string;
}

// ---- types ----------------------------------------------------------------------

export interface Checklist {
  telegram: boolean;
  backup_file: boolean;
  backup_key: boolean;
  two_fa: boolean;
  domain: boolean;
  shop: boolean;
  collect_addresses: boolean;
  payment: boolean;
}

export type Attention =
  | { kind: "sweep_review"; id: string; network: NetworkId; address: string; error: string | null; tx_hash: string | null }
  | { kind: "invoice_review" | "invoice_underpaid"; id: string }
  | { kind: "payment_without_invoice"; id: string; network: NetworkId; address: string; amount: string; tx_hash: string; invoice_id: string }
  | { kind: "deposit_review"; id: string; network: NetworkId; address: string; amount: string; tx_hash: string; customer_id: string }
  | ({ kind: "low_gas" } & GasBalance)
  | { kind: "chain_gap"; index: number; network: string; from: number; to: number; invoices: string[]; at: number };

export interface GasBalance {
  network: NetworkId;
  address: string;
  coin: string;
  /** null: no source answered. */
  balance: string | null;
  low: boolean;
  /** Collections the balance covers, about. */
  lasts: number | null;
  /** What one collection takes from this wallet, in the coin. */
  per: string;
  /** The next one costs this much: the receiving wallet holds no USDT yet. */
  first: string | null;
}

/** What one transfer to the owner costs in each case. */
export interface TransferCost {
  network: NetworkId;
  when: "any" | "holds" | "empty" | "rent";
  coin: string;
  gas: string;
  /** null: no rate, or test coins. */
  usd: string | null;
  /** What the gas wallet must hold for it. */
  need: string;
  /** The next transfer costs this. */
  now: boolean;
}

export interface PayLink {
  id: string;
  slug: string;
  url: string;
  title: string;
  /** null: the customer types the amount. */
  amount: string | null;
  currency: string;
  success_url: string | null;
  active: boolean;
  paid_count: number;
  paid_total: string;
  created_at: string;
}

export type DepositStatus = "detected" | "credited" | "review" | "rejected" | "dropped";
export interface Deposit {
  payment_id: string;
  testnet: boolean;
  customer_id: string;
  network: NetworkId;
  address: string;
  tx_hash: string;
  amount: string;
  value_usd: string;
  network_fee: string;
  credited: string | null;
  status: DepositStatus;
  seen_at: string;
}
export interface DepositAddress {
  id: string;
  testnet: boolean;
  customer_id: string;
  network: NetworkId;
  address: string;
  url: string;
  min_amount: string;
  network_fee: string;
  created_at: string;
}

export interface Overview {
  testnet: boolean;
  /** The public live demo: 2FA can't be turned on there. */
  demo?: boolean;
  /** Hosted and not paid for: no new payments. */
  paused: boolean;
  /** Hosted: pay by this time (ms); null when there is nothing to remind of. */
  pay_before: number | null;
  /** Hosted: null until the hosting has told, a few minutes after the start. Times in ms, prices in USD. */
  subscription: { paid_until: number | null; free: boolean; month: string; year: string } | null;
  /** A newer release is out; null on a hosted shop. */
  update: { version: string; url: string } | null;
  checklist: Checklist;
  /** Where the backup goes every day. */
  backup_daily: "telegram" | "r2" | null;
  /** The hosting's own shop, where the others pay for it. */
  cashier?: boolean;
  /** The shop is copied off the server by itself: nothing to set up. */
  backed_up: boolean;
  /** The owner chose to go without 2FA. */
  two_fa_skipped: boolean;
  attention: Attention[];
  counts: { paid_today: number; open: number };
  volume_today: string;
}

/** Money that came in over the last `days`, with the same stretch before it. */
export interface ReceivedOver {
  days: number;
  total: string;
  previous: string;
  payments: number;
  by_day: string[];
  networks: { network: NetworkId; usd: string; payments: number }[];
}

export interface InvoiceAddress {
  network: NetworkId;
  address: string;
  rate: string | null;
  network_fee: string;
  total: string;
  amount_due: string;
}

export interface InvoicePayment {
  payment_id: string;
  network: NetworkId;
  tx_hash: string;
  amount: string;
  value_usd: string;
  status: "detected" | "confirmed" | "dropped";
  confirmations: number;
  seen_at: string;
}

export interface Invoice {
  id: string;
  status: InvoiceStatus;
  /** Made in test mode: paid with test coins only. */
  testnet: boolean;
  amount: string;
  currency: string;
  /** What was asked for, when it isn't in USD; `rate` is USD for one unit. */
  price: { amount: string; currency: string; rate: string } | null;
  received: string;
  overpaid_amount: string;
  late: boolean;
  order_id: string | null;
  link_id: string | null;
  description: string | null;
  metadata: Record<string, unknown> | null;
  networks: NetworkId[];
  checkout_url: string;
  success_url: string | null;
  cancel_url: string | null;
  created_at: string;
  expires_at: string;
  /** A payment that comes later no longer counts. */
  late_until: string;
  paid_at: string | null;
  addresses: InvoiceAddress[];
  payments: InvoicePayment[];
}

export interface Rules {
  enabledNetworks: NetworkId[];
  timerMinutes: number;
  lateWindowHours: number;
  underpayTolerance: { percent: number; maxCents: number };
  minAmountCents: Record<NetworkId, number>;
  clientPaysNetworkFee: boolean;
  networkFeeOverride: Partial<Record<NetworkId, string>>;
  sweepMinCents: Partial<Record<NetworkId, number>>;
  confirmations: Partial<Record<NetworkId, number>>;
}

export interface RulesResponse {
  rules: Rules;
  network_fees: Partial<Record<NetworkId, { usd: string; gas: string; gas_asset: string; rate: string | null; source: string }>>;
  sweep_thresholds: Partial<Record<NetworkId, string>>;
}

export interface Rate {
  asset: string;
  usd: string;
  /** The price on each exchange that answered. */
  sources: Record<string, string>;
  asked: string[];
  updated_at: string;
}

export interface Networks {
  testnet: boolean;
  enabled: NetworkId[];
  available: { id: NetworkId; title: string; released: boolean; ready: boolean }[];
  /** How far each network has been read, ms. */
  read: Partial<Record<NetworkId, { block_time: number; updated_at: number }>>;
  rates: Rate[];
  tokens: Partial<Record<NetworkId, string>>;
  explorer_tx: Partial<Record<NetworkId, string | null>>;
  gas: { tron: string; evm: string };
}

/** A blockchain source of a network, in the order they are asked. */
export interface Source {
  name: string;
  custom: boolean;
  on: boolean;
  /** Without the key in it. */
  address: string;
  key: string | null;
  /** Days of transfers it keeps; null: all of them. */
  history_days: number | null;
  /** TRON only: can it send transactions. */
  sends?: boolean;
  requests: number;
  errors: number;
  last_error: { what: string; at: number } | null;
}
export interface SourcesOf {
  network: NetworkId;
  min_on: number;
  /** Differs from the built-in list. */
  changed: boolean;
  sources: Source[];
}
export interface SourcePing {
  ok: boolean;
  ms: number;
  height: number | null;
  behind: boolean;
}
export type SourceCheckId = "network" | "fresh" | "transfers" | "range" | "receipt" | "blocks" | "mempool" | "history" | "send";
export interface SourceCheck {
  id: SourceCheckId;
  state: "ok" | "warn" | "fail";
  days?: number;
}

export interface Sweep {
  id: string;
  network: NetworkId;
  address: string;
  destination: string;
  amount: string;
  status: "gas" | "transfer" | "done" | "skipped" | "review";
  gas_tx: string | null;
  transfer_tx: string | null;
  gas_spent: string | null;
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

export interface Wallet {
  collect: Partial<Record<NetworkId, string | null>>;
  gas: { tron: string; evm: string };
  xpubs: { btc: { xpub: string; type: string } | null; ltc: { xpub: string; type: string } | null };
  /** How many transfers the log holds. */
  sweeps: { total: number; review: number; open: number };
  /** Last 30 days. */
  spent: { network: NetworkId; collections: number; gas: string; usd: string | null }[];
  /** All time; only networks that had payments. */
  received: { network: NetworkId; amount: string; usd: string; payments: number; on_way: string | null }[];
}

export interface Shop {
  name?: string;
  color?: string;
  logo?: string;
  language?: "auto" | "en" | "ru";
  support?: string;
  bitpontFunding?: boolean;
}

export interface Aml {
  enabled: boolean;
  has_key: boolean;
  threshold: number;
}

export type EnergyProvider = "catfee" | "tronpool";
export interface Energy {
  provider: EnergyProvider;
  providers: { id: EnergyProvider; available: boolean }[];
  enabled: boolean;
  has_key: boolean;
  max_trx: string;
  balance_trx?: string | null;
}

export interface Backup {
  /** The shop is copied off the server by itself. */
  backed_up: boolean;
  /** When the owner last took the file away; null: never. */
  downloaded_at: number | null;
  key_confirmed: boolean;
  /** About how many bytes the file weighs now; null: no copy to judge by yet. */
  size: number | null;
  /** The same file sent to the linked chat once a day. */
  telegram: { max_size: number; linked: boolean; on: boolean; last_at: number | null; error: { code: "no_key" | "too_big" | "telegram"; text: string | null } | null };
  /** The same file sent to the owner's Cloudflare R2 bucket once a day. */
  r2: { on: boolean; url: string | null; folder: string | null; keep_days: number; last_at: number | null; error: { code: "no_key" | "r2"; text: string | null } | null };
  auto: { last_at: number | null; keep: number };
}

export type Telegram =
  | { connected: false }
  | { connected: true; bot: string; linked: boolean; chat_id: number | null; name: string | null; username: string | null; lang: "en" | "ru" };

export interface WebhookEvent {
  id: string;
  invoice_id: string | null;
  type: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  created_at: number;
  delivered_at: number | null;
}

export interface Webhooks {
  url: string | null;
  secret: string;
}

// ---- calls ----------------------------------------------------------------------

/** One page of a long list; `next` goes into `before` of the next call. */
export interface PageOf<T> {
  data: T[];
  next: string | null;
}
const getPage = <T,>(url: string, q: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  return get<PageOf<T>>(`${url}?${p}`);
};

export const api = {
  setupNeeded: () => get<{ needed: boolean; demo?: boolean; cloud_url?: string }>("/api/setup"),
  demoLogin: () => post<{ ok: true }>("/api/demo/login"),
  setup: (b: { code: string; username: string; password: string }) => post<{ ok: true }>("/api/setup", b),
  restore: (b: { code: string; password: string; file: string }) => post<{ ok: true; restarting: boolean }>("/api/setup/restore", b),
  login: (b: { username: string; password: string; code?: string }) => post<{ ok: true }>("/api/login", b),
  logout: () => post<{ ok: true }>("/api/logout"),
  me: () => get<{ username: string }>("/api/me"),
  rotateApiKey: () => post<{ api_key: string }>("/api/admin/api-key"),

  overview: () => get<Overview>("/api/admin/overview"),

  sources: () => get<{ testnet: boolean; counting_since: number; networks: SourcesOf[] }>("/api/admin/sources"),
  pingSources: () => get<{ networks: Partial<Record<NetworkId, Record<string, SourcePing>>> }>("/api/admin/sources/ping"),
  checkSource: (b: { network: NetworkId; url: string; key?: string }) => post<{ ok: boolean; checks: SourceCheck[] }>("/api/admin/sources/check", b),
  addSource: (b: { network: NetworkId; url: string; key?: string; first: boolean } & Reauth) => post<SourcesOf>("/api/admin/sources", b),
  saveSources: (n: NetworkId, b: Reauth & ({ reset: true } | { sources: { name: string; on: boolean }[] })) => put<SourcesOf>(`/api/admin/sources/${n}`, b),

  receivedOver: (days: number) => get<ReceivedOver>(`/api/admin/received?days=${days}`),
  dismissGap: (index: number) => del<{ ok: true }>(`/api/admin/attention/chain-gaps/${index}`),

  invoices: (q: { status?: string; order_id?: string; limit?: number; before?: string }) => getPage<Invoice>("/api/admin/invoices", q),
  invoice: (id: string) => get<Invoice>(`/api/admin/invoices/${encodeURIComponent(id)}`),
  currencies: () => get<{ data: { currency: string; usd_rate: string }[] }>("/api/admin/currencies"),
  createInvoice: (b: { amount: string; currency: string; description?: string; order_id?: string; expires_in?: number }) =>
    post<Invoice>("/api/admin/invoices", b),
  refund: (id: string, tx_hash: string) => post<Invoice>(`/api/admin/invoices/${encodeURIComponent(id)}/refund`, { tx_hash }),
  accept: (id: string) => post<Invoice>(`/api/admin/invoices/${encodeURIComponent(id)}/accept`),

  cancelInvoice: (id: string) => post<Invoice>(`/api/admin/invoices/${encodeURIComponent(id)}/cancel`),
  creditPayment: (id: string) => post<{ ok: true }>(`/api/admin/payments/${encodeURIComponent(id)}/credit`),
  paymentHandled: (id: string) => post<{ ok: true }>(`/api/admin/payments/${encodeURIComponent(id)}/handled`),

  links: () => get<{ data: PayLink[] }>("/api/admin/links"),
  createLink: (b: { title: string; amount?: string; currency: string; slug?: string; success_url?: string }) => post<PayLink>("/api/admin/links", b),
  setLinkActive: (id: string, active: boolean) => put<PayLink>(`/api/admin/links/${encodeURIComponent(id)}`, { active }),

  deposits: (q: { customer_id?: string; before?: string }) => getPage<Deposit>("/api/admin/deposits", q),
  depositAddresses: (q: { customer_id?: string; before?: string }) => getPage<DepositAddress>("/api/admin/deposits/addresses", q),
  createDeposit: (b: { customer_id: string; network: NetworkId }) => post<DepositAddress>("/api/admin/deposits", b),

  gas: () => get<{ data: GasBalance[]; costs: TransferCost[] }>("/api/admin/wallet/gas"),
  sweeps: (q: { status?: "review" | "open"; invoice_id?: string; limit?: number; before?: string }) => getPage<Sweep>("/api/admin/wallet/sweeps", q),
  recheckSweep: (id: string) => post<{ ok: true }>(`/api/admin/wallet/sweeps/${encodeURIComponent(id)}/recheck`),

  rules: () => get<RulesResponse>("/api/admin/rules"),
  saveRules: (patch: Partial<Rules>) => put<{ rules: Rules }>("/api/admin/rules", patch),

  networks: () => get<Networks>("/api/admin/networks"),
  saveNetworks: (b: { enabled?: NetworkId[]; testnet?: boolean }) => put<{ testnet: boolean; enabled: NetworkId[] }>("/api/admin/networks", b),

  wallet: () => get<Wallet>("/api/admin/wallet"),
  setXpub: (b: Reauth & { network: "btc" | "ltc"; xpub: string; type?: string }) =>
    put<{ network: string; type: string; first_addresses: string[] }>("/api/admin/wallet/xpub", b),
  setCollect: (b: Reauth & { network: NetworkId; address: string }) => put<{ network: string; address: string }>("/api/admin/wallet/collect", b),
  showBackupKey: (b: Reauth) => post<{ words: string[]; confirm_positions: number[] }>("/api/admin/wallet/backup-key", b),
  confirmBackupKey: (answers: Record<string, string>) => post<{ ok: true }>("/api/admin/wallet/backup-key/confirm", { answers }),
  withdrawAll: (b: Reauth) => post<{ started: true }>("/api/admin/wallet/withdraw-all", b),

  changePassword: (b: { current: string; password: string }) => post<{ ok: true; logged_out: boolean }>("/api/admin/password", b),
  twoFaSetup: (b: Reauth) => post<{ secret: string; otpauth_url: string }>("/api/admin/2fa/setup", b),
  twoFaEnable: (code: string) => post<{ enabled: true }>("/api/admin/2fa/enable", { code }),
  twoFaSkip: () => post<{ ok: true }>("/api/admin/2fa/skip", {}),
  twoFaDisable: (b: Reauth) => post<{ enabled: false }>("/api/admin/2fa/disable", b),

  shop: () => get<Shop>("/api/admin/shop"),
  saveShop: (b: Shop) => put<Shop>("/api/admin/shop", b),
  aml: () => get<Aml>("/api/admin/aml"),
  saveAml: (b: { enabled?: boolean; api_key?: string; threshold?: number }) => put<Aml>("/api/admin/aml", b),
  energy: () => get<Energy>("/api/admin/energy"),
  saveEnergy: (b: { provider?: EnergyProvider; enabled?: boolean; api_key?: string; api_secret?: string; max_trx?: string }) => put<Energy>("/api/admin/energy", b),
  backup: () => get<Backup>("/api/admin/backup"),
  startDailyBackup: () => put<{ on: true }>("/api/admin/backup/telegram", {}),
  stopDailyBackup: () => del<{ on: false }>("/api/admin/backup/telegram"),
  startR2Backup: (b: { url: string; key_id: string; secret: string }) => put<{ on: true }>("/api/admin/backup/r2", b),
  stopR2Backup: () => del<{ on: false }>("/api/admin/backup/r2"),
  telegram: () => get<Telegram>("/api/admin/telegram"),
  connectTelegram: (bot_token: string, lang: "en" | "ru") => post<{ link: string }>("/api/admin/telegram", { bot_token, lang }),
  telegramLang: (lang: "en" | "ru") => put<{ lang: "en" | "ru" }>("/api/admin/telegram/lang", { lang }),
  disconnectTelegram: () => del<{ connected: false }>("/api/admin/telegram"),
  webhooks: () => get<Webhooks>("/api/admin/webhooks"),
  webhookEvents: (q: { invoice_id?: string; limit?: number; before?: string }) => getPage<WebhookEvent>("/api/admin/webhooks/events", q),
  saveWebhook: (url: string | null) => put<{ url: string | null }>("/api/admin/webhooks", { url }),
  newWebhookSecret: (r: Reauth) => post<{ secret: string }>("/api/admin/webhooks/secret", r),
  resendWebhook: (id: string) => post<{ ok: true }>(`/api/admin/webhooks/${encodeURIComponent(id)}/resend`),
};

/** "Download backup": an encrypted archive, saved through a temporary link. */
export async function downloadBackup(): Promise<void> {
  const res = await fetch("/api/admin/backup", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
    throw new ApiError(res.status, data?.error?.code ?? `http_${res.status}`, data?.error?.message ?? res.statusText);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "sudopay-backup.sudopay";
  saveBlob(await res.blob(), name);
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

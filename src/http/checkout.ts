import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Keyring } from "../chain/keys.js";
import { tokenChain, TOKEN_NETWORKS, type TokenChain } from "../chain/chains.js";
import type { DB } from "../db/index.js";
import { formatCents } from "../money/decimal.js";
import { NETWORK_IDS, NETWORKS, type NetworkId } from "../money/networks.js";
import { issueAddress } from "../invoices/addresses.js";
import { customerFeeCents } from "../invoices/network-fee.js";
import { getInvoiceRow, invoiceToApi } from "../invoices/service.js";
import { ApiError } from "./errors.js";
import { markCheckoutOpen } from "../chain/open-checkouts.js";
import { utxoChain } from "../chain/utxo-sources.js";
import { isTestnet } from "../chain/chains.js";
import type { Coin } from "../chain/xpub.js";
import { getRules } from "../invoices/rules.js";
import { getSetting } from "../db/settings.js";
import { payLink, publicLink } from "../invoices/links.js";
import { depositAddressToApi, getDepositAddress, listDeposits } from "../invoices/deposits.js";
import { UsdAmount } from "./schemas.js";

interface ShopSettings {
  name?: string;
  color?: string;
  logo?: string;
  language?: "en" | "ru";
  support?: string;
}

/**
 * Public checkout API used by the payment page (/pay/:id). No auth: the invoice id is the
 * capability. Shows only what the customer needs; metadata and order details stay private.
 */
export function registerCheckout(app: FastifyInstance, ctx: { db: DB; keyring: Keyring; now?: () => number }): void {
  const { db } = ctx;
  const now = ctx.now ?? Date.now;

  app.get("/api/pay/:id", async (req) => {
    const { id } = req.params as { id: string };
    const view = publicView(db, id);
    markCheckoutOpen(id, now()); // BTC/LTC mempool is watched only for open checkouts
    return view;
  });

  const SelectNetwork = z.object({ network: z.enum(NETWORK_IDS as [NetworkId, ...NetworkId[]]) });
  app.post("/api/pay/:id/network", async (req) => {
    const { id } = req.params as { id: string };
    const { network } = SelectNetwork.parse(req.body);
    issueAddress(db, ctx.keyring, id, network, now());
    return publicView(db, id);
  });

  // ---- payment links (/l/:slug) -----------------------------------------------

  app.get("/api/link/:slug", async (req) => {
    const link = publicLink(db, (req.params as { slug: string }).slug);
    if (!link) throw new ApiError(404, "not_found", "Link not found");
    return { shop: shopView(db), ...link };
  });

  // Every "Pay" makes an invoice, so one visitor can't make thousands of them.
  const limit = new RateLimit(20, 10 * 60_000);
  app.post("/api/link/:slug", async (req) => {
    const b = z.object({ amount: UsdAmount.optional() }).strict().parse(req.body ?? {});
    if (!limit.take(req.ip, now())) throw new ApiError(429, "too_many_attempts", "Too many attempts, try again in a few minutes");
    return { invoice_id: payLink(db, (req.params as { slug: string }).slug, b.amount, now()).id };
  });

  // ---- a customer's permanent address (/d/:id) ----------------------------------

  app.get("/api/deposit/:id", async (req) => {
    const { id } = req.params as { id: string };
    const d = getDepositAddress(db, id);
    if (!d) throw new ApiError(404, "not_found", "Address not found");
    markCheckoutOpen(id, now());
    const a = depositAddressToApi(db, d, "");
    return {
      shop: shopView(db),
      network: { id: d.network, title: NETWORKS[d.network].title, asset: NETWORKS[d.network].asset },
      address: a.address,
      min_amount: a.min_amount,
      network_fee: a.network_fee,
      deposits: listDeposits(db, { depositId: id, limit: 10 }).map((p) => ({
        amount: p.amount,
        credited: p.credited,
        status: p.status,
        seen_at: p.seen_at,
        tx_hash: p.tx_hash,
        explorer_url: explorerUrl(db, p.network, p.tx_hash),
      })),
    };
  });
}

/** At most `max` actions per key in a sliding window. */
class RateLimit {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  take(key: string, now: number): boolean {
    for (const [k, times] of this.hits) if (now - times.at(-1)! > this.windowMs) this.hits.delete(k);
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) return false;
    this.hits.set(key, [...recent, now]);
    return true;
  }
}

function shopView(db: DB) {
  const shop = getSetting<ShopSettings>(db, "shop") ?? {};
  return { name: shop.name ?? "", color: shop.color ?? null, logo: shop.logo ?? null, language: shop.language ?? "en", support: shop.support ?? null };
}

function explorerUrl(db: DB, network: NetworkId, txHash: string): string | null {
  const prefix = (TOKEN_NETWORKS as NetworkId[]).includes(network)
    ? tokenChain(db, network as TokenChain["network"]).explorerTx
    : (utxoChain(network as Coin, isTestnet(db))?.explorerTx ?? null);
  return prefix ? `${prefix}${txHash}` : null;
}

function publicView(db: DB, id: string) {
  const inv = getInvoiceRow(db, id);
  if (!inv) throw new ApiError(404, "not_found", "Invoice not found");
  const api = invoiceToApi(db, id);
  const need = getRules(db).confirmations;
  return {
    id: api.id,
    shop: shopView(db),
    order_id: api.order_id,
    status: api.status,
    amount: api.amount,
    currency: api.currency,
    received: api.received,
    overpaid_amount: api.overpaid_amount,
    late: api.late,
    description: api.description,
    expires_at: api.expires_at,
    late_until: new Date(inv.late_until).toISOString(),
    created_at: new Date(inv.created_at).toISOString(),
    paid_at: inv.paid_at ? new Date(inv.paid_at).toISOString() : null,
    success_url: api.success_url,
    cancel_url: api.cancel_url,
    networks: api.networks.map((n) => ({
      id: n,
      title: NETWORKS[n].title,
      asset: NETWORKS[n].asset,
      network_fee: formatCents(customerFeeCents(db, n)),
    })),
    addresses: api.addresses.map((a) => ({
      network: a.network,
      address: a.address,
      network_fee: a.network_fee,
      total: a.total,
      amount_due: a.amount_due,
    })),
    payments: api.payments
      .filter((p) => p.status !== "dropped")
      .map((p) => ({
        network: p.network,
        amount: p.amount,
        value_usd: p.value_usd,
        status: p.status,
        // BTC/LTC: blocks so far and blocks needed ("2 of 6"); null for USDT networks (finality).
        confirmations: need[p.network] ? Math.min(p.confirmations ?? 0, need[p.network]!) : null,
        confirmations_required: need[p.network] ?? null,
        seen_at: p.seen_at,
        tx_hash: p.tx_hash,
        explorer_url: explorerUrl(db, p.network, p.tx_hash),
      })),
  };
}

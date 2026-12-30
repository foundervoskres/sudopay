import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Keyring } from "../chain/keys.js";
import { isTestnet } from "../chain/chains.js";
import { explorerUrl } from "../chain/explorer.js";
import type { DB } from "../db/index.js";
import { formatCents } from "../money/decimal.js";
import { NETWORK_IDS, NETWORKS, type NetworkId } from "../money/networks.js";
import { issueAddress } from "../invoices/addresses.js";
import { customerFeeCents } from "../invoices/network-fee.js";
import { getInvoiceRow, invoiceToApi } from "../invoices/service.js";
import { ApiError } from "./errors.js";
import { markCheckoutOpen } from "../chain/open-checkouts.js";
import { getRules } from "../invoices/rules.js";
import { getSetting } from "../db/settings.js";
import { payLink, publicLink } from "../invoices/links.js";
import { depositAddressToApi, getDepositAddress, listDeposits } from "../invoices/deposits.js";

interface ShopSettings {
  name?: string;
  color?: string;
  logo?: string;
  language?: "auto" | "en" | "ru";
  support?: string;
  bitpontFunding?: boolean;
}

/**
 * Public checkout API used by the payment page (/pay/:id). No auth: the invoice id is the
 * capability. Shows only what the customer needs; metadata and order details stay private.
 */
export function registerCheckout(app: FastifyInstance, ctx: { db: DB; keyring: Keyring; publicUrl: string; now?: () => number }): void {
  const { db } = ctx;
  const now = ctx.now ?? Date.now;

  app.get("/api/pay/:id", async (req) => {
    const { id } = req.params as { id: string };
    const view = publicView(db, ctx.publicUrl, id);
    markCheckoutOpen(id, now()); // BTC/LTC mempool is watched only for open checkouts
    return view;
  });

  const SelectNetwork = z.object({ network: z.enum(NETWORK_IDS as [NetworkId, ...NetworkId[]]) });
  app.post("/api/pay/:id/network", async (req) => {
    const { id } = req.params as { id: string };
    const { network } = SelectNetwork.parse(req.body);
    issueAddress(db, ctx.keyring, id, network, now());
    return publicView(db, ctx.publicUrl, id);
  });

  // ---- payment links (/l/:slug) -----------------------------------------------

  app.get("/api/link/:slug", async (req) => {
    const link = publicLink(db, (req.params as { slug: string }).slug, now());
    if (!link) throw new ApiError(404, "not_found", "Link not found");
    return { shop: shopView(db, ctx.publicUrl), ...link };
  });

  // Every "Pay" makes an invoice, so one visitor can't make thousands of them.
  const limit = new RateLimit(20, 10 * 60_000);
  app.post("/api/link/:slug", async (req) => {
    const b = z.object({ amount: z.string().optional() }).strict().parse(req.body ?? {});
    if (!limit.take(visitorOf(req.ip), now())) throw new ApiError(429, "too_many_attempts", "Too many attempts, try again in a few minutes");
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
      shop: shopView(db, ctx.publicUrl, d.testnet === 1),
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
        explorer_url: explorerUrl(db, p.network, p.tx_hash, p.testnet),
      })),
    };
  });
}

/** One visitor has a whole IPv6 /64 to pick addresses from, so it counts as one. */
export function visitorOf(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("%")[0]!.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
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

/** Without a name the customer sees the address of the shop. */
function shopView(db: DB, publicUrl: string, testnet = isTestnet(db)) {
  const shop = getSetting<ShopSettings>(db, "shop") ?? {};
  const language = shop.language === "en" || shop.language === "ru" ? shop.language : null; // null: by the browser
  return { name: shop.name || new URL(publicUrl).host, color: shop.color ?? null, logo: shop.logo ?? null, language, support: shop.support ?? null, testnet, bitpontFunding: !testnet && shop.bitpontFunding === true };
}

function publicView(db: DB, publicUrl: string, id: string) {
  const inv = getInvoiceRow(db, id);
  if (!inv) throw new ApiError(404, "not_found", "Invoice not found");
  const api = invoiceToApi(db, id);
  const need = getRules(db).confirmations;
  return {
    id: api.id,
    shop: shopView(db, publicUrl, api.testnet),
    order_id: api.order_id,
    status: api.status,
    amount: api.amount,
    currency: api.currency,
    price: api.price && { amount: api.price.amount, currency: api.price.currency },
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
        explorer_url: explorerUrl(db, p.network, p.tx_hash, api.testnet),
      })),
  };
}

import type { DB } from "../db/index.js";
import { isTestnet } from "../chain/chains.js";
import { randomToken } from "../auth/tokens.js";
import { formatCents } from "../money/decimal.js";
import { centsToPrice, priceToCents } from "../rates/fiat.js";
import { getRules } from "./rules.js";
import { createInvoice, InvoiceError, type InvoiceRow } from "./service.js";

/** Payment links (/l/<slug>): a page without code that makes a fresh invoice for each customer. */

export interface LinkRow {
  id: string;
  slug: string;
  title: string;
  /** In USD. No amount_cents and no price: the customer types it. */
  amount_cents: number | null;
  /** In `currency`, when it isn't USD. */
  price: string | null;
  currency: string | null;
  success_url: string | null;
  active: number;
  created_at: number;
}

export interface CreateLinkInput {
  title: string;
  amount?: string;
  currency?: string;
  slug?: string;
  successUrl?: string;
}

const minCents = (db: DB) => {
  const r = getRules(db);
  return Math.min(...r.enabledNetworks.map((n) => r.minAmountCents[n]));
};

export function createLink(db: DB, input: CreateLinkInput, now = Date.now()): LinkRow {
  const currency = input.currency ?? "USD";
  const fixed = input.amount === undefined ? null : priceToCents(db, input.amount, currency, now);
  if (!fixed) centsToPrice(db, minCents(db), currency, now); // the currency has to have a rate
  if (fixed && fixed.amountCents < minCents(db)) {
    throw new InvoiceError("amount_too_small", `Minimum amount is $${formatCents(minCents(db))}`);
  }
  const row: LinkRow = {
    id: `lnk_${randomToken(12)}`,
    slug: input.slug ?? randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, "x"),
    title: input.title,
    amount_cents: currency === "USD" ? (fixed?.amountCents ?? null) : null,
    price: fixed?.price?.amount ?? null,
    currency: currency === "USD" ? null : currency,
    success_url: input.successUrl ?? null,
    active: 1,
    created_at: now,
  };
  const taken = db.prepare("SELECT 1 FROM links WHERE slug = ?").get(row.slug);
  if (taken) throw new InvoiceError("slug_taken", `The address /l/${row.slug} is already used by another link`);
  db.prepare(
    `INSERT INTO links (id, slug, title, amount_cents, price, currency, success_url, active, created_at)
     VALUES (@id, @slug, @title, @amount_cents, @price, @currency, @success_url, @active, @created_at)`,
  ).run(row);
  return row;
}

export function setLinkActive(db: DB, id: string, active: boolean): LinkRow {
  db.prepare("UPDATE links SET active = ? WHERE id = ?").run(Number(active), id);
  const row = db.prepare("SELECT * FROM links WHERE id = ?").get(id) as LinkRow | undefined;
  if (!row) throw new InvoiceError("not_found", "Link not found");
  return row;
}

export function listLinks(db: DB): LinkRow[] {
  return db.prepare("SELECT * FROM links ORDER BY created_at DESC, id").all() as LinkRow[];
}

const amountOf = (l: LinkRow) => l.price ?? (l.amount_cents === null ? null : formatCents(l.amount_cents));

export function linkToApi(db: DB, l: LinkRow, publicUrl: string) {
  const s = db
    .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS sum FROM invoices WHERE link_id = ? AND status = 'paid' AND testnet = ?")
    .get(l.id, Number(isTestnet(db))) as { n: number; sum: number };
  return {
    id: l.id,
    slug: l.slug,
    url: `${publicUrl}/l/${l.slug}`,
    title: l.title,
    amount: amountOf(l),
    currency: l.currency ?? "USD",
    success_url: l.success_url,
    active: l.active === 1,
    paid_count: s.n,
    paid_total: formatCents(s.sum),
    created_at: new Date(l.created_at).toISOString(),
  };
}

/** What the public page shows; undefined when there is no such link or it is switched off. */
export function publicLink(db: DB, slug: string, now = Date.now()): { title: string; amount: string | null; currency: string; min_amount: string } | undefined {
  const l = activeLink(db, slug);
  const currency = l?.currency ?? "USD";
  return l && { title: l.title, amount: amountOf(l), currency, min_amount: centsToPrice(db, minCents(db), currency, now) };
}

function activeLink(db: DB, slug: string): LinkRow | undefined {
  return db.prepare("SELECT * FROM links WHERE slug = ? AND active = 1").get(slug) as LinkRow | undefined;
}

/** The customer pressed "Pay": a new invoice, with the link's amount or the one they typed. */
export function payLink(db: DB, slug: string, typed: string | undefined, now = Date.now()): InvoiceRow {
  const l = activeLink(db, slug);
  if (!l) throw new InvoiceError("not_found", "Link not found");
  const amount = amountOf(l) ?? typed;
  if (amount === undefined) throw new InvoiceError("amount_required", "Enter an amount");
  return createInvoice(db, { ...priceToCents(db, amount, l.currency ?? "USD", now), description: l.title, successUrl: l.success_url ?? undefined, linkId: l.id }, now);
}

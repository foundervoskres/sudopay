import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { checkApiKey } from "../auth/owner.js";
import type { DB } from "../db/index.js";
import { formatCents } from "../money/decimal.js";
import { NETWORK_IDS, NETWORKS, type NetworkId } from "../money/networks.js";
import { getRules } from "../invoices/rules.js";
import { customerFeeCents } from "../invoices/network-fee.js";
import {
  InvoiceError,
  cancelInvoice,
  createInvoice,
  invoiceToApi,
  listInvoiceRows,
} from "../invoices/service.js";
import { ApiError } from "./errors.js";
import type { AppContext } from "./app.js";
import { networkAvailable } from "../chain/available.js";
import { currencies, priceToCents } from "../rates/fiat.js";
import { Currency, CustomerId, LinkBody, Url } from "./schemas.js";
import { createLink, linkToApi, listLinks } from "../invoices/links.js";
import { depositAddress, depositAddressToApi } from "../invoices/deposits.js";

const NetworkEnum = z.enum(NETWORK_IDS as [NetworkId, ...NetworkId[]]);

const CreateInvoice = z
  .object({
    amount: z.string(),
    currency: Currency.optional(),
    order_id: z.string().max(128).optional(),
    description: z.string().max(500).optional(),
    metadata: z.record(z.string(), z.unknown()).refine((m) => JSON.stringify(m).length <= 16_000, "metadata can hold up to 16,000 characters of JSON").optional(),
    networks: z.array(NetworkEnum).min(1).optional(),
    expires_in: z.number().int().min(300).max(7 * 24 * 3600).optional(),
    success_url: Url.optional(),
    cancel_url: Url.optional(),
  })
  .strict();

const ListQuery = z.object({
  status: z.string().optional(),
  order_id: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.string().optional(),
});

export async function registerApiV1(api: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;
  const now = ctx.now ?? Date.now;

  api.addHook("preHandler", async (req) => {
    const header = req.headers.authorization ?? "";
    const key = header.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    if (!checkApiKey(db, key)) throw new ApiError(401, "unauthorized", "Missing or invalid API key");
  });

  api.post("/invoices", async (req, reply) =>
    idempotent(db, req, reply, now(), () => {
      const body = CreateInvoice.parse(req.body);
      const inv = wrap(() =>
        createInvoice(
          db,
          {
            ...priceToCents(db, body.amount, body.currency, now()),
            orderId: body.order_id,
            description: body.description,
            metadata: body.metadata,
            networks: body.networks,
            expiresInSec: body.expires_in,
            successUrl: body.success_url,
            cancelUrl: body.cancel_url,
          },
          now(),
        ),
      );
      return { status: 201, body: invoiceToApi(db, inv.id, ctx.publicUrl) };
    }),
  );

  api.get("/invoices/:id", async (req) => {
    const { id } = req.params as { id: string };
    return wrap(() => invoiceToApi(db, id, ctx.publicUrl));
  });

  api.get("/invoices", async (req) => {
    const q = ListQuery.parse(req.query);
    const rows = listInvoiceRows(db, {
      status: q.status as never,
      orderId: q.order_id,
      limit: q.limit,
      before: q.before,
    });
    return {
      data: rows.map((r) => invoiceToApi(db, r.id, ctx.publicUrl)),
      next: rows.length === q.limit ? rows.at(-1)!.id : null,
    };
  });

  // Cancelling twice is harmless, so no Idempotency-Key here.
  api.post("/invoices/:id/cancel", async (req) => {
    const { id } = req.params as { id: string };
    wrap(() => cancelInvoice(db, id, now()));
    return invoiceToApi(db, id, ctx.publicUrl);
  });

  // ---- payment links ---------------------------------------------------------

  api.post("/links", async (req, reply) =>
    idempotent(db, req, reply, now(), () => ({
      status: 201,
      body: linkToApi(db, wrap(() => createLink(db, LinkBody.parse(req.body), now())), ctx.publicUrl),
    })),
  );
  api.get("/links", async () => ({ data: listLinks(db).map((l) => linkToApi(db, l, ctx.publicUrl)) }));

  // ---- deposits --------------------------------------------------------------

  /** A customer's permanent address; calling again returns the same one. */
  api.post("/deposits", async (req) => {
    const b = z.object({ customer_id: CustomerId, network: NetworkEnum }).strict().parse(req.body);
    const d = wrap(() => depositAddress(db, ctx.keyring, b.customer_id, b.network, now()));
    return depositAddressToApi(db, d, ctx.publicUrl);
  });

  /** What `currency` can be right now. */
  api.get("/currencies", async () => ({ data: currencies(db, now()) }));

  api.get("/networks", async () => {
    const rules = getRules(db);
    return {
      data: rules.enabledNetworks.filter((id) => networkAvailable(db, id)).map((id) => ({
        id,
        title: NETWORKS[id].title,
        asset: NETWORKS[id].asset,
        min_amount: (rules.minAmountCents[id] / 100).toFixed(2),
        network_fee: formatCents(customerFeeCents(db, id)),
      })),
    };
  });

}

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof InvoiceError) {
      throw new ApiError(err.code === "not_found" ? 404 : 400, err.code, err.message);
    }
    throw err;
  }
}

/**
 * Idempotency-Key support: the first response for a key is stored and replayed for retries
 * with the same body. Reusing a key with a different body is an error. Keys live for 24 hours, or until
 * the invoice they made is closed.
 */
function idempotent(
  db: DB,
  req: FastifyRequest,
  reply: FastifyReply,
  now: number,
  handler: () => { status: number; body: unknown },
) {
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || !key) {
    const res = handler();
    return reply.status(res.status).send(res.body);
  }
  if (key.length > 255) throw new ApiError(400, "invalid_idempotency_key", "Idempotency-Key is too long");
  const scoped = `${req.method} ${req.url}\n${key}`;
  const requestHash = crypto.createHash("sha256").update(JSON.stringify(req.body ?? null)).digest("hex");
  db.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").run(now - 24 * 3_600_000);

  // The transaction must return plain data: a Fastify reply is thenable, and better-sqlite3
  // rolls back a transaction whose function returns a thenable.
  const out = db.transaction((): { status: number; body: unknown; replayed: boolean } => {
    const saved = db
      .prepare("SELECT request_hash, status_code, response FROM idempotency_keys WHERE key = ?")
      .get(scoped) as { request_hash: string; status_code: number; response: string } | undefined;
    // A closed invoice can't be paid any more: the customer who came back to the order gets a new one.
    const closed = saved && db.prepare("SELECT 1 FROM invoices WHERE id = ? AND status IN ('expired', 'cancelled')").get((JSON.parse(saved.response) as { id: string }).id);
    if (saved && !closed) {
      if (saved.request_hash !== requestHash) {
        throw new ApiError(409, "idempotency_conflict", "This Idempotency-Key was used with a different request");
      }
      return { status: saved.status_code, body: JSON.parse(saved.response), replayed: true };
    }
    const res = handler();
    db.prepare(
      "INSERT OR REPLACE INTO idempotency_keys (key, request_hash, status_code, response, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(scoped, requestHash, res.status, JSON.stringify(res.body), now);
    return { ...res, replayed: false };
  })();
  if (out.replayed) reply.header("idempotent-replayed", "true");
  return reply.status(out.status).send(out.body);
}

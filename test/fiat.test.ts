import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createOwner, rotateApiKey } from "../src/auth/owner.js";
import { Keyring } from "../src/chain/keys.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { buildApp } from "../src/http/app.js";
import { paid } from "../src/notify/messages.js";
import { currencies, priceToCents, refreshFiat } from "../src/rates/fiat.js";

const HOUR = 3_600_000;
let db: DB;
let app: FastifyInstance;
let auth: Record<string, string>;
let now = Date.now();

/** Units for one dollar, the way both sources give them; null is silence. */
const sources = (a: Record<string, string> | null, b: Record<string, number> | null) =>
  (async (url: string) => {
    const body = String(url).includes("coinbase") ? a && { data: { rates: a } } : b && { usd: b };
    return body ? Response.json(body) : new Response("", { status: 503 });
  }) as typeof fetch;
const GOOD = sources({ EUR: "0.8", UAH: "40", KWD: "0.25", SYP: "500", BTC: "0.00001" }, { eur: 0.8, uah: 40, kwd: 0.25, syp: 13000, btc: 0.00001 });

beforeEach(async () => {
  now = Date.now();
  db = openDb(":memory:");
  migrate(db);
  app = await buildApp({ db, keyring: new Keyring("test test test test test test test test test test test junk"), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-data-")), publicUrl: "https://pay.example.com", now: () => now });
  await createOwner(db, "owner", "correct horse battery");
  auth = { authorization: `Bearer ${rotateApiKey(db)}` };
});
afterEach(() => app.close());

const post = async (url: string, payload: object, headers = {}) => (await app.inject({ method: "POST", url, headers: { ...auth, ...headers }, payload })).json();
const get = async (url: string) => (await app.inject({ url, headers: auth })).json();

it("takes only currencies both sources agree on, and no coins", async () => {
  await refreshFiat(db, { fetchImpl: GOOD, now });
  expect(currencies(db, now)).toEqual([
    { currency: "USD", usd_rate: "1" },
    { currency: "EUR", usd_rate: "1.25" },
    { currency: "KWD", usd_rate: "4" },
    { currency: "UAH", usd_rate: "0.025" },
  ]);
});

it("keeps the last rates for a day when a source is silent, then stops", async () => {
  await refreshFiat(db, { fetchImpl: GOOD, now });
  await refreshFiat(db, { fetchImpl: sources({ EUR: "0.5" }, null), now: now + 2 * HOUR });
  expect(priceToCents(db, "10", "EUR", now + 23 * HOUR).amountCents).toBe(1250);
  expect(() => priceToCents(db, "10", "EUR", now + 25 * HOUR)).toThrow("EUR");
  expect(priceToCents(db, "10", "USD", now + 25 * HOUR)).toEqual({ amountCents: 1000 });
  await refreshFiat(db, { fetchImpl: sources({ EUR: "0.5" }, { eur: 0.5 }), now: now + 25 * HOUR });
  expect(priceToCents(db, "10", "EUR", now + 25 * HOUR).amountCents).toBe(2000);
});

it("rounds up to the cent and refuses what isn't an amount", async () => {
  await refreshFiat(db, { fetchImpl: GOOD, now });
  expect(priceToCents(db, "19.99", "EUR", now)).toEqual({ amountCents: 2499, price: { amount: "19.99", currency: "EUR", rate: "1.25" } });
  expect(priceToCents(db, "333", "UAH", now).amountCents).toBe(833); // 8.325
  expect(priceToCents(db, "1.5", "KWD", now).price!.amount).toBe("1.50");
  for (const bad of ["0", "-5", "1,50", "1e5", "", "9999999999999"]) expect(() => priceToCents(db, bad, "EUR", now), bad).toThrow();
});

it("makes an invoice in another currency: counted in USD, the price remembered", async () => {
  const body = { amount: "1000.00", currency: "UAH", order_id: "7" };
  expect((await post("/v1/invoices", body)).error.code).toBe("rate_unavailable");
  await refreshFiat(db, { fetchImpl: GOOD, now });
  const inv = await post("/v1/invoices", body, { "idempotency-key": "7" });
  expect(inv).toMatchObject({ amount: "25.00", currency: "USD", price: { amount: "1000.00", currency: "UAH", rate: "0.025" } });

  // The rate moves: this invoice doesn't, and a retry of the same request is the same invoice.
  now += 2 * HOUR;
  await refreshFiat(db, { fetchImpl: sources({ UAH: "50" }, { uah: 50 }), now });
  expect((await post("/v1/invoices", body, { "idempotency-key": "7" })).id).toBe(inv.id);
  expect((await get(`/v1/invoices/${inv.id}`)).amount).toBe("25.00");
  expect((await app.inject({ url: `/api/pay/${inv.id}` })).json()).toMatchObject({ amount: "25.00", price: { amount: "1000.00", currency: "UAH" } });

  expect(await post("/v1/invoices", { amount: "25.00" })).toMatchObject({ amount: "25.00", price: null });
  expect((await post("/v1/invoices", { amount: "10.00", currency: "eur" })).error.code).toBe("invalid_request");
  expect((await post("/v1/invoices", { amount: "1.00", currency: "UAH" })).error.code).toBe("amount_too_small");
  expect((await get("/v1/currencies")).data).toEqual([{ currency: "USD", usd_rate: "1" }, { currency: "UAH", usd_rate: "0.02" }]);
});

it("converts a reusable invoice at the rate of each payment", async () => {
  await refreshFiat(db, { fetchImpl: GOOD, now });
  const link = await post("/v1/links", { title: "Consultation", amount: "80.00", currency: "EUR", slug: "talk" });
  expect(link).toMatchObject({ amount: "80.00", currency: "EUR" });
  const pay = async (slug: string, body = {}) => get(`/v1/invoices/${(await post(`/api/link/${slug}`, body)).invoice_id}`);
  expect(await pay("talk")).toMatchObject({ amount: "100.00", price: { amount: "80.00", currency: "EUR" } });
  now += 2 * HOUR;
  await refreshFiat(db, { fetchImpl: sources({ EUR: "1" }, { eur: 1 }), now });
  expect(await pay("talk")).toMatchObject({ amount: "80.00" });

  // The customer types the amount in the link's currency, and the minimum is in it too.
  await post("/v1/links", { title: "Tips", currency: "EUR", slug: "tips" });
  const page = await get("/api/link/tips");
  expect(page).toMatchObject({ amount: null, currency: "EUR" });
  expect(await pay("tips", { amount: page.min_amount })).toMatchObject({ price: { currency: "EUR" } });
});

it("tells the owner both sums", () => {
  const m = paid("en", { invoice: { id: "i", order_id: "7", description: null }, amountCents: 2500, price: { amount: "1000.00", currency: "UAH" }, late: false, testnet: false, payments: [], txUrl: null });
  expect(m.title).toBe("Paid 1,000.00 UAH ($25.00)");
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { Keyring, seedPath } from "../src/chain/keys.js";
import { depositAddress } from "../src/invoices/deposits.js";
import { createSweep } from "../src/sweep/common.js";
import { enqueueEvent } from "../src/webhooks/outbox.js";

// The admin's long lists come page by page: nothing is cut off, skipped or repeated.

const WORDS = "test test test test test test test test test test test junk";
let db: DB;
let app: FastifyInstance;
let cookies: Record<string, string>;
const keyring = new Keyring(WORDS);

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-lists-"));
  fs.writeFileSync(seedPath(dataDir), `${WORDS}\n`);
  app = await buildApp({ db, keyring, dataDir, publicUrl: "https://pay.example.com", setupCode: "CODE" });
  const res = await app.inject({ method: "POST", url: "/api/setup", payload: { code: "CODE", username: "owner", password: "correct horse battery" } });
  cookies = { [SESSION_COOKIE]: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
});
afterEach(async () => {
  await app.close();
  db.close();
});

const get = async (url: string) => (await app.inject({ method: "GET", url: `/api/admin${url}`, cookies })).json();

/** Every row of a list, two at a time. */
async function all(url: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let next: string | null = null;
  do {
    const r: { data: Record<string, unknown>[]; next: string | null } = await get(`${url}${url.includes("?") ? "&" : "?"}limit=2${next ? `&before=${encodeURIComponent(next)}` : ""}`);
    rows.push(...r.data);
    next = r.next;
  } while (next);
  return rows;
}

// Pairs share a moment, so the order by time alone would not be enough.
const at = (i: number) => 1_000 + Math.floor(i / 2);

it("transfers: all of them, by status and by invoice", async () => {
  const ids = [0, 1, 2, 3, 4].map(
    (i) => createSweep(db, { network: "usdt_trc20", address: `T${i}`, derivation_index: i, amount: "5000000", destination: "T", status: i === 1 ? "review" : i === 2 ? "transfer" : "done" }, at(i)).id,
  );
  const rows = await all("/wallet/sweeps");
  expect(rows.map((r) => r.id).sort()).toEqual([...ids].sort());
  expect(rows[0]).toMatchObject({ id: ids[4], amount: "5.00" });
  expect((await all("/wallet/sweeps?status=review")).map((r) => r.id)).toEqual([ids[1]]);
  expect((await all("/wallet/sweeps?status=open")).map((r) => r.id)).toEqual([ids[2]]);
  expect((await get("/wallet")).sweeps).toEqual({ total: 5, review: 1, open: 1 });

  const inv = (await app.inject({ method: "POST", url: "/api/admin/invoices", cookies, payload: { amount: "10" } })).json().id as string;
  db.prepare("INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at) VALUES (?, 'usdt_trc20', 'T3', 3, '1', 0, 1000, '10000000', 1)").run(inv);
  expect((await all(`/wallet/sweeps?invoice_id=${inv}`)).map((r) => r.id)).toEqual([ids[3]]);
});

it("webhook events: all of them, and by invoice", async () => {
  const ids = [0, 1, 2, 3, 4].map((i) => enqueueEvent(db, { type: "invoice.paid", invoiceId: i === 0 ? "inv_old" : "inv_new", data: {} }, at(i)));
  expect((await all("/webhooks/events")).map((r) => r.id)).toEqual([...ids].reverse());
  expect((await all("/webhooks/events?invoice_id=inv_old")).map((r) => r.id)).toEqual([ids[0]]);
});

it("top-ups and customers' addresses: all of them, and by customer", async () => {
  const addresses = [0, 1, 2, 3, 4].map((i) => depositAddress(db, keyring, `user-${i}`, "usdt_trc20", at(i)));
  const pay = db.prepare(
    `INSERT INTO payments (id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, created_at, deposit_id)
     VALUES (?, 'usdt_trc20', ?, ?, 0, '5000000', 500, 'confirmed', ?, ?, ?)`,
  );
  addresses.forEach((a, i) => pay.run(`p${i}`, a.address, `tx${i}`, at(i), at(i), a.id));

  expect((await all("/deposits")).map((r) => r.payment_id)).toEqual(["p4", "p3", "p2", "p1", "p0"]);
  expect((await all("/deposits?customer_id=user-0")).map((r) => r.payment_id)).toEqual(["p0"]);
  expect((await all("/deposits/addresses")).map((r) => r.customer_id).sort()).toEqual(["user-0", "user-1", "user-2", "user-3", "user-4"]);
  expect((await all("/deposits/addresses?customer_id=user-0")).map((r) => r.customer_id)).toEqual(["user-0"]);
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { migrate, openDb, SchemaTooNewError, type DB } from "../src/db/index.js";
import { backupNow, listBackups, DAILY_KEEP, HOSTED_KEEP } from "../src/db/backup.js";
import { setPassword } from "../src/auth/owner.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { Keyring } from "../src/chain/keys.js";
import { recomputeInvoice } from "../src/invoices/service.js";
import { deliverDue, SIGNATURE_HEADER, verifySignature } from "../src/webhooks/outbox.js";

let db: DB;
let app: FastifyInstance;
const SETUP_CODE = "install-code-123";

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  app = await buildApp({ db, keyring: KEYRING, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-data-")), publicUrl: "https://pay.example.com", setupCode: SETUP_CODE });
});
afterEach(async () => {
  await app.close();
  db.close();
});

async function setupOwner(): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/setup",
    payload: { code: SETUP_CODE, username: "owner", password: "correct horse battery" },
  });
  expect(res.statusCode).toBe(200);
  return res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
}

async function apiKey(): Promise<string> {
  const session = await setupOwner();
  const res = await app.inject({ method: "POST", url: "/api/admin/api-key", cookies: { [SESSION_COOKIE]: session } });
  return res.json().api_key as string;
}

const KEYRING = new Keyring("test test test test test test test test test test test junk");

describe("first run and login", () => {
  it("requires the install code and a strong password, only once", async () => {
    expect((await app.inject({ method: "GET", url: "/api/setup" })).json()).toEqual({ needed: true });
    const wrong = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { code: "nope", username: "owner", password: "correct horse battery" },
    });
    expect(wrong.statusCode).toBe(403);
    const weak = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { code: SETUP_CODE, username: "owner", password: "short" },
    });
    expect(weak.json().error.code).toBe("weak_password");
    await setupOwner();
    const again = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { code: SETUP_CODE, username: "x", password: "correct horse battery" },
    });
    expect(again.statusCode).toBe(409);
  });

  it("logs in, rejects bad passwords, and reset-password kills sessions", async () => {
    const session = await setupOwner();
    expect((await app.inject({ method: "GET", url: "/api/me", cookies: { [SESSION_COOKIE]: session } })).statusCode).toBe(200);
    const bad = await app.inject({ method: "POST", url: "/api/login", payload: { username: "owner", password: "wrong password" } });
    expect(bad.statusCode).toBe(401);
    await setPassword(db, "another long password");
    expect((await app.inject({ method: "GET", url: "/api/me", cookies: { [SESSION_COOKIE]: session } })).statusCode).toBe(401);
    const ok = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { username: "owner", password: "another long password" },
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe("API v1", () => {
  it("rejects requests without a valid key", async () => {
    await apiKey();
    const res = await app.inject({ method: "GET", url: "/v1/networks", headers: { authorization: "Bearer sk_wrong" } });
    expect(res.statusCode).toBe(401);
  });

  it("creates, reads, lists and cancels invoices", async () => {
    const auth = { authorization: `Bearer ${await apiKey()}` };
    const created = await app.inject({
      method: "POST",
      url: "/v1/invoices",
      headers: auth,
      payload: { amount: "149.00", order_id: "A-1", metadata: { user: 7 } },
    });
    expect(created.statusCode).toBe(201);
    const inv = created.json();
    expect(inv).toMatchObject({ status: "new", amount: "149.00", order_id: "A-1", metadata: { user: 7 } });
    expect(inv.checkout_url).toBe(`https://pay.example.com/pay/${inv.id}`);
    expect(inv.networks).toEqual(["usdt_trc20", "usdt_bep20"]);

    expect((await app.inject({ method: "GET", url: `/v1/invoices/${inv.id}`, headers: auth })).json().id).toBe(inv.id);
    const list = await app.inject({ method: "GET", url: "/v1/invoices?order_id=A-1", headers: auth });
    expect(list.json().data).toHaveLength(1);

    const cancelled = await app.inject({ method: "POST", url: `/v1/invoices/${inv.id}/cancel`, headers: auth });
    expect(cancelled.json().status).toBe("cancelled");
    expect((await app.inject({ method: "GET", url: "/v1/invoices/inv_missing", headers: auth })).statusCode).toBe(404);
  });

  it("validates amounts and network minimums", async () => {
    const auth = { authorization: `Bearer ${await apiKey()}` };
    const bad = await app.inject({ method: "POST", url: "/v1/invoices", headers: auth, payload: { amount: 10 } });
    expect(bad.statusCode).toBe(400);
    const tooSmall = await app.inject({
      method: "POST",
      url: "/v1/invoices",
      headers: auth,
      payload: { amount: "0.50" },
    });
    expect(tooSmall.json().error.code).toBe("amount_too_small");
    // $3 is below the TRC20 minimum ($5): that network is left out
    const three = await app.inject({ method: "POST", url: "/v1/invoices", headers: auth, payload: { amount: "3.00" } });
    expect(three.json().networks).toEqual(["usdt_bep20"]);
  });

  it("replays idempotent requests and rejects key reuse with another body", async () => {
    const auth = { authorization: `Bearer ${await apiKey()}`, "idempotency-key": "order-42" };
    const a = await app.inject({ method: "POST", url: "/v1/invoices", headers: auth, payload: { amount: "10.00" } });
    const b = await app.inject({ method: "POST", url: "/v1/invoices", headers: auth, payload: { amount: "10.00" } });
    expect(b.json().id).toBe(a.json().id);
    expect(b.headers["idempotent-replayed"]).toBe("true");
    const stored = await app.inject({ method: "GET", url: `/v1/invoices/${a.json().id}`, headers: auth });
    expect(stored.statusCode).toBe(200);
    const c = await app.inject({ method: "POST", url: "/v1/invoices", headers: auth, payload: { amount: "11.00" } });
    expect(c.statusCode).toBe(409);
  });
});

it("the same order again after its invoice closed gets a new invoice, not the dead one", async () => {
  const auth = { authorization: `Bearer ${await apiKey()}`, "idempotency-key": "order-42" };
  const order = async (amount: string) => (await app.inject({ method: "POST", url: "/v1/invoices", headers: auth, payload: { amount, order_id: "42" } })).json();
  const first = await order("10.00");
  expect((await order("10.00")).id).toBe(first.id);
  db.prepare("UPDATE invoices SET status = 'expired' WHERE id = ?").run(first.id);
  const second = await order("12.00"); // the price has changed, too
  expect(second).toMatchObject({ status: "new", amount: "12.00" });
  expect((await order("12.00")).id).toBe(second.id);
  db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(second.id);
  expect((await order("12.00")).id).toBe(second.id); // paid is not closed: never a second bill
});

describe("webhooks", () => {
  it("emits signed events in order, retries failures", async () => {
    const auth = { authorization: `Bearer ${await apiKey()}` };
    setSetting(db, "webhook_url", "https://shop.example.com/hook");
    const inv = (await app.inject({ method: "POST", url: "/v1/invoices", headers: auth, payload: { amount: "100.00" } })).json();

    // Simulate an issued address and a confirmed payment.
    const t0 = Date.parse(inv.created_at);
    db.prepare(
      `INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at)
       VALUES (?, 'usdt_trc20', 'TXaddr', 0, '1', 0, 10000, '100000000', ?)`,
    ).run(inv.id, t0);
    db.prepare(
      `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml)
       VALUES ('usdt_trc20:abc:0', ?, 'usdt_trc20', 'TXaddr', 'abc', 0, '100000000', 10000, 'detected', ?, 0, NULL, ?, 'off')`,
    ).run(inv.id, t0 + 1000, t0 + 1000);
    expect(recomputeInvoice(db, inv.id, t0 + 2000).status).toBe("detected");
    db.prepare("UPDATE payments SET status = 'confirmed', confirmations = 19, confirmed_at = ?").run(t0 + 60_000);
    expect(recomputeInvoice(db, inv.id, t0 + 61_000).status).toBe("paid");

    const secret = db.prepare("SELECT value FROM settings WHERE key = 'webhook_secret'").get() as { value: string };
    const received: { type: string; ok: boolean }[] = [];
    let fail = true;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      const body = init.body as string;
      const sig = (init.headers as Record<string, string>)[SIGNATURE_HEADER]!;
      received.push({ type: JSON.parse(body).type, ok: verifySignature(JSON.parse(secret.value), body, sig) });
      if (fail) return new Response("down", { status: 503 });
      return new Response("ok");
    }) as typeof fetch;

    // First event fails: the second must wait behind it (ordered delivery).
    await deliverDue(db, { fetchImpl: fakeFetch });
    expect(received.map((r) => r.type)).toEqual(["invoice.detected"]);
    fail = false;
    await deliverDue(db, { fetchImpl: fakeFetch, now: () => Date.now() + 60_000 });
    await deliverDue(db, { fetchImpl: fakeFetch, now: () => Date.now() + 60_000 });
    expect(received.map((r) => r.type)).toEqual(["invoice.detected", "invoice.detected", "invoice.paid"]);
    expect(received.every((r) => r.ok)).toBe(true);

    // An extra $20 keeps the invoice paid and shows up as overpaid_amount.
    const get = async () => (await app.inject({ method: "GET", url: `/v1/invoices/${inv.id}`, headers: auth })).json();
    expect((await get()).overpaid_amount).toBe("0.00");
    db.prepare(
      `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml)
       VALUES ('usdt_trc20:def:0', ?, 'usdt_trc20', 'TXaddr', 'def', 0, '20000000', 2000, 'confirmed', ?, 19, ?, ?, 'off')`,
    ).run(inv.id, t0 + 70_000, t0 + 70_000, t0 + 70_000);
    expect(recomputeInvoice(db, inv.id, t0 + 71_000).status).toBe("paid");
    expect(await get()).toMatchObject({ status: "paid", received: "120.00", overpaid_amount: "20.00" });
  });
});

describe("database", () => {
  it("snapshots before migrating, refuses a newer schema, keeps 14 daily backups", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-"));
    const file = path.join(dir, "db.sqlite");
    const d = openDb(file);
    migrate(d, { migrations: [{ version: 1, name: "a", sql: "CREATE TABLE a (x INTEGER)" }] });
    const r = migrate(d, {
      snapshotDir: path.join(dir, "b"),
      migrations: [
        { version: 1, name: "a", sql: "CREATE TABLE a (x INTEGER)" },
        { version: 2, name: "b", sql: "CREATE TABLE b (x INTEGER)" },
      ],
    });
    expect(r).toMatchObject({ from: 1, to: 2 });
    expect(fs.existsSync(r.snapshot!)).toBe(true);
    expect(() => migrate(d, { migrations: [{ version: 1, name: "a", sql: "" }] })).toThrow(SchemaTooNewError);

    for (let i = 0; i < DAILY_KEEP + 3; i++) backupNow(d, path.join(dir, "b"), new Date(Date.UTC(2026, 0, 1 + i)));
    const kept = listBackups(path.join(dir, "b"));
    expect(kept).toHaveLength(DAILY_KEEP);
    expect(kept[0]).toContain("20260104");
    // A hosted shop: its copies go off the server, the shared disk keeps two.
    backupNow(d, path.join(dir, "b"), new Date(Date.UTC(2026, 1, 1)), HOSTED_KEEP);
    expect(listBackups(path.join(dir, "b")).map((f) => f.slice(8, 16))).toEqual(["20260117", "20260201"]);
    d.close();
    fs.rmSync(dir, { recursive: true });
  });
});

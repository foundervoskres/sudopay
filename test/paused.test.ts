import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createOwner, rotateApiKey } from "../src/auth/owner.js";
import { Keyring } from "../src/chain/keys.js";
import { ownerOf } from "../src/chain/owned.js";
import { loadConfig } from "../src/config.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { getSetting, setSetting } from "../src/db/settings.js";
import { applyHosting, hostedDefaults, releaseFromHosting } from "../src/hosted.js";
import { getRules, saveRules } from "../src/invoices/rules.js";
import { buildApp } from "../src/http/app.js";
import { getInvoiceRow, recomputeInvoice } from "../src/invoices/service.js";
import { sweepCandidates } from "../src/sweep/common.js";

const KEYRING = new Keyring("test test test test test test test test test test test junk");
let db: DB;
let app: FastifyInstance;
let auth: Record<string, string>;

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  app = await buildApp({ db, keyring: KEYRING, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-data-")), publicUrl: "https://pay.example.com" });
  await createOwner(db, "owner", "correct horse battery");
  auth = { authorization: `Bearer ${rotateApiKey(db)}` };
});
afterEach(() => app.close());

const v1 = (url: string, payload: object) => app.inject({ method: "POST", url: `/v1${url}`, headers: auth, payload });

it("reads the install code and the hosting from the environment", () => {
  expect(loadConfig({})).toMatchObject({ setupCode: null, cloudUrl: null, backedUp: false });
  expect(loadConfig({ SUDOPAY_SETUP_CODE: " abc ", SUDOPAY_CLOUD_URL: "https://example.com/" })).toMatchObject({ setupCode: "abc", cloudUrl: "https://example.com", backedUp: true });
  expect(loadConfig({ SUDOPAY_CASHIER: "1" })).toMatchObject({ cloudUrl: null, backedUp: true, cashier: true });
});

it("hosted: own defaults on the first start only, and the hosting's word lasts only there", () => {
  hostedDefaults(db);
  expect(getRules(db)).toMatchObject({ enabledNetworks: ["usdt_bep20", "btc", "ltc"], clientPaysNetworkFee: true });
  saveRules(db, { enabledNetworks: ["usdt_trc20"] });
  hostedDefaults(db);
  expect(getRules(db).enabledNetworks).toEqual(["usdt_trc20"]);

  const subscription = { paid_until: 7, free: true, month: "29", year: "290" };
  expect(applyHosting(db, { paused: true, pay_before: 5, subscription })).toMatchObject({ set_up: true, first_payment_at: null, stuck: [], gas: null });
  applyHosting(db, {}); // says nothing new: the last word stays
  expect(getSetting(db, "subscription")).toEqual(subscription);
  expect(getSetting(db, "paused")).toBe(true);
  // The free month counts from real money: not from test coins, not from dust.
  db.prepare("INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES ('d', 'u', 'usdt_bep20', 'evm', '0xA', 0, 1)").run();
  const pay = db.prepare("INSERT INTO payments (id, deposit_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, created_at, testnet) VALUES (@id, 'd', 'usdt_bep20', '0xA', @id, 0, '1', @cents, 'confirmed', @at, 1, 1, @testnet)");
  pay.run({ id: "test", cents: 4900, at: 10, testnet: 1 });
  pay.run({ id: "dust", cents: 1, at: 20, testnet: 0 });
  expect(applyHosting(db, {}).first_payment_at).toBe(null);
  pay.run({ id: "real", cents: 4900, at: 30, testnet: 0 });
  expect(applyHosting(db, {}).first_payment_at).toBe(30);
  expect(getSetting(db, "paused")).toBe(true);
  releaseFromHosting(db);
  expect(getSetting(db, "paused")).toBe(false);
  expect(getSetting(db, "pay_before")).toBe(null);
});

it("paused: nothing new is handed out, an invoice made before is still paid and collected", async () => {
  const before = (await v1("/invoices", { amount: "49.00" })).json();
  const deposit = (await v1("/deposits", { customer_id: "u1", network: "usdt_bep20" })).json();
  const link = (await v1("/links", { title: "Coffee", amount: "5.00" })).json();
  setSetting(db, "paused", true);

  expect((await v1("/invoices", { amount: "49.00" })).json().error.code).toBe("paused");
  expect((await app.inject({ method: "POST", url: `/api/link/${link.slug}`, payload: {} })).json().error.code).toBe("paused");
  expect((await v1("/deposits", { customer_id: "u2", network: "usdt_bep20" })).json().error.code).toBe("paused");
  expect((await v1("/deposits", { customer_id: "u1", network: "usdt_bep20" })).json().address).toBe(deposit.address);

  const view = (await app.inject({ method: "POST", url: `/api/pay/${before.id}/network`, payload: { network: "usdt_bep20" } })).json();
  const { address } = view.addresses[0];
  const at = Date.now();
  db.prepare(
    `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml)
     VALUES ('p', ?, 'usdt_bep20', ?, 'tx', 0, '1', 4900, 'confirmed', ?, 1, ?, ?, 'off')`,
  ).run(ownerOf(db, "usdt_bep20", address)!.invoice_id, address, at, at, at);
  recomputeInvoice(db, before.id, at, at);
  expect(getInvoiceRow(db, before.id)!.status).toBe("paid");
  expect(sweepCandidates(db, "usdt_bep20").map((c) => c.address)).toEqual([address]);
});

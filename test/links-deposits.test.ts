import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { createOwner, createSession, rotateApiKey } from "../src/auth/owner.js";
import { initialAml, saveAml } from "../src/aml/didit.js";
import { Keyring } from "../src/chain/keys.js";
import { ownedAddresses, ownerOf } from "../src/chain/owned.js";
import { setXpub } from "../src/chain/merchant-xpub.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { settlePayments } from "../src/invoices/deposits.js";
import { getRules, saveRules } from "../src/invoices/rules.js";
import { cancelInvoice, createInvoice, recomputeInvoice } from "../src/invoices/service.js";
import { createSweep, recheckSweep, sweepCandidates, updateSweep } from "../src/sweep/common.js";

const KEYRING = new Keyring("test test test test test test test test test test test junk");
const TPUB = HDKey.fromMasterSeed(mnemonicToSeedSync("test test test test test test test test test test test junk"), { private: 0x04358394, public: 0x043587cf })
  .derive("m/84'/1'/0'").publicExtendedKey;
let db: DB;
let app: FastifyInstance;
let cookies: Record<string, string>;
let auth: Record<string, string>;

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  app = await buildApp({ db, keyring: KEYRING, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-data-")), publicUrl: "https://pay.example.com" });
  await createOwner(db, "owner", "correct horse battery");
  cookies = { [SESSION_COOKIE]: createSession(db) };
  auth = { authorization: `Bearer ${rotateApiKey(db)}` };
  setSetting(db, "webhook_url", "https://shop.example.com/hook");
});
afterEach(() => app.close());

const v1 = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url: `/v1${url}`, headers: auth, ...(payload ? { payload } : {}) });
const admin = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url: `/api/admin${url}`, cookies, ...(payload ? { payload } : {}) });

let n = 0;
function payTo(address: string, cents: number, at = Date.now()): string {
  const o = ownerOf(db, "usdt_trc20", address)!;
  const id = `usdt_trc20:tx${++n}:0`;
  db.prepare(
    `INSERT INTO payments (id, invoice_id, deposit_id, network, address, from_address, tx_hash, output_index, amount, usd_cents, status, seen_at,
       confirmations, confirmed_at, created_at, aml) VALUES (?, ?, ?, 'usdt_trc20', ?, 'TSender', ?, 0, ?, ?, 'confirmed', ?, 1, ?, ?, ?)`,
  ).run(id, o.invoice_id, o.deposit_id, address, `tx${n}`, String(cents * 10_000), cents, at, at, at, initialAml(db));
  return id;
}
const events = () =>
  (db.prepare("SELECT type, payload FROM webhook_events ORDER BY rowid").all() as { type: string; payload: string }[]).map((e) => ({
    type: e.type,
    data: JSON.parse(e.payload).data,
  }));

it("tells the customer on every page that takes testnet coins only", async () => {
  await v1("POST", "/links", { title: "Tips", slug: "tips" });
  const pages = async () => {
    const inv = (await v1("POST", "/invoices", { amount: "10.00" })).json();
    const deposit = (await v1("POST", "/deposits", { customer_id: "7", network: "usdt_trc20" })).json();
    return ["/api/link/tips", `/api/pay/${inv.id}`, `/api/deposit/${deposit.id}`];
  };
  const flags = (urls: string[]) => Promise.all(urls.map(async (url) => (await app.inject({ url })).json().shop.testnet));
  const real = await pages();
  expect(await flags(real)).toEqual([false, false, false]);
  setSetting(db, "testnet", true);
  expect(await flags(await pages())).toEqual([true, true, true]);
  expect(await flags(real)).toEqual([true, false, false]); // made for real money, whatever the mode is now
});

describe("payment links", () => {
  it("makes a fresh invoice for each customer and counts what was paid", async () => {
    const link = (await v1("POST", "/links", { title: "Logo design", amount: "120.00", slug: "logo" })).json();
    expect(link).toMatchObject({ url: "https://pay.example.com/l/logo", amount: "120.00", active: true, paid_count: 0 });
    expect((await app.inject({ url: "/api/link/logo" })).json()).toMatchObject({ title: "Logo design", amount: "120.00", shop: { name: "pay.example.com" } }); // a shop without a name shows its address

    const pay = () => app.inject({ method: "POST", url: "/api/link/logo", payload: { amount: "1.00" } });
    const a = (await pay()).json().invoice_id;
    const b = (await pay()).json().invoice_id;
    expect(a).not.toBe(b);
    // The link's amount wins over whatever the page sends.
    expect((await v1("GET", `/invoices/${a}`)).json()).toMatchObject({ amount: "120.00", link_id: link.id, description: "Logo design" });
    db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(a);
    expect((await v1("GET", "/links")).json().data[0]).toMatchObject({ paid_count: 1, paid_total: "120.00" });
  });

  it("asks for the amount when the link has none, and respects the minimum", async () => {
    await v1("POST", "/links", { title: "Donate", slug: "donate" });
    const pay = (payload: object) => app.inject({ method: "POST", url: "/api/link/donate", payload });
    expect((await pay({})).json().error.code).toBe("amount_required");
    expect((await pay({ amount: "0.10" })).json().error.code).toBe("amount_too_small");
    expect((await pay({ amount: "7.50" })).statusCode).toBe(200);
    expect((await v1("POST", "/links", { title: "Again", slug: "donate" })).json().error.code).toBe("slug_taken");
  });

  it("stops working when switched off, and limits one visitor", async () => {
    const link = (await admin("POST", "/links", { title: "Tips", amount: "5.00", slug: "tips" })).json();
    const codes = [];
    for (let i = 0; i < 21; i++) codes.push((await app.inject({ method: "POST", url: "/api/link/tips", payload: {} })).statusCode);
    expect(codes.filter((c) => c === 200)).toHaveLength(20);
    expect(codes.at(-1)).toBe(429);
    await admin("PUT", `/links/${link.id}`, { active: false });
    expect((await app.inject({ url: "/api/link/tips" })).statusCode).toBe(404);
  });
});

describe("deposits", () => {
  const open = async (customer_id = "user-7") => (await v1("POST", "/deposits", { customer_id, network: "usdt_trc20" })).json();

  it("gives each customer one permanent address", async () => {
    const a = await open();
    expect(a).toMatchObject({ customer_id: "user-7", url: `https://pay.example.com/d/${a.id}`, min_amount: "5.00", network_fee: "0.00" });
    expect((await open()).address).toBe(a.address);
    expect((await open("user-8")).address).not.toBe(a.address);
    expect(ownedAddresses(db, "usdt_trc20", Date.now() + 5 * 365 * 86_400_000)).toContain(a.address);
  });

  it("credits every payment once, with a webhook, and collects it", async () => {
    const a = await open();
    payTo(a.address, 2500, Date.now() - 60_000);
    settlePayments(db);
    settlePayments(db);
    payTo(a.address, 1000);
    settlePayments(db);
    const got = events();
    expect(got.map((e) => [e.type, e.data.deposit.customer_id, e.data.deposit.credited])).toEqual([
      ["deposit", "user-7", "25.00"],
      ["deposit", "user-7", "10.00"],
    ]);
    expect(sweepCandidates(db, "usdt_trc20").map((c) => c.address)).toEqual([a.address]);
    const page = (await app.inject({ url: `/api/deposit/${a.id}` })).json();
    expect(page).toMatchObject({ address: a.address, deposits: [{ credited: "10.00" }, { credited: "25.00" }] });
    expect(JSON.stringify(page)).not.toContain("user-7"); // the shop's own id stays private
  });

  it("takes the network fee from the credit when the customer pays it, and ignores dust", async () => {
    saveRules(db, { clientPaysNetworkFee: true, networkFeeOverride: { usdt_trc20: "8" } });
    db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES ('TRX', '0.25', '{}', 0)").run();
    const a = await open();
    payTo(a.address, 2500);
    payTo(a.address, 0);
    settlePayments(db);
    expect(events().map((e) => e.data.deposit)).toMatchObject([{ value_usd: "25.00", network_fee: "2.00", credited: "23.00" }]);
  });

  it("holds a risky sender until the merchant credits or closes the payment", async () => {
    saveAml(db, { enabled: true, apiKey: "k", threshold: 70 });
    const a = await open();
    const [first, second] = [payTo(a.address, 2500), payTo(a.address, 900)];
    settlePayments(db);
    expect(events()).toHaveLength(0);
    db.prepare("UPDATE payments SET aml = 'hit'").run();
    settlePayments(db);
    expect(events()).toHaveLength(0);
    expect(sweepCandidates(db, "usdt_trc20")).toHaveLength(0);
    const waiting = (await admin("GET", "/overview")).json().attention.filter((x: { kind: string }) => x.kind === "deposit_review");
    expect(waiting).toHaveLength(2);

    expect((await admin("POST", `/payments/${encodeURIComponent(first)}/credit`)).statusCode).toBe(200);
    expect((await admin("POST", `/payments/${encodeURIComponent(second)}/handled`)).statusCode).toBe(200);
    expect(events().map((e) => e.data.deposit.credited)).toEqual(["25.00"]);
    expect((await admin("POST", `/payments/${encodeURIComponent(first)}/credit`)).statusCode).toBe(404);
  });
});

describe("merchant decisions", () => {
  it("keeps money sent to a cancelled invoice visible until it is dealt with", async () => {
    const inv = createInvoice(db, { amountCents: 1000 });
    await app.inject({ method: "POST", url: `/api/pay/${inv.id}/network`, payload: { network: "usdt_trc20" } });
    expect((await admin("POST", `/invoices/${inv.id}/cancel`)).json().status).toBe("cancelled");
    const address = db.prepare("SELECT address FROM invoice_addresses").pluck().get() as string;
    const id = payTo(address, 1000);
    expect(recomputeInvoice(db, inv.id, Date.now()).status).toBe("cancelled");
    const orphans = async () =>
      (await admin("GET", "/overview")).json().attention.filter((x: { kind: string }) => x.kind === "payment_without_invoice");
    expect(await orphans()).toMatchObject([{ id, invoice_id: inv.id }]);
    expect((await admin("POST", `/payments/${encodeURIComponent(id)}/credit`)).statusCode).toBe(404);
    expect((await admin("POST", `/payments/${encodeURIComponent(id)}/handled`)).statusCode).toBe(200);
    expect(await orphans()).toHaveLength(0);
  });

  it("does not cancel an invoice that has money", () => {
    const inv = createInvoice(db, { amountCents: 1000 });
    db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(inv.id);
    expect(() => cancelInvoice(db, inv.id)).toThrow(/cannot be cancelled/);
  });

  it("rechecks a stuck collection: same transaction if unclear, a new one if it failed on chain", () => {
    const make = (error: string) => {
      const s = createSweep(db, { network: "usdt_bep20", address: "0x1", derivation_index: 0, destination: "0x2", amount: "1", status: "transfer" });
      updateSweep(db, s.id, { status: "review", transfer_tx: "0xaa", transfer_raw: "0xbb", error });
      expect(recheckSweep(db, s.id)).toBe(true);
      expect(recheckSweep(db, s.id)).toBe(false);
      return db.prepare("SELECT status, transfer_raw FROM sweeps WHERE id = ?").get(s.id);
    };
    expect(make("transaction not mined for 30 minutes")).toEqual({ status: "transfer", transfer_raw: "0xbb" });
    expect(make("USDT transfer reverted")).toEqual({ status: "gas", transfer_raw: null });
  });
});

describe("networks", () => {
  it("does not offer LTC on testnet, where it has no data source", async () => {
    setSetting(db, "testnet", true);
    setXpub(db, "btc", TPUB, "p2wpkh");
    expect((await admin("PUT", "/networks", { enabled: ["usdt_trc20", "ltc"] })).json().error.code).toBe("network_unavailable");
    saveRules(db, { enabledNetworks: [...getRules(db).enabledNetworks, "btc", "ltc"] });
    expect(JSON.parse(createInvoice(db, { amountCents: 1000 }).networks)).toEqual(["usdt_trc20", "usdt_bep20", "btc"]);
    expect((await v1("POST", "/deposits", { customer_id: "u", network: "btc" })).json().address).toMatch(/^tb1q/);
  });
});

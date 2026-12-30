import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { Keyring, seedPath } from "../src/chain/keys.js";
import { totpCode } from "../src/auth/totp.js";
import { getCollectAddress } from "../src/sweep/common.js";
import { saveRules } from "../src/invoices/rules.js";
import { getSetting, setSetting } from "../src/db/settings.js";

const WORDS = "test test test test test test test test test test test junk";
const PASSWORD = "correct horse battery";
let db: DB;
let app: FastifyInstance;
let cookies: Record<string, string>;

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-admin-"));
  fs.writeFileSync(seedPath(dataDir), `${WORDS}\n`);
  app = await buildApp({ db, keyring: new Keyring(WORDS), dataDir, publicUrl: "https://pay.example.com", setupCode: "CODE" });
  const res = await app.inject({ method: "POST", url: "/api/setup", payload: { code: "CODE", username: "owner", password: PASSWORD } });
  cookies = { [SESSION_COOKIE]: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
});
afterEach(async () => {
  await app.close();
  db.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/admin${url}`, cookies, ...(payload ? { payload } : {}) });

describe("admin", () => {
  it("requires a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/admin/overview" })).statusCode).toBe(401);
    expect((await call("GET", "/overview")).statusCode).toBe(200);
  });

  it("changes the collection address only with the password, and validates it", async () => {
    const tron = "TW9NatR1VLiQaZJHFh2JG8E9RjexWRrxRp";
    expect((await call("PUT", "/wallet/collect", { network: "usdt_trc20", address: tron })).statusCode).toBe(403);
    expect((await call("PUT", "/wallet/collect", { network: "usdt_trc20", address: tron, password: "wrong one!!" })).statusCode).toBe(403);
    const bad = await call("PUT", "/wallet/collect", { network: "usdt_trc20", address: "0x934abdD6314f273FACFBf90F5c0df028C51D5952", password: PASSWORD });
    expect(bad.json().error.code).toBe("invalid_address");
    expect((await call("PUT", "/wallet/collect", { network: "usdt_trc20", address: tron, password: PASSWORD })).statusCode).toBe(200);
    expect(getCollectAddress(db, "usdt_trc20")).toBe(tron);
    const bsc = await call("PUT", "/wallet/collect", { network: "usdt_bep20", address: "0x934abdd6314f273facfbf90f5c0df028c51d5952", password: PASSWORD });
    expect(bsc.json().address).toBe("0x934abdD6314f273FACFBf90F5c0df028C51D5952"); // checksummed
    // One wrong character: the checksum in the capital letters gives it away.
    const typo = await call("PUT", "/wallet/collect", { network: "usdt_bep20", address: "0x934abdD6314f273FACFBf90F5c0df028C51D5953", password: PASSWORD });
    expect(typo.json().error.code).toBe("invalid_address");
    expect(getCollectAddress(db, "usdt_bep20")).toBe("0x934abdD6314f273FACFBf90F5c0df028C51D5952");
  });

  it("shows the backup key with the password and confirms it by three words", async () => {
    expect((await call("POST", "/wallet/backup-key", {})).statusCode).toBe(403);
    const shown = (await call("POST", "/wallet/backup-key", { password: PASSWORD })).json();
    expect(shown.words.join(" ")).toBe(WORDS);
    const words = WORDS.split(" ");
    const wrong = Object.fromEntries(shown.confirm_positions.map((p: number) => [p, "nope"]));
    expect((await call("POST", "/wallet/backup-key/confirm", { answers: wrong })).statusCode).toBe(400);
    const right = Object.fromEntries(shown.confirm_positions.map((p: number) => [p, words[p - 1]]));
    expect((await call("POST", "/wallet/backup-key/confirm", { answers: right })).statusCode).toBe(200);
    expect((await call("GET", "/overview")).json().checklist.backup_key).toBe(true);
  });

  it("turns 2FA on; then login and dangerous actions need the code", async () => {
    const setup = (await call("POST", "/2fa/setup", { password: PASSWORD })).json();
    expect(setup.otpauth_url).toContain("otpauth://totp/");
    expect((await call("POST", "/2fa/enable", { code: "000000" })).statusCode).toBe(400);
    expect((await call("POST", "/2fa/enable", { code: totpCode(setup.secret, Date.now()) })).statusCode).toBe(200);

    const noCode = await app.inject({ method: "POST", url: "/api/login", payload: { username: "owner", password: PASSWORD } });
    expect(noCode.json().error.code).toBe("totp_required");
    const withCode = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { username: "owner", password: PASSWORD, code: totpCode(setup.secret, Date.now()) },
    });
    expect(withCode.statusCode).toBe(200);

    // With 2FA on, the password alone no longer unlocks the backup key.
    expect((await call("POST", "/wallet/backup-key", { password: PASSWORD })).statusCode).toBe(403);
    expect((await call("POST", "/wallet/backup-key", { code: totpCode(setup.secret, Date.now()) })).statusCode).toBe(200);
  });

  it("leaves the checkout language to the customer's browser until the shop picks one", async () => {
    const inv = (await call("POST", "/invoices", { amount: "5.00" })).json();
    const language = async () => (await app.inject({ url: `/api/pay/${inv.id}` })).json().shop.language;
    expect(await language()).toBeNull();
    await call("PUT", "/shop", { language: "ru" });
    expect(await language()).toBe("ru");
    await call("PUT", "/shop", { language: "auto" });
    expect(await language()).toBeNull();
  });

  it("an open session alone can't set up its own 2FA", async () => {
    expect((await call("POST", "/2fa/setup")).statusCode).toBe(403);
    const denied = await call("POST", "/2fa/setup", { password: "wrong one!!" });
    expect(denied.json().error.code).toBe("reauth_failed");
    expect(denied.json().secret).toBeUndefined();
    expect((await call("POST", "/2fa/enable", { code: "000000" })).json().error.code).toBe("setup_first");
  });

  it("stops guessing of the 2FA code", async () => {
    const setup = (await call("POST", "/2fa/setup", { password: PASSWORD })).json();
    await call("POST", "/2fa/enable", { code: totpCode(setup.secret, Date.now()) });
    for (let i = 0; i < 10; i++) expect((await call("POST", "/2fa/disable", { code: "abc" })).statusCode).toBe(403);
    expect((await call("POST", "/2fa/disable", { code: totpCode(setup.secret, Date.now()) })).statusCode).toBe(429);
  });

  it("a leaked webhook secret is replaced, but not by an open session alone", async () => {
    const old = (await call("GET", "/webhooks")).json().secret;
    expect((await call("POST", "/webhooks/secret", {})).statusCode).toBe(403);
    const { secret } = (await call("POST", "/webhooks/secret", { password: PASSWORD })).json();
    expect(secret).toMatch(/^whsec_.{20,}/);
    expect(secret).not.toBe(old);
    expect((await call("GET", "/webhooks")).json().secret).toBe(secret);
  });

  const login = (payload: object, remoteAddress = "10.0.0.1") =>
    app.inject({ method: "POST", url: "/api/login", remoteAddress, payload: { username: "owner", password: PASSWORD, ...payload } }).then((r) => r.statusCode);

  it("behind a proxy, addresses written by the visitor don't give more tries", async () => {
    const behind = await buildApp({ db, keyring: new Keyring(WORDS), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-admin-")), publicUrl: "https://pay.example.com", trustProxy: true });
    const guess = (i: number, visitor: string, proxy: string) =>
      behind
        .inject({ method: "POST", url: "/api/login", remoteAddress: proxy, headers: { "x-forwarded-for": visitor && `10.9.9.${i}, 198.51.100.${i}, ${visitor}` }, payload: { username: "owner", password: "wrong password" } })
        .then((r) => r.statusCode);
    const tries = async (visitor: string, proxy: string) => {
      const got = [];
      for (let i = 0; i < 12; i++) got.push(await guess(i, visitor, proxy));
      return got.filter((c) => c === 401).length;
    };
    expect(await tries("203.0.113.5", "172.18.0.2")).toBe(10); // a proxy that adds to the header
    expect(await tries("203.0.113.6", "203.0.113.7")).toBe(10); // straight to the port, past the proxy
    expect(await guess(0, "203.0.113.8", "172.18.0.2")).toBe(401); // somebody else is not locked out
    await behind.close();
  });

  it("a burst of passwords gets no more tries than one after another", async () => {
    const codes = await Promise.all(Array.from({ length: 30 }, (_, i) => login({ password: `guess number ${i}` })));
    expect(codes.filter((c) => c === 401)).toHaveLength(10);
    expect(codes.filter((c) => c === 429)).toHaveLength(20);
    expect(await login({})).toBe(429);
    expect(await login({}, "10.0.0.2")).toBe(200); // the owner's own address is free
    const again = await Promise.all(Array.from({ length: 30 }, (_, i) => call("POST", "/password", { current: `guess number ${i}`, password: "another long password" })));
    expect(again.filter((r) => r.statusCode === 403)).toHaveLength(10);
  }, 30_000);

  it("wrong 2FA codes are counted together, whatever address they come from", async () => {
    const setup = (await call("POST", "/2fa/setup", { password: PASSWORD })).json();
    await call("POST", "/2fa/enable", { code: totpCode(setup.secret, Date.now()) });
    expect(await login({})).toBe(401); // asked for the code
    expect(await login({ code: totpCode(setup.secret, Date.now()) })).toBe(200);
    const codes = await Promise.all(Array.from({ length: 30 }, (_, i) => login({ code: "abc" }, `10.0.1.${i}`)));
    expect(codes.filter((c) => c === 401)).toHaveLength(10);
    expect(await login({ code: totpCode(setup.secret, Date.now()) }, "10.0.2.1")).toBe(429);
  }, 30_000);

  it("a warning about the other mode's gas doesn't keep this one quiet", async () => {
    setSetting(db, "low_gas_notified_usdt_trc20", Date.now());
    setSetting(db, "stuck_notified_usdt_trc20", Date.now());
    expect((await call("PUT", "/networks", { testnet: true })).statusCode).toBe(200);
    expect(getSetting(db, "low_gas_notified_usdt_trc20") ?? null).toBeNull();
    expect(getSetting(db, "stuck_notified_usdt_trc20") ?? null).toBeNull();
  });

  it("changes the password with 2FA on", async () => {
    const setup = (await call("POST", "/2fa/setup", { password: PASSWORD })).json();
    await call("POST", "/2fa/enable", { code: totpCode(setup.secret, Date.now()) });
    expect((await call("POST", "/password", { current: "wrong one!!", password: "another long password" })).statusCode).toBe(403);
    expect((await call("POST", "/password", { current: PASSWORD, password: "another long password" })).statusCode).toBe(200);
  });

  it("stops asking for 2FA when the owner goes without it, and asks again after it was on", async () => {
    const skipped = async () => (await call("GET", "/overview")).json().two_fa_skipped;
    expect(await skipped()).toBe(false);
    expect((await call("POST", "/2fa/skip")).statusCode).toBe(200);
    expect(await skipped()).toBe(true);
    const setup = (await call("POST", "/2fa/setup", { password: PASSWORD })).json();
    await call("POST", "/2fa/enable", { code: totpCode(setup.secret, Date.now()) });
    expect(await skipped()).toBe(false);
  });

  it("counts the first payment only in real coins", async () => {
    const inv = (await call("POST", "/invoices", { amount: "1.00" })).json();
    const pay = (id: string, testnet: number) =>
      db
        .prepare(
          `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, created_at, aml, testnet)
           VALUES (?, ?, 'usdt_bep20', '0xa', ?, 0, '1', 100, 'confirmed', 1, 1, 1, 'off', ?)`,
        )
        .run(id, inv.id, id, testnet);
    pay("a", 1);
    expect((await call("GET", "/overview")).json().checklist.payment).toBe(false);
    pay("b", 0);
    expect((await call("GET", "/overview")).json().checklist.payment).toBe(true);
  });

  it("edits rules and shows the network fee in coin and USD", async () => {
    db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES ('TRX', '0.25', '{}', ?)").run(Date.now());
    const put = await call("PUT", "/rules", { clientPaysNetworkFee: true, sweepMinCents: { usdt_trc20: 1000 } });
    expect(put.statusCode).toBe(200);
    const r = (await call("GET", "/rules")).json();
    expect(r.network_fees.usdt_trc20).toMatchObject({ gas: "8", gas_asset: "TRX", usd: "2.00", source: "start" });
    expect(r.sweep_thresholds).toMatchObject({ usdt_trc20: "10.00", usdt_bep20: "1.00" });
    await call("PUT", "/rules", { networkFeeOverride: { usdt_trc20: "10" } });
    expect((await call("GET", "/rules")).json().network_fees.usdt_trc20).toMatchObject({ usd: "2.50", source: "override" });
    expect((await call("PUT", "/rules", { bogus: 1 })).statusCode).toBe(400);
  });

  it("creates an invoice from the admin and refuses unreleased networks", async () => {
    const inv = (await call("POST", "/invoices", { amount: "25.00", description: "Logo design" })).json();
    expect(inv).toMatchObject({ status: "new", amount: "25.00", checkout_url: `https://pay.example.com/pay/${inv.id}` });
    expect((await call("PUT", "/networks", { enabled: ["btc"] })).json().error.code).toBe("xpub_required");
    // Test coins sent to the same addresses while the shop took real money are not looked for.
    db.prepare("INSERT INTO chain_cursors (network, mode, block, block_time, updated_at) VALUES ('usdt_bep20', 'testnet', 1, 1, 1), ('usdt_bep20', 'mainnet', 1, 1, 1)").run();
    expect((await call("PUT", "/networks", { testnet: true })).json().testnet).toBe(true);
    expect(db.prepare("SELECT mode FROM chain_cursors").pluck().all()).toEqual(["mainnet"]);
  });

  it("accepts an underpaid invoice and records a refund", async () => {
    const inv = (await call("POST", "/invoices", { amount: "25.00" })).json();
    db.prepare("UPDATE invoices SET status = 'underpaid', received_cents = 2000 WHERE id = ?").run(inv.id);
    expect((await call("POST", `/invoices/${inv.id}/accept`)).json().status).toBe("paid");
    expect((await call("POST", `/invoices/${inv.id}/refund`, { tx_hash: "abcdef0123456789" })).json().status).toBe("refunded");
    expect((await call("POST", `/invoices/${inv.id}/accept`)).statusCode).toBe(400);
  });

  it("BTC by xpub: first addresses to compare, then one address per invoice from the merchant's wallet", async () => {
    const zpub = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
    expect((await call("PUT", "/wallet/xpub", { network: "btc", xpub: zpub })).statusCode).toBe(403);
    const bad = await call("PUT", "/wallet/xpub", { network: "btc", xpub: `${zpub.slice(0, -1)}t`, password: PASSWORD });
    expect(bad.json().error.code).toBe("invalid_xpub");
    const ok = (await call("PUT", "/wallet/xpub", { network: "btc", xpub: zpub, password: PASSWORD })).json();
    expect(ok.first_addresses[0]).toBe("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    expect((await call("PUT", "/networks", { enabled: ["usdt_trc20", "btc"] })).statusCode).toBe(200);
    // BTC needs no collection address: the checklist item is about USDT only.
    expect((await call("GET", "/overview")).json().checklist.collect_addresses).toBe(false);
    await call("PUT", "/wallet/collect", { network: "usdt_trc20", address: "TW9NatR1VLiQaZJHFh2JG8E9RjexWRrxRp", password: PASSWORD });
    expect((await call("GET", "/overview")).json().checklist.collect_addresses).toBe(true);
    db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES ('BTC', '100000', '{}', ?)").run(Date.now());
    const pick = async () => {
      const inv = (await call("POST", "/invoices", { amount: "50.00", networks: ["btc"] })).json();
      return (await app.inject({ method: "POST", url: `/api/pay/${inv.id}/network`, payload: { network: "btc" } })).json();
    };
    const a = await pick();
    const b = await pick();
    expect(a.addresses[0]).toMatchObject({ address: "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", amount_due: "0.0005" });
    expect(b.addresses[0].address).toBe("bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g");
  });

  it("admin invoice: order number, time to pay, bad amount; list by several statuses", async () => {
    const inv = (await call("POST", "/invoices", { amount: "49", description: "Starter", order_id: "1042", expires_in: 3600 })).json();
    expect(inv).toMatchObject({ amount: "49.00", order_id: "1042", description: "Starter" });
    expect(Date.parse(inv.expires_at) - Date.parse(inv.created_at)).toBe(3_600_000);
    const bad = await call("POST", "/invoices", { amount: "abc" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("invalid_amount");
    db.prepare("UPDATE invoices SET status = 'underpaid' WHERE id = ?").run(inv.id);
    const other = (await call("POST", "/invoices", { amount: "10" })).json();
    db.prepare("UPDATE invoices SET status = 'review' WHERE id = ?").run(other.id);
    await call("POST", "/invoices", { amount: "11" });
    const list = (await call("GET", "/invoices?status=underpaid,review")).json();
    expect(list.data.map((i: { id: string }) => i.id).sort()).toEqual([inv.id, other.id].sort());
  });

  it("networks: token contracts, explorers and gas addresses for the current mode", async () => {
    const main = (await call("GET", "/networks")).json();
    expect(main.tokens).toEqual({ usdt_trc20: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", usdt_bep20: "0x55d398326f99059fF775485246999027B3197955" });
    expect(main.explorer_tx.usdt_bep20).toBe("https://bscscan.com/tx/");
    expect(main.gas.tron).toMatch(/^T/);
    expect(main.gas.evm).toMatch(/^0x/);
    await call("PUT", "/networks", { testnet: true });
    const test = (await call("GET", "/networks")).json();
    expect(test.tokens.usdt_trc20).toBe("TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf");
    expect(test.explorer_tx.btc).toBe("https://mempool.space/testnet4/tx/");
  });

  it("test mode: a network that is on but can't work there doesn't block changing the others", async () => {
    saveRules(db, { enabledNetworks: ["usdt_trc20", "usdt_bep20", "btc", "ltc"] });
    await call("PUT", "/networks", { testnet: true });
    const res = await call("PUT", "/networks", { enabled: ["usdt_trc20", "btc", "ltc"] });
    expect(res.json()).toEqual({ testnet: true, enabled: ["usdt_trc20", "btc", "ltc"] });
    await call("PUT", "/networks", { enabled: ["usdt_trc20"] });
    expect((await call("PUT", "/networks", { enabled: ["usdt_trc20", "ltc"] })).json().error.code).toBe("network_unavailable");
    expect((await call("PUT", "/networks", { enabled: ["usdt_trc20", "btc"] })).json().error.code).toBe("xpub_required");
  });

  it("does not turn AML or energy rental on without keys", async () => {
    expect((await call("PUT", "/aml", { enabled: true })).json().error.code).toBe("api_key_required");
    expect((await call("GET", "/aml")).json().enabled).toBe(false);
    expect((await call("PUT", "/aml", { enabled: true, api_key: "dk_test" })).json()).toMatchObject({ enabled: true, has_key: true });
    expect((await call("PUT", "/energy", { enabled: true, api_key: "k" })).json().error.code).toBe("api_key_required");
    expect((await call("GET", "/energy")).json().enabled).toBe(false);
    // Tronergy has one key and no secret
    expect((await call("PUT", "/energy", { enabled: true, provider: "tronergy" })).json().error.code).toBe("api_key_required");
    expect((await call("PUT", "/energy", { enabled: true, provider: "tronergy", api_key: "k" })).json()).toMatchObject({ provider: "tronergy", enabled: true, has_key: true });
    // The key of one service never goes to another: a switch needs a new one, and drops the old one when rental is off
    expect((await call("PUT", "/energy", { provider: "catfee" })).json().error.code).toBe("api_key_required");
    expect((await call("PUT", "/energy", { provider: "catfee", api_key: "c", api_secret: "cs" })).json()).toMatchObject({ provider: "catfee", has_key: true });
    expect((await call("PUT", "/energy", { provider: "tronpool" })).json().error.code).toBe("api_key_required");
    expect((await call("PUT", "/energy", { provider: "tronpool", api_key: "t" })).json().error.code).toBe("api_key_required");
    expect((await call("PUT", "/energy", { provider: "tronergy" })).json().error.code).toBe("api_key_required");
    expect((await call("GET", "/energy")).json()).toMatchObject({ provider: "catfee", has_key: true });
    expect((await call("PUT", "/energy", { max_trx: "4" })).json()).toMatchObject({ provider: "catfee", has_key: true, max_trx: "4" });
    expect((await call("PUT", "/energy", { enabled: false, provider: "tronergy" })).json()).toMatchObject({ provider: "tronergy", has_key: false });
    expect((await call("PUT", "/energy", { enabled: true })).json().error.code).toBe("api_key_required");
  });

  it("serves the web app for the admin pages with the strict CSP", async () => {
    const webDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-web-"));
    fs.writeFileSync(path.join(webDir, "index.html"), "<!doctype html><div id=root></div>");
    const web = await buildApp({ db, keyring: new Keyring(WORDS), dataDir: webDir, publicUrl: "https://pay.example.com", webDir });
    for (const url of ["/", "/login", "/setup", "/admin", "/admin/invoices/inv_1", "/admin/wallet", "/admin/settings/wallet", "/pay/inv_1"]) {
      const res = await web.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    // Nobody may frame a payment page; the admin frames only the example one.
    const frames = async (url: string) => /frame-ancestors ('\w+')/.exec(String((await web.inject({ url })).headers["content-security-policy"]))?.[1];
    expect(await frames("/pay/inv_1")).toBe("'none'");
    expect(await frames("/admin")).toBe("'none'");
    expect(await frames("/pay/preview")).toBe("'self'");
    expect((await web.inject({ method: "GET", url: "/nope" })).statusCode).toBe(404);
    await web.close();
  });
});

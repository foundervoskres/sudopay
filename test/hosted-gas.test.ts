import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { createOwner } from "../src/auth/owner.js";
import { Keyring } from "../src/chain/keys.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { applyHosting, hostedDefaults, releaseFromHosting } from "../src/hosted.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { saveRules } from "../src/invoices/rules.js";
import { stuckTransfers } from "../src/notify/messages.js";
import { checkGas, hostPaysGas } from "../src/sweep/gas.js";

const KEYRING = new Keyring("test test test test test test test test test test test junk");
const PASSWORD = "correct horse battery";
let db: DB;

const gas = (network: string, coin: string) => ({ network, address: `${coin}-address`, coin, balance: "0", low: true, lasts: 0, per: "1", first: null });
const low = () => setSetting(db, "gas_balances", { testnet: false, at: Date.now(), list: [gas("usdt_bep20", "BNB"), gas("usdt_trc20", "TRX")] });

async function shown() {
  const app = await buildApp({ db, keyring: KEYRING, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-data-")), publicUrl: "https://pay.example.com" });
  const r = await app.inject({ method: "POST", url: "/api/login", payload: { username: "owner", password: PASSWORD } });
  const cookies = { [SESSION_COOKIE]: r.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
  const get = async (url: string) => (await app.inject({ method: "GET", url: `/api/admin${url}`, cookies })).json();
  const asked = (await get("/overview")).attention.filter((a: { kind: string }) => a.kind === "low_gas").map((a: { network: string }) => a.network);
  await app.close();
  return asked;
}
const notified = async () => {
  await checkGas(db, KEYRING);
  return db.prepare("SELECT key FROM settings WHERE key LIKE 'low_gas_notified_%' ORDER BY key").pluck().all();
};

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  await createOwner(db, "owner", PASSWORD);
  setSetting(db, "telegram", { botToken: "1:a", botUsername: "b", chatId: 7, linkCode: null, lang: "en", user: null });
});

it("hosted: the owner is asked for TRX only, the hosting still hears about BNB", async () => {
  hostedDefaults(db);
  saveRules(db, { enabledNetworks: ["usdt_bep20", "usdt_trc20"] });
  low();
  expect(await shown()).toEqual(["usdt_trc20"]);
  expect(await notified()).toEqual(["low_gas_notified_usdt_trc20"]);
  expect(applyHosting(db, {}).gas).toEqual({ address: "BNB-address", balance: "0" });
});

it("on one's own server, and after leaving the hosting, both are asked for", async () => {
  hostedDefaults(db);
  releaseFromHosting(db);
  saveRules(db, { enabledNetworks: ["usdt_bep20", "usdt_trc20"] });
  low();
  expect(await shown()).toEqual(["usdt_bep20", "usdt_trc20"]);
  expect(await notified()).toEqual(["low_gas_notified_usdt_bep20", "low_gas_notified_usdt_trc20"]);
});

it("test coins are never the hosting's", () => {
  hostedDefaults(db);
  expect(hostPaysGas(db, "usdt_bep20")).toBe(true);
  setSetting(db, "testnet", true);
  expect(hostPaysGas(db, "usdt_bep20")).toBe(false);
});

it("stuck USDT: the owner of a hosted shop is not sent to a wallet they don't fill", () => {
  const d = { network: "usdt_bep20" as const, payments: 1, amount: "1000000000000000000" };
  expect(stuckTransfers("en", { ...d, hostPays: true }).lines.join()).not.toContain("gas");
  expect(stuckTransfers("en", { ...d, hostPays: false }).lines.join()).toContain("gas wallet");
});

it("hosted: the shop says how much disk it takes with its copies, not only the database", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-hosted-"));
  const shop = openDb(path.join(dir, "sudopay.db"));
  migrate(shop);
  const alone = applyHosting(shop, {}).bytes;
  fs.mkdirSync(path.join(dir, "backups", "before-restore-1"), { recursive: true });
  fs.writeFileSync(path.join(dir, "backups", "before-restore-1", "sudopay.db"), Buffer.alloc(3_000_000));
  expect(applyHosting(shop, {}).bytes - alone).toBeGreaterThanOrEqual(3_000_000);
  shop.close();
});

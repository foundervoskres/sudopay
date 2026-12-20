import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createOwner } from "../src/auth/owner.js";
import { Keyring } from "../src/chain/keys.js";
import { migrate, openDb } from "../src/db/index.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";

it("the demo lets visitors look and decide, but not change the shop, however the address is written", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-demo-"));
  const db = openDb(path.join(dataDir, "sudopay.db"));
  migrate(db);
  await createOwner(db, "demo", "a long password for the demo");
  const app = await buildApp({ db, keyring: new Keyring("test test test test test test test test test test test junk"), dataDir, publicUrl: "https://demo.example.com", demo: true });
  const login = await app.inject({ method: "POST", url: "/api/demo/login" });
  const cookies = { [SESSION_COOKIE]: login.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
  const call = (method: "POST" | "PUT", url: string, payload: object) => app.inject({ method, url, cookies, payload });

  for (const admin of ["/api/admin", "/api/%61dmin", "/%61pi/admin", "/api/admi%6E"]) {
    for (const [method, what, body] of [
      ["PUT", "/shop", { name: "Hacked" }],
      ["PUT", "/networks", { testnet: false }],
      ["POST", "/sources/check", { network: "usdt_bep20", url: "http://127.0.0.1:1/" }],
    ] as const) {
      const res = await call(method, admin + what, body);
      expect([admin + what, res.statusCode, res.json().error?.code]).toEqual([admin + what, 403, "demo_disabled"]);
    }
  }
  const inv = await call("POST", "/api/admin/invoices", { amount: "5.00" });
  expect(inv.statusCode).toBeLessThan(300);
  expect((await call("POST", `/api/admin/invoices/${inv.json().id}/cancel`, {})).statusCode).toBeLessThan(300);
  await app.close();
  db.close();
});

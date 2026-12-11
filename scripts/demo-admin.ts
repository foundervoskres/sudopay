/**
 * Admin demo: starts the real server on a throwaway data dir with an owner, a shop, rules and a
 * few dozen invoices in every state, plus collections, webhook events and one skipped block range.
 * Prints the login and a generated password. Nothing touches a chain.
 *
 *   pnpm build:web && pnpm tsx scripts/demo-admin.ts [--port 8092] [--lang ru|en] [--testnet]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { buildApp } from "../src/http/app.js";
import { Keyring } from "../src/chain/keys.js";
import { createOwner } from "../src/auth/owner.js";
import { seedDemo } from "../src/demo.js";

const { values: args } = parseArgs({
  options: {
    port: { type: "string", default: "8092" },
    lang: { type: "string", default: "ru" },
    testnet: { type: "boolean", default: false },
  },
});
const port = Number(args.port);
const base = `http://localhost:${port}`;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-admin-demo-"));
const db = openDb(path.join(dataDir, "sudopay.db"));
migrate(db);
const keyring = new Keyring("test test test test test test test test test test test junk");

const password = crypto.randomBytes(15).toString("base64url");
await createOwner(db, "demo", password);

const counts = seedDemo(db, keyring, { lang: args.lang === "en" ? "en" : "ru", testnet: !!args.testnet });

const app = await buildApp({ db: db as DB, keyring, dataDir, publicUrl: base });
await app.listen({ port, host: "127.0.0.1" });
const total = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`SudoPay admin demo on ${base}/login   (data: ${dataDir})`);
console.log(`login: demo   password: ${password}`);
console.log(`${total} invoices: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}`);

const stop = async () => {
  await app.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOwner } from "../src/auth/owner.js";
import { Keyring, loadOrCreateMnemonic, seedPath } from "../src/chain/keys.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { unpackBackup } from "../src/db/archive.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { autoBackupTick, getR2Backup } from "../src/notify/auto-backup.js";
import { signR2 } from "../src/notify/r2.js";
import { telegramTick } from "../src/notify/telegram.js";

const PASSWORD = "correct horse battery";
const HOUR = 3_600_000;
const URL_ = `https://${"a1".repeat(16)}.r2.cloudflarestorage.com/backups`;
const KEYS = { url: URL_, key_id: "key-id", secret: "very-secret" };

let dir: string;
let db: DB;
let calls: { method: string; url: string; body: Buffer | null }[];
let texts: string[];
let refuse: string | null;
let call: (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => Promise<{ statusCode: number; body: string; json: () => any }>;

const net = (async (url: string, init?: RequestInit) => {
  if (url.includes("api.telegram.org")) {
    texts.push(JSON.parse(String(init!.body)).text);
    return Response.json({ ok: true });
  }
  if (refuse) return new Response(`<?xml version="1.0"?><Error><Code>X</Code><Message>${refuse}</Message></Error>`, { status: 403 });
  calls.push({ method: init!.method!, url, body: init!.body ? Buffer.from(init!.body as Uint8Array) : null });
  return new Response(null, { status: init!.method === "DELETE" ? 204 : 200 });
}) as typeof fetch;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-r2-"));
  db = openDb(path.join(dir, "sudopay.db"));
  migrate(db);
  await createOwner(db, "owner", PASSWORD);
  calls = [];
  texts = [];
  refuse = null;
  vi.stubGlobal("fetch", net);
  const app = await buildApp({ db, keyring: new Keyring(loadOrCreateMnemonic(dir)), dataDir: dir, publicUrl: "https://pay.example.com" });
  const r = await app.inject({ method: "POST", url: "/api/login", payload: { username: "owner", password: PASSWORD } });
  const cookies = { [SESSION_COOKIE]: r.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
  call = (method, url, payload) => app.inject({ method, url: `/api/admin${url}`, cookies, ...(payload ? { payload } : {}) });
});
afterEach(() => vi.unstubAllGlobals());

it("sends the first file when turned on, then one a day, and deletes the one from a month ago", async () => {
  expect((await call("PUT", "/backup/r2", { ...KEYS, url: `${URL_}/` })).json()).toEqual({ on: true });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toMatch(new RegExp(`^${URL_}/pay\\.example\\.com/sudopay-backup-\\d{4}-\\d\\d-\\d\\d\\.sudopay$`));
  expect(unpackBackup(calls[0]!.body!, PASSWORD).seed).toBe(fs.readFileSync(seedPath(dir), "utf8").trim());

  const sent = getR2Backup(db)!.lastAt!;
  await autoBackupTick(db, dir, net, sent + 23 * HOUR);
  expect(calls).toHaveLength(1);
  const next = sent + 25 * HOUR;
  await autoBackupTick(db, dir, net, next);
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  expect(calls.slice(1).map((c) => [c.method, c.url.slice(-18, -8)])).toEqual([["PUT", day(next)], ["DELETE", day(next - 30 * 24 * HOUR)]]);

  const overview = (await call("GET", "/overview")).json();
  expect([overview.checklist.backup_file, overview.backup_daily]).toEqual([true, "r2"]);
  await call("DELETE", "/backup/r2");
  await autoBackupTick(db, dir, net, sent + 99 * HOUR);
  expect(calls).toHaveLength(3);
});

it("is not turned on when R2 refuses, and takes only Cloudflare's addresses", async () => {
  refuse = "Access Denied";
  expect((await call("PUT", "/backup/r2", KEYS)).json().error).toEqual({ code: "r2_rejected", message: "Access Denied" });
  expect(getR2Backup(db)).toBeNull();
  refuse = null;
  for (const url of ["https://example.com/backups", "http://127.0.0.1/backups", URL_.replace("/backups", ""), `${URL_}@evil.com/x`, URL_.replace(".com/", ".com.evil.io/")])
    expect((await call("PUT", "/backup/r2", { ...KEYS, url })).json().error.code).toBe("r2_url");
  expect(calls).toHaveLength(0);
});

it("never shows the keys again", async () => {
  await call("PUT", "/backup/r2", KEYS);
  const { body } = await call("GET", "/backup");
  expect(JSON.parse(body).r2).toMatchObject({ on: true, url: URL_, folder: "pay.example.com", keep_days: 30, error: null });
  expect(body).not.toContain(KEYS.secret);
  expect(body).not.toContain(KEYS.key_id);
});

it("says once in Telegram that the file did not go, and tries again in an hour", async () => {
  await call("PUT", "/backup/r2", KEYS);
  setSetting(db, "telegram", { botToken: "1:a", botUsername: "b", chatId: 7, linkCode: null, lang: "ru", user: { name: "Ann", username: null } });
  const t = getR2Backup(db)!.nextAt;
  refuse = "Unauthorized";
  await autoBackupTick(db, dir, net, t);
  await autoBackupTick(db, dir, net, t + HOUR);
  await telegramTick(db, "https://pay.example.com", net);
  expect(texts).toEqual([expect.stringContaining("Unauthorized")]);
  expect((await call("GET", "/backup")).json().r2.error).toEqual({ code: "r2", text: "Unauthorized" });
  refuse = null;
  await autoBackupTick(db, dir, net, t + 2 * HOUR);
  expect(getR2Backup(db)!.error).toBeNull();
});

it("a new password sends a new file at once", async () => {
  await call("PUT", "/backup/r2", KEYS);
  await call("POST", "/password", { current: PASSWORD, password: "another long password" });
  await autoBackupTick(db, dir, net);
  expect(unpackBackup(calls[1]!.body!, "another long password").seed).toBeTruthy();
});

it("signs the request the S3 way", () => {
  // Signed the same way and accepted by the real R2 on 2026-12-20; the value keeps it from drifting.
  const { headers } = signR2("PUT", { url: URL_, keyId: "id", secret: "secret" }, "shop/file.sudopay", Buffer.from("test"), Date.UTC(2026, 11, 20, 1, 2, 3));
  expect(headers["x-amz-date"]).toBe("20261220T010203Z");
  expect(headers.authorization).toMatchInlineSnapshot(`"AWS4-HMAC-SHA256 Credential=id/20261220/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=66d9c796fc832f1fa65d8e733c30e2099cca16cccf1a8ddda485e64b7b10ddec"`);
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { backupNow } from "../src/db/backup.js";
import { unpackBackup } from "../src/db/archive.js";
import { getSetting, setSetting } from "../src/db/settings.js";
import { Keyring, loadOrCreateMnemonic, seedPath } from "../src/chain/keys.js";
import { createOwner } from "../src/auth/owner.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { autoBackupTick, getAutoBackup } from "../src/notify/auto-backup.js";
import { telegramTick } from "../src/notify/telegram.js";

const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "another long password";
const HOUR = 3_600_000;

let dir: string;
let db: DB;
let files: { chat: string; silent: string; name: string; caption: string; bytes: Buffer }[];
let texts: string[];
let refuse: string | null;

const telegram = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/sendMessage")) {
    texts.push(JSON.parse(String(init!.body)).text);
    return Response.json({ ok: true });
  }
  if (refuse) return Response.json({ ok: false, description: refuse });
  const form = init!.body as FormData;
  const doc = form.get("document") as File;
  files.push({ chat: String(form.get("chat_id")), silent: String(form.get("disable_notification")), name: doc.name, caption: String(form.get("caption")), bytes: Buffer.from(await doc.arrayBuffer()) });
  return Response.json({ ok: true });
}) as typeof fetch;

async function admin() {
  const app = await buildApp({ db, keyring: new Keyring(loadOrCreateMnemonic(dir)), dataDir: dir, publicUrl: "https://pay.example.com" });
  let cookies: Record<string, string> = {};
  const login = async (password: string) => {
    const r = await app.inject({ method: "POST", url: "/api/login", payload: { username: "owner", password } });
    cookies = { [SESSION_COOKIE]: r.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
  };
  await login(PASSWORD);
  return { login, call: (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => app.inject({ method, url: `/api/admin${url}`, cookies, ...(payload ? { payload } : {}) }) };
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-auto-"));
  db = openDb(path.join(dir, "sudopay.db"));
  migrate(db);
  await createOwner(db, "owner", PASSWORD);
  setSetting(db, "telegram", { botToken: "1:a", botUsername: "b", chatId: 7, linkCode: null, lang: "ru", user: { name: "Ann", username: null } });
  files = [];
  texts = [];
  refuse = null;
  vi.stubGlobal("fetch", telegram);
});
afterEach(() => vi.unstubAllGlobals());

it("sends the file at once when turned on, then once a day", async () => {
  const { call } = await admin();
  expect((await call("PUT", "/backup/telegram", {})).json()).toEqual({ on: true, error: null });
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({ chat: "7", silent: "true", name: expect.stringMatching(/^sudopay-backup-.*\.sudopay$/), caption: expect.stringContaining("Бэкап магазина") });
  expect(unpackBackup(files[0]!.bytes, PASSWORD).seed).toBe(fs.readFileSync(seedPath(dir), "utf8").trim());

  const sent = getAutoBackup(db)!.lastAt!;
  await autoBackupTick(db, dir, telegram, sent + 23 * HOUR);
  expect(files).toHaveLength(1);
  await autoBackupTick(db, dir, telegram, sent + 25 * HOUR);
  expect(files).toHaveLength(2);
  expect((await call("GET", "/overview")).json().checklist.backup_file).toBe(true);

  await call("DELETE", "/backup/telegram");
  await autoBackupTick(db, dir, telegram, sent + 99 * HOUR);
  expect(files).toHaveLength(2);
});

it("needs a linked chat", async () => {
  setSetting(db, "telegram", null);
  const { call } = await admin();
  expect((await call("PUT", "/backup/telegram", {})).json().error.code).toBe("telegram_not_linked");
});

it("locks the next file with the new password as soon as it changes", async () => {
  const { call, login } = await admin();
  await call("PUT", "/backup/telegram", {});
  expect((await call("POST", "/password", { current: PASSWORD, password: NEW_PASSWORD })).statusCode).toBe(200);
  await autoBackupTick(db, dir, telegram);
  expect(files).toHaveLength(2);
  expect(unpackBackup(files[1]!.bytes, NEW_PASSWORD).seed).toBeTruthy();
  expect(() => unpackBackup(files[1]!.bytes, PASSWORD)).toThrow();
  await login(NEW_PASSWORD);
  expect(unpackBackup((await call("POST", "/backup", {})).rawPayload, NEW_PASSWORD).seed).toBeTruthy();
});

it("keeps the reason of a failure and tries again in an hour", async () => {
  const { call } = await admin();
  refuse = "Forbidden: bot was blocked by the user";
  await call("PUT", "/backup/telegram", {});
  expect((await call("GET", "/backup")).json().telegram).toEqual({ max_size: 50_000_000, linked: true, on: true, last_at: null, error: { code: "telegram", text: refuse } });
  refuse = null;
  await autoBackupTick(db, dir, telegram, Date.now() + HOUR / 2);
  expect(files).toHaveLength(0);
  await autoBackupTick(db, dir, telegram, Date.now() + HOUR + 1000);
  expect(files).toHaveLength(1);
  expect(getAutoBackup(db)!.error).toBeNull();
});

it("needs a login after a restore: the key stays out of the database", async () => {
  const { call, login } = await admin();
  await call("PUT", "/backup/telegram", {});
  const { key } = JSON.parse(fs.readFileSync(path.join(dir, "backup-key.json"), "utf8"));
  expect(JSON.stringify(getSetting(db, "backup_auto"))).not.toContain(key);
  expect(unpackBackup(files[0]!.bytes, PASSWORD).db.includes(Buffer.from(key))).toBe(false);

  fs.rmSync(path.join(dir, "backup-key.json")); // a new server has the database, not this file
  const t = Date.now() + 25 * HOUR;
  await autoBackupTick(db, dir, telegram, t);
  await autoBackupTick(db, dir, telegram, t + 2 * HOUR);
  expect(getAutoBackup(db)!.error?.code).toBe("no_key");
  await telegramTick(db, "https://pay.example.com", telegram);
  expect(texts).toEqual([expect.stringContaining("Бэкап не отправлен")]); // said once
  await login(PASSWORD);
  await autoBackupTick(db, dir, telegram, t + 2 * HOUR);
  expect(files).toHaveLength(2);
});

it("asks to log in again when the server has no key yet", async () => {
  const { call, login } = await admin();
  fs.rmSync(path.join(dir, "backup-key.json"));
  expect((await call("POST", "/backup", {})).json().error.code).toBe("login_again");
  expect((await call("PUT", "/backup/telegram", {})).json().error.code).toBe("login_again");
  await login(PASSWORD);
  expect((await call("PUT", "/backup/telegram", {})).json()).toEqual({ on: true, error: null });
  expect(unpackBackup(files[0]!.bytes, PASSWORD).seed).toBeTruthy();
});

it("shows about how much the file weighs", async () => {
  backupNow(db, path.join(dir, "backups"));
  const { call } = await admin();
  const real = (await call("POST", "/backup", {})).rawPayload.length;
  const { size } = (await call("GET", "/backup")).json();
  expect(Math.abs(size - real)).toBeLessThan(real * 0.2);
});

it("a try that brings the server down is not repeated at every start", async () => {
  const { call } = await admin();
  await call("PUT", "/backup/telegram", {});
  const now = getAutoBackup(db)!.nextAt;
  let whileSending = 0;
  const slow = (async () => ((whileSending = getAutoBackup(db)!.nextAt), Response.json({ ok: true }))) as typeof fetch;
  await autoBackupTick(db, dir, slow, now);
  expect(whileSending).toBe(now + HOUR);
  expect(getAutoBackup(db)).toMatchObject({ lastAt: now, nextAt: now + 24 * HOUR, error: null });
});

it("a copy left by a server that was stopped while packing doesn't stay on the disk", async () => {
  const left = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-backup-"));
  fs.writeFileSync(path.join(left, "db"), "the whole database");
  const { call } = await admin();
  await call("POST", "/backup", {});
  expect(fs.existsSync(left)).toBe(true); // may be somebody's work in progress
  fs.utimesSync(left, new Date(Date.now() - 2 * HOUR), new Date(Date.now() - 2 * HOUR));
  await call("POST", "/backup", {});
  expect(fs.existsSync(left)).toBe(false);
});

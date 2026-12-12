import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db/index.js";
import { newLock, packBackup, type Lock } from "../db/archive.js";
import { getSetting, setSetting } from "../db/settings.js";
import { backupFailed, backupFile } from "./messages.js";
import { getTelegram, notify, sendFile, telegramLang } from "./telegram.js";

/**
 * Once a day the backup file goes to the owner's Telegram chat: the same file as "Download backup",
 * opened with the login password. The server has only the password's hash, so the key made from the
 * password is kept in a file next to the receiving seed. It is not in the database: the database
 * also holds the bot token, and together they would open the files in the chat.
 */

const KEY_FILE = "backup-key.json";
const DAY_MS = 24 * 3_600_000;
const RETRY_MS = 3_600_000;
/** Telegram takes files up to 50 MB from a bot. */
export const MAX_FILE_BYTES = 50_000_000;

export interface AutoBackup {
  /** When the last file reached the chat. */
  lastAt: number | null;
  nextAt: number;
  /** Why the last try failed. `no_key`: restored on a new server, the password is needed again. */
  error: { code: "no_key" | "too_big" | "telegram"; text: string | null } | null;
}

export const getAutoBackup = (db: DB) => getSetting<AutoBackup>(db, "backup_auto") ?? null;

const keyPath = (dataDir: string) => path.join(dataDir, KEY_FILE);

function saveLock(dataDir: string, password: string): void {
  const { salt, key } = newLock(password);
  fs.writeFileSync(keyPath(dataDir), JSON.stringify({ salt: salt.toString("base64"), key: key.toString("base64") }), { mode: 0o600 });
}

function readLock(dataDir: string): Lock | null {
  if (!fs.existsSync(keyPath(dataDir))) return null;
  const { salt, key } = JSON.parse(fs.readFileSync(keyPath(dataDir), "utf8")) as { salt: string; key: string };
  return { salt: Buffer.from(salt, "base64"), key: Buffer.from(key, "base64") };
}

/** Turns it on and sends the first file right away, so the owner sees that it works. */
export async function startAutoBackup(db: DB, dataDir: string, password: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<AutoBackup> {
  saveLock(dataDir, password);
  setSetting(db, "backup_auto", { lastAt: getAutoBackup(db)?.lastAt ?? null, nextAt: 0, error: null } satisfies AutoBackup);
  await autoBackupTick(db, dataDir, fetchImpl, now);
  return getAutoBackup(db)!;
}

export function stopAutoBackup(db: DB, dataDir: string): void {
  db.prepare("DELETE FROM settings WHERE key = 'backup_auto'").run();
  fs.rmSync(keyPath(dataDir), { force: true });
}

/** The login password changed: a new file, opened with the new password, goes out at once. */
export function relockAutoBackup(db: DB, dataDir: string, password: string): void {
  const auto = getAutoBackup(db);
  if (!auto) return;
  saveLock(dataDir, password);
  setSetting(db, "backup_auto", { ...auto, nextAt: 0 } satisfies AutoBackup);
}

/** Sends the file when a day has passed; after a failure tries again in an hour. */
export async function autoBackupTick(db: DB, dataDir: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<void> {
  const auto = getAutoBackup(db);
  if (!auto || now < auto.nextAt || !getTelegram(db)?.chatId) return;
  const error = await send(db, dataDir, fetchImpl, now);
  // Turned off, or the password changed, while the file was on its way.
  const cur = getAutoBackup(db);
  if (!cur || cur.nextAt !== auto.nextAt) return;
  setSetting(db, "backup_auto", { lastAt: error ? auto.lastAt : now, nextAt: now + (error ? RETRY_MS : DAY_MS), error } satisfies AutoBackup);
  // Telegram's own failures can't be told in Telegram; the admin shows them.
  if (error && error.code !== "telegram" && error.code !== auto.error?.code) notify(db, backupFailed, { reason: error.code });
}

async function send(db: DB, dataDir: string, fetchImpl: typeof fetch, now: number): Promise<AutoBackup["error"]> {
  const lock = readLock(dataDir);
  if (!lock) return { code: "no_key", text: null };
  const file = packBackup(db, dataDir, lock);
  if (file.length > MAX_FILE_BYTES) return { code: "too_big", text: null };
  try {
    await sendFile(db, file, backupFileName(now), backupFile(telegramLang(db), { bytes: file.length }), fetchImpl);
    return null;
  } catch (err) {
    return { code: "telegram", text: (err as Error).message };
  }
}

export const backupFileName = (now: number) => `sudopay-backup-${new Date(now).toISOString().slice(0, 10)}.sudopay`;

import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db/index.js";
import { newLock, packBackup, type Lock } from "../db/archive.js";
import { getSetting, setSetting } from "../db/settings.js";
import { backupFailed, backupFile } from "./messages.js";
import { HOST_PAYS_GAS } from "../sweep/gas.js";
import { deleteFromR2, putToR2, type R2Bucket } from "./r2.js";
import { getTelegram, notify, sendFile, telegramLang } from "./telegram.js";

/**
 * The backup file is locked with the login password, both downloaded and sent once a day to the
 * owner's Telegram chat, to their Cloudflare R2 bucket or to both. The server has only the password's hash, so the key made from the
 * password is kept in a file next to the receiving seed: written whenever the password is typed
 * (login, setup, change), so nobody has to type it again for a backup. It is not in the
 * database: the database also holds the bot token and the bucket's key, and together they would
 * open the files there.
 */

const KEY_FILE = "backup-key.json";
const DAY_MS = 24 * 3_600_000;
const RETRY_MS = 3_600_000;
/** Telegram takes files up to 50 MB from a bot. */
export const MAX_FILE_BYTES = 50_000_000;
/** Files older than this are deleted from the bucket. */
export const R2_KEEP_DAYS = 30;

export interface AutoBackup {
  /** When the last file arrived. */
  lastAt: number | null;
  nextAt: number;
  /** Why the last try failed. `no_key`: the owner hasn't logged in yet since the server was restored. */
  error: { code: "no_key" | "too_big" | "telegram" | "r2"; text: string | null } | null;
}

/** The bucket and its folder: the shop's host name, so two shops can share a bucket. */
export interface R2Backup extends AutoBackup {
  bucket: R2Bucket;
  folder: string;
}

export const getAutoBackup = (db: DB) => getSetting<AutoBackup>(db, "backup_auto") ?? null;
export const getR2Backup = (db: DB) => getSetting<R2Backup>(db, "backup_r2") ?? null;

const keyPath = (dataDir: string) => path.join(dataDir, KEY_FILE);

/** Files made from now on open with this password. The daily one goes out at once. */
export function setBackupPassword(db: DB, dataDir: string, password: string): void {
  const { salt, key } = newLock(password);
  fs.writeFileSync(keyPath(dataDir), JSON.stringify({ salt: salt.toString("base64"), key: key.toString("base64") }), { mode: 0o600 });
  for (const name of ["backup_auto", "backup_r2"]) {
    const auto = getSetting<AutoBackup>(db, name);
    if (auto) setSetting(db, name, { ...auto, nextAt: 0 });
  }
}

export function readLock(dataDir: string): Lock | null {
  if (!fs.existsSync(keyPath(dataDir))) return null;
  const { salt, key } = JSON.parse(fs.readFileSync(keyPath(dataDir), "utf8")) as { salt: string; key: string };
  return { salt: Buffer.from(salt, "base64"), key: Buffer.from(key, "base64") };
}

/** Turns it on and sends the first file right away, so the owner sees that it works. */
export async function startAutoBackup(db: DB, dataDir: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<AutoBackup> {
  setSetting(db, "backup_auto", { lastAt: getAutoBackup(db)?.lastAt ?? null, nextAt: 0, error: null } satisfies AutoBackup);
  await autoBackupTick(db, dataDir, fetchImpl, now);
  return getAutoBackup(db)!;
}

export function stopAutoBackup(db: DB): void {
  db.prepare("DELETE FROM settings WHERE key = 'backup_auto'").run();
}

/** Sends the first file to the bucket and only then turns it on; throws R2's own words when it refuses. */
export async function startR2Backup(db: DB, dataDir: string, lock: Lock, bucket: R2Bucket, publicUrl: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<void> {
  const folder = new URL(publicUrl).hostname.replace(/[^a-z0-9.-]/g, "-");
  await putToR2(bucket, `${folder}/${backupFileName(now)}`, await packBackup(db, dataDir, lock), fetchImpl, now);
  setSetting(db, "backup_r2", { bucket, folder, lastAt: now, nextAt: now + DAY_MS, error: null } satisfies R2Backup);
}

export function stopR2Backup(db: DB): void {
  db.prepare("DELETE FROM settings WHERE key = 'backup_r2'").run();
}

/** Sends the files whose day has passed; after a failure tries again in an hour. */
export async function autoBackupTick(db: DB, dataDir: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<void> {
  if (getTelegram(db)?.chatId) await daily(db, "backup_auto", now, () => toTelegram(db, dataDir, fetchImpl, now));
  await daily<R2Backup>(db, "backup_r2", now, (r2) => toR2(db, dataDir, r2, fetchImpl, now));
}

async function daily<T extends AutoBackup>(db: DB, name: string, now: number, send: (auto: T) => Promise<AutoBackup["error"]>): Promise<void> {
  const auto = getSetting<T>(db, name);
  if (!auto || now < auto.nextAt) return;
  // Before the work: if it brings the server down, the next try is in an hour and not at every start.
  const retryAt = now + RETRY_MS;
  setSetting(db, name, { ...auto, nextAt: retryAt } satisfies T);
  const error = await send(auto);
  // Turned off, or the password changed, while the file was on its way.
  const cur = getSetting<T>(db, name);
  if (!cur || cur.nextAt !== retryAt) return;
  setSetting(db, name, { ...cur, lastAt: error ? auto.lastAt : now, nextAt: error ? retryAt : now + DAY_MS, error } satisfies T);
  // Telegram's own failures can't be told in Telegram; the admin shows them.
  if (error && error.code !== "telegram" && error.code !== auto.error?.code) notify(db, backupFailed, { reason: error.code, text: error.text });
}

async function toTelegram(db: DB, dataDir: string, fetchImpl: typeof fetch, now: number): Promise<AutoBackup["error"]> {
  const lock = readLock(dataDir);
  if (!lock) return { code: "no_key", text: null };
  const file = await packBackup(db, dataDir, lock);
  if (file.length > MAX_FILE_BYTES) return { code: "too_big", text: null };
  try {
    await sendFile(db, file, backupFileName(now), backupFile(telegramLang(db), { bytes: file.length, hosted: getSetting<boolean>(db, HOST_PAYS_GAS) === true }), fetchImpl);
    return null;
  } catch (err) {
    return { code: "telegram", text: (err as Error).message };
  }
}

async function toR2(db: DB, dataDir: string, { bucket, folder }: R2Backup, fetchImpl: typeof fetch, now: number): Promise<AutoBackup["error"]> {
  const lock = readLock(dataDir);
  if (!lock) return { code: "no_key", text: null };
  try {
    await putToR2(bucket, `${folder}/${backupFileName(now)}`, await packBackup(db, dataDir, lock), fetchImpl, now);
  } catch (err) {
    return { code: "r2", text: (err as Error).message };
  }
  // The new file is there; an old one that stays is no failure.
  await deleteFromR2(bucket, `${folder}/${backupFileName(now - R2_KEEP_DAYS * DAY_MS)}`, fetchImpl, now).catch(() => undefined);
  return null;
}

export const backupFileName = (now: number) => `sudopay-backup-${new Date(now).toISOString().slice(0, 10)}.sudopay`;

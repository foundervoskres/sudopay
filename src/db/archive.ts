import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import type { DB } from "./index.js";
import { SEED_FILE } from "../chain/keys.js";
import { getXpubText, xpubFamily } from "../chain/merchant-xpub.js";

/**
 * "Download backup": the database plus the receiving seed file in one archive, encrypted with a
 * key made from the login password. Restored from the setup wizard on a new server.
 *
 * Layout: MAGIC | salt(16) | iv(12) | tag(16) | AES-256-GCM( gzip( u32 seedLen | seed | db ) )
 * Key: scrypt(password, salt, N=2^17, r=8, p=1).
 */
const MAGIC = Buffer.from("SUDOPAY-BACKUP-1\n");
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const RESTORE_SUFFIX = ".restore";
const TMP_PREFIX = "sudopay-backup-";

const key = (password: string, salt: Buffer) => crypto.scryptSync(password.normalize("NFC"), salt, 32, SCRYPT);

export interface Lock {
  salt: Buffer;
  key: Buffer;
}

/** What locks a file so that this password opens it. */
export function newLock(password: string): Lock {
  const salt = crypto.randomBytes(16);
  return { salt, key: key(password, salt) };
}

export async function packBackup(db: DB, dataDir: string, lock: Lock): Promise<Buffer> {
  dropLeftovers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
  const tmp = path.join(dir, "db");
  const packed = path.join(dir, "packed");
  try {
    db.prepare("VACUUM INTO ?").run(tmp);
    const seed = Buffer.from(fs.readFileSync(path.join(dataDir, SEED_FILE), "utf8").trim(), "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(seed.length);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", lock.key, iv);
    // Piece by piece: a big database held whole, and several times over, doesn't fit a hosted shop's memory.
    await pipeline(
      async function* () {
        yield len;
        yield seed;
        yield* fs.createReadStream(tmp);
      },
      zlib.createGzip(),
      cipher,
      fs.createWriteStream(packed),
    );
    return Buffer.concat([MAGIC, lock.salt, iv, cipher.getAuthTag(), fs.readFileSync(packed)]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Copies of the whole database left by a server that was stopped while packing. */
function dropLeftovers(): void {
  for (const name of fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(TMP_PREFIX))) {
    const dir = path.join(os.tmpdir(), name);
    const at = fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs;
    if (at && Date.now() - at > 3_600_000) fs.rmSync(dir, { recursive: true, force: true });
  }
}

export class BackupError extends Error {
  constructor(readonly code: "not_a_backup" | "wrong_password") {
    super(code === "not_a_backup" ? "This file is not a SudoPay backup" : "Wrong backup password (or the file is damaged)");
  }
}

export function unpackBackup(file: Buffer, password: string): { seed: string; db: Buffer } {
  if (file.length < MAGIC.length + 44 || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupError("not_a_backup");
  let o = MAGIC.length;
  const salt = file.subarray(o, (o += 16));
  const iv = file.subarray(o, (o += 12));
  const tag = file.subarray(o, (o += 16));
  let plain: Buffer;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key(password, salt), iv);
    d.setAuthTag(tag);
    plain = zlib.gunzipSync(Buffer.concat([d.update(file.subarray(o)), d.final()]));
  } catch {
    throw new BackupError("wrong_password");
  }
  const len = plain.readUInt32BE(0);
  const seed = plain.subarray(4, 4 + len).toString("utf8");
  const db = plain.subarray(4 + len);
  if (!db.subarray(0, 16).equals(Buffer.from("SQLite format 3\0"))) throw new BackupError("not_a_backup");
  return { seed, db };
}

/** Writes the restored files next to the live ones; they replace them on the next start. */
export function stageRestore(dataDir: string, dbFile: string, parts: { seed: string; db: Buffer }): void {
  fs.writeFileSync(dbFile + RESTORE_SUFFIX, parts.db, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, SEED_FILE + RESTORE_SUFFIX), `${parts.seed}\n`, { mode: 0o600 });
}

/**
 * Called at start before the database is opened. Moves the current files to the backup folder
 * and puts the restored ones in place. Returns true if a restore happened.
 */
export function applyPendingRestore(dataDir: string, dbFile: string, backupDir: string): boolean {
  const seedFile = path.join(dataDir, SEED_FILE);
  if (!fs.existsSync(dbFile + RESTORE_SUFFIX) || !fs.existsSync(seedFile + RESTORE_SUFFIX)) return false;
  const keep = path.join(backupDir, `before-restore-${Date.now()}`);
  fs.mkdirSync(keep, { recursive: true });
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`, seedFile]) {
    if (fs.existsSync(f)) fs.renameSync(f, path.join(keep, path.basename(f)));
  }
  fs.renameSync(seedFile + RESTORE_SUFFIX, seedFile);
  fs.renameSync(dbFile + RESTORE_SUFFIX, dbFile);
  return true;
}

/**
 * After a restore the backup may be older than the last issued address: move every address
 * counter well ahead so a fresh invoice never reuses an address paid after the backup. A copy made
 * before the first address of a network has no counter for it yet.
 */
export function skipAddressIndexes(db: DB, by = 1000): void {
  // Copies older than USDT addresses have no counters: nothing was given out from the seed yet.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'key_counters'").get()) return;
  const families = ["tron", "evm"];
  for (const coin of ["btc", "ltc"] as const) {
    const key = getXpubText(db, coin);
    if (key) families.push(xpubFamily(coin, key.xpub));
  }
  for (const family of families) db.prepare("INSERT OR IGNORE INTO key_counters (family, next_index) VALUES (?, 0)").run(family);
  db.prepare("UPDATE key_counters SET next_index = next_index + ?").run(by);
}

/**
 * Right after the files are swapped and before anything that can fail: the next start doesn't know there was a
 * restore. Sessions ended since the copy was made (a changed password, a stolen browser) must not come back.
 */
export function afterRestore(db: DB): void {
  dropTriggers(db);
  skipAddressIndexes(db);
  db.prepare("DELETE FROM sessions").run();
}

/** SudoPay has no triggers of its own: one in a restored file was put there to undo what the server writes. */
export function dropTriggers(db: DB): void {
  for (const name of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
}

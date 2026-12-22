import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { stamp, type DB } from "./index.js";

const DAILY_PREFIX = "sudopay-";
const SNAPSHOT_PREFIX = "pre-migration-";
export const DAILY_KEEP = 14;
/** Of a hosted shop: every copy goes off the server within the hour, and the disk is shared. */
export const HOSTED_KEEP = 2;
export const SNAPSHOT_KEEP = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Consistent copy of the live (WAL) database. Plain file copy is not safe. */
export function backupNow(db: DB, dir: string, now = new Date(), keep = DAILY_KEEP): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${DAILY_PREFIX}${stamp(now)}.db`);
  db.prepare("VACUUM INTO ?").run(file);
  prune(dir, keep);
  return file;
}

export function listBackups(dir: string, prefix = DAILY_PREFIX): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(".db"))
    .sort(); // timestamps sort lexicographically
}

let packed: { file: string; bytes: number } | null = null;

/** About how much "Download backup" weighs now: the latest daily copy, compressed the same way. */
export async function packedSize(dir: string): Promise<number | null> {
  const file = listBackups(dir).at(-1);
  if (!file) return null;
  if (packed?.file !== file) {
    let bytes = 0;
    await pipeline(fs.createReadStream(path.join(dir, file)), zlib.createGzip(), async (chunks) => {
      for await (const c of chunks) bytes += (c as Buffer).length;
    });
    packed = { file, bytes };
  }
  return packed.bytes;
}

export function prune(dir: string, daily = DAILY_KEEP): void {
  for (const [prefix, keep] of [
    [DAILY_PREFIX, daily],
    [SNAPSHOT_PREFIX, SNAPSHOT_KEEP],
  ] as const) {
    const files = listBackups(dir, prefix);
    for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(dir, f));
  }
}

/** True when the newest daily backup is older than a day (or missing). */
export function backupDue(dir: string, now = Date.now()): boolean {
  const last = listBackups(dir).at(-1);
  if (!last) return true;
  return now - fs.statSync(path.join(dir, last)).mtimeMs >= DAY_MS;
}

/** Checks hourly and makes a backup once a day. Returns a stop function. */
export function scheduleBackups(db: DB, dir: string, log: (msg: string) => void, keep = DAILY_KEEP): () => void {
  const tick = () => {
    try {
      if (backupDue(dir)) log(`backup written: ${backupNow(db, dir, new Date(), keep)}`);
    } catch (err) {
      log(`backup failed: ${(err as Error).message}`);
    }
  };
  tick();
  const timer = setInterval(tick, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

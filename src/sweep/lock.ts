import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";

/**
 * One sweeper at a time. The server and `docker exec sudopay rescue` both send transactions
 * from the same addresses; two of them signing the same step would create conflicting
 * transactions. A short lease in the database keeps them apart.
 */

const LEASE_MS = 2 * 60_000;

interface Lease {
  owner: string;
  until: number;
}

export function tryLock(db: DB, owner: string, now = Date.now()): boolean {
  return db
    .transaction(() => {
      const cur = getSetting<Lease>(db, "sweep_lock");
      if (cur && cur.owner !== owner && cur.until > now) return false;
      setSetting(db, "sweep_lock", { owner, until: now + LEASE_MS });
      return true;
    })
    .immediate();
}

export function unlock(db: DB, owner: string): void {
  db.transaction(() => {
    const cur = getSetting<Lease>(db, "sweep_lock");
    if (cur?.owner === owner) db.prepare("DELETE FROM settings WHERE key = 'sweep_lock'").run();
  }).immediate();
}

/** Renews the lease while a long pass runs: reading hundreds of balances takes longer than it lasts. Returns a stop function. */
export function keepLock(db: DB, owner: string): () => void {
  const beat = setInterval(() => {
    try {
      tryLock(db, owner);
    } catch {
      // the database is busy: the next beat comes well before the lease ends
    }
  }, LEASE_MS / 4);
  return () => clearInterval(beat);
}

/** Runs fn holding the lock; returns false without running when someone else holds it. */
export async function withSweepLock(db: DB, owner: string, fn: () => Promise<void>): Promise<boolean> {
  if (!tryLock(db, owner)) return false;
  const stop = keepLock(db, owner);
  try {
    await fn();
  } finally {
    stop();
    unlock(db, owner);
  }
  return true;
}

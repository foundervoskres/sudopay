import type { DB } from "../db/index.js";
import type { NetworkId } from "../money/networks.js";
import { isTestnet } from "./chains.js";

/** Addresses the watchers look at, and whose each one is: an invoice's or a customer's permanent one. */

/** Invoice addresses stay watched this long after the late window ends ("payment without invoice"). */
const WATCH_AFTER_LATE_MS = 30 * 24 * 3_600_000;

/**
 * In test mode only what was made in it: USDT addresses are the same on the real and the test network,
 * and test coins sent to a real invoice are nobody's payment. Real money is looked for everywhere.
 */
export function ownedAddresses(db: DB, network: NetworkId, now: number, testnet = Number(isTestnet(db))): string[] {
  return db
    .prepare(
      `SELECT a.address FROM invoice_addresses a JOIN invoices i ON i.id = a.invoice_id
       WHERE a.network = @network AND i.late_until > @since AND i.testnet >= @testnet
       UNION ALL SELECT address FROM deposit_addresses WHERE network = @network AND testnet >= @testnet`,
    )
    .pluck()
    .all({ network, since: now - WATCH_AFTER_LATE_MS, testnet }) as string[];
}

/**
 * Where to start on a network nobody has read yet: its first real address, if one was given out before a
 * source answered. A day back at most. Null: nothing to look for (test coins of the past never matter).
 */
export function readFrom(db: DB, network: NetworkId, now: number): number | null {
  if (isTestnet(db)) return null;
  const first = db
    .prepare(
      `SELECT MIN(t) FROM (SELECT a.created_at AS t FROM invoice_addresses a JOIN invoices i ON i.id = a.invoice_id WHERE a.network = @network AND i.testnet = 0
       UNION ALL SELECT created_at FROM deposit_addresses WHERE network = @network AND testnet = 0)`,
    )
    .pluck()
    .get({ network }) as number | null;
  return first && Math.max(first, now - 24 * 3_600_000);
}

export interface AddressOwner {
  invoice_id: string | null;
  deposit_id: string | null;
  /** Invoices: the rate fixed for the timer, and when the timer ends. */
  rate: string | null;
  expires_at: number | null;
}

export function ownerOf(db: DB, network: NetworkId, address: string): AddressOwner | undefined {
  return db
    .prepare(
      `SELECT a.invoice_id, NULL AS deposit_id, a.rate, i.expires_at FROM invoice_addresses a
       JOIN invoices i ON i.id = a.invoice_id WHERE a.network = ? AND a.address = ?
       UNION ALL SELECT NULL, id, NULL, NULL FROM deposit_addresses WHERE network = ? AND address = ?`,
    )
    .get(network, address, network, address) as AddressOwner | undefined;
}

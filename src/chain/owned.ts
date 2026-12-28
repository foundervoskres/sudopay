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

/**
 * After a restore from an old copy an address can be given out a second time, and the network is read again from
 * the time of the copy: a payment made before the address was given out belongs to whoever had it then.
 * Two hours to spare: BTC and LTC block times are that loose, and the server's clock may run ahead.
 */
const BEFORE_ISSUE_MS = 2 * 3_600_000;

/** `paidAt`: chain time of the payment to find the owner of. */
export function ownerOf(db: DB, network: NetworkId, address: string, paidAt?: number): AddressOwner | undefined {
  const owner = db
    .prepare(
      `SELECT a.invoice_id, NULL AS deposit_id, a.rate, i.expires_at, a.created_at FROM invoice_addresses a
       JOIN invoices i ON i.id = a.invoice_id WHERE a.network = ? AND a.address = ?
       UNION ALL SELECT NULL, id, NULL, NULL, created_at FROM deposit_addresses WHERE network = ? AND address = ?`,
    )
    .get(network, address, network, address) as (AddressOwner & { created_at: number }) | undefined;
  return owner && paidAt !== undefined && paidAt < owner.created_at - BEFORE_ISSUE_MS ? undefined : owner;
}

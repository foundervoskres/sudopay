import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { randomToken } from "../auth/tokens.js";
import type { NetworkId } from "../money/networks.js";

/**
 * Shared bookkeeping for USDT collection ("sweeps"). Each network has its own sender
 * (evm.ts, tron.ts); this file decides what to sweep and keeps the journal.
 */

/** skipped = below the spam threshold, nothing sent; review = outcome unclear, a person decides. */
export type SweepStatus = "gas" | "transfer" | "done" | "skipped" | "review";

export interface SweepRow {
  id: string;
  network: NetworkId;
  address: string;
  derivation_index: number;
  destination: string;
  amount: string;
  status: SweepStatus;
  gas_tx: string | null;
  gas_raw: string | null;
  transfer_tx: string | null;
  transfer_raw: string | null;
  expires_at: number | null;
  gas_spent: string | null;
  energy_order?: string | null;
  energy_sun?: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

/** The merchant's own addresses that USDT is collected to, per network. */
export function getCollectAddress(db: DB, network: NetworkId): string | null {
  return getSetting<Partial<Record<NetworkId, string>>>(db, "collect_addresses")?.[network] ?? null;
}

export function setCollectAddress(db: DB, network: NetworkId, address: string): void {
  const all = getSetting<Partial<Record<NetworkId, string>>>(db, "collect_addresses") ?? {};
  setSetting(db, "collect_addresses", { ...all, [network]: address });
}

/**
 * Addresses that received confirmed money since their last sweep was started.
 * Addresses of invoices under AML review are left alone until the merchant decides.
 */
export function sweepCandidates(db: DB, network: NetworkId): { address: string; derivation_index: number }[] {
  return db
    .prepare(
      `SELECT a.address, a.derivation_index FROM invoice_addresses a
       JOIN invoices i ON i.id = a.invoice_id
       WHERE a.network = ? AND i.status != 'review'
         AND (i.accepted_manually = 1 OR NOT EXISTS (
           SELECT 1 FROM payments p WHERE p.network = a.network AND p.address = a.address
             AND p.status = 'confirmed' AND (p.aml IS NULL OR p.aml IN ('hit', 'error'))))
         AND EXISTS (
           SELECT 1 FROM payments p WHERE p.network = a.network AND p.address = a.address AND p.status = 'confirmed'
             AND p.created_at > COALESCE((SELECT MAX(s.created_at) FROM sweeps s WHERE s.network = a.network AND s.address = a.address), 0))
         AND NOT EXISTS (
           SELECT 1 FROM sweeps s WHERE s.network = a.network AND s.address = a.address AND s.status IN ('gas', 'transfer'))`,
    )
    .all(network) as { address: string; derivation_index: number }[];
}

export function openSweeps(db: DB, network: NetworkId): SweepRow[] {
  return db
    .prepare("SELECT * FROM sweeps WHERE network = ? AND status IN ('gas', 'transfer') ORDER BY created_at")
    .all(network) as SweepRow[];
}

export function createSweep(
  db: DB,
  s: Pick<SweepRow, "network" | "address" | "derivation_index" | "destination" | "amount" | "status">,
  now = Date.now(),
): SweepRow {
  const row: SweepRow = {
    id: `swp_${randomToken(12)}`,
    ...s,
    gas_tx: null,
    gas_raw: null,
    transfer_tx: null,
    transfer_raw: null,
    expires_at: null,
    gas_spent: null,
    error: null,
    created_at: now,
    updated_at: now,
    finished_at: null,
  };
  db.prepare(
    `INSERT INTO sweeps (id, network, address, derivation_index, destination, amount, status, created_at, updated_at)
     VALUES (@id, @network, @address, @derivation_index, @destination, @amount, @status, @created_at, @updated_at)`,
  ).run(row);
  return row;
}

export function updateSweep(db: DB, id: string, patch: Partial<SweepRow>, now = Date.now()): void {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  db.prepare(`UPDATE sweeps SET ${keys.map((k) => `${k} = @${k}`).join(", ")}, updated_at = @updated_at WHERE id = @id`).run({
    ...patch,
    updated_at: now,
    id,
  });
}

/** Journal entry for an address left alone because it holds less than the spam threshold. */
export function noteBelowThreshold(
  db: DB,
  s: Pick<SweepRow, "network" | "address" | "derivation_index" | "amount">,
  now = Date.now(),
): void {
  const row = createSweep(db, { ...s, destination: "", status: "skipped" }, now);
  updateSweep(db, row.id, { error: "below_threshold", finished_at: now }, now);
}

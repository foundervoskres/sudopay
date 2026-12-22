import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { isTestnet } from "../chain/chains.js";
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
  testnet: number;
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
 * Addresses holding a payment under AML review are left alone until the merchant decides.
 */
export function sweepCandidates(db: DB, network: NetworkId, testnet = isTestnet(db)): { address: string; derivation_index: number }[] {
  return db
    .prepare(
      `SELECT a.address, a.derivation_index FROM receiving_addresses a
       LEFT JOIN invoices i ON i.id = a.invoice_id
       WHERE a.network = @network AND COALESCE(i.status, '') != 'review'
         AND (COALESCE(i.accepted_manually, 0) = 1 OR NOT EXISTS (
           SELECT 1 FROM payments p WHERE p.network = a.network AND p.address = a.address
             AND p.status != 'dropped' AND p.testnet = @testnet AND p.handled_at IS NULL AND (p.aml IS NULL OR p.aml IN ('hit', 'error'))))
         AND EXISTS (
           SELECT 1 FROM payments p WHERE p.network = a.network AND p.address = a.address AND p.status = 'confirmed' AND p.testnet = @testnet
             AND p.created_at > COALESCE((SELECT MAX(s.created_at) FROM sweeps s WHERE s.network = a.network AND s.address = a.address AND s.testnet = @testnet), 0))
         AND NOT EXISTS (
           SELECT 1 FROM sweeps s WHERE s.network = a.network AND s.address = a.address AND s.testnet = @testnet AND s.status IN ('gas', 'transfer'))`,
    )
    .all({ network, testnet: Number(testnet) }) as { address: string; derivation_index: number }[];
}

/** Of one mode: a collection left open before the switch waits until its own mode is back. */
export function openSweeps(db: DB, network: NetworkId, testnet = isTestnet(db)): SweepRow[] {
  return db
    .prepare("SELECT * FROM sweeps WHERE network = ? AND testnet = ? AND status IN ('gas', 'transfer') ORDER BY created_at")
    .all(network, Number(testnet)) as SweepRow[];
}

/** Asked right before a new one is made: while the balance was read, another loop may have made it. */
export function hasOpenSweep(db: DB, network: NetworkId, address: string, testnet: boolean): boolean {
  return !!db.prepare("SELECT 1 FROM sweeps WHERE network = ? AND address = ? AND testnet = ? AND status IN ('gas', 'transfer')").get(network, address, Number(testnet));
}

/**
 * The collection address was changed while this one waited, and nothing is signed to the old one yet: it goes
 * to the new one. Back to the gas step, because a wallet without USDT costs more, and rented energy may not be
 * enough for it. A top-up on its way is waited for first.
 */
export function toCurrentAddress(db: DB, s: SweepRow): SweepRow {
  const destination = getCollectAddress(db, s.network);
  if (!destination || destination === s.destination || s.transfer_raw || (s.status === "gas" && s.gas_raw)) return s;
  const next = { destination, status: "gas" as const, gas_raw: null, gas_tx: null, expires_at: null, energy_order: s.energy_order?.includes(":") ? "burn" : (s.energy_order ?? null) };
  updateSweep(db, s.id, next, s.updated_at);
  return { ...s, ...next };
}

export function createSweep(
  db: DB,
  s: Pick<SweepRow, "network" | "address" | "derivation_index" | "destination" | "amount" | "status"> & { testnet?: number },
  now = Date.now(),
): SweepRow {
  const row: SweepRow = {
    id: `swp_${randomToken(12)}`,
    ...s,
    testnet: s.testnet ?? Number(isTestnet(db)),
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
    `INSERT INTO sweeps (id, network, address, derivation_index, destination, amount, status, testnet, created_at, updated_at)
     VALUES (@id, @network, @address, @derivation_index, @destination, @amount, @status, @testnet, @created_at, @updated_at)`,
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

/**
 * What went wrong in this attempt. The row's time stays: the wait for review counts from the first
 * send, and retries must not restart it.
 */
export function noteSweepError(db: DB, id: string, error: string): void {
  db.prepare("UPDATE sweeps SET error = ? WHERE id = ?").run(error, id);
}

/** Reasons that mean the transaction is in a final block and failed: nothing moved, a new one is safe. */
const FAILED_ON_CHAIN = /failed|reverted/;

/**
 * "Check again" on a collection under review. Unclear outcome: look for the same transaction again,
 * same bytes. Failed on chain: start over with a fresh top-up and transfer.
 */
export function recheckSweep(db: DB, id: string, now = Date.now()): boolean {
  const s = db.prepare("SELECT * FROM sweeps WHERE id = ? AND status = 'review'").get(id) as SweepRow | undefined;
  if (!s) return false;
  if (FAILED_ON_CHAIN.test(s.error ?? "")) {
    const clean = { gas_tx: null, gas_raw: null, transfer_tx: null, transfer_raw: null, expires_at: null, energy_order: null, energy_sun: null };
    updateSweep(db, id, { ...clean, status: "gas", error: null }, now);
  } else {
    updateSweep(db, id, { status: s.transfer_tx ? "transfer" : "gas", error: null }, now);
  }
  return true;
}

/** Journal entry for an address left alone because it holds less than the spam threshold. */
export function noteBelowThreshold(
  db: DB,
  s: Pick<SweepRow, "network" | "address" | "derivation_index" | "amount" | "testnet">,
  now = Date.now(),
): void {
  const row = createSweep(db, { ...s, destination: "", status: "skipped" }, now);
  updateSweep(db, row.id, { error: "below_threshold", finished_at: now }, now);
}

/** Reading thousands of balances in a row runs into rate limits: wait and go on instead of giving up. */
export async function patient<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (err) {
      if (attempt === 6) throw err;
      await new Promise((r) => setTimeout(r, attempt * 2_000));
    }
  }
}

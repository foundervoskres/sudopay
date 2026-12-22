import type { DB } from "../db/index.js";
import { isTestnet } from "../chain/chains.js";
import { networkAvailable } from "../chain/available.js";
import { getSetting, setSetting } from "../db/settings.js";
import { getRules } from "../invoices/rules.js";
import { ORPHAN_SQL } from "../invoices/deposits.js";
import type { NetworkId } from "../money/networks.js";
import { hostPaysGas } from "../sweep/gas.js";
import { sourcesBack, sourcesSilent, stuckTransfers, summary } from "./messages.js";
import { notify } from "./telegram.js";
import { SAME_MODE_SQL } from "../sweep/common.js";

/** Telegram messages that no single event causes: sources went silent, USDT got stuck, the day's summary. */

const SILENT_MS = 15 * 60_000;
/** The summary goes out at 07:00 UTC: morning in Europe and Russia. */
const SUMMARY_HOUR_UTC = 7;
const DAY_MS = 24 * 3_600_000;

/**
 * Says once that a network's sources stopped answering, and once that they are back.
 * `startedAt`: while the server was off nothing was read, so the clock starts over with it.
 */
export function checkSources(db: DB, startedAt: number, now = Date.now()): void {
  const mode = isTestnet(db) ? "testnet" : "mainnet";
  const was = getSetting<NetworkId[]>(db, "silent_networks") ?? [];
  const silent: NetworkId[] = [];
  for (const n of getRules(db).enabledNetworks) {
    if (!networkAvailable(db, n)) continue;
    const read = (db.prepare("SELECT updated_at FROM chain_cursors WHERE network = ? AND mode = ?").pluck().get(n, mode) as number | undefined) ?? 0;
    if (now - read <= SILENT_MS) {
      if (was.includes(n)) notify(db, sourcesBack, { network: n });
      continue;
    }
    if (was.includes(n)) silent.push(n);
    else if (now - startedAt > SILENT_MS) {
      silent.push(n);
      notify(db, sourcesSilent, { network: n });
    }
  }
  if (silent.join() !== was.join()) setSetting(db, "silent_networks", silent);
}

const STUCK_MS = 30 * 60_000;

export interface Stuck {
  network: NetworkId;
  payments: number;
  /** In the coin's smallest units. */
  amount: string;
}

/** USDT still on its way to the owner's wallet half an hour after its collection began, or waiting for a person. */
export function stuck(db: DB, now = Date.now()): Stuck[] {
  const rows = db
    .prepare(`SELECT network, amount FROM sweeps WHERE (status = 'review' OR (status IN ('gas', 'transfer') AND created_at <= ?)) AND ${SAME_MODE_SQL}`)
    .all(now - STUCK_MS, Number(isTestnet(db))) as { network: NetworkId; amount: string }[];
  return [...new Set(rows.map((r) => r.network))].map((network) => {
    const own = rows.filter((r) => r.network === network);
    return { network, payments: own.length, amount: own.reduce((sum, r) => sum + BigInt(r.amount), 0n).toString() };
  });
}

/** One message a day per network for as long as something is stuck. */
export function checkStuck(db: DB, now = Date.now()): void {
  for (const s of stuck(db, now)) {
    const key = `stuck_notified_${s.network}`;
    if (now - (getSetting<number>(db, key) ?? 0) < DAY_MS) continue;
    setSetting(db, key, now);
    notify(db, stuckTransfers, { ...s, hostPays: hostPaysGas(db, s.network) });
  }
}

/** Once a day: what came in over the last 24 hours and what waits for a decision. Quiet days send nothing. */
export function dailySummary(db: DB, now = Date.now()): void {
  const today = new Date(now).toISOString().slice(0, 10);
  if (new Date(now).getUTCHours() < SUMMARY_HOUR_UTC || getSetting<string>(db, "summary_day") === today) return;
  setSetting(db, "summary_day", today);

  const since = now - DAY_MS;
  const testnet = Number(isTestnet(db));
  const one = (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as { n: number; sum: number };
  const paid = one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS sum FROM invoices WHERE status = 'paid' AND testnet = ? AND paid_at > ?", testnet, since);
  const topups = one("SELECT COUNT(*) AS n, COALESCE(SUM(credited_cents), 0) AS sum FROM payments WHERE credited_cents > 0 AND testnet = ? AND settled_at > ?", testnet, since);
  const waiting = [
    `FROM invoices WHERE status IN ('review', 'underpaid') AND testnet = ${testnet}`,
    "FROM sweeps WHERE status = 'review'",
    "FROM payments WHERE deposit_id IS NOT NULL AND status = 'confirmed' AND aml IN ('hit', 'error') AND credited_cents IS NULL AND handled_at IS NULL",
    ORPHAN_SQL,
  ].reduce((n, from) => n + one(`SELECT COUNT(*) AS n ${from}`).n, 0);
  if (!paid.n && !topups.n && !waiting) return;
  notify(db, summary, { invoices: paid, topUps: topups, waiting });
}

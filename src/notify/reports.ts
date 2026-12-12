import type { DB } from "../db/index.js";
import { isTestnet } from "../chain/chains.js";
import { networkAvailable } from "../chain/available.js";
import { getSetting, setSetting } from "../db/settings.js";
import { getRules } from "../invoices/rules.js";
import { ORPHAN_SQL } from "../invoices/deposits.js";
import { formatCents } from "../money/decimal.js";
import { NETWORKS, type NetworkId } from "../money/networks.js";
import { notify, say } from "./telegram.js";

/** Two Telegram messages that no single event causes: sources went silent, and the day's summary. */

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
    const title = NETWORKS[n].title;
    if (now - read <= SILENT_MS) {
      if (was.includes(n)) notify(db, "sources", say(db, { en: `${title}: sources answer again.`, ru: `${title}: источники снова отвечают.` }));
      continue;
    }
    if (was.includes(n)) silent.push(n);
    else if (now - startedAt > SILENT_MS) {
      silent.push(n);
      notify(db, "sources", say(db, {
        en: `${title}: sources haven't answered for 15 minutes. New payments aren't visible yet; the server will catch up once the connection is back.`,
        ru: `${title}: источники не отвечают 15 минут. Новые платежи пока не видны; когда связь вернётся, сервер дочитает пропущенное.`,
      }));
    }
  }
  if (silent.join() !== was.join()) setSetting(db, "silent_networks", silent);
}

/** Once a day: what came in over the last 24 hours and what waits for a decision. Quiet days send nothing. */
export function dailySummary(db: DB, now = Date.now()): void {
  const today = new Date(now).toISOString().slice(0, 10);
  if (new Date(now).getUTCHours() < SUMMARY_HOUR_UTC || getSetting<string>(db, "summary_day") === today) return;
  setSetting(db, "summary_day", today);

  const since = now - DAY_MS;
  const one = (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as { n: number; sum: number };
  const paid = one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS sum FROM invoices WHERE status = 'paid' AND paid_at > ?", since);
  const topups = one("SELECT COUNT(*) AS n, COALESCE(SUM(credited_cents), 0) AS sum FROM payments WHERE credited_cents > 0 AND settled_at > ?", since);
  const waiting = [
    "FROM invoices WHERE status IN ('review', 'underpaid')",
    "FROM sweeps WHERE status = 'review'",
    "FROM payments WHERE deposit_id IS NOT NULL AND status = 'confirmed' AND aml IN ('hit', 'error') AND credited_cents IS NULL AND handled_at IS NULL",
    ORPHAN_SQL,
  ].reduce((n, from) => n + one(`SELECT COUNT(*) AS n ${from}`).n, 0);
  if (!paid.n && !topups.n && !waiting) return;

  const lines = [
    say(db, { en: "Last 24 hours", ru: "Сводка за сутки" }),
    say(db, { en: `Paid invoices: ${paid.n}, $${formatCents(paid.sum)}`, ru: `Оплачено счетов: ${paid.n}, $${formatCents(paid.sum)}` }),
  ];
  if (topups.n) lines.push(say(db, { en: `Top-ups: ${topups.n}, $${formatCents(topups.sum)}`, ru: `Пополнений: ${topups.n}, $${formatCents(topups.sum)}` }));
  if (waiting) lines.push(say(db, { en: `Waiting for your decision: ${waiting}`, ru: `Ждут вашего решения: ${waiting}` }));
  notify(db, "summary", lines.join("\n"));
}

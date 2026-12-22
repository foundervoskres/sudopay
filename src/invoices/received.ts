import type { DB } from "../db/index.js";
import { isTestnet } from "../chain/chains.js";
import { formatCents, fromUnits } from "../money/decimal.js";
import { NETWORKS, type NetworkId } from "../money/networks.js";

export interface Received {
  network: NetworkId;
  /** All confirmed payments of the current mode (real money or testnet), in the coin. */
  amount: string;
  /** At the rate of each payment, so the total doesn't move with the market. */
  usd: string;
  payments: number;
  /** USDT collections sent but not finished: still between the server's address and the merchant's. */
  on_way: string | null;
}

const DAY_MS = 24 * 3_600_000;

/** Money that came in the last `days` × 24 hours: day by day, per network, and the same stretch before it to compare with. */
export function receivedOver(db: DB, days: number, now: number) {
  const byDay = new Array<number>(days).fill(0);
  const nets = new Map<NetworkId, { cents: number; payments: number }>();
  let total = 0;
  let previous = 0;
  let payments = 0;
  const rows = db
    .prepare("SELECT network, usd_cents, COALESCE(confirmed_at, created_at) AS at FROM payments WHERE status = 'confirmed' AND testnet = ? AND COALESCE(confirmed_at, created_at) > ?")
    .iterate(isTestnet(db) ? 1 : 0, now - 2 * days * DAY_MS);
  for (const p of rows as Iterable<{ network: NetworkId; usd_cents: number; at: number }>) {
    const ago = Math.max(0, Math.floor((now - p.at) / DAY_MS));
    if (ago >= days) {
      previous += p.usd_cents;
      continue;
    }
    byDay[days - 1 - ago]! += p.usd_cents;
    total += p.usd_cents;
    payments++;
    const n = nets.get(p.network) ?? { cents: 0, payments: 0 };
    nets.set(p.network, { cents: n.cents + p.usd_cents, payments: n.payments + 1 });
  }
  return {
    days,
    total: formatCents(total),
    previous: formatCents(previous),
    payments,
    by_day: byDay.map(formatCents),
    networks: [...nets].map(([network, n]) => ({ network, usd: formatCents(n.cents), payments: n.payments })),
  };
}

/** What came through SudoPay, per network. From our own records: the wallet's balance is not asked. */
export function receivedTotals(db: DB): Received[] {
  const sums = new Map<NetworkId, { units: bigint; cents: number; payments: number }>();
  const rows = db.prepare("SELECT network, amount, usd_cents FROM payments WHERE status = 'confirmed' AND testnet = ?").iterate(isTestnet(db) ? 1 : 0);
  for (const p of rows as Iterable<{ network: NetworkId; amount: string; usd_cents: number }>) {
    const s = sums.get(p.network) ?? { units: 0n, cents: 0, payments: 0 };
    sums.set(p.network, { units: s.units + BigInt(p.amount), cents: s.cents + p.usd_cents, payments: s.payments + 1 });
  }
  const open = db.prepare("SELECT amount FROM sweeps WHERE network = ? AND testnet = ? AND status IN ('gas', 'transfer')");
  return [...sums].map(([network, s]) => {
    const { decimals } = NETWORKS[network];
    const way = (open.all(network, Number(isTestnet(db))) as { amount: string }[]).reduce((sum, x) => sum + BigInt(x.amount), 0n);
    return { network, amount: fromUnits(s.units, decimals), usd: formatCents(s.cents), payments: s.payments, on_way: way > 0n ? fromUnits(way, decimals) : null };
  });
}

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

/** What came through SudoPay, per network. From our own records: the wallet's balance is not asked. */
export function receivedTotals(db: DB): Received[] {
  const sums = new Map<NetworkId, { units: bigint; cents: number; payments: number }>();
  const rows = db.prepare("SELECT network, amount, usd_cents FROM payments WHERE status = 'confirmed' AND testnet = ?").iterate(isTestnet(db) ? 1 : 0);
  for (const p of rows as Iterable<{ network: NetworkId; amount: string; usd_cents: number }>) {
    const s = sums.get(p.network) ?? { units: 0n, cents: 0, payments: 0 };
    sums.set(p.network, { units: s.units + BigInt(p.amount), cents: s.cents + p.usd_cents, payments: s.payments + 1 });
  }
  const open = db.prepare("SELECT amount FROM sweeps WHERE network = ? AND status IN ('gas', 'transfer')");
  return [...sums].map(([network, s]) => {
    const { decimals } = NETWORKS[network];
    const way = (open.all(network) as { amount: string }[]).reduce((sum, x) => sum + BigInt(x.amount), 0n);
    return { network, amount: fromUnits(s.units, decimals), usd: formatCents(s.cents), payments: s.payments, on_way: way > 0n ? fromUnits(way, decimals) : null };
  });
}

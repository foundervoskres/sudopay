/**
 * Checkout and top-up pages open right now (each poll marks its invoice or deposit address). The
 * BTC/LTC mempool is asked only about their addresses, so its cost follows the number of
 * customers paying at this moment, not the number of invoices or addresses.
 */
const lastPing = new Map<string, number>();
const OPEN_FOR_MS = 60_000;

export function markCheckoutOpen(id: string, now = Date.now()): void {
  lastPing.set(id, now);
}

export function openCheckouts(now = Date.now()): string[] {
  const out: string[] = [];
  for (const [id, at] of lastPing) {
    if (now - at > OPEN_FOR_MS) lastPing.delete(id);
    else out.push(id);
  }
  return out;
}

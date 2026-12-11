/**
 * Checkout pages that are open right now (each poll of the page marks its invoice). The BTC/LTC
 * mempool is asked only about these invoices' addresses, so its cost follows the number of
 * customers paying at this moment, not the number of invoices.
 */
const lastPing = new Map<string, number>();
const OPEN_FOR_MS = 60_000;

export function markCheckoutOpen(invoiceId: string, now = Date.now()): void {
  lastPing.set(invoiceId, now);
}

export function openCheckouts(now = Date.now()): string[] {
  const out: string[] = [];
  for (const [id, at] of lastPing) {
    if (now - at > OPEN_FOR_MS) lastPing.delete(id);
    else out.push(id);
  }
  return out;
}

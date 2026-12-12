/**
 * Requests and errors per source over the last 24 hours, for the owner to watch quotas.
 * Kept in memory: a restart starts the count over, `countingSince` says from when.
 */

const HOUR_MS = 3_600_000;
export const countingSince = Date.now();

interface Entry {
  hours: Map<number, { requests: number; errors: number }>;
  lastError?: { what: string; at: number };
}
const entries = new Map<string, Entry>();

/** `error`: what went wrong in a word ("429", "502", "network"); never the message, it may carry a key. */
export function countRequest(key: string | undefined, error?: string, now = Date.now()): void {
  if (!key) return;
  let e = entries.get(key);
  if (!e) entries.set(key, (e = { hours: new Map() }));
  const hour = Math.floor(now / HOUR_MS);
  let h = e.hours.get(hour);
  if (!h) {
    e.hours.set(hour, (h = { requests: 0, errors: 0 }));
    for (const old of e.hours.keys()) if (old <= hour - 24) e.hours.delete(old);
  }
  h.requests++;
  if (error) {
    h.errors++;
    e.lastError = { what: error, at: now };
  }
}

export function sourceStats(key: string, now = Date.now()) {
  const e = entries.get(key);
  let requests = 0;
  let errors = 0;
  for (const [hour, h] of e?.hours ?? []) {
    if (hour <= Math.floor(now / HOUR_MS) - 24) continue;
    requests += h.requests;
    errors += h.errors;
  }
  return { requests, errors, last_error: errors ? (e!.lastError ?? null) : null };
}

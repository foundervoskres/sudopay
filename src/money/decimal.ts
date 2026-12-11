/**
 * Money is never a float here.
 *  - USD amounts are integer cents.
 *  - Coin amounts are bigint base units (sun, wei, satoshi) and travel as decimal strings.
 *  - Exchange rates are decimal strings, scaled to RATE_SCALE digits for arithmetic.
 */

export const MAX_USD_CENTS = 1_000_000_000; // $10,000,000.00 per invoice
const RATE_DECIMALS = 8n;
const RATE_SCALE = 10n ** RATE_DECIMALS;

export function parseUsdCents(value: string): number {
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) throw new RangeError(`Invalid USD amount "${value}": use a string like "149.00"`);
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (cents <= 0) throw new RangeError("Amount must be greater than zero");
  if (cents > MAX_USD_CENTS) throw new RangeError("Amount is too large");
  return cents;
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** "1.5" with 6 decimals -> 1500000n. Rejects more precision than the coin has. */
export function toUnits(value: string, decimals: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) throw new RangeError(`Invalid amount "${value}"`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new RangeError(`Amount "${value}" has more than ${decimals} decimals`);
  return BigInt(m[1]!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

/** 1500000n with 6 decimals -> "1.50" (trailing zeros trimmed, at least `minDecimals`). */
export function fromUnits(units: bigint, decimals: number, minDecimals = 2): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const base = 10n ** BigInt(decimals);
  let frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  if (frac.length < minDecimals) frac = frac.padEnd(Math.min(minDecimals, decimals), "0");
  return `${neg ? "-" : ""}${abs / base}${frac ? `.${frac}` : ""}`;
}

function scaleRate(rate: string): bigint {
  const scaled = toUnits(roundRate(rate), Number(RATE_DECIMALS));
  if (scaled <= 0n) throw new RangeError(`Invalid rate "${rate}"`);
  return scaled;
}

/** Rates from exchanges may carry more digits than we need; cut to 8. */
function roundRate(rate: string): string {
  const [int, frac = ""] = rate.trim().split(".");
  return frac ? `${int}.${frac.slice(0, Number(RATE_DECIMALS))}` : int!;
}

/** How many coin units cover `cents` at `rate` USD per coin. Rounded up: the merchant never gets less. */
export function centsToUnits(cents: number, rate: string, decimals: number): bigint {
  const num = BigInt(cents) * 10n ** BigInt(decimals) * RATE_SCALE;
  const den = 100n * scaleRate(rate);
  return (num + den - 1n) / den;
}

/** USD value of coin units at `rate`, rounded down to the cent. */
export function unitsToCents(units: bigint, rate: string, decimals: number): number {
  const cents = (units * scaleRate(rate) * 100n) / (10n ** BigInt(decimals) * RATE_SCALE);
  return Number(cents);
}

export function median(values: number[]): number {
  if (!values.length) throw new RangeError("median of empty list");
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

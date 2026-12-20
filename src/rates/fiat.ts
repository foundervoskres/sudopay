import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { InvoiceError } from "../invoices/service.js";
import { formatCents, parseUsdCents } from "../money/decimal.js";

/**
 * Prices in other currencies. Everything inside is counted in USD: a price is converted once, when the
 * invoice is made, and the invoice remembers the price and the rate.
 *
 * Two independent sources have to agree: for a few currencies (SYP, ERN) one of them is wrong many times over.
 * Both update daily or faster, and currencies move slowly, so the last rates serve for a day without them.
 */

const SOURCES = {
  coinbase: { url: "https://api.coinbase.com/v2/exchange-rates?currency=USD", parse: (j: any) => j.data?.rates },
  // Open data on a CDN: github.com/fawazahmed0/exchange-api. Its codes are lowercase.
  currencyApi: { url: "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json", parse: (j: any) => j.usd },
};
const HOUR = 3_600_000;
const FRESH_MS = HOUR;
const MAX_AGE_MS = 24 * HOUR;
const MAX_DIFFERENCE = 0.05;
const DECIMALS = 12;
/** Money only: the sources also list coins and metals. */
const CURRENCIES = Intl.supportedValuesOf("currency").filter((c) => c !== "USD" && !/^X(A[GU]|DR|P[DT])$/.test(c));

interface Saved {
  at: number;
  /** US dollars for one unit. */
  usd: Record<string, string>;
}

export interface Price {
  amount: string;
  currency: string;
  /** US dollars for one unit. */
  rate: string;
}

/** Asks both sources once an hour. One silent: the previous rates stay. */
export async function refreshFiat(db: DB, opts: { fetchImpl?: typeof fetch; now?: number; log?: (m: string) => void } = {}): Promise<void> {
  const now = opts.now ?? Date.now();
  if (now - (getSetting<Saved>(db, "fiat_rates")?.at ?? 0) < FRESH_MS) return;
  const ask = async (s: { url: string; parse: (j: any) => unknown }) => {
    const res = await (opts.fetchImpl ?? fetch)(s.url, { headers: { "user-agent": "SudoPay" }, signal: AbortSignal.timeout(10_000) });
    const list = res.ok ? s.parse(await res.json()) : null;
    return list && typeof list === "object" ? (list as Record<string, unknown>) : null;
  };
  const [a, b] = await Promise.all([ask(SOURCES.coinbase).catch(() => null), ask(SOURCES.currencyApi).catch(() => null)]);
  if (!a || !b) return opts.log?.("rates: no answer about currencies, keeping the previous ones");
  const usd: Saved["usd"] = {};
  for (const c of CURRENCIES) {
    const x = 1 / Number(a[c]);
    const y = 1 / Number(b[c.toLowerCase()]);
    if (x > 0 && y > 0 && x < 1e6 && Math.abs(x / y - 1) <= MAX_DIFFERENCE) usd[c] = ((x + y) / 2).toFixed(DECIMALS).replace(/\.?0+$/, "");
  }
  setSetting(db, "fiat_rates", { at: now, usd } satisfies Saved);
}

/** Currencies a price can be in right now, USD first. */
export function currencies(db: DB, now = Date.now()): { currency: string; usd_rate: string }[] {
  const saved = getSetting<Saved>(db, "fiat_rates");
  const usd = saved && now - saved.at <= MAX_AGE_MS ? saved.usd : {};
  return [{ currency: "USD", usd_rate: "1" }, ...Object.entries(usd).map(([currency, usd_rate]) => ({ currency, usd_rate }))];
}

function rateOf(db: DB, currency: string, now: number): string {
  const rate = currencies(db, now).find((c) => c.currency === currency)?.usd_rate;
  if (!rate) throw new InvoiceError("rate_unavailable", `No reliable exchange rate for ${currency} right now`);
  return rate;
}

/** "19.99" in EUR -> cents, rounded up, and the price to remember; a price in USD has nothing more to remember. */
export function priceToCents(db: DB, amount: string, currency = "USD", now = Date.now()): { amountCents: number; price?: Price } {
  const invalid = (message: string) => new InvoiceError("invalid_amount", message);
  if (currency === "USD") {
    try {
      return { amountCents: parseUsdCents(amount) };
    } catch (err) {
      throw invalid((err as Error).message);
    }
  }
  // Three digits after the point: some currencies (KWD) have them.
  const m = /^(\d{1,13})(?:\.(\d{1,3}))?$/.exec(amount.trim());
  if (!m) throw invalid(`Invalid amount "${amount}": use a string like "149.00"`);
  const rate = rateOf(db, currency, now);
  const [int, frac = ""] = rate.split(".");
  const units = BigInt(m[1]!) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0"));
  const num = units * BigInt(int! + frac.padEnd(DECIMALS, "0")) * 100n;
  const den = 1000n * 10n ** BigInt(DECIMALS);
  const cents = (num + den - 1n) / den;
  // The same limits as for a price in USD.
  if (units === 0n || cents > 1_000_000_000n) throw invalid(units === 0n ? "Amount must be greater than zero" : "Amount is too large");
  return { amountCents: Number(cents), price: { amount: m[2] ? `${m[1]}.${m[2].padEnd(2, "0")}` : m[1]!, currency, rate } };
}

/** The smallest price in this currency that is worth `cents`. */
export function centsToPrice(db: DB, cents: number, currency: string, now = Date.now()): string {
  return currency === "USD" ? formatCents(cents) : (Math.ceil(cents / Number(rateOf(db, currency, now))) / 100).toFixed(2);
}

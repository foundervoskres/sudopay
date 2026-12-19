import type { DB } from "../db/index.js";
import { median } from "../money/decimal.js";
import { NETWORKS, type RateAsset } from "../money/networks.js";
import { getRules } from "../invoices/rules.js";
import { ownedAddresses } from "../chain/owned.js";

/**
 * USD rates = median of the exchanges that answered, at least two of them.
 * The list is longer than three because some exchanges block some server regions
 * (Binance refuses US IPs).
 */

export const MIN_SOURCES = 2;
const TIMEOUT_MS = 5000;

type Source = { name: string; supports: RateAsset[]; url: (a: RateAsset) => string; parse: (j: any) => unknown };

const KRAKEN_PAIR: Partial<Record<RateAsset, string>> = { BTC: "XBTUSD", LTC: "LTCUSD", TRX: "TRXUSD" };

export const SOURCES: Source[] = [
  {
    name: "binance",
    supports: ["BTC", "LTC", "TRX", "BNB"],
    url: (a) => `https://api.binance.com/api/v3/ticker/price?symbol=${a}USDT`,
    parse: (j) => j.price,
  },
  {
    name: "okx",
    supports: ["BTC", "LTC", "TRX", "BNB"],
    url: (a) => `https://www.okx.com/api/v5/market/ticker?instId=${a}-USDT`,
    parse: (j) => j.data?.[0]?.last,
  },
  {
    name: "bybit",
    supports: ["BTC", "LTC", "TRX", "BNB"],
    url: (a) => `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${a}USDT`,
    parse: (j) => j.result?.list?.[0]?.lastPrice,
  },
  {
    name: "kraken",
    supports: ["BTC", "LTC", "TRX"],
    url: (a) => `https://api.kraken.com/0/public/Ticker?pair=${KRAKEN_PAIR[a]}`,
    parse: (j) => (Object.values(j.result ?? {})[0] as { c?: string[] } | undefined)?.c?.[0],
  },
  {
    name: "coinbase",
    supports: ["BTC", "LTC"],
    url: (a) => `https://api.exchange.coinbase.com/products/${a}-USD/ticker`,
    parse: (j) => j.price,
  },
  {
    name: "bitstamp",
    supports: ["BTC", "LTC"],
    url: (a) => `https://www.bitstamp.net/api/v2/ticker/${a.toLowerCase()}usd/`,
    parse: (j) => j.last,
  },
];

export interface RateRow {
  asset: RateAsset;
  usd: string;
  sources: Record<string, string>;
  /** Every exchange asked for this coin; the ones not in `sources` gave no price last time. */
  asked: string[];
  updated_at: string;
}

async function fetchPrice(src: Source, asset: RateAsset, fetchImpl: typeof fetch): Promise<number | null> {
  try {
    const res = await fetchImpl(src.url(asset), {
      headers: { "user-agent": "SudoPay" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const value = Number(src.parse(await res.json()));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * Assets the enabled networks need: the coin itself (BTC, LTC) and the sweep gas (TRX, BNB).
 * A coin switched off counts while its addresses are watched: payments to them need a rate.
 */
export function neededAssets(db: DB, now = Date.now()): RateAsset[] {
  const enabled = getRules(db).enabledNetworks;
  const watched = (["btc", "ltc"] as const).filter((id) => !enabled.includes(id) && ownedAddresses(db, id, now).length);
  const assets = [...enabled, ...watched].flatMap((id) => [NETWORKS[id].rateAsset, NETWORKS[id].gasAsset]);
  return [...new Set(assets.filter((a): a is RateAsset => a !== null))];
}

/** Refreshes the needed rates. Assets with fewer than MIN_SOURCES answers keep their previous value. */
export async function refreshRates(
  db: DB,
  opts: { fetchImpl?: typeof fetch; now?: number; log?: (m: string) => void } = {},
): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now();
  await Promise.all(
    neededAssets(db, now).map(async (asset) => {
      const srcs = SOURCES.filter((s) => s.supports.includes(asset));
      const prices = await Promise.all(srcs.map((s) => fetchPrice(s, asset, fetchImpl)));
      const answered: Record<string, string> = {};
      srcs.forEach((s, i) => {
        if (prices[i] !== null) answered[s.name] = String(prices[i]);
      });
      const values = Object.values(answered).map(Number);
      if (values.length < MIN_SOURCES) {
        opts.log?.(`rates: ${asset} has ${values.length} source(s), keeping the previous value`);
        return;
      }
      const usd = trimDecimal(median(values).toFixed(8));
      db.prepare(
        `INSERT INTO rates (asset, usd, sources, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(asset) DO UPDATE SET usd = excluded.usd, sources = excluded.sources, updated_at = excluded.updated_at`,
      ).run(asset, usd, JSON.stringify(answered), now);
    }),
  );
}

export function getRate(db: DB, asset: RateAsset, maxAgeMs: number, now = Date.now()): string | null {
  const row = db.prepare("SELECT usd, updated_at FROM rates WHERE asset = ?").get(asset) as
    | { usd: string; updated_at: number }
    | undefined;
  if (!row || now - row.updated_at > maxAgeMs) return null;
  return row.usd;
}

export function listRates(db: DB): RateRow[] {
  const rows = db.prepare("SELECT asset, usd, sources, updated_at FROM rates ORDER BY asset").all() as {
    asset: RateAsset;
    usd: string;
    sources: string;
    updated_at: number;
  }[];
  return rows.map((r) => ({
    asset: r.asset,
    usd: r.usd,
    sources: JSON.parse(r.sources) as Record<string, string>,
    asked: SOURCES.filter((s) => s.supports.includes(r.asset)).map((s) => s.name),
    updated_at: new Date(r.updated_at).toISOString(),
  }));
}

function trimDecimal(s: string): string {
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

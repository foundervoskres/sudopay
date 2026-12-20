import { saveBlob, type InvoiceStatus, type NetworkId } from "./api";
import type { ADict, Lang } from "./i18n";
import type { Tone } from "./ui";
import { dec, money } from "../format";

export const NET: Record<NetworkId, { asset: string; short: string; decimals: number; gasAsset: string | null }> = {
  usdt_trc20: { asset: "USDT", short: "TRC20", decimals: 6, gasAsset: "TRX" },
  usdt_bep20: { asset: "USDT", short: "BEP20", decimals: 18, gasAsset: "BNB" },
  btc: { asset: "BTC", short: "BTC", decimals: 8, gasAsset: null },
  ltc: { asset: "LTC", short: "LTC", decimals: 8, gasAsset: null },
};
export const NETWORK_ORDER: NetworkId[] = ["usdt_trc20", "usdt_bep20", "btc", "ltc"];
export const TOKEN_NETS: NetworkId[] = ["usdt_trc20", "usdt_bep20"];

/** The network whose logo stands for a coin: TRX → TRON, BNB → BNB Chain. */
export const assetNet = (asset: string) => ({ TRX: "usdt_trc20", BNB: "usdt_bep20" })[asset] ?? asset.toLowerCase();
const CHAIN: Record<NetworkId, string> = { usdt_trc20: "TRON", usdt_bep20: "BSC", btc: "Bitcoin", ltc: "Litecoin" };
/** "TRON", not "TRC20": where it happened, not which token. */
export const chainOf = (n: string) => CHAIN[n as NetworkId] ?? n;
export const netShort = (n: string) => NET[n as NetworkId]?.short ?? n;
export const assetOf = (n: string) => NET[n as NetworkId]?.asset ?? n.toUpperCase();
/** A coin in a sentence: "USDT TRON", "Bitcoin". With its logo it is `NetLabel`. */
export const coinOf = (n: string) => (TOKEN_NETS.includes(n as NetworkId) ? `${assetOf(n)} ${chainOf(n)}` : chainOf(n));

/** "149" → "$149.00"; groups thousands with a thin space for reading. */
export function usd(v: string | number): string {
  const s = dec.norm(String(v));
  const [i, f] = s.split(".");
  const neg = i!.startsWith("-");
  const grouped = i!.replace("-", "").replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${neg ? "−" : ""}$${grouped}.${f}`;
}

/** What the shop asked for: "19.99 EUR", or "$149.00". */
export const sum = (amount: string, currency: string) => (currency === "USD" ? usd(amount) : money(amount, currency));
export const priceOf = (inv: { amount: string; price: { amount: string; currency: string } | null }) => (inv.price ? money(inv.price.amount, inv.price.currency) : usd(inv.amount));

export const cents = (c: number) => (c / 100).toFixed(2);
/** "12.50" → 1250; null when it is not a money amount. */
export function toCents(v: string): number | null {
  const m = /^\s*(\d+)(?:[.,](\d{1,2}))?\s*$/.exec(v);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** Coin amount trimmed for tables: "151.000000" → "151.00". */
export function coin(v: string, maxDecimals = 8): string {
  const [i, f = ""] = v.split(".");
  let frac = f.slice(0, maxDecimals).replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${i}.${frac}`;
}

/** Gas for reading, not for counting: 14.13 TRX, 0.0000034 BNB (two meaningful digits below one). */
export function gasAmount(v: string): string {
  const n = Number(v);
  return n >= 1 ? String(Number(n.toFixed(2))) : Number(n.toPrecision(2)).toFixed(10).replace(/\.?0+$/, "");
}

/** Raw base units (as stored) → coin string. */
export function fromUnits(units: string, decimals: number): string {
  const neg = units.startsWith("-");
  const digits = units.replace("-", "").padStart(decimals + 1, "0");
  const i = digits.slice(0, digits.length - decimals);
  const f = digits.slice(digits.length - decimals);
  return `${neg ? "-" : ""}${coin(`${i}.${f}`)}`;
}

const pad = (n: number) => String(n).padStart(2, "0");
const EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "11.12 14:02" / "Dec 11, 14:02"; the year when it is not this year. */
export function dt(v: string | number | null, lang: Lang): string {
  if (v === null) return "—";
  const d = new Date(v);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const year = d.getFullYear() !== new Date().getFullYear();
  if (lang === "ru") return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}${year ? `.${d.getFullYear()}` : ""} ${time}`;
  return `${EN[d.getMonth()]} ${d.getDate()}${year ? `, ${d.getFullYear()}` : ""}, ${time}`;
}

/** "24 января" / "January 24", the same day the letters name. */
export const day = (ms: number, lang: Lang): string => new Date(ms).toLocaleDateString(lang, { day: "numeric", month: "long", timeZone: "UTC" });

export function timeOnly(v: string | number): string {
  const d = new Date(v);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** A file's size: 120 KB, 1.4 MB. */
export function fileSize(bytes: number, t: ADict): string {
  return bytes < 1_000_000 ? t.size.kb(Math.max(1, Math.round(bytes / 1000))) : t.size.mb((bytes / 1_000_000).toFixed(1).replace(".0", ""));
}

/** "3 min ago" for freshness. */
export function ago(v: string | number, t: ADict): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 1000));
  if (s < 60) return t.ago.s(s);
  if (s < 3600) return t.ago.m(Math.round(s / 60));
  if (s < 86400) return t.ago.h(Math.round(s / 3600));
  return t.ago.d(Math.round(s / 86400));
}

export const shortId = (id: string) => (id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id);
export const shortHash = (h: string) => (h.length <= 14 ? h : `${h.slice(0, 6)}…${h.slice(-6)}`);
export const shortAddr = (a: string) => (a.length <= 12 ? a : `${a.slice(0, 4)}…${a.slice(-4)}`);

export function statusBadge(status: InvoiceStatus, t: ADict): { tone: Tone; label: string } {
  const tone: Record<InvoiceStatus, Tone> = {
    new: "gray",
    pending: "blue",
    detected: "blue",
    paid: "green",
    underpaid: "amber",
    review: "amber",
    expired: "gray",
    refunded: "gray",
    cancelled: "gray",
  };
  return { tone: tone[status], label: t.status[status] };
}

/** Explorer link for a transaction or an address, from the server's tx prefix. */
export function txUrl(prefix: string | null | undefined, hash: string): string | null {
  return prefix ? `${prefix}${hash}` : null;
}
export function addressUrl(prefix: string | null | undefined, address: string): string | null {
  if (!prefix) return null;
  if (prefix.endsWith("/transaction/")) return `${prefix.replace(/transaction\/$/, "address/")}${address}`;
  if (prefix.endsWith("/tx/")) return `${prefix.replace(/tx\/$/, "address/")}${address}`;
  return null;
}

export function explorerName(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host.endsWith("tronscan.org")) return "Tronscan";
    if (host.endsWith("bscscan.com")) return "BscScan";
    return host;
  } catch {
    return url;
  }
}

/** CSV with quoting; Excel reads UTF-8 with a BOM. */
export function toCsv(rows: (string | number | null)[][]): Blob {
  const esc = (v: string | number | null) => {
    const s = v === null ? "" : String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return new Blob(["﻿" + rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
}

export function saveCsv(rows: (string | number | null)[][], name: string): void {
  saveBlob(toCsv(rows), name);
}

export const isTron = (a: string) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a.trim());
export const isEvm = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a.trim());

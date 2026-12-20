import type { Lang } from "./i18n";

// ---- decimal strings (exact, no floats) ------------------------------------

const SCALE = 18;

function toUnits(v: string): bigint {
  const [i = "0", f = ""] = v.trim().split(".");
  const neg = i.startsWith("-");
  const units = BigInt(i.replace("-", "") || "0") * 10n ** BigInt(SCALE) + BigInt((f + "0".repeat(SCALE)).slice(0, SCALE) || "0");
  return neg ? -units : units;
}

function fromUnits(u: bigint, minDecimals = 2): string {
  const neg = u < 0n;
  const abs = neg ? -u : u;
  const base = 10n ** BigInt(SCALE);
  let frac = (abs % base).toString().padStart(SCALE, "0").replace(/0+$/, "");
  if (frac.length < minDecimals) frac = frac.padEnd(minDecimals, "0");
  return `${neg ? "-" : ""}${abs / base}${frac ? `.${frac}` : ""}`;
}

export const dec = {
  add: (a: string, b: string) => fromUnits(toUnits(a) + toUnits(b)),
  sub: (a: string, b: string) => fromUnits(toUnits(a) - toUnits(b)),
  sum: (xs: string[]) => fromUnits(xs.reduce((s, x) => s + toUnits(x), 0n)),
  cmp: (a: string, b: string) => {
    const d = toUnits(a) - toUnits(b);
    return d === 0n ? 0 : d > 0n ? 1 : -1;
  },
  isZero: (a: string) => toUnits(a) === 0n,
  /** Same value with at least two decimals: "149" -> "149.00". */
  norm: (a: string) => fromUnits(toUnits(a)),
};

export const usd = (v: string) => `$${dec.norm(v)}`;

/** "1 249.00 EUR": a code, not a sign, so that ten kinds of "$" are never mixed up. */
export const money = (amount: string, currency: string) => {
  const [int, frac] = amount.split(".");
  return `${int!.replace(/\B(?=(\d{3})+(?!\d))/g, "\u2009")}${frac ? `.${frac}` : ""} ${currency}`;
};
/** What the shop asked for: in its own currency, or in dollars. */
export const priceText = (inv: { amount: string; price: { amount: string; currency: string } | null }) => (inv.price ? money(inv.price.amount, inv.price.currency) : usd(inv.amount));

// ---- address ---------------------------------------------------------------

/** First and last 4 highlighted, the middle in groups of 4; a short tail joins the group before it. */
export function addressChunks(a: string): { text: string; edge: boolean }[] {
  if (a.length <= 8) return [{ text: a, edge: true }];
  const first = a.slice(0, 4);
  const last = a.slice(-4);
  const mid = a.slice(4, -4).match(/.{1,4}/g) ?? [];
  if (mid.length > 1 && mid[mid.length - 1]!.length < 3) {
    const tail = mid.pop()!;
    mid[mid.length - 1] += tail;
  }
  return [{ text: first, edge: true }, ...mid.map((text) => ({ text, edge: false })), { text: last, edge: true }];
}

export const shortAddress = (a: string) => (a.length <= 8 ? a : `${a.slice(0, 4)} … ${a.slice(-4)}`);
export const shortHash = (h: string) => (h.length <= 14 ? h : `${h.slice(0, 6)}…${h.slice(-6)}`);

// ---- time ------------------------------------------------------------------

export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "11.12.2026 в 05:24" / "Dec 11, 2026 at 05:24"; short: "11.12 в 05:41" / "Dec 11 at 05:41". */
export function when(iso: string, lang: Lang, short = false): string {
  const d = new Date(iso);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (lang === "ru") {
    const date = `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}${short ? "" : `.${d.getFullYear()}`}`;
    return `${date} в ${time}`;
  }
  const date = `${EN_MONTHS[d.getMonth()]} ${d.getDate()}${short ? "" : `, ${d.getFullYear()}`}`;
  return `${date} at ${time}`;
}

/** "11.12.2026 05:41" for the details table. */
export function stamp(iso: string, lang: Lang): string {
  const d = new Date(iso);
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return lang === "ru"
    ? `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${time}`
    : `${EN_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} ${time}`;
}

// ---- links -----------------------------------------------------------------

/** Only http(s) links leave the page. */
export function safeUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const url = new URL(u, window.location.href);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The shop's support contact as a link: a URL, an e-mail or a Telegram @handle. */
export function supportHref(support: string | null, order: string): string | null {
  const s = support?.trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return safeUrl(s);
  if (/^@[A-Za-z0-9_]{3,}$/.test(s)) return `https://t.me/${s.slice(1)}`;
  if (/^t\.me\//i.test(s)) return `https://${s}`;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return `mailto:${s}?subject=${encodeURIComponent(`#${order}`)}`;
  return null;
}

export function explorerName(url: string | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host.endsWith("tronscan.org")) return "Tronscan";
    if (host.endsWith("bscscan.com")) return "BscScan";
    if (host.includes("mempool.space")) return "mempool.space";
    if (host.includes("litecoinspace")) return "litecoinspace";
    return host;
  } catch {
    return null;
  }
}

export const isHexColor = (c: string | null): c is string => !!c && /^#[0-9a-fA-F]{3,8}$/.test(c);
export const isImageDataUrl = (s: string | null): s is string => !!s && /^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(s);

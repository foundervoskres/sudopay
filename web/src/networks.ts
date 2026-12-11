import type { Lang } from "./i18n";

export interface NetMeta {
  /** One glyph for the coin tile. */
  glyph: string;
  coin: string;
  /** Second line in the picker. */
  sub: Record<Lang, string>;
  /** Short tag in the header: "USDT · TRC20". */
  tag: string;
  /** What exactly to send: "USDT в сети TRC20 (TRON)". */
  only: Record<Lang, string>;
  /** Coin amounts with this many decimals at most in the picker. */
  usdPegged: boolean;
}

const META: Record<string, NetMeta> = {
  usdt_trc20: {
    glyph: "T",
    coin: "USDT",
    sub: { ru: "сеть TRON · TRC20", en: "TRON network · TRC20" },
    tag: "USDT · TRC20",
    only: { ru: "USDT в сети TRC20 (TRON)", en: "USDT on TRC20 (TRON)" },
    usdPegged: true,
  },
  usdt_bep20: {
    glyph: "B",
    coin: "USDT",
    sub: { ru: "сеть BNB Chain · BEP20", en: "BNB Chain network · BEP20" },
    tag: "USDT · BEP20",
    only: { ru: "USDT в сети BEP20 (BSC)", en: "USDT on BEP20 (BSC)" },
    usdPegged: true,
  },
  btc: {
    glyph: "₿",
    coin: "Bitcoin",
    sub: { ru: "BTC", en: "BTC" },
    tag: "BTC",
    only: { ru: "BTC", en: "BTC" },
    usdPegged: false,
  },
  ltc: {
    glyph: "Ł",
    coin: "Litecoin",
    sub: { ru: "LTC", en: "LTC" },
    tag: "LTC",
    only: { ru: "LTC", en: "LTC" },
    usdPegged: false,
  },
};

export function netMeta(id: string, title?: string, asset?: string): NetMeta {
  return (
    META[id] ?? {
      glyph: (asset ?? id).charAt(0).toUpperCase(),
      coin: asset ?? id,
      sub: { ru: title ?? id, en: title ?? id },
      tag: title ?? id,
      only: { ru: title ?? id, en: title ?? id },
      usdPegged: asset === "USDT",
    }
  );
}

export const assetOf = (id: string, fallback?: string) => fallback ?? (id.startsWith("usdt") ? "USDT" : id.toUpperCase());

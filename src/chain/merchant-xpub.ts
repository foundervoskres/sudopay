import { createHash } from "node:crypto";
import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { isTestnet } from "./chains.js";
import { deriveAddress, parseXpub, type AddrType, type Coin, type XpubInfo } from "./xpub.js";

/** The merchant's BTC/LTC public keys, kept separately for mainnet and test networks. */
type Saved = Partial<Record<`${Coin}:${"mainnet" | "testnet"}`, { xpub: string; type: AddrType }>>;

const slot = (db: DB, coin: Coin) => `${coin}:${isTestnet(db) ? "testnet" : "mainnet"}` as const;

export function getXpub(db: DB, coin: Coin): XpubInfo | null {
  const s = getSetting<Saved>(db, "xpubs")?.[slot(db, coin)];
  return s ? parseXpub(coin, s.xpub, { testnet: isTestnet(db), type: s.type }) : null;
}

export function getXpubText(db: DB, coin: Coin): { xpub: string; type: AddrType } | null {
  return getSetting<Saved>(db, "xpubs")?.[slot(db, coin)] ?? null;
}

/** Validates and saves; returns the first addresses so the merchant can compare with the wallet. */
export function setXpub(db: DB, coin: Coin, xpub: string, type?: AddrType): { type: AddrType; first: string[] } {
  const info = parseXpub(coin, xpub, { testnet: isTestnet(db), type });
  const saved = getSetting<Saved>(db, "xpubs") ?? {};
  saved[slot(db, coin)] = { xpub: xpub.trim(), type: info.type };
  setSetting(db, "xpubs", saved);
  return { type: info.type, first: [0, 1, 2].map((i) => deriveAddress(info, i)) };
}

/** Address counter per key: a new xpub starts from index 0 of its own wallet. */
export function xpubFamily(coin: Coin, xpub: string): string {
  return `${coin}:${createHash("sha256").update(xpub.trim()).digest("hex").slice(0, 16)}`;
}

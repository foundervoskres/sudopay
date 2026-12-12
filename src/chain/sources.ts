import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import type { NetworkId } from "../money/networks.js";

/**
 * The owner's changes to the built-in lists of blockchain sources: own sources, the order,
 * and which ones are off. The built-in lists stay in chains.ts and utxo-sources.ts, so a new
 * version can fix them; nothing is saved until the owner changes something.
 */

/** What RpcPool and EsploraPool sources have in common. The name is unique within a network. */
export interface SourceBase {
  name: string;
  minIntervalMs: number;
  /** Sent with every request: an API key the provider takes as a header. */
  headers?: Record<string, string>;
  /** Where its requests are counted (source-stats.ts). */
  statsKey?: string;
}

export interface CustomSource {
  name: string;
  url: string;
  headers?: Record<string, string>;
  /** BTC/LTC: speaks Blockbook, not Esplora. */
  blockbook?: boolean;
  /** USDT: how far back it keeps transfers, as measured when it was added; unset: everything. */
  logDepthSec?: number;
  /** TRON: can send transactions too. */
  native?: boolean;
}

interface Saved {
  order: string[];
  off: string[];
  custom: CustomSource[];
  /** Changes with every save: running watchers rebuild their list. */
  rev: number;
}
type AllSaved = Record<string, Saved>;

/** Own sources get one request a second: enough for the watcher, below every free limit we measured. */
export const CUSTOM_INTERVAL_MS = 1_000;

const slot = (network: NetworkId, testnet: boolean) => `${network}:${testnet ? "testnet" : "mainnet"}`;
export const statsKey = (network: NetworkId, testnet: boolean, name: string) => `${slot(network, testnet)}:${name}`;

const saved = (db: DB, network: NetworkId, testnet: boolean): Saved | undefined =>
  getSetting<AllSaved>(db, "sources")?.[slot(network, testnet)];

export function sourcesRev(db: DB, network: NetworkId, testnet: boolean): number {
  return saved(db, network, testnet)?.rev ?? 0;
}

export function customSources(db: DB, network: NetworkId, testnet: boolean): CustomSource[] {
  return saved(db, network, testnet)?.custom ?? [];
}

/** Every source of a network in the owner's order, with the ones turned off. */
export function listSources<T extends SourceBase>(
  db: DB,
  network: NetworkId,
  testnet: boolean,
  builtin: T[],
  make: (c: CustomSource) => T,
): { source: T; on: boolean; custom: boolean }[] {
  const s = saved(db, network, testnet);
  const all = [...(s?.custom ?? []).map((c) => ({ source: make(c), custom: true })), ...builtin.map((source) => ({ source, custom: false }))];
  // Not in the saved order: a built-in source that came with an update, so it goes last.
  const place = (name: string) => {
    const i = s?.order.indexOf(name) ?? -1;
    return i < 0 ? Infinity : i;
  };
  return all
    .map((x, i) => ({ ...x, i, at: place(x.source.name) }))
    .sort((a, b) => (a.at === b.at ? a.i - b.i : a.at - b.at))
    .map(({ source, custom }) => ({
      source: { ...source, statsKey: statsKey(network, testnet, source.name) },
      custom,
      on: !s?.off.includes(source.name),
    }));
}

/** The sources in use. */
export function activeSources<T extends SourceBase>(db: DB, network: NetworkId, testnet: boolean, builtin: T[], make: (c: CustomSource) => T): T[] {
  const on = listSources(db, network, testnet, builtin, make).filter((x) => x.on);
  return on.length ? on.map((x) => x.source) : builtin;
}

/** null puts the built-in list back and forgets the owner's own sources. */
export function saveSources(db: DB, network: NetworkId, testnet: boolean, next: Omit<Saved, "rev"> | null): void {
  const all = getSetting<AllSaved>(db, "sources") ?? {};
  const rev = (all[slot(network, testnet)]?.rev ?? 0) + 1;
  all[slot(network, testnet)] = { ...(next ?? { order: [], off: [], custom: [] }), rev };
  setSetting(db, "sources", all);
}

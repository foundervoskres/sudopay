import { blockbookGet } from "./blockbook.js";
import type { DB } from "../db/index.js";
import { countRequest } from "./source-stats.js";
import { activeSources, CUSTOM_INTERVAL_MS, type CustomSource, type SourceBase } from "./sources.js";
import type { Coin } from "./xpub.js";

/**
 * Esplora-style HTTP sources for BTC and LTC (mempool.space, blockstream.info, litecoinspace
 * all speak it; a Blockbook server is translated to it). Ordered: the first healthy one answers, errors fall through to the next and
 * rest the failing source for a while.
 */

export interface EsploraSource extends SourceBase {
  base: string;
  /** Speaks Blockbook v2 instead of Esplora (see blockbook.ts). */
  blockbook?: boolean;
}

export interface UtxoChain {
  coin: Coin;
  testnet: boolean;
  sources: EsploraSource[];
  explorerTx: string;
}

const CHAINS: Record<Coin, Record<"mainnet" | "testnet", UtxoChain | null>> = {
  btc: {
    mainnet: {
      coin: "btc",
      testnet: false,
      sources: [
        // blockstream allows ~700 requests an hour per IP.
        { name: "mempool.space", base: "https://mempool.space/api", minIntervalMs: 1_000 },
        { name: "blockstream", base: "https://blockstream.info/api", minIntervalMs: 6_000 },
        { name: "emzy", base: "https://mempool.emzy.de/api", minIntervalMs: 1_000 },
      ],
      explorerTx: "https://mempool.space/tx/",
    },
    testnet: {
      coin: "btc",
      testnet: true,
      sources: [
        { name: "mempool.space", base: "https://mempool.space/testnet4/api", minIntervalMs: 1_000 },
        { name: "emzy", base: "https://mempool.emzy.de/testnet4/api", minIntervalMs: 1_000 },
      ],
      explorerTx: "https://mempool.space/testnet4/tx/",
    },
  },
  ltc: {
    mainnet: {
      coin: "ltc",
      testnet: false,
      sources: [
        { name: "litecoinspace", base: "https://litecoinspace.org/api", minIntervalMs: 500 },
        { name: "zelcore", base: "https://blockbook.ltc.zelcore.io", minIntervalMs: 1_000, blockbook: true },
      ],
      explorerTx: "https://litecoinspace.org/tx/",
    },
    testnet: null, // no public Esplora or Blockbook for Litecoin testnet
  },
};

export function utxoChain(coin: Coin, testnet: boolean): UtxoChain | null {
  return CHAINS[coin][testnet ? "testnet" : "mainnet"];
}

export const toEsploraSource = (c: CustomSource): EsploraSource => ({
  name: c.name,
  base: c.url,
  minIntervalMs: CUSTOM_INTERVAL_MS,
  headers: c.headers,
  blockbook: c.blockbook,
});

/** The sources in use: the built-in ones with the owner's changes. */
export function utxoSources(db: DB, coin: Coin, testnet: boolean): EsploraSource[] {
  return activeSources(db, coin, testnet, utxoChain(coin, testnet)?.sources ?? [], toEsploraSource);
}

const PAUSE_MS = 30_000;

export class EsploraPool {
  private readonly state = new Map<string, { nextFreeAt: number; pausedUntil: number; queue: Promise<unknown> }>();
  /**
   * Sources that answer but stopped on an old block (UtxoWatcher finds them), with the time of that
   * block. They are not read from: to them a new block or transaction does not exist.
   */
  behind = new Map<string, number>();

  constructor(
    readonly sources: EsploraSource[],
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    for (const s of sources) this.state.set(s.name, { nextFreeAt: 0, pausedUntil: 0, queue: Promise.resolve() });
  }

  async text(path: string): Promise<string> {
    return (await this.get(path, (r) => r.text())).value;
  }
  async json<T>(path: string): Promise<T> {
    return (await this.get(path, (r) => r.json() as Promise<T>)).value;
  }
  async bytes(path: string): Promise<Uint8Array> {
    return (await this.get(path, async (r) => new Uint8Array(await r.arrayBuffer()))).value;
  }

  /** One named source only; null when it has no such object (404). For the second-source check. */
  jsonFrom<T>(name: string, path: string): Promise<T | null> {
    return this.from(name, path, (r) => r.json() as Promise<T>);
  }
  textFrom(name: string, path: string): Promise<string | null> {
    return this.from(name, path, (r) => r.text());
  }

  private async from<T>(name: string, path: string, read: (r: Response) => Promise<T>): Promise<T | null> {
    const src = this.sources.find((s) => s.name === name);
    if (!src) throw new Error(`unknown source ${name}`);
    try {
      return await this.one(src, path, read);
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  private async get<T>(path: string, read: (r: Response) => Promise<T>): Promise<{ value: T; source: string }> {
    const now = Date.now();
    const usable = this.sources.filter((s) => !this.behind.has(s.name));
    const ordered = [
      ...usable.filter((s) => this.state.get(s.name)!.pausedUntil <= now),
      ...usable.filter((s) => this.state.get(s.name)!.pausedUntil > now),
    ];
    const errors: string[] = [];
    for (const s of ordered) {
      try {
        return { value: await this.one(s, path, read), source: s.name };
      } catch (err) {
        if ((err as { status?: number }).status === 404) throw err; // an answer, not a failure
        errors.push(`${s.name}: ${(err as Error).message}`);
      }
    }
    throw new Error(`${path} failed on every source: ${errors.join("; ")}`);
  }

  private one<T>(s: EsploraSource, path: string, read: (r: Response) => Promise<T>): Promise<T> {
    const st = this.state.get(s.name)!;
    const run = st.queue.then(async () => {
      const wait = st.nextFreeAt - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      st.nextFreeAt = Date.now() + s.minIntervalMs;
      let res: Response;
      try {
        const get = (url: string) => this.fetchImpl(url, {
            headers: { "user-agent": "SudoPay", ...s.headers },
            redirect: s.headers ? "manual" : "follow", // a key goes to its own host only
            signal: AbortSignal.timeout(60_000),
          });
        res = await (s.blockbook ? blockbookGet(s.base, path, get) : get(`${s.base}${path}`));
      } catch (err) {
        st.pausedUntil = Date.now() + PAUSE_MS;
        countRequest(s.statsKey, "network");
        throw new Error(`network error: ${(err as Error).message}`);
      }
      countRequest(s.statsKey, res.ok || res.status === 404 ? undefined : String(res.status));
      if (res.status === 404) throw Object.assign(new Error("not found"), { status: 404 });
      if (!res.ok) {
        st.pausedUntil = Date.now() + PAUSE_MS;
        throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      }
      return read(res);
    });
    st.queue = run.catch(() => undefined);
    return run;
  }
}

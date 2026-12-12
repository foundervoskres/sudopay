import type { NetworkId } from "../money/networks.js";
import { builtinChain, toEndpoint, type TokenChain } from "./chains.js";
import { RpcPool, type Endpoint } from "./rpc.js";
import type { CustomSource } from "./sources.js";
import { EsploraPool, toEsploraSource, utxoChain, type EsploraSource } from "./utxo-sources.js";
import { parseBlock } from "./utxo-block.js";
import type { Coin } from "./xpub.js";

/**
 * Tries a source the owner wants to add with the same requests the server will make, so a
 * source that can't do the job is refused here and not when a customer pays.
 */

export type CheckId = "network" | "fresh" | "transfers" | "range" | "receipt" | "blocks" | "mempool" | "history" | "send";
export interface Check {
  id: CheckId;
  /** warn: works, with a limit the owner should know about. */
  state: "ok" | "warn" | "fail";
  /** history: how many days of transfers it keeps. */
  days?: number;
}
export interface CheckResult {
  ok: boolean;
  checks: Check[];
  /** The address that worked (the owner may leave out /jsonrpc or /api) and what was measured. */
  source: Omit<CustomSource, "name">;
}

const CHAIN_ID: Record<TokenChain["network"], Record<"mainnet" | "testnet", number>> = {
  usdt_trc20: { mainnet: 0x2b6653dc, testnet: 0xcd8690dc },
  usdt_bep20: { mainnet: 56, testnet: 97 },
};
const GENESIS: Record<Coin, { mainnet: string; testnet?: string }> = {
  btc: {
    mainnet: "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f",
    testnet: "00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043", // testnet4
  },
  ltc: { mainnet: "12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2" },
};
/** Any valid address: only the shape of the answer matters. */
const SAMPLE_ADDRESS: Record<Coin, { mainnet: string; testnet?: string }> = {
  btc: { mainnet: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", testnet: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx" },
  ltc: { mainnet: "LM2WMpR1Rp6j3Sa59cMXMs1SPzj9eXpGc1" },
};

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DAY = 86_400;
/** Ages the history is tried at; the oldest that still has transfers is what we rely on. */
const AGES = [3_600, 12 * 3_600, 20 * 3_600, 3 * DAY, 7 * DAY, 30 * DAY];
/** Still there half a year back: it keeps everything. */
const FULL_HISTORY_SEC = 180 * DAY;
/** Nothing found even an hour back: only the newest blocks can be trusted to it. */
const NO_HISTORY_SEC = 600;
const FRESH_MS = 5 * 60_000;
/** Gap between the requests of one check, and the rest before asking a tired source again (0 in tests). */
export const checkPace = { ms: 400, restMs: 6_000 };
const hex = (n: number) => `0x${n.toString(16)}`;

/** Providers that take the key as a header. Everyone else puts it in the address. */
const KEY_HEADERS: [RegExp, string][] = [
  [/(^|\.)trongrid\.io$/, "TRON-PRO-API-KEY"],
  [/(^|\.)nownodes\.io$/, "api-key"],
];
export function keyHeader(url: string): string | null {
  const host = new URL(url).hostname;
  return KEY_HEADERS.find(([re]) => re.test(host))?.[1] ?? null;
}

const isToken = (n: NetworkId): n is TokenChain["network"] => n === "usdt_trc20" || n === "usdt_bep20";

export async function checkSource(network: NetworkId, testnet: boolean, url: string, headers?: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<CheckResult> {
  const base = url.trim().replace(/\/+$/, "");
  return isToken(network) ? checkRpc(network, testnet, base, headers, fetchImpl) : checkUtxo(network, testnet, base, headers, fetchImpl);
}

const failed = (checks: Check[], id: CheckId, source: Omit<CustomSource, "name">): CheckResult => ({ ok: false, checks: [...checks, { id, state: "fail" }], source });

// ---- USDT: JSON-RPC ---------------------------------------------------------------

interface Head {
  number: string;
  timestamp: string;
}

async function checkRpc(network: TokenChain["network"], testnet: boolean, base: string, headers: Record<string, string> | undefined, fetchImpl: typeof fetch): Promise<CheckResult> {
  const chain = builtinChain(network, testnet);
  const urls = network === "usdt_trc20" && !base.endsWith("/jsonrpc") ? [`${base}/jsonrpc`, base] : [base];
  const checks: Check[] = [];
  let source: Omit<CustomSource, "name"> = { url: urls[0]!, headers };
  let rpc!: <T>(method: string, params: unknown[]) => Promise<T>;
  let chainId: number | null = null;
  for (const u of urls) {
    const pace = keyHeader(u) && !headers ? 1_500 : checkPace.ms; // TronGrid without a key refuses anything faster
    const pool = new RpcPool([{ ...toEndpoint({ name: "new", url: u, headers }), minIntervalMs: pace }], { fetchImpl });
    rpc = async <T>(method: string, params: unknown[]) => (await pool.call<T>(method, params)).result;
    chainId = await rpc<string>("eth_chainId", []).then(Number, () => null);
    if (chainId !== null) {
      source = { url: u, headers };
      break;
    }
  }
  if (chainId !== CHAIN_ID[network][testnet ? "testnet" : "mainnet"]) return failed(checks, "network", source);
  checks.push({ id: "network", state: "ok" });

  const head = await rpc<Head | null>("eth_getBlockByNumber", ["finalized", false]).catch(() => null);
  if (!head || Date.now() - Number(head.timestamp) * 1000 > FRESH_MS) return failed(checks, "fresh", source);
  checks.push({ id: "fresh", state: "ok" });
  const tip = Number(head.number);

  // The watcher's own request: the widest range, with a full list of addresses.
  const nobody = Array.from({ length: chain.addressChunk ?? 1_000 }, (_, i) => `0x${(i + 1).toString(16).padStart(64, "0")}`);
  const wide = await rpc<unknown[]>("eth_getLogs", [
    { address: chain.token, fromBlock: hex(tip - chain.logRange + 1), toBlock: hex(tip), topics: [TRANSFER_TOPIC, null, nobody] },
  ]).catch(() => null);
  if (!Array.isArray(wide)) return failed(checks, "range", source);
  checks.push({ id: "range", state: "ok" });

  // On mainnet USDT moves in every few blocks, so an empty answer means "I don't have it".
  const logsAt = (block: number) =>
    rpc<{ transactionHash: string }[]>("eth_getLogs", [{ address: chain.token, fromBlock: hex(block - 9), toBlock: hex(block), topics: [TRANSFER_TOPIC] }]).catch(() => []);
  if (!testnet) {
    const recent = await logsAt(tip);
    if (!recent.length) return failed(checks, "transfers", source);
    checks.push({ id: "transfers", state: "ok" });
    const receipt = await rpc<{ status?: string } | null>("eth_getTransactionReceipt", [recent[0]!.transactionHash]).catch(() => null);
    if (Number(receipt?.status) !== 1) return failed(checks, "receipt", source);
    checks.push({ id: "receipt", state: "ok" });

    const has = async (age: number) => (await logsAt(tip - Math.floor(age / chain.blockTimeSec))).length > 0;
    const full = await has(FULL_HISTORY_SEC);
    let depth = 0;
    if (!full) {
      for (const age of AGES) {
        if (!(await has(age))) break;
        depth = age;
      }
    }
    if (!full) {
      source.logDepthSec = depth || NO_HISTORY_SEC;
      checks.push({ id: "history", state: "warn", days: Math.round((depth / DAY) * 10) / 10 });
    } else checks.push({ id: "history", state: "ok" });
  } else {
    // Test networks are too quiet to measure; take what the shortest of ours keeps.
    source.logDepthSec = 20 * 3_600;
  }

  if (network === "usdt_trc20") {
    source.native = source.url.endsWith("/jsonrpc") && (await canSend(source, fetchImpl));
    checks.push({ id: "send", state: source.native ? "ok" : "warn" });
  }
  return { ok: true, checks, source };
}

async function canSend(s: Omit<CustomSource, "name">, fetchImpl: typeof fetch): Promise<boolean> {
  // TronGrid without a key counts this with the requests just made and then rests for 5 s: ask again after that.
  return (await canSendNow(s, fetchImpl)) || (await new Promise((r) => setTimeout(r, checkPace.restMs)).then(() => canSendNow(s, fetchImpl)));
}

async function canSendNow(s: Omit<CustomSource, "name">, fetchImpl: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`${s.url.slice(0, -"/jsonrpc".length)}/wallet/getnowblock`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "SudoPay", ...s.headers },
      redirect: s.headers ? "manual" : "follow",
      body: "{}",
      signal: AbortSignal.timeout(20_000),
    });
    return !!((await res.json()) as { blockID?: string }).blockID;
  } catch {
    return false;
  }
}

// ---- BTC and LTC: Esplora or Blockbook ----------------------------------------------

async function checkUtxo(coin: Coin, testnet: boolean, base: string, headers: Record<string, string> | undefined, fetchImpl: typeof fetch): Promise<CheckResult> {
  const mode = testnet ? "testnet" : "mainnet";
  const root = base.replace(/\/api(\/v2)?$/, "");
  const tries: Omit<CustomSource, "name">[] = [{ url: base, headers }, { url: `${root}/api`, headers }, { url: root, headers, blockbook: true }];
  const checks: Check[] = [];
  let source = tries[0]!;
  let pool: EsploraPool | null = null;
  for (const t of tries.filter((t, i) => tries.findIndex((o) => o.url === t.url && o.blockbook === t.blockbook) === i)) {
    const p = new EsploraPool([{ ...toEsploraSource({ name: "new", ...t }), minIntervalMs: checkPace.ms }], fetchImpl);
    if ((await within(p.text("/block-height/0"), 15_000))?.trim() === GENESIS[coin][mode]) {
      source = t;
      pool = p;
      break;
    }
  }
  if (!pool) return failed(checks, "network", source);
  checks.push({ id: "network", state: "ok" });

  // Blocks may be an hour apart, so freshness is judged against our own sources, not the clock.
  const tip = Number(await within(pool.text("/blocks/tip/height"), 15_000));
  const ours = Number(await within(new EsploraPool(utxoChain(coin, testnet)!.sources, fetchImpl).text("/blocks/tip/height"), 15_000));
  if (!tip || (ours && tip < ours - 2)) return failed(checks, "fresh", source);
  checks.push({ id: "fresh", state: "ok" });

  try {
    const hash = await pool.text(`/block-height/${tip - 1}`);
    const prev = await pool.text(`/block-height/${tip - 2}`);
    const block = parseBlock(await pool.bytes(`/block/${hash}/raw`));
    if (block.prevHash !== prev.trim()) throw new Error("another block");
    const tx = await pool.json<{ txid: string; status: { block_height?: number } }>(`/tx/${block.txs[0]!.txid}`);
    if (tx.status.block_height !== tip - 1) throw new Error("another height");
  } catch {
    return failed(checks, "blocks", source);
  }
  checks.push({ id: "blocks", state: "ok" });

  const txs = await within(pool.json<unknown[]>(`/address/${SAMPLE_ADDRESS[coin][mode]}/txs/mempool`), 20_000);
  if (!Array.isArray(txs)) return failed(checks, "mempool", source);
  checks.push({ id: "mempool", state: "ok" });
  return { ok: true, checks, source };
}

// ---- is it alive right now ----------------------------------------------------------

export interface Ping {
  ok: boolean;
  ms: number;
  height: number | null;
  /** Answers, but its last block is well behind the others. */
  behind: boolean;
}

/** One light request to each source: backups are hardly ever asked, so a dead one goes unnoticed. */
export async function pingSources(network: NetworkId, sources: (Endpoint | EsploraSource)[], fetchImpl: typeof fetch = fetch): Promise<Record<string, Ping>> {
  const out: Record<string, Ping> = {};
  await Promise.all(
    sources.map(async (s) => {
      const t0 = performance.now();
      const ask =
        "url" in s
          ? new RpcPool([s], { fetchImpl }).call<string>("eth_blockNumber", []).then((r) => Number(r.result))
          : new EsploraPool([s], fetchImpl).text("/blocks/tip/height").then(Number);
      const height = (await within(ask, 8_000)) || null;
      out[s.name] = { ok: height !== null, ms: Math.round(performance.now() - t0), height, behind: false };
    }),
  );
  const top = Math.max(0, ...Object.values(out).map((p) => p.height ?? 0));
  const allowed = isToken(network) ? Math.ceil(120 / builtinChain(network, false).blockTimeSec) : 2; // two minutes of blocks
  for (const p of Object.values(out)) p.behind = p.height !== null && top - p.height > allowed;
  return out;
}

/** The answer, or null on an error or when it takes too long. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)));
  return Promise.race([p.catch(() => null), late]).finally(() => clearTimeout(timer));
}


import type { DB } from "../db/index.js";
import { getSetting } from "../db/settings.js";
import type { NetworkId } from "../money/networks.js";
import type { Endpoint } from "./rpc.js";
import { activeSources, CUSTOM_INTERVAL_MS, type CustomSource } from "./sources.js";

/**
 * Where each USDT network is read from. TRON and BSC are both read through the Ethereum-style
 * JSON-RPC (`eth_getLogs`, `eth_getBlockByNumber("finalized")`): TRON's "finalized" is its
 * solidified block, BSC's is fast finality. One watcher serves both.
 */

export interface TokenChain {
  network: Extract<NetworkId, "usdt_trc20" | "usdt_bep20">;
  family: "tron" | "evm";
  /** USDT contract as 0x-hex (TRON addresses converted from base58). */
  token: string;
  decimals: number;
  endpoints: Endpoint[];
  /** Largest block range per eth_getLogs every listed source accepts. */
  logRange: number;
  /** Most addresses in one eth_getLogs topic list every listed source accepts (default 1000). */
  addressChunk?: number;
  /** Seconds per block, for the poll pace. */
  blockTimeSec: number;
  explorerTx: string;
}

const MAINNET: Record<TokenChain["network"], TokenChain> = {
  usdt_trc20: {
    network: "usdt_trc20",
    family: "tron",
    token: "0xa614f803b6fd780986a42c78ec9c7f77e6ded13c", // TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t
    decimals: 6,
    endpoints: [
      // Pacing and depths: research/LIMITS.md (measured 2026-12-11).
      { name: "publicnode", url: "https://tron-rpc.publicnode.com/jsonrpc", minIntervalMs: 500, logDepthSec: 9 * 86_400 },
      { name: "trongrid", url: "https://api.trongrid.io/jsonrpc", minIntervalMs: 1_500 },
      { name: "sentio", url: "https://tron.rpc.sentio.xyz", minIntervalMs: 1_000 },
    ],
    logRange: 1_000, // sentio's cap
    blockTimeSec: 3,
    explorerTx: "https://tronscan.org/#/transaction/",
  },
  usdt_bep20: {
    network: "usdt_bep20",
    family: "evm",
    token: "0x55d398326f99059ff775485246999027b3197955",
    decimals: 18,
    endpoints: [
      // Keeps logs ~24-30 h (measured 2026-12-11); 20 h leaves a margin.
      { name: "publicnode", url: "https://bsc-rpc.publicnode.com", minIntervalMs: 500, logDepthSec: 20 * 3600 },
      // Full log history without a key (measured 180+ days); caps eth_getLogs at 1000 blocks.
      { name: "sentio", url: "https://bsc.rpc.sentio.xyz", minIntervalMs: 1_000 },
    ],
    logRange: 1_000, // sentio's cap
    blockTimeSec: 0.45,
    explorerTx: "https://bscscan.com/tx/",
  },
};

const TESTNET: Record<TokenChain["network"], TokenChain> = {
  usdt_trc20: {
    network: "usdt_trc20",
    family: "tron",
    token: "0xeca9bc828a3005b9a3b909f2cc5c2a54794de05f", // Nile USDT TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf
    decimals: 6,
    endpoints: [{ name: "nile-trongrid", url: "https://nile.trongrid.io/jsonrpc", minIntervalMs: 1_500 }],
    logRange: 1_000,
    addressChunk: 100, // Nile rejects more ("exceed max topics")
    blockTimeSec: 3,
    explorerTx: "https://nile.tronscan.org/#/transaction/",
  },
  usdt_bep20: {
    network: "usdt_bep20",
    family: "evm",
    token: "0x337610d27c682e347c9cd60bd4b3b107c9d34ddd", // BSC testnet USDT (faucet token)
    decimals: 18,
    endpoints: [
      { name: "publicnode", url: "https://bsc-testnet-rpc.publicnode.com", minIntervalMs: 500, logDepthSec: 20 * 3600 },
      { name: "sentio", url: "https://bsc-testnet.rpc.sentio.xyz", minIntervalMs: 1_000 },
    ],
    logRange: 1_000, // sentio's cap
    blockTimeSec: 0.45,
    explorerTx: "https://testnet.bscscan.com/tx/",
  },
};

export function isTestnet(db: DB): boolean {
  return getSetting<boolean>(db, "testnet") ?? false;
}

/**
 * Testnet token contracts can be replaced (a self-deployed test USDT when the faucet has none):
 * SUDOPAY_TESTNET_BSC_TOKEN, SUDOPAY_TESTNET_TRON_TOKEN (0x-hex). Mainnet contracts are fixed.
 */
export function tokenChain(db: DB, network: TokenChain["network"]): TokenChain {
  const testnet = isTestnet(db);
  return { ...builtinChain(network, testnet), endpoints: activeSources(db, network, testnet, builtinChain(network, testnet).endpoints, toEndpoint) };
}

export const toEndpoint = (c: CustomSource): Endpoint => ({
  name: c.name,
  url: c.url,
  minIntervalMs: CUSTOM_INTERVAL_MS,
  headers: c.headers,
  logDepthSec: c.logDepthSec,
  native: c.native,
});

/** TRON sources that can also send: the native /wallet API sits next to /jsonrpc. */
export const sendsTron = (e: Endpoint) => e.url.endsWith("/jsonrpc") && e.native !== false;

/** The chain with its built-in sources, without the owner's changes. */
export function builtinChain(network: TokenChain["network"], testnet: boolean): TokenChain {
  if (!testnet) return MAINNET[network];
  const override = network === "usdt_bep20" ? process.env.SUDOPAY_TESTNET_BSC_TOKEN : process.env.SUDOPAY_TESTNET_TRON_TOKEN;
  return override ? { ...TESTNET[network], token: override.toLowerCase() } : TESTNET[network];
}

export const TOKEN_NETWORKS: TokenChain["network"][] = ["usdt_trc20", "usdt_bep20"];

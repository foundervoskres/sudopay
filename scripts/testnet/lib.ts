/** Shared helpers for testnet scripts: one in-process SudoPay on data-testnet, real chains. */
import path from "node:path";
import { encodeFunctionData, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { migrate, openDb, type DB } from "../../src/db/index.js";
import { setSetting } from "../../src/db/settings.js";
import { saveEnergy } from "../../src/sweep/energy.js";
import { Keyring, loadOrCreateMnemonic, tronAddressFromEvmBytes } from "../../src/chain/keys.js";
import { tokenChain, type TokenChain } from "../../src/chain/chains.js";
import { RpcPool } from "../../src/chain/rpc.js";
import { trc20Transfer, type RefBlock } from "../../src/chain/tron-tx.js";
import { saveRules } from "../../src/invoices/rules.js";
import { setCollectAddress } from "../../src/sweep/common.js";

export type Net = TokenChain["network"];

export const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function setup(): { db: DB; keyring: Keyring; merchant: Record<Net, string> } {
  const dataDir = path.resolve("data-testnet");
  const db = openDb(path.join(dataDir, "sudopay.db"));
  migrate(db);
  setSetting(db, "testnet", true);
  saveRules(db, { enabledNetworks: ["usdt_trc20", "usdt_bep20"] });
  const keyring = new Keyring(loadOrCreateMnemonic(dataDir));
  const merchant = { usdt_trc20: keyring.derive("tron", 2, 0).address, usdt_bep20: keyring.derive("evm", 2, 0).address };
  setCollectAddress(db, "usdt_trc20", merchant.usdt_trc20);
  setCollectAddress(db, "usdt_bep20", merchant.usdt_bep20);
  // SUDOPAY_TEST_ENERGY=catfee: rent TRON energy from CatFee Nile (keys in CATFEE_KEY and CATFEE_SECRET).
  if (process.env.SUDOPAY_TEST_ENERGY === "catfee") {
    const { CATFEE_KEY, CATFEE_SECRET } = process.env;
    if (!CATFEE_KEY || !CATFEE_SECRET) throw new Error("Set CATFEE_KEY and CATFEE_SECRET");
    saveEnergy(db, { enabled: true, provider: "catfee", apiKey: CATFEE_KEY, apiSecret: CATFEE_SECRET, maxTrx: "10" });
  } else {
    saveEnergy(db, { enabled: false });
  }
  return { db, keyring, merchant };
}

/** The test gas wallet plays the customer: sends `units` of test USDT to `to`. Returns the tx hash. */
export async function pay(db: DB, keyring: Keyring, network: Net, to: string, units: bigint): Promise<string> {
  const chain = tokenChain(db, network);
  if (network === "usdt_bep20") {
    const pool = new RpcPool(chain.endpoints);
    const rpc = async <T>(m: string, p: unknown[]) => (await pool.call<T>(m, p)).result;
    const payer = keyring.gas("evm");
    const account = privateKeyToAccount(`0x${Buffer.from(payer.privateKey).toString("hex")}`);
    const data = encodeFunctionData({
      abi: [{ type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] }],
      functionName: "transfer",
      args: [to as Hex, units],
    });
    const raw = await account.signTransaction({
      chainId: 97,
      type: "legacy",
      to: chain.token as Hex,
      data,
      gas: 100_000n,
      gasPrice: BigInt(await rpc<string>("eth_gasPrice", [])),
      nonce: Number(await rpc<string>("eth_getTransactionCount", [payer.address, "pending"])),
    });
    await rpc("eth_sendRawTransaction", [raw]);
    return keccak256(raw);
  }
  const base = chain.endpoints[0]!.url.replace(/\/jsonrpc$/, "");
  const post = async (p: string, body: unknown) =>
    (await (await fetch(`${base}${p}`, { method: "POST", body: JSON.stringify(body) })).json()) as any;
  const payer = keyring.gas("tron");
  const b = await post("/wallet/getnowblock", {});
  const ref: RefBlock = { number: b.block_header.raw_data.number, id: b.blockID, timestamp: b.block_header.raw_data.timestamp };
  const token = tronAddressFromEvmBytes(Buffer.from(chain.token.slice(2), "hex"));
  const tx = trc20Transfer({ from: payer.address, token, to, amount: units, feeLimitSun: 100_000_000n, ref, key: payer.privateKey });
  const r = await post("/wallet/broadcasthex", { transaction: tx.hex });
  if (!r.result) throw new Error(`payment rejected: ${JSON.stringify(r)}`);
  return tx.txid;
}

/** Polls `step` until `done` returns true or the time runs out. */
export async function until(label: string, step: () => Promise<boolean>, timeoutMs = 10 * 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await step()) return;
    await sleep(5_000);
  }
  throw new Error(`timed out: ${label}`);
}

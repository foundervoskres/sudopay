/**
 * Deploys TestUSDT to BSC testnet from the test gas wallet (data-testnet seed) and prints
 * its address. Use it when the faucet gives tBNB but no USDT:
 *   npx tsx scripts/testnet/deploy-test-usdt.ts
 *   SUDOPAY_TESTNET_BSC_TOKEN=<address> npx tsx scripts/testnet/e2e.ts usdt_bep20
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { encodeDeployData, keccak256, getContractAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Keyring, loadOrCreateMnemonic } from "../../src/chain/keys.js";
import { RpcPool } from "../../src/chain/rpc.js";

const solc = createRequire(import.meta.url)("solc");
const source = fs.readFileSync(path.join(import.meta.dirname, "TestUSDT.sol"), "utf8");
const out = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: "Solidity",
      sources: { "TestUSDT.sol": { content: source } },
      settings: { evmVersion: "paris", optimizer: { enabled: true, runs: 200 }, outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
    }),
  ),
);
const errors = (out.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
if (errors.length) throw new Error(errors.map((e: { formattedMessage: string }) => e.formattedMessage).join("\n"));
const c = out.contracts["TestUSDT.sol"].TestUSDT;

const pool = new RpcPool([{ name: "publicnode", url: "https://bsc-testnet-rpc.publicnode.com", minIntervalMs: 100 }]);
const rpc = async <T>(m: string, p: unknown[]) => (await pool.call<T>(m, p)).result;
const gas = new Keyring(loadOrCreateMnemonic(path.resolve("data-testnet"))).gas("evm");
const account = privateKeyToAccount(`0x${Buffer.from(gas.privateKey).toString("hex")}`);
const data = encodeDeployData({ abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` as Hex, args: [10_000_000n * 10n ** 18n, 18] });
const nonce = Number(await rpc<string>("eth_getTransactionCount", [gas.address, "pending"]));
const gasPrice = BigInt(await rpc<string>("eth_gasPrice", []));
const limit = (BigInt(await rpc<string>("eth_estimateGas", [{ from: gas.address, data }])) * 12n) / 10n;
const raw = await account.signTransaction({ chainId: 97, type: "legacy", data, gas: limit, gasPrice, nonce });
await rpc("eth_sendRawTransaction", [raw]);
const hash = keccak256(raw);
console.log(`deploy tx ${hash}, waiting...`);
for (let i = 0; i < 60; i++) {
  const r = await rpc<{ status: string; contractAddress: string } | null>("eth_getTransactionReceipt", [hash]);
  if (r) {
    if (Number(r.status) !== 1) throw new Error("deploy reverted");
    console.log(`TestUSDT: ${r.contractAddress}`);
    console.log(`expected: ${getContractAddress({ from: gas.address as Hex, nonce: BigInt(nonce) })}`);
    process.exit(0);
  }
  await new Promise((res) => setTimeout(res, 3000));
}
throw new Error("not mined in 3 minutes");

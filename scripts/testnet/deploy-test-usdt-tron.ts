/**
 * Deploys TestUSDT (6 decimals) to TRON Nile from the test gas wallet, for when the Nile
 * faucet gives TRX but no USDT. The deploy transaction is built by the node (test-only script)
 * and signed locally.
 *   npx tsx scripts/testnet/deploy-test-usdt-tron.ts
 *   SUDOPAY_TESTNET_TRON_TOKEN=<0x-hex> npx tsx scripts/testnet/e2e.ts usdt_trc20 5
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { encodeAbiParameters } from "viem";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { Keyring, loadOrCreateMnemonic, tronAddressFromEvmBytes } from "../../src/chain/keys.js";

const solc = createRequire(import.meta.url)("solc");
const source = fs.readFileSync(path.join(import.meta.dirname, "TestUSDT.sol"), "utf8");
const out = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: "Solidity",
      sources: { "TestUSDT.sol": { content: source } },
      settings: { evmVersion: "istanbul", optimizer: { enabled: true, runs: 200 }, outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
    }),
  ),
);
const errors = (out.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
if (errors.length) throw new Error(errors.map((e: { formattedMessage: string }) => e.formattedMessage).join("\n"));
const c = out.contracts["TestUSDT.sol"].TestUSDT;

const base = "https://nile.trongrid.io";
const post = async (p: string, body: unknown) =>
  (await (await fetch(`${base}${p}`, { method: "POST", body: JSON.stringify(body) })).json()) as any;
const gas = new Keyring(loadOrCreateMnemonic(path.resolve("data-testnet"))).gas("tron");
const args = encodeAbiParameters([{ type: "uint256" }, { type: "uint8" }], [10_000_000n * 10n ** 6n, 6]).slice(2);

const tx = await post("/wallet/deploycontract", {
  owner_address: gas.address,
  abi: JSON.stringify(c.abi),
  bytecode: c.evm.bytecode.object,
  parameter: args,
  name: "TestUSDT",
  fee_limit: 1_000_000_000,
  call_value: 0,
  consume_user_resource_percent: 100,
  origin_energy_limit: 10_000_000,
  visible: true,
});
if (!tx.txID) throw new Error(`deploycontract failed: ${JSON.stringify(tx)}`);
const rec = secp256k1.sign(Buffer.from(tx.txID, "hex"), gas.privateKey, { prehash: false, format: "recovered" });
const sig = Buffer.concat([Buffer.from(rec.subarray(1, 65)), Buffer.from([rec[0]! + 27])]).toString("hex");
const sent = await post("/wallet/broadcasttransaction", { ...tx, signature: [sig] });
if (!sent.result) throw new Error(`broadcast failed: ${JSON.stringify(sent)}`);
const contract = tx.contract_address as string;
console.log(`deploy tx ${tx.txID}, contract ${contract}, waiting...`);
for (let i = 0; i < 40; i++) {
  const info = await post("/walletsolidity/gettransactioninfobyid", { value: tx.txID });
  if (info.blockNumber) {
    if (info.receipt?.result !== "SUCCESS") throw new Error(`deploy failed: ${JSON.stringify(info.receipt)}`);
    // deploycontract returns the address as 41-prefixed hex even with visible=true.
    const hex = `0x${contract.replace(/^41/, "")}`;
    console.log(`TestUSDT (TRON): ${tronAddressFromEvmBytes(Buffer.from(hex.slice(2), "hex"))}  hex ${hex}`);
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 5000));
}
throw new Error("not solidified in ~3 minutes");

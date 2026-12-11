/**
 * End-to-end check on a real testnet (TRON Nile or BSC testnet), no mocks:
 *   create invoice -> customer picks the network -> a real USDT payment -> watcher marks it
 *   paid -> sweeper collects it to the merchant's address.
 *
 * The test gas wallet (from data-testnet/receiving-seed.txt) plays the customer, so it needs
 * test USDT and native gas. The "merchant wallet" is account 2 of the same seed.
 *
 *   npx tsx scripts/testnet/e2e.ts usdt_bep20 1.50
 *   npx tsx scripts/testnet/e2e.ts usdt_trc20 5
 */
import path from "node:path";
import { encodeFunctionData, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { migrate, openDb } from "../../src/db/index.js";
import { setSetting } from "../../src/db/settings.js";
import { Keyring, loadOrCreateMnemonic, tronAddressFromEvmBytes } from "../../src/chain/keys.js";
import { tokenChain, type TokenChain } from "../../src/chain/chains.js";
import { TokenWatcher } from "../../src/chain/watcher.js";
import { trc20Transfer, type RefBlock } from "../../src/chain/tron-tx.js";
import { parseUsdCents } from "../../src/money/decimal.js";
import { saveRules } from "../../src/invoices/rules.js";
import { createInvoice, getInvoiceRow, invoiceToApi } from "../../src/invoices/service.js";
import { issueAddress } from "../../src/invoices/addresses.js";
import { setCollectAddress } from "../../src/sweep/common.js";
import { EvmSweeper } from "../../src/sweep/evm.js";
import { TronSweeper } from "../../src/sweep/tron.js";

const network = (process.argv[2] ?? "usdt_bep20") as TokenChain["network"];
const amount = process.argv[3] ?? (network === "usdt_trc20" ? "5" : "1.50");
const dataDir = path.resolve("data-testnet");
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);

const db = openDb(path.join(dataDir, "sudopay.db"));
migrate(db);
setSetting(db, "testnet", true);
saveRules(db, { enabledNetworks: ["usdt_trc20", "usdt_bep20"] });
const keyring = new Keyring(loadOrCreateMnemonic(dataDir));
const family = network === "usdt_trc20" ? "tron" : "evm";
const merchant = keyring.derive(family, 2, 0).address;
setCollectAddress(db, network, merchant);
const chain = tokenChain(db, network);

const watcher = new TokenWatcher(db, network, log);
const sweeper = network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log);

// Start the watcher at the current head before paying, so the payment is in the scanned range.
await watcher.tick();

const inv = createInvoice(db, { amountCents: parseUsdCents(amount), networks: [network] });
const address = issueAddress(db, keyring, inv.id, network);
const due = invoiceToApi(db, inv.id).addresses[0]!;
log(`invoice ${inv.id}: pay ${due.amount_due} USDT to ${address}`);

const payer = keyring.gas(family);
const units = BigInt(
  db.prepare("SELECT amount_due FROM invoice_addresses WHERE invoice_id = ?").pluck().get(inv.id) as string,
);
const txid = network === "usdt_trc20" ? await payTron(units) : await payBsc(units);
log(`paid from ${payer.address}: ${chain.explorerTx}${txid}`);

const deadline = Date.now() + 15 * 60_000;
let swept = false;
while (Date.now() < deadline) {
  await watcher.tick();
  const status = getInvoiceRow(db, inv.id)!.status;
  log(`invoice status: ${status}`);
  if (status === "paid") {
    await sweeper.tick();
    const sweep = db.prepare("SELECT * FROM sweeps WHERE address = ? ORDER BY created_at DESC").get(address) as
      | { status: string; error: string | null; transfer_tx: string | null; gas_spent: string | null }
      | undefined;
    log(`sweep: ${sweep ? `${sweep.status}${sweep.error ? ` (${sweep.error})` : ""}` : "not started"}`);
    if (sweep?.status === "done") {
      log(`collected to merchant ${merchant}: ${chain.explorerTx}${sweep.transfer_tx} (gas ${sweep.gas_spent})`);
      swept = true;
      break;
    }
    if (sweep?.status === "review") break;
  }
  await new Promise((r) => setTimeout(r, 5_000));
}
console.log(swept ? "E2E OK" : "E2E FAILED");
process.exit(swept ? 0 : 1);

// ---- customer payments ------------------------------------------------------

async function payBsc(value: bigint): Promise<string> {
  const rpc = async <T>(method: string, params: unknown[]) =>
    (await (sweeper as EvmSweeper).pool.call<T>(method, params)).result;
  const account = privateKeyToAccount(`0x${Buffer.from(payer.privateKey).toString("hex")}`);
  const data = encodeFunctionData({
    abi: [{ type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] }],
    functionName: "transfer",
    args: [address as Hex, value],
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

async function payTron(value: bigint): Promise<string> {
  const base = chain.endpoints[0]!.url.replace(/\/jsonrpc$/, "");
  const post = async (p: string, body: unknown) =>
    (await (await fetch(`${base}${p}`, { method: "POST", body: JSON.stringify(body) })).json()) as any;
  const b = await post("/wallet/getnowblock", {});
  const ref: RefBlock = { number: b.block_header.raw_data.number, id: b.blockID, timestamp: b.block_header.raw_data.timestamp };
  const token = tronAddressFromEvmBytes(Buffer.from(chain.token.slice(2), "hex"));
  const tx = trc20Transfer({ from: payer.address, token, to: address, amount: value, feeLimitSun: 100_000_000n, ref, key: payer.privateKey });
  const r = await post("/wallet/broadcasthex", { transaction: tx.hex });
  if (!r.result) throw new Error(`payment rejected: ${JSON.stringify(r)}`);
  return tx.txid;
}

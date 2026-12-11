/**
 * BTC testnet4 end-to-end, real chain: invoice -> address from the merchant's xpub -> a real
 * payment signed here -> seen (mempool) -> 2 confirmations + paid.
 *   npx tsx scripts/testnet/btc-e2e.ts address     # payer address to fund from a faucet
 *   npx tsx scripts/testnet/btc-e2e.ts 1.00        # pay a $1.00 invoice
 *   npx tsx scripts/testnet/btc-e2e.ts inv_…       # keep watching an invoice paid earlier
 * Payer: m/84'/1'/0'/0/0 of the data-testnet seed. Merchant: m/84'/1'/1' (its tpub).
 */
import path from "node:path";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bech32 } from "@scure/base";
import { loadOrCreateMnemonic } from "../../src/chain/keys.js";
import { setXpub } from "../../src/chain/merchant-xpub.js";
import { UtxoWatcher } from "../../src/chain/utxo-watcher.js";
import { markCheckoutOpen } from "../../src/chain/open-checkouts.js";
import { EsploraPool, utxoChain } from "../../src/chain/utxo-sources.js";
import { addressScript } from "../../src/chain/xpub.js";
import { createInvoice, getInvoiceRow, invoiceToApi } from "../../src/invoices/service.js";
import { issueAddress } from "../../src/invoices/addresses.js";
import { saveRules } from "../../src/invoices/rules.js";
import { refreshRates } from "../../src/rates/rates.js";
import { log, setup, sleep } from "./lib.js";

const TESTNET = { private: 0x04358394, public: 0x043587cf };
const seed = mnemonicToSeedSync(loadOrCreateMnemonic(path.resolve("data-testnet")));
const root = HDKey.fromMasterSeed(seed, TESTNET);
const payerKey = root.derive("m/84'/1'/0'/0/0");
const h160 = ripemd160(sha256(payerKey.publicKey!));
const payer = bech32.encode("tb", [0, ...bech32.toWords(h160)]);
const pool = new EsploraPool(utxoChain("btc", true)!.sources);

if (process.argv[2] === "address") {
  const utxos = await pool.json<{ value: number }[]>(`/address/${payer}/utxo`);
  console.log(`payer ${payer}: ${utxos.reduce((s, u) => s + u.value, 0)} sat in ${utxos.length} output(s)`);
  process.exit(0);
}

const { db, keyring } = setup();
let inv: { id: string };
if (process.argv[2]?.startsWith("inv_")) {
  inv = { id: process.argv[2] }; // testnet4 can go hours without a non-empty block
  log(`watching ${inv.id}`);
} else {
  const usd = Number(process.argv[2] ?? "1");
  saveRules(db, { enabledNetworks: ["usdt_trc20", "usdt_bep20", "btc"] });
  setXpub(db, "btc", root.derive("m/84'/1'/1'").publicExtendedKey, "p2wpkh");
  await refreshRates(db, { log });

  inv = createInvoice(db, { amountCents: Math.round(usd * 100), networks: ["btc"] });
  issueAddress(db, keyring, inv.id, "btc");
  const due = db.prepare("SELECT address, amount_due FROM invoice_addresses WHERE invoice_id = ?").get(inv.id) as { address: string; amount_due: string };
  log(`invoice ${inv.id}: pay ${due.amount_due} sat to ${due.address}`);

  const txid = await pay(due.address, BigInt(due.amount_due));
  log(`paid: https://mempool.space/testnet4/tx/${txid}`);
}

const watcher = new UtxoWatcher(db, "btc", log);
let last = "";
for (let i = 0; i < 1440; i++) {
  markCheckoutOpen(inv.id); // the customer keeps the checkout open
  await watcher.tick();
  const st = getInvoiceRow(db, inv.id)!.status;
  if (st !== last) log(`invoice status: ${(last = st)}`);
  if (st === "paid") {
    console.log(JSON.stringify(invoiceToApi(db, inv.id).payments, null, 1));
    console.log("BTC E2E OK");
    process.exit(0);
  }
  await sleep(30_000);
}
throw new Error("not paid within 12 hours");

/** P2WPKH payment from the payer's outputs (BIP143 signatures), change back to the payer. */
async function pay(to: string, sats: bigint): Promise<string> {
  const utxos = await pool.json<{ txid: string; vout: number; value: number }[]>(`/address/${payer}/utxo`);
  if (!utxos.length) throw new Error(`fund ${payer} first`);
  const ins = utxos.map((u) => ({ txid: u.txid, vout: u.vout, value: BigInt(u.value) }));
  const total = ins.reduce((s, i) => s + i.value, 0n);
  const fee = BigInt(11 + 68 * ins.length + 31 * 2) * 2n; // ~2 sat/vB
  const change = total - sats - fee;
  if (change < 0n) throw new Error(`payer has ${total} sat, needs ${sats + fee}`);
  const outs = [{ script: addressScript("btc", true, to), value: sats }];
  if (change > 546n) outs.push({ script: `0014${hex(h160)}`, value: change });

  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
  const vi = (n: number) => Buffer.from([n]); // all our counts and scripts are < 0xfd
  const outpoint = (i: (typeof ins)[number]) => Buffer.concat([Buffer.from(i.txid, "hex").reverse(), u32(i.vout)]);
  const SEQ = u32(0xfffffffd);
  const outputsSer = Buffer.concat(outs.map((o) => Buffer.concat([u64(o.value), vi(o.script.length / 2), Buffer.from(o.script, "hex")])));
  const dsha = (b: Uint8Array) => Buffer.from(sha256(sha256(b)));
  const hashPrevouts = dsha(Buffer.concat(ins.map(outpoint)));
  const hashSequence = dsha(Buffer.concat(ins.map(() => SEQ)));
  const hashOutputs = dsha(outputsSer);
  const scriptCode = Buffer.concat([Buffer.from("1976a914", "hex"), Buffer.from(h160), Buffer.from("88ac", "hex")]);
  const version = u32(2);
  const lock = u32(0);
  const witnesses = ins.map((i) => {
    const preimage = Buffer.concat([version, hashPrevouts, hashSequence, outpoint(i), scriptCode, u64(i.value), SEQ, hashOutputs, lock, u32(1)]);
    const sig = secp256k1.sign(dsha(preimage), payerKey.privateKey!, { prehash: false, format: "der" });
    const s = Buffer.concat([Buffer.from(sig), Buffer.from([1])]);
    return Buffer.concat([vi(2), vi(s.length), s, vi(33), Buffer.from(payerKey.publicKey!)]);
  });
  const raw = Buffer.concat([
    version,
    Buffer.from([0, 1]),
    vi(ins.length),
    ...ins.map((i) => Buffer.concat([outpoint(i), vi(0), SEQ])),
    vi(outs.length),
    outputsSer,
    ...witnesses,
    lock,
  ]).toString("hex");
  const res = await fetch(`${utxoChain("btc", true)!.sources[0]!.base}/tx`, { method: "POST", body: raw });
  const body = await res.text();
  if (!res.ok) throw new Error(`broadcast failed: ${body}`);
  return body.trim();
}

function hex(b: Uint8Array) {
  return Buffer.from(b).toString("hex");
}

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { tronToEvmBytes } from "./keys.js";

/**
 * TRON transactions built and signed locally. The node only supplies a recent block
 * (reference) and receives the signed bytes, so a dishonest node can't slip in a different
 * recipient or amount. Only the two contract types SudoPay needs are encoded:
 * TransferContract (TRX) and TriggerSmartContract (USDT transfer).
 */

export interface RefBlock {
  number: number;
  /** blockID, 64 hex chars */
  id: string;
  /** ms */
  timestamp: number;
}

export interface SignedTx {
  txid: string;
  /** Full Transaction protobuf as hex, for /wallet/broadcasthex. */
  hex: string;
  expiration: number;
}

const EXPIRATION_MS = 10 * 60_000;

export function trxTransfer(o: { from: string; to: string; sun: bigint; ref: RefBlock; key: Uint8Array }): SignedTx {
  return sign(transferContractMsg(o.from, o.to, o.sun), o.ref, 0n, o.key);
}

export function trc20Transfer(o: {
  from: string;
  token: string; // base58 contract address
  to: string;
  amount: bigint;
  feeLimitSun: bigint;
  ref: RefBlock;
  key: Uint8Array;
}): SignedTx {
  return sign(trc20ContractMsg(o.from, o.token, o.to, o.amount), o.ref, o.feeLimitSun, o.key);
}

export function trc20ContractMsg(from: string, token: string, to: string, amount: bigint): Uint8Array {
  return contract(
    31,
    "type.googleapis.com/protocol.TriggerSmartContract",
    concat(bytesField(1, tronAddrBytes(from)), bytesField(2, tronAddrBytes(token)), bytesField(4, transferCallData(to, amount))),
  );
}

/** ABI call data for transfer(address,uint256). */
export function transferCallData(to: string, amount: bigint): Uint8Array {
  const out = new Uint8Array(4 + 64);
  out.set([0xa9, 0x05, 0x9c, 0xbb], 0);
  out.set(tronToEvmBytes(to), 4 + 12);
  out.set(hexToBytes(amount.toString(16).padStart(64, "0")), 36);
  return out;
}

function contract(type: number, typeUrl: string, value: Uint8Array): Uint8Array {
  const any = concat(bytesField(1, new TextEncoder().encode(typeUrl)), bytesField(2, value));
  return concat(varintField(1, BigInt(type)), bytesField(2, any));
}

/** Transaction.raw: reference block, expiration, one contract, timestamp, fee limit. */
export function rawData(o: {
  refBytes: Uint8Array;
  refHash: Uint8Array;
  expiration: number;
  timestamp: number;
  contract: Uint8Array;
  feeLimitSun: bigint;
}): Uint8Array {
  return concat(
    bytesField(1, o.refBytes),
    bytesField(4, o.refHash),
    varintField(8, BigInt(o.expiration)),
    bytesField(11, o.contract),
    varintField(14, BigInt(o.timestamp)),
    ...(o.feeLimitSun > 0n ? [varintField(18, o.feeLimitSun)] : []),
  );
}

export function transferContractMsg(from: string, to: string, sun: bigint): Uint8Array {
  return contract(
    1,
    "type.googleapis.com/protocol.TransferContract",
    concat(bytesField(1, tronAddrBytes(from)), bytesField(2, tronAddrBytes(to)), varintField(3, sun)),
  );
}

function sign(contractMsg: Uint8Array, ref: RefBlock, feeLimitSun: bigint, key: Uint8Array): SignedTx {
  const num = new Uint8Array(8);
  new DataView(num.buffer).setBigUint64(0, BigInt(ref.number));
  const expiration = ref.timestamp + EXPIRATION_MS;
  const raw = rawData({
    refBytes: num.subarray(6, 8),
    refHash: hexToBytes(ref.id).subarray(8, 16),
    expiration,
    timestamp: ref.timestamp,
    contract: contractMsg,
    feeLimitSun,
  });
  const txid = sha256(raw);
  const rec = secp256k1.sign(txid, key, { prehash: false, format: "recovered" });
  const signature = new Uint8Array(65);
  signature.set(rec.subarray(1, 65), 0);
  signature[64] = rec[0]! + 27;
  const tx = concat(bytesField(1, raw), bytesField(2, signature));
  return { txid: bytesToHex(txid), hex: bytesToHex(tx), expiration };
}

// ---- protobuf ---------------------------------------------------------------

function varint(n: bigint): Uint8Array {
  const out: number[] = [];
  let v = n;
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return Uint8Array.from(out);
}

function varintField(field: number, n: bigint): Uint8Array {
  return concat(varint(BigInt(field << 3)), varint(n));
}

function bytesField(field: number, data: Uint8Array): Uint8Array {
  return concat(varint(BigInt((field << 3) | 2)), varint(BigInt(data.length)), data);
}

function tronAddrBytes(address: string): Uint8Array {
  const out = new Uint8Array(21);
  out[0] = 0x41;
  out.set(tronToEvmBytes(address), 1);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(Buffer.from(hex.replace(/^0x/, ""), "hex"));
}

export function bytesToHex(b: Uint8Array): string {
  return Buffer.from(b).toString("hex");
}

import { sha256 } from "@noble/hashes/sha2.js";

/**
 * Minimal Bitcoin/Litecoin block parser: enough to find outputs paying our addresses.
 * One raw block per request means the cost does not grow with the number of addresses.
 */

export interface TxOut {
  value: bigint;
  script: string; // hex
}

export interface ParsedTx {
  txid: string;
  outputs: TxOut[];
}

export interface ParsedBlock {
  prevHash: string;
  time: number; // ms
  txs: ParsedTx[];
}

class Reader {
  o = 0;
  constructor(readonly b: Uint8Array) {}
  bytes(n: number): Uint8Array {
    if (this.o + n > this.b.length) throw new Error("block truncated");
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  u8(): number {
    return this.bytes(1)[0]!;
  }
  u32(): number {
    const x = this.bytes(4);
    return (x[0]! | (x[1]! << 8) | (x[2]! << 16)) + x[3]! * 0x1000000;
  }
  u64(): bigint {
    const x = this.bytes(8);
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(x[i]!);
    return v;
  }
  varint(): number {
    const f = this.u8();
    if (f < 0xfd) return f;
    if (f === 0xfd) {
      const x = this.bytes(2);
      return x[0]! | (x[1]! << 8);
    }
    if (f === 0xfe) return this.u32();
    const lo = this.u32();
    const hi = this.u32();
    return hi * 0x100000000 + lo;
  }
  varbytes(): Uint8Array {
    return this.bytes(this.varint());
  }
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const dsha = (b: Uint8Array) => sha256(sha256(b));
/** Hashes are shown byte-reversed. */
const rhex = (b: Uint8Array) => hex(Uint8Array.from(b).reverse());

export function parseBlock(raw: Uint8Array): ParsedBlock {
  const r = new Reader(raw);
  r.bytes(4); // version
  const prevHash = rhex(r.bytes(32));
  r.bytes(32); // merkle root
  const time = r.u32() * 1000;
  r.bytes(8); // bits, nonce
  const n = r.varint();
  const txs: ParsedTx[] = [];
  for (let i = 0; i < n; i++) txs.push(parseTx(r));
  return { prevHash, time, txs };
}

function parseTx(r: Reader): ParsedTx {
  const start = r.o;
  r.bytes(4); // version
  let flags = 0;
  if (r.b[r.o] === 0 && r.b[r.o + 1] !== 0) {
    r.bytes(1);
    flags = r.u8();
  }
  const bodyStart = r.o;
  const nIn = r.varint();
  for (let i = 0; i < nIn; i++) {
    r.bytes(36);
    r.varbytes();
    r.bytes(4);
  }
  const nOut = r.varint();
  const outputs: TxOut[] = [];
  for (let i = 0; i < nOut; i++) {
    const value = r.u64();
    outputs.push({ value, script: hex(r.varbytes()) });
  }
  const bodyEnd = r.o;
  if (flags & 1) {
    for (let i = 0; i < nIn; i++) {
      const items = r.varint();
      for (let j = 0; j < items; j++) r.varbytes();
    }
  }
  // Litecoin MWEB: the HogEx transaction carries flag 8 and an empty MWEB part (one 0 byte).
  // MWEB transfers themselves live outside the transaction list and are not ours to read.
  if (flags & 8 && r.u8() !== 0) throw new Error("MWEB transaction body is not supported");
  if (flags & ~9) throw new Error(`unsupported transaction flags 0x${flags.toString(16)}`);
  const lockStart = r.o;
  r.bytes(4); // locktime
  // txid: version | inputs | outputs | locktime (no marker, flag or witness).
  const legacy = new Uint8Array(4 + (bodyEnd - bodyStart) + 4);
  legacy.set(r.b.subarray(start, start + 4), 0);
  legacy.set(r.b.subarray(bodyStart, bodyEnd), 4);
  legacy.set(r.b.subarray(lockStart, lockStart + 4), 4 + (bodyEnd - bodyStart));
  return { txid: rhex(dsha(legacy)), outputs };
}

import { HDKey } from "@scure/bip32";
import { base58check, bech32 } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";

/**
 * BTC/LTC receiving addresses from the merchant's xpub (account level, receive chain m/.../0/i).
 * The server never holds these keys: the money lands straight in the merchant's wallet.
 */

export type Coin = "btc" | "ltc";
export type AddrType = "p2wpkh" | "p2sh-p2wpkh" | "p2pkh";

interface Params {
  hrp: string;
  p2pkh: number;
  p2sh: number;
}

const PARAMS: Record<Coin, Record<"mainnet" | "testnet", Params>> = {
  btc: { mainnet: { hrp: "bc", p2pkh: 0x00, p2sh: 0x05 }, testnet: { hrp: "tb", p2pkh: 0x6f, p2sh: 0xc4 } },
  ltc: { mainnet: { hrp: "ltc", p2pkh: 0x30, p2sh: 0x32 }, testnet: { hrp: "tltc", p2pkh: 0x6f, p2sh: 0x3a } },
};

/** Extended public key prefixes: which net, and the address type they imply (null: the merchant picks). */
const PREFIXES: Record<number, { testnet: boolean; type: AddrType | null }> = {
  0x0488b21e: { testnet: false, type: null }, // xpub
  0x049d7cb2: { testnet: false, type: "p2sh-p2wpkh" }, // ypub
  0x04b24746: { testnet: false, type: "p2wpkh" }, // zpub
  0x043587cf: { testnet: true, type: null }, // tpub
  0x044a5262: { testnet: true, type: "p2sh-p2wpkh" }, // upub
  0x045f1c46: { testnet: true, type: "p2wpkh" }, // vpub
  0x019da462: { testnet: false, type: "p2pkh" }, // Ltub
  0x01b26ef6: { testnet: false, type: "p2sh-p2wpkh" }, // Mtub
  0x0436f6e1: { testnet: true, type: "p2pkh" }, // ttub
};

/** xprv, yprv, zprv, tprv, uprv, vprv, Ltpv, Mtpv */
const PRIVATE_PREFIXES = new Set([0x0488ade4, 0x049d7878, 0x04b2430c, 0x04358394, 0x044a4e28, 0x045f18bc, 0x019d9cfe, 0x01b26792]);

export class XpubError extends Error {}

export interface XpubInfo {
  coin: Coin;
  testnet: boolean;
  /** Fixed by the key's prefix, or chosen by the merchant for plain xpub/tpub. */
  type: AddrType;
  key: HDKey;
}

export function parseXpub(coin: Coin, xpub: string, opts: { testnet: boolean; type?: AddrType }): XpubInfo {
  const s = xpub.trim();
  let raw: Uint8Array;
  try {
    raw = base58check(sha256).decode(s);
  } catch {
    throw new XpubError("Not an extended public key (check for typos)");
  }
  if (raw.length !== 78) throw new XpubError("Not an extended public key");
  const version = ((raw[0]! << 24) | (raw[1]! << 16) | (raw[2]! << 8) | raw[3]!) >>> 0;
  if (PRIVATE_PREFIXES.has(version)) throw new XpubError("This is a PRIVATE key. Never paste it anywhere: use the public key (xpub/zpub)");
  const prefix = PREFIXES[version];
  if (!prefix) throw new XpubError("Unknown key type. Paste the xpub/zpub from Electrum or Sparrow");
  if (prefix.testnet !== opts.testnet) {
    throw new XpubError(opts.testnet ? "This is a mainnet key, but test networks are on" : "This is a testnet key");
  }
  if (raw[45] !== 0x02 && raw[45] !== 0x03) throw new XpubError("This is a private key. Paste the PUBLIC key (xpub/zpub)");
  // Re-encode with the standard xpub/tpub prefix so the bip32 library accepts every variant.
  const std = new Uint8Array(raw);
  const v = opts.testnet ? 0x043587cf : 0x0488b21e;
  std.set([v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff], 0);
  const versions = opts.testnet ? { public: 0x043587cf, private: 0x04358394 } : { public: 0x0488b21e, private: 0x0488ade4 };
  const key = HDKey.fromExtendedKey(base58check(sha256).encode(std), versions);
  return { coin, testnet: opts.testnet, type: prefix.type ?? opts.type ?? "p2wpkh", key };
}

const hash160 = (b: Uint8Array) => ripemd160(sha256(b));

/** Receiving address number `index` (m/.../0/index). */
export function deriveAddress(x: XpubInfo, index: number): string {
  const pub = x.key.deriveChild(0).deriveChild(index).publicKey!;
  return encode(x, hash160(pub));
}

function encode(x: XpubInfo, h: Uint8Array): string {
  const p = PARAMS[x.coin][x.testnet ? "testnet" : "mainnet"];
  if (x.type === "p2wpkh") return bech32.encode(p.hrp, [0, ...bech32.toWords(h)]);
  if (x.type === "p2pkh") return base58check(sha256).encode(Uint8Array.from([p.p2pkh, ...h]));
  const redeem = Uint8Array.from([0x00, 0x14, ...h]);
  return base58check(sha256).encode(Uint8Array.from([p.p2sh, ...hash160(redeem)]));
}

/** Output script (hex) that pays an address we issued; used to match block outputs. */
export function addressScript(coin: Coin, testnet: boolean, address: string): string {
  const p = PARAMS[coin][testnet ? "testnet" : "mainnet"];
  const hex = (b: ArrayLike<number>) => Buffer.from(Uint8Array.from(b)).toString("hex");
  if (address.toLowerCase().startsWith(`${p.hrp}1`)) {
    const { words } = bech32.decode(address.toLowerCase() as `${string}1${string}`);
    const prog = bech32.fromWords(words.slice(1));
    return `0014${hex(prog)}`;
  }
  const raw = base58check(sha256).decode(address);
  if (raw[0] === p.p2pkh) return `76a914${hex(raw.subarray(1))}88ac`;
  if (raw[0] === p.p2sh) return `a914${hex(raw.subarray(1))}87`;
  throw new Error(`address ${address} is not ours`);
}

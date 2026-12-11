// "Create a wallet" in the setup wizard. The phrase is made here, in the browser, and never sent
// to the server: only the derived addresses and public keys are. Standard paths, so the phrase
// opens in Trust Wallet, TronLink, MetaMask and Electrum with the same addresses:
//   TRON m/44'/195'/0'/0/0 · BSC m/44'/60'/0'/0/0 · BTC m/84'/0'/0' (zpub) · LTC m/84'/2'/0' (zpub)
//   testnet BTC/LTC: m/84'/1'/0' (vpub)

import { generateMnemonic, mnemonicToSeedSync } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { HDKey } from "@scure/bip32";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base58check } from "@scure/base";

const ZPUB = { private: 0x04b2430c, public: 0x04b24746 };
const VPUB = { private: 0x045f18bc, public: 0x045f1c46 };

export function newPhrase(): string[] {
  return generateMnemonic(wordlist, 128).split(" ");
}

export interface DerivedWallet {
  tron: string;
  bsc: string;
  btc: string;
  ltc: string;
}

export function deriveWallet(words: string[], testnet: boolean): DerivedWallet {
  const seed = mnemonicToSeedSync(words.join(" "));
  const root = HDKey.fromMasterSeed(seed);
  const evmBytes = (path: string) => {
    const node = root.derive(path);
    const pub = secp256k1.getPublicKey(node.privateKey!, false);
    return keccak_256(pub.subarray(1)).subarray(-20);
  };
  const tronRaw = new Uint8Array(21);
  tronRaw[0] = 0x41;
  tronRaw.set(evmBytes("m/44'/195'/0'/0/0"), 1);
  const utxoRoot = HDKey.fromMasterSeed(seed, testnet ? VPUB : ZPUB);
  return {
    tron: base58check(sha256).encode(tronRaw),
    bsc: checksum(evmBytes("m/44'/60'/0'/0/0")),
    btc: utxoRoot.derive(testnet ? "m/84'/1'/0'" : "m/84'/0'/0'").publicExtendedKey,
    ltc: utxoRoot.derive(testnet ? "m/84'/1'/0'" : "m/84'/2'/0'").publicExtendedKey,
  };
}

/** EIP-55 mixed-case address. */
function checksum(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const hash = keccak_256(new TextEncoder().encode(hex));
  let out = "0x";
  for (let i = 0; i < hex.length; i++) {
    const nibble = (hash[i >> 1]! >> (i % 2 ? 0 : 4)) & 0xf;
    out += nibble >= 8 ? hex[i]!.toUpperCase() : hex[i];
  }
  return out;
}

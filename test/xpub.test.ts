import { describe, expect, it } from "vitest";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { addressScript, deriveAddress, parseXpub } from "../src/chain/xpub.js";

const seed = mnemonicToSeedSync("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about");
const ZPUB = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";

describe("addresses from xpub (BIP test vectors)", () => {
  it("zpub -> native segwit (BIP84)", () => {
    const x = parseXpub("btc", ZPUB, { testnet: false });
    expect(deriveAddress(x, 0)).toBe("bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    expect(deriveAddress(x, 1)).toBe("bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g");
    expect(addressScript("btc", false, deriveAddress(x, 0))).toBe("0014c0cebcd6c3d3ca8c75dc5ec62ebe55330ef910e2");
  });

  it("testnet wrapped segwit (BIP49) and legacy (BIP44); LTC native segwit", () => {
    const t = HDKey.fromMasterSeed(seed, { private: 0x04358394, public: 0x043587cf }).derive("m/49'/1'/0'");
    expect(deriveAddress(parseXpub("btc", t.publicExtendedKey, { testnet: true, type: "p2sh-p2wpkh" }), 0)).toBe("2Mww8dCYPUpKHofjgcXcBCEGmniw9CoaiD2");
    const l = HDKey.fromMasterSeed(seed).derive("m/44'/0'/0'");
    const legacy = deriveAddress(parseXpub("btc", l.publicExtendedKey, { testnet: false, type: "p2pkh" }), 0);
    expect(legacy).toBe("1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA");
    expect(addressScript("btc", false, legacy)).toMatch(/^76a914[0-9a-f]{40}88ac$/);
    const ltc = HDKey.fromMasterSeed(seed).derive("m/84'/2'/0'");
    expect(deriveAddress(parseXpub("ltc", ltc.publicExtendedKey, { testnet: false }), 0)).toBe("ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh");
  });

  it("refuses private keys, typos and the wrong network", () => {
    const l = HDKey.fromMasterSeed(seed).derive("m/84'/0'/0'");
    expect(() => parseXpub("btc", l.privateExtendedKey, { testnet: false })).toThrow(/PRIVATE/);
    expect(() => parseXpub("btc", `${ZPUB.slice(0, -1)}t`, { testnet: false })).toThrow(/typos/);
    expect(() => parseXpub("btc", ZPUB, { testnet: true })).toThrow(/mainnet key/);
  });
});

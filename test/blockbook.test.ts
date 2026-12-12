import { describe, expect, it } from "vitest";
import { EsploraPool } from "../src/chain/utxo-sources.js";

/** Answers shaped like blockbook.ltc.zelcore.io (2026-12-12). */
const ANSWERS: Record<string, [number, unknown]> = {
  "/api/v2": [200, { blockbook: { bestHeight: 3228389 } }],
  "/api/v2/block-index/3228384": [200, { blockHash: "6cd1" }],
  "/api/v2/block-index/9999999": [200, { blockHash: "" }],
  "/api/v2/rawblock/6cd1": [200, { hex: "00ff10" }],
  "/api/v2/tx/missing": [400, { error: "Transaction 'missing' not found" }],
  "/api/v2/estimatefee/6": [200, { result: "0.00012" }],
  "/api/v2/address/ltc1q?details=txs&pageSize=50": [
    200,
    {
      transactions: [
        { txid: "new", confirmations: 0, blockHeight: -1, vin: [{ addresses: ["L1"] }], vout: [{ n: 1, value: "7", hex: "bb" }, { n: 0, value: "5", hex: "aa" }] },
        { txid: "old", confirmations: 3, blockHeight: 10, vin: [], vout: [] },
      ],
    },
  ],
};

const pool = new EsploraPool([{ name: "bb", base: "https://bb.test", minIntervalMs: 0, blockbook: true }], (async (url: string) => {
  const [status, body] = ANSWERS[url.replace("https://bb.test", "")] ?? [500, {}];
  return new Response(JSON.stringify(body), { status });
}) as typeof fetch);

describe("Blockbook source", () => {
  it("answers in the Esplora shape", async () => {
    expect(await pool.text("/blocks/tip/height")).toBe("3228389");
    expect(await pool.text("/block-height/3228384")).toBe("6cd1");
    expect([...(await pool.bytes("/block/6cd1/raw"))]).toEqual([0, 255, 16]);
    expect((await pool.json<Record<string, number>>("/fee-estimates"))["6"]).toBeCloseTo(12);
  });

  it("lists only unconfirmed transactions, outputs in order", async () => {
    expect(await pool.json("/address/ltc1q/txs/mempool")).toEqual([
      {
        txid: "new",
        status: { confirmed: false },
        vin: [{ prevout: { scriptpubkey_address: "L1" } }],
        vout: [{ scriptpubkey: "aa", value: 5 }, { scriptpubkey: "bb", value: 7 }],
      },
    ]);
  });

  it("turns 'not found' into 404, but not a broken server", async () => {
    expect(await pool.jsonFrom("bb", "/tx/missing")).toBeNull();
    await expect(pool.text("/block-height/9999999")).rejects.toMatchObject({ status: 404 });
    await expect(pool.jsonFrom("bb", "/tx/boom")).rejects.toMatchObject({ status: 500 });
  });
});

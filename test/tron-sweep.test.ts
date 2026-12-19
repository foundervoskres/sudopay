import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keyring } from "../src/chain/keys.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { createSweep, updateSweep, type SweepRow } from "../src/sweep/common.js";
import { TronSweeper } from "../src/sweep/tron.js";

const MIN = 60_000;
const T0 = Date.parse("2026-12-18T08:00:00Z");
const FIRST = "tron-rpc.publicnode.com";
const SECOND = "api.trongrid.io";
const MINED = { blockNumber: 5, fee: 1_000_000, receipt: { result: "SUCCESS" } };
let db: DB;
let sweep: SweepRow;
let sweeper: TronSweeper;
/** Answers by path, for every source or for one ("host/path"). */
let answers: Record<string, unknown>;

const row = () => db.prepare("SELECT * FROM sweeps WHERE id = ?").get(sweep.id) as SweepRow;
const usdt = (units: number) => ({ constant_result: [units.toString(16).padStart(64, "0")] });
const advance = (now: number) => sweeper.advance(row(), now);

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  const keyring = new Keyring("test test test test test test test test test test test junk");
  const { address } = keyring.receiving("tron", 0);
  sweep = createSweep(db, { network: "usdt_trc20", address, derivation_index: 0, amount: "5000000", destination: keyring.gas("tron").address, status: "transfer" }, T0);
  updateSweep(db, sweep.id, { transfer_raw: "aa", transfer_tx: "bb", expires_at: T0 + MIN }, T0);
  sweeper = new TronSweeper(db, keyring);
  answers = { "/wallet/triggerconstantcontract": usdt(5_000_000) };
  vi.stubGlobal("fetch", async (url: string) => {
    const { host, pathname } = new URL(url);
    const a = answers[host + pathname] ?? answers[pathname] ?? {};
    return a === "down" ? new Response(null, { status: 502 }) : Response.json(a);
  });
});
afterEach(() => vi.unstubAllGlobals());

it("a node that knows the block but not yet the transaction is not a failed transfer", async () => {
  answers["/walletsolidity/gettransactioninfobyid"] = MINED;
  await advance(T0 + MIN);
  expect(row().status).toBe("transfer");
  answers["/walletsolidity/gettransactionbyid"] = { ret: [{ contractRet: "SUCCESS" }] };
  await advance(T0 + 2 * MIN);
  expect(row()).toMatchObject({ status: "done", error: null });
});

it("a transfer out of energy goes to review", async () => {
  answers["/walletsolidity/gettransactioninfobyid"] = { ...MINED, receipt: { result: "OUT_OF_ENERGY" } };
  answers["/walletsolidity/gettransactionbyid"] = { ret: [{ contractRet: "OUT_OF_ENERGY" }] };
  await advance(T0 + MIN);
  expect(row().status).toBe("review");
});

it("an expired transfer is built again only when the second source doesn't have it either", async () => {
  answers[`${SECOND}/wallet/gettransactioninfobyid`] = MINED;
  await advance(T0 + 5 * MIN);
  expect(row().transfer_tx).toBe("bb");
  answers[`${SECOND}/wallet/gettransactioninfobyid`] = "down";
  await expect(advance(T0 + 6 * MIN)).rejects.toThrow("second source unavailable");
  expect(row().transfer_tx).toBe("bb");
  answers[`${SECOND}/wallet/gettransactioninfobyid`] = {};
  await advance(T0 + 7 * MIN);
  expect(row()).toMatchObject({ status: "transfer", transfer_tx: null });
});

it("an expired transfer is not built again when the USDT has left the address", async () => {
  answers["/wallet/triggerconstantcontract"] = usdt(0);
  await advance(T0 + 5 * MIN);
  expect(row()).toMatchObject({ status: "transfer", transfer_tx: "bb" });
  await advance(T0 + 40 * MIN);
  expect(row()).toMatchObject({ status: "review", transfer_tx: "bb" });
});

it("an error inside a normal answer sends the request to the next source", async () => {
  answers[`${FIRST}/wallet/getaccount`] = { Error: "class java.lang.NullPointerException : null" };
  answers[`${SECOND}/wallet/getaccount`] = { balance: 7 };
  expect(await sweeper.trxBalance(sweep.address)).toBe(7n);
});

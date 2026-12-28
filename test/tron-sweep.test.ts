import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keyring } from "../src/chain/keys.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { createSweep, setCollectAddress, updateSweep, type SweepRow } from "../src/sweep/common.js";
import { saveEnergy } from "../src/sweep/energy.js";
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

it("the collection address changed after the top-up: the gas is counted again for the new wallet", async () => {
  const old = row().destination;
  const next = "TW9NatR1VLiQaZJHFh2JG8E9RjexWRrxRp";
  setCollectAddress(db, "usdt_trc20", next);
  await advance(T0 + MIN);
  expect(row()).toMatchObject({ destination: old, transfer_raw: "aa" }); // signed: only its own outcome matters

  updateSweep(db, sweep.id, { transfer_raw: null, transfer_tx: null, expires_at: null, energy_order: "got:1" }, T0);
  answers = {
    "/wallet/triggerconstantcontract": { result: { result: true }, energy_used: 131_000 },
    "/wallet/getchainparameters": { chainParameter: [{ key: "getEnergyFee", value: 100 }] },
    "/wallet/getaccount": { balance: 7_000_000 }, // enough for a wallet that holds USDT, not for a new one
    "/wallet/getnowblock": { blockID: "ab".repeat(32), block_header: { raw_data: { number: 1, timestamp: T0 } } },
    "/wallet/broadcasthex": { result: true },
  };
  await advance(T0 + MIN);
  expect(row()).toMatchObject({ status: "gas", destination: next, energy_order: "burn", transfer_raw: null });
  expect(row().gas_raw).toBeTruthy();
});

it("\"withdraw everything\" makes no second collection when the loop has just made one", async () => {
  const { address } = new Keyring("test test test test test test test test test test test junk").receiving("tron", 7);
  db.prepare("INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES ('d', 'd', 'usdt_trc20', 'tron', ?, 7, 1)").run(address);
  const made = () => db.prepare("SELECT COUNT(*) FROM sweeps WHERE address = ?").pluck().get(address);
  vi.stubGlobal("fetch", async () => {
    // while the balance is on its way, the loop sees the payment
    if (!made()) createSweep(db, { network: "usdt_trc20", address, derivation_index: 7, amount: "5000000", destination: "T1", status: "gas" }, T0);
    return Response.json(usdt(5_000_000));
  });
  expect(await sweeper.startAll("T1", T0)).toBe(0);
  expect(made()).toBe(1);
});

it("energy that has become dearer than the owner's limit is not rented", async () => {
  saveEnergy(db, { enabled: true, provider: "catfee", apiKey: "k", apiSecret: "s", maxTrx: "4" });
  updateSweep(db, sweep.id, { status: "gas", transfer_raw: null, transfer_tx: null, expires_at: null }, T0);
  let energy = 65_000; const orders: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(url), p = u.pathname;
    if (p === "/v1/estimate") return Response.json({ code: 0, data: Number(u.searchParams.get("quantity")) * 45 });
    if (p === "/v1/order") { orders.push(u.search); return Response.json({ code: 0, data: { id: "o", pay_amount_sun: Number(u.searchParams.get("quantity")) * 45 } }); }
    if (p === "/wallet/triggerconstantcontract") return Response.json({ result: { result: true }, energy_used: energy });
    if (p === "/wallet/getchainparameters") return Response.json({ chainParameter: [{ key: "getEnergyFee", value: 100 }] });
    if (p === "/wallet/getaccount") return Response.json({ balance: 0 });
    if (p === "/wallet/getnowblock") return Response.json({ blockID: "ab".repeat(32), block_header: { raw_data: { number: 1, timestamp: T0 } } });
    if (p === "/wallet/broadcasthex") return Response.json({ result: true });
    if (p === "/walletsolidity/gettransactioninfobyid") return Response.json(mined ? MINED : {});
    if (p === "/walletsolidity/gettransactionbyid") return Response.json(mined ? { ret: [{ contractRet: "SUCCESS" }] } : {});
    return Response.json({});
  });
  let mined = false;
  await advance(T0 + 1000);
  expect(row().energy_order).toBe("rent");
  mined = true; energy = 2_000_000; // second answer: another node, or an emptied wallet (131k)
  await advance(T0 + 60_000);
  expect(orders).toEqual([]);
  expect(row()).toMatchObject({ energy_order: "burn", energy_sun: null, status: "gas" });
});

/** The fee limit counts rented energy too (java-tron, getAccountEnergyLimitWithFixRatio): 1 TRX allows 10,000 at 100 SUN. */
it("a transfer on rented energy is allowed to use all of it", async () => {
  updateSweep(db, sweep.id, { transfer_raw: null, transfer_tx: null, expires_at: null, energy_order: `order:o:${T0}` }, T0);
  answers = {
    "/wallet/triggerconstantcontract": { result: { result: true }, energy_used: 65_000 },
    "/wallet/getchainparameters": { chainParameter: [{ key: "getEnergyFee", value: 100 }] },
    "/wallet/getaccount": { balance: 1_000_000 },
    "/wallet/getaccountresource": { EnergyLimit: 67_000 },
    "/wallet/getnowblock": { blockID: "ab".repeat(32), block_header: { raw_data: { number: 1, timestamp: T0 } } },
    "/wallet/broadcasthex": { result: true },
  };
  await advance(T0 + 1000);
  // Field 18 of the raw transaction, a varint: 0x90 0x01.
  const raw = Buffer.from(row().transfer_raw!, "hex");
  const at = raw.lastIndexOf(Buffer.from([0x90, 0x01])) + 2;
  let feeLimit = 0;
  for (let i = 0; ; i++) {
    feeLimit += (raw[at + i]! & 0x7f) * 2 ** (7 * i);
    if (raw[at + i]! < 0x80) break;
  }
  expect(feeLimit).toBe(100_000_000);
  expect(feeLimit / 100).toBeGreaterThan(131_000 * 1.2);
});

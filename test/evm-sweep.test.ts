import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keyring } from "../src/chain/keys.js";
import type { RpcPool } from "../src/chain/rpc.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { telegramTick } from "../src/notify/telegram.js";
import { createSweep, type SweepRow } from "../src/sweep/common.js";
import { EvmSweeper } from "../src/sweep/evm.js";

const MIN = 60_000;
let db: DB;
let sweep: SweepRow;
let sweeper: EvmSweeper;
/** The node's answer to a sent transaction: null takes it. */
let refusal: string | null;
let mined: boolean;

const answers: Record<string, () => unknown> = {
  eth_gasPrice: () => "0x3b9aca00",
  eth_getBalance: () => "0xde0b6b3a7640000",
  eth_estimateGas: () => "0xfde8",
  eth_getTransactionCount: () => "0x0",
  eth_getTransactionReceipt: () => (mined ? { status: "0x1", gasUsed: "0xfde8", effectiveGasPrice: "0x3b9aca00" } : null),
  eth_sendRawTransaction: () => {
    if (refusal) throw new Error(refusal);
    return "0x";
  },
};
const pool = { call: async (method: string) => ({ result: answers[method]!(), source: "fake" }) } as unknown as RpcPool;

const row = () => db.prepare("SELECT * FROM sweeps WHERE id = ?").get(sweep.id) as SweepRow;
/** The server's loop for this many minutes. */
async function run(minutes: number): Promise<void> {
  for (const end = Date.now() + minutes * MIN; Date.now() < end; vi.setSystemTime(Date.now() + MIN / 2)) await sweeper.tick(Date.now());
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  db = openDb(":memory:");
  migrate(db);
  const keyring = new Keyring("test test test test test test test test test test test junk");
  sweep = createSweep(db, {
    network: "usdt_bep20",
    address: keyring.receiving("evm", 0).address,
    derivation_index: 0,
    amount: "1000000000000000000",
    destination: keyring.gas("evm").address,
    status: "gas",
  });
  sweeper = new EvmSweeper(db, keyring, () => {}, pool);
  refusal = null;
  mined = false;
});
afterEach(() => void vi.useRealTimers());

it("a transfer the network keeps refusing goes to review after 30 minutes and the owner hears of it once", async () => {
  setSetting(db, "telegram", { botToken: "1:a", botUsername: "b", chatId: 7, linkCode: null, user: { name: "Ann", username: null } });
  refusal = "transaction underpriced";
  await run(29);
  expect(row()).toMatchObject({ status: "transfer", error: "transaction underpriced" });
  await run(60);
  expect(row()).toMatchObject({ status: "review", error: "transaction not mined for 30 minutes" });

  const sent: string[] = [];
  await telegramTick(db, "https://pay.example.com", (async (_url: string, init?: RequestInit) => {
    sent.push((JSON.parse(String(init!.body)) as { text: string }).text);
    return Response.json({ ok: true });
  }) as typeof fetch);
  expect(sent).toEqual([expect.stringContaining("Collection needs a look")]);
});

it("a transfer refused at first and taken later is collected without a review", async () => {
  refusal = "transaction underpriced";
  await run(10);
  refusal = null;
  await run(5);
  mined = true;
  await run(1);
  expect(row()).toMatchObject({ status: "done", error: null });
});

it("the 30 minutes count from the first send, not from the wait for gas before it", async () => {
  answers.eth_gasPrice = () => {
    throw new Error("no answer");
  };
  await run(40);
  expect(row()).toMatchObject({ status: "gas", error: "no answer" });
  answers.eth_gasPrice = () => "0x3b9aca00";
  refusal = "transaction underpriced";
  await run(29);
  expect(row().status).toBe("transfer");
});

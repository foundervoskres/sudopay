import { keccak256, parseTransaction, type Hex } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keyring } from "../src/chain/keys.js";
import type { RpcPool } from "../src/chain/rpc.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { telegramTick } from "../src/notify/telegram.js";
import { createSweep, recheckSweep, setCollectAddress, type SweepRow } from "../src/sweep/common.js";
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

/**
 * A small BSC: balances, nonces and a block every time `mine` is called. `lag` is an old balance a
 * node may still answer with, `price` the gas price it names and the lowest one it takes.
 */
function chain() {
  const c = {
    price: 1_000_000_000n,
    down: false,
    lag: null as bigint | null,
    bnb: new Map<string, bigint>(),
    usdt: new Map<string, bigint>(),
    nonces: new Map<string, number>(),
    pool: new Map<string, { hash: string; from: string; nonce: number; to: string; value: bigint; fee: bigint; token: boolean }>(),
    receipts: new Map<string, unknown>(),
    sent: 0,
    mine() {
      for (const [key, t] of [...c.pool].sort((a, b) => a[1].nonce - b[1].nonce)) {
        if ((c.nonces.get(t.from) ?? 0) !== t.nonce) continue;
        c.nonces.set(t.from, t.nonce + 1);
        c.bnb.set(t.from, (c.bnb.get(t.from) ?? 0n) - t.value - t.fee);
        if (t.token) c.usdt.set(t.from, 0n);
        else c.bnb.set(t.to, (c.bnb.get(t.to) ?? 0n) + t.value);
        c.receipts.set(t.hash, { status: "0x1", gasUsed: "0x5208", effectiveGasPrice: "0x1" });
        c.pool.delete(key);
      }
    },
    answer(method: string, params: unknown[], from: string): unknown {
      if (c.down) throw new Error("network error");
      const hex = (n: bigint | number) => `0x${n.toString(16)}`;
      const who = String(params[0]).toLowerCase();
      if (method === "eth_gasPrice") return hex(c.price);
      if (method === "eth_estimateGas") return hex(50_000);
      if (method === "eth_getBalance") return hex(c.lag ?? c.bnb.get(who) ?? 0n);
      if (method === "eth_call") return hex(c.usdt.get(`0x${(params[0] as { data: string }).data.slice(-40)}`) ?? 0n);
      if (method === "eth_getTransactionReceipt") return c.receipts.get(who) ?? null;
      if (method === "eth_getTransactionCount") {
        const waiting = [...c.pool.values()].filter((t) => t.from === who).length;
        return hex((c.nonces.get(who) ?? 0) + (params[1] === "pending" ? waiting : 0));
      }
      if (method !== "eth_sendRawTransaction") throw new Error(method);
      const raw = params[0] as Hex;
      const tx = { ...parseTransaction(raw), nonce: parseTransaction(raw).nonce ?? 0 };
      const gasPrice = tx.gasPrice!;
      const value = tx.value ?? 0n;
      c.sent++;
      if (tx.nonce < (c.nonces.get(from) ?? 0)) throw new Error("nonce too low");
      if (gasPrice < c.price) throw new Error("transaction underpriced");
      if ((c.bnb.get(from) ?? 0n) < value + tx.gas! * gasPrice) throw new Error("insufficient funds for gas * price + value");
      const key = `${from}:${tx.nonce}`;
      if (c.pool.has(key) && c.pool.get(key)!.hash !== keccak256(raw)) throw new Error("replacement transaction underpriced");
      c.pool.set(key, { hash: keccak256(raw), from, nonce: tx.nonce, to: tx.to!.toLowerCase(), value, fee: 21_000n * gasPrice, token: !!tx.data });
      return "0x";
    },
  };
  return c;
}

/** Collections of 1 USDT each from `count` fresh addresses, on the small BSC. */
function onChain(count: number, from = 1) {
  const c = chain();
  const keyring = new Keyring("test test test test test test test test test test test junk");
  const wallet = keyring.gas("evm").address;
  const ids = Array.from({ length: count }, (_, i) => {
    const { address } = keyring.receiving("evm", from + i);
    c.usdt.set(address.toLowerCase(), 10n ** 18n);
    return createSweep(db, { network: "usdt_bep20", address, derivation_index: from + i, amount: String(10n ** 18n), destination: "0x000000000000000000000000000000000000dEaD", status: "gas" }).id;
  });
  db.prepare("DELETE FROM sweeps WHERE id = ?").run(sweep.id);
  // Who signed is not in the bytes sent here, so the sender is told apart by what is sent: BNB or USDT.
  const senderOf = (raw: Hex) => {
    const row = db.prepare("SELECT address, transfer_raw FROM sweeps WHERE transfer_raw = ?").get(raw) as { address: string } | undefined;
    return (row?.address ?? wallet).toLowerCase();
  };
  const ask = (method: string, params: unknown[]) => c.answer(method, params, method === "eth_sendRawTransaction" ? senderOf(params[0] as Hex) : "");
  const two = {
    endpoints: [{ name: "a" }, { name: "b" }],
    call: async (method: string, params: unknown[]) => ({ result: ask(method, params), source: "a" }),
    callSource: async (_name: string, method: string, params: unknown[]) => ask(method, params),
  } as unknown as RpcPool;
  sweeper = new EvmSweeper(db, keyring, () => {}, two);
  const all = () => ids.map((id) => db.prepare("SELECT * FROM sweeps WHERE id = ?").get(id) as SweepRow);
  return { c, wallet: wallet.toLowerCase(), all };
}
/** The loop again, with a block after every pass. */
async function runMining(c: { mine(): void }, minutes: number): Promise<void> {
  for (let i = 0; i < minutes * 2; i++) {
    await run(0.5);
    c.mine();
  }
}

it("two top-ups signed with one nonce while the gas wallet was empty are both collected after it is filled", async () => {
  const { c, wallet, all } = onChain(2);
  await runMining(c, 5);
  expect(all().map((s) => s.status)).toEqual(["gas", "gas"]);
  c.bnb.set(wallet, 10n ** 18n);
  await runMining(c, 20);
  expect(all().map((s) => [s.status, s.error])).toEqual([["done", null], ["done", null]]);
});

it("the gas price rose after signing: the top-up is signed again with the same nonce", async () => {
  const { c, wallet, all } = onChain(1);
  await runMining(c, 1);
  c.bnb.set(wallet, 10n ** 18n);
  c.price *= 3n;
  await runMining(c, 15);
  expect(all()[0]).toMatchObject({ status: "done", error: null });
  expect(c.nonces.get(wallet)).toBe(1);
});

it("an old balance from a node does not become a transfer too cheap to be mined", async () => {
  const { c, wallet, all } = onChain(1);
  c.bnb.set(wallet, 10n ** 18n);
  await run(0.5);
  c.mine();
  c.lag = 10_000_000_000_000n; // a fifth of what has just arrived
  await run(1);
  expect(all()[0]).toMatchObject({ status: "transfer", transfer_raw: null });
  c.lag = null;
  await runMining(c, 1);
  expect(all()[0]).toMatchObject({ status: "done", error: null });
});

it("after an hour without a connection the transaction is sent once more before anyone is asked", async () => {
  const { c, wallet, all } = onChain(1);
  c.bnb.set(wallet, 10n ** 18n);
  await run(0.5);
  c.pool.clear(); // the network forgot it
  c.down = true;
  await run(60);
  c.down = false;
  await runMining(c, 3);
  expect(all()[0]).toMatchObject({ status: "done", error: null });
});

it("the gas wallet stood empty for hours: collection goes on by itself once it is filled", async () => {
  const { c, wallet, all } = onChain(1);
  await runMining(c, 180);
  expect(all()[0]!.status).toBe("gas");
  c.bnb.set(wallet, 10n ** 18n);
  await runMining(c, 20);
  expect(all()[0]).toMatchObject({ status: "done", error: null });
});

it("the collection address changed while the money waited for gas: it goes to the new one", async () => {
  const { c, wallet, all } = onChain(1);
  const next = "0x934abdD6314f273FACFBf90F5c0df028C51D5952";
  await runMining(c, 5);
  setCollectAddress(db, "usdt_bep20", next);
  c.bnb.set(wallet, 10n ** 18n);
  await runMining(c, 20);
  expect(all()[0]).toMatchObject({ status: "done", destination: next });
  expect(parseTransaction(all()[0]!.transfer_raw as Hex).data).toContain(next.slice(2).toLowerCase());
});

it("the collection address changed while the gas was on its way: no second top-up", async () => {
  const { c, wallet, all } = onChain(1);
  c.bnb.set(wallet, 10n ** 18n);
  await run(0.5);
  expect(c.pool.size).toBe(1);
  const next = "0x934abdD6314f273FACFBf90F5c0df028C51D5952";
  setCollectAddress(db, "usdt_bep20", next);
  await run(0.5);
  await runMining(c, 5);
  expect(all()[0]).toMatchObject({ status: "done", destination: next });
  expect(c.nonces.get(wallet)).toBe(1);
});

it("a transfer already signed to the old address is not signed again to the new one", async () => {
  const { c, wallet, all } = onChain(1);
  c.bnb.set(wallet, 10n ** 18n);
  await run(0.5);
  c.mine();
  await run(0.5);
  const signed = all()[0]!;
  expect(signed.transfer_raw).toBeTruthy();
  setCollectAddress(db, "usdt_bep20", "0x934abdD6314f273FACFBf90F5c0df028C51D5952");
  await runMining(c, 5);
  expect(all()[0]).toMatchObject({ status: "done", destination: signed.destination, transfer_raw: signed.transfer_raw });
});

it("\"withdraw everything\" makes no second collection when the loop has just made one", async () => {
  const { c } = onChain(0);
  const { address } = new Keyring("test test test test test test test test test test test junk").receiving("evm", 7);
  db.prepare("INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES ('d', 'd', 'usdt_bep20', 'evm', ?, 7, 1)").run(address);
  c.usdt.set(address.toLowerCase(), 10n ** 18n);
  const answer = c.answer;
  c.answer = (method, params, from) => {
    // while the balance is on its way, the loop sees the payment
    if (method === "eth_call") createSweep(db, { network: "usdt_bep20", address, derivation_index: 7, amount: String(10n ** 18n), destination: "0x1", status: "gas" });
    return answer(method, params, from);
  };
  expect(await sweeper.startAll("0x1")).toBe(0);
  expect(db.prepare("SELECT COUNT(*) FROM sweeps").pluck().get()).toBe(1);
});

const NEXT = "0x934abdD6314f273FACFBf90F5c0df028C51D5952";
it("the address changed while a transfer was under review: checked again, it goes to the new one", async () => {
  const { c, wallet, all } = onChain(1);
  c.bnb.set(wallet, 10n ** 18n);
  await run(0.5); c.mine();
  c.price = 1_050_000_000n; // the network's minimum moved 5% up
  const real = c.answer; c.answer = (m, p, f) => (m === "eth_gasPrice" ? "0x3b9aca00" : real(m, p, f));
  await run(50);
  expect(all()[0]).toMatchObject({ status: "review" });
  setCollectAddress(db, "usdt_bep20", NEXT); // days later: the old wallet is compromised
  await run(60 * 24);
  recheckSweep(db, all()[0]!.id, Date.now());
  c.price = 1_000_000_000n;
  await runMining(c, 10);
  expect(all()[0]!.status).toBe("done");
  expect(parseTransaction(all()[0]!.transfer_raw as Hex).data).toContain(NEXT.slice(2).toLowerCase());
});
it("the address changed while the network refused the transfer: it goes to the new one", async () => {
  const { c, wallet, all } = onChain(1);
  const a = all()[0]!.address.toLowerCase();
  c.bnb.set(wallet, 10n ** 18n); c.bnb.set(a, 10n ** 16n); // BNB left from earlier collections (permanent address)
  let low = true; const real = c.answer;
  c.answer = (m, p, f) => (m === "eth_gasPrice" && low ? "0x1dcd6500" : real(m, p, f));
  await run(0.5);
  const first = all()[0]!.transfer_raw; expect(first).toBeTruthy(); expect(c.pool.size).toBe(0);
  setCollectAddress(db, "usdt_bep20", NEXT); low = false;
  await runMining(c, 10);
  expect(all()[0]!.status).toBe("done");
  expect(parseTransaction(all()[0]!.transfer_raw as Hex).data).toContain(NEXT.slice(2).toLowerCase());
});
it("a source that names an absurd gas price doesn't get the gas wallet burned", async () => {
  const { c, wallet, all } = onChain(1);
  c.bnb.set(wallet, 10n ** 18n); // 1 BNB
  const real = c.answer;
  c.answer = (m, p, f) => (m === "eth_gasPrice" ? `0x${(5_000n * 10n ** 9n).toString(16)}` : real(m, p, f));
  await runMining(c, 5);
  expect(c.bnb.get(wallet)).toBe(10n ** 18n);
  expect(all()[0]).toMatchObject({ status: "gas", gas_raw: null });
  expect(all()[0]!.error).toContain("not believable");
});

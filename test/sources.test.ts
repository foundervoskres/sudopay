import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { tokenChain } from "../src/chain/chains.js";
import { Keyring, seedPath } from "../src/chain/keys.js";
import { RpcPool } from "../src/chain/rpc.js";
import { checkPace } from "../src/chain/source-check.js";
import { countRequest, sourceStats } from "../src/chain/source-stats.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";

const WORDS = "test test test test test test test test test test test junk";
const PASSWORD = "correct horse battery";
const KEY = "0123456789abcdef0123456789abcdef";
let db: DB;
let app: FastifyInstance;
let cookies: Record<string, string>;
/** A node that answers like a BSC one; tests change what it can do. */
let node: { chainId: string; keepsSec: number; maxRange: number };
let seen: { url: string; headers: Record<string, string> }[];

const TIP = 100_000_000;
const fakeNet = (async (url: string, init: RequestInit) => {
  seen.push({ url, headers: init.headers as Record<string, string> });
  const { method, params } = JSON.parse(String(init.body)) as { method: string; params: [{ fromBlock: string; toBlock: string; topics: unknown[] }] };
  const ok = (result: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result });
  if (method === "eth_chainId") return ok(node.chainId);
  if (method === "eth_getBlockByNumber") return ok({ number: `0x${TIP.toString(16)}`, timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}` });
  if (method === "eth_getTransactionReceipt") return ok({ status: "0x1" });
  if (method === "eth_getLogs") {
    const { fromBlock, toBlock, topics } = params[0];
    if (Number(toBlock) - Number(fromBlock) + 1 > node.maxRange) return Response.json({ error: { code: -32000, message: "range too wide" } });
    if (topics.length === 3) return ok([]); // the watcher's filter by address
    return ok((TIP - Number(toBlock)) * 0.45 <= node.keepsSec ? [{ transactionHash: "0xaa" }] : []);
  }
  return new Response(null, { status: 404 });
}) as typeof fetch;

checkPace.ms = 0;
checkPace.restMs = 0;

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-sources-"));
  fs.writeFileSync(seedPath(dataDir), `${WORDS}\n`);
  app = await buildApp({ db, keyring: new Keyring(WORDS), dataDir, publicUrl: "https://pay.example.com", setupCode: "CODE" });
  const res = await app.inject({ method: "POST", url: "/api/setup", payload: { code: "CODE", username: "owner", password: PASSWORD } });
  cookies = { [SESSION_COOKIE]: res.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
  node = { chainId: "0x38", keepsSec: Infinity, maxRange: 5_000 };
  seen = [];
  vi.stubGlobal("fetch", fakeNet);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
  db.close();
});

const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url: `/api/admin${url}`, cookies, ...(payload ? { payload } : {}) });
const used = (n: "usdt_trc20" | "usdt_bep20" = "usdt_bep20") => tokenChain(db, n).endpoints.map((e) => e.name);
const add = (extra: object = {}) => call("POST", "/sources", { network: "usdt_bep20", url: `https://node.example/v3/${KEY}`, password: PASSWORD, ...extra });

describe("sources", () => {
  it("adds an own source first after the check, and never shows its key", async () => {
    expect((await add({ password: "wrong" })).statusCode).toBe(403);
    expect((await call("POST", "/sources/check", { network: "usdt_bep20", url: `https://node.example/v3/${KEY}` })).json().ok).toBe(true);
    expect(used()).toEqual(["publicnode", "sentio"]); // a check alone saves nothing
    const res = await add();
    expect(res.statusCode).toBe(200);
    expect(used()).toEqual(["node.example", "publicnode", "sentio"]);
    expect(res.json().sources[0]).toMatchObject({ name: "node.example", custom: true, on: true, address: "node.example/v3/…", key: "••••cdef", history_days: null });
    for (const body of [res.body, (await call("GET", "/sources")).body]) expect(body).not.toContain(KEY);
    expect((await add()).json().error.code).toBe("source_exists");
  });

  it("refuses another network and a source that can't read the ranges we need", async () => {
    node.chainId = "0x1";
    expect((await add()).json().error.code).toBe("source_failed");
    node = { chainId: "0x38", keepsSec: Infinity, maxRange: 500 };
    expect((await call("POST", "/sources/check", { network: "usdt_bep20", url: "https://node.example" })).json()).toMatchObject({ ok: false, checks: [{ id: "network" }, { id: "fresh" }, { id: "range", state: "fail" }] });
    expect(used()).toEqual(["publicnode", "sentio"]);
  });

  it("remembers how far back the source goes, so old blocks are asked elsewhere", async () => {
    node.keepsSec = 4 * 86_400;
    expect((await add({ first: false })).json().sources[2]).toMatchObject({ name: "node.example", history_days: 3 });
    expect(tokenChain(db, "usdt_bep20").endpoints[2]!.logDepthSec).toBe(3 * 86_400);
  });

  it("sends a TronGrid key as a header, and asks to put other keys in the address", async () => {
    node.chainId = "0x2b6653dc";
    await call("POST", "/sources/check", { network: "usdt_trc20", url: "https://api.trongrid.io", key: KEY });
    expect(seen[0]).toMatchObject({ url: "https://api.trongrid.io/jsonrpc", headers: { "TRON-PRO-API-KEY": KEY } });
    expect((await add({ key: KEY })).json().error.code).toBe("key_in_url");
    // Only the real host gets the header.
    expect((await call("POST", "/sources/check", { network: "usdt_trc20", url: "https://trongrid.io.example", key: KEY })).json().error.code).toBe("key_in_url");
  });

  it("reorders, turns off, deletes and puts everything back", async () => {
    await add();
    const save = (sources: [string, boolean][], network = "usdt_bep20") =>
      call("PUT", `/sources/${network}`, { password: PASSWORD, sources: sources.map(([name, on]) => ({ name, on })) });
    expect((await save([["sentio", true], ["node.example", true], ["publicnode", false]])).statusCode).toBe(200);
    expect(used()).toEqual(["sentio", "node.example"]);
    // One source can't confirm itself.
    expect((await save([["sentio", true], ["node.example", false], ["publicnode", false]])).json().error.code).toBe("too_few_sources");
    // A built-in one can be off, not gone; an own one left out is deleted.
    expect((await save([["sentio", true], ["node.example", true]])).json().error.code).toBe("sources_changed");
    expect((await save([["sentio", true], ["publicnode", true]])).statusCode).toBe(200);
    expect(used()).toEqual(["sentio", "publicnode"]);
    expect((await call("PUT", "/sources/usdt_bep20", { reset: true })).statusCode).toBe(403);
    expect((await call("PUT", "/sources/usdt_bep20", { reset: true, password: PASSWORD })).json().changed).toBe(false);
    expect(used()).toEqual(["publicnode", "sentio"]);
    // TRON also needs one that can send, or nothing is collected.
    node.chainId = "0x2b6653dc";
    await call("POST", "/sources", { network: "usdt_trc20", url: "https://tron.example", password: PASSWORD });
    const names = used("usdt_trc20");
    expect(names[0]).toBe("tron.example");
    expect((await save(names.map((n) => [n, n === "tron.example" || n === "sentio"]), "usdt_trc20")).json().error.code).toBe("no_sending_source");
  });

  it("keeps test and real networks apart", async () => {
    await add();
    await call("PUT", "/networks", { testnet: true });
    expect(used()).toEqual(["publicnode", "sentio"]);
    expect((await call("GET", "/sources")).json().networks.map((n: { network: string }) => n.network)).toEqual(["usdt_trc20", "usdt_bep20", "btc"]);
  });

  it("counts requests and errors for a day", async () => {
    const broken = (async () => new Response(null, { status: 429 })) as unknown as typeof fetch;
    const ep = (fetchImpl: typeof fetch) => new RpcPool([{ name: "a", url: "https://a.example", minIntervalMs: 0, statsKey: "t:a" }], { fetchImpl });
    await ep(fakeNet).call("eth_chainId", []);
    await ep(broken).call("eth_chainId", []).catch(() => {});
    expect(sourceStats("t:a")).toMatchObject({ requests: 2, errors: 1, last_error: { what: "429" } });
    expect(sourceStats("t:a", Date.now() + 25 * 3_600_000)).toEqual({ requests: 0, errors: 0, last_error: null });
    countRequest(undefined);
  });
});

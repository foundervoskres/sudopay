import { beforeEach, expect, it } from "vitest";
import { HDKey } from "@scure/bip32";
import { sha256 } from "@noble/hashes/sha2.js";
import { Keyring } from "../src/chain/keys.js";
import { setXpub } from "../src/chain/merchant-xpub.js";
import { EsploraPool } from "../src/chain/utxo-sources.js";
import { UtxoWatcher } from "../src/chain/utxo-watcher.js";
import { addressScript, type Coin } from "../src/chain/xpub.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { getSetting } from "../src/db/settings.js";
import { issueAddress } from "../src/invoices/addresses.js";
import { saveRules } from "../src/invoices/rules.js";
import { createInvoice, invoiceToApi } from "../src/invoices/service.js";
import { checkSources } from "../src/notify/reports.js";

/**
 * A source that answers every request but stopped on an old block, as litecoinspace.org did on
 * 2026-12-29 and 2026-12-30: 200 on everything, its tip hours old, 404 for whatever came after.
 */

const MIN = 60_000;
const T0 = Date.parse("2026-12-15T08:00:00Z");
const keys = new Keyring("test test test test test test test test test test test junk");
const BLOCK_MIN: Record<Coin, number> = { btc: 10, ltc: 2.5 };
interface Source { stuckAt?: number; ahead?: number; down?: boolean; lies?: boolean }

let db: DB;
let coin: Coin;
let now: number;
let sources: Record<string, Source>;
let payments: { address: string; sats: number; block: number }[];
let fake: { address: string; sats: number; block: number }[];

const hashOf = (h: number) => h.toString(16).padStart(64, "0");
const timeOf = (h: number) => T0 + (h - 100) * BLOCK_MIN[coin] * MIN;
const chainTip = () => 100 + Math.floor((now - T0) / MIN / BLOCK_MIN[coin]);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const rawTx = (t: { address: string; sats: number }) => {
  const script = Buffer.from(addressScript(coin, false, t.address), "hex");
  return Buffer.concat([u32(2), Buffer.from([1]), Buffer.alloc(36, 7), Buffer.from([0]), u32(0), Buffer.from([1]), u64(t.sats), Buffer.from([script.length]), script, u32(0)]);
};
const txid = (t: { address: string; sats: number }) => Buffer.from(sha256(sha256(rawTx(t)))).reverse().toString("hex");

const net = (async (url: string) => {
  const { hostname, pathname: path } = new URL(url);
  const s = sources[hostname]!;
  if (s.down) return new Response(null, { status: 502 });
  const tip = s.stuckAt === undefined ? chainTip() + (s.ahead ?? 0) : Math.min(s.stuckAt, chainTip());
  const known = s.lies ? [...payments, ...fake] : payments;
  const missing = new Response(null, { status: 404 });
  if (path === "/blocks/tip/height") return new Response(String(tip));
  const [, kind, id] = path.split("/");
  if (kind === "block-height") return Number(id) <= tip ? new Response(hashOf(Number(id))) : missing;
  if (kind === "block") {
    const h = parseInt(id!, 16);
    if (h > tip) return missing;
    if (!path.endsWith("/raw")) return Response.json({ timestamp: timeOf(h) / 1000 });
    const head = Buffer.alloc(80);
    Buffer.from(hashOf(h - 1), "hex").reverse().copy(head, 4);
    head.writeUInt32LE(timeOf(h) / 1000, 68);
    const txs = known.filter((t) => t.block === h);
    return new Response(Buffer.concat([head, Buffer.from([txs.length]), ...txs.map(rawTx)]) as unknown as BodyInit);
  }
  if (kind === "tx") {
    const t = known.find((x) => txid(x) === id && x.block <= tip);
    return t ? Response.json({ txid: id, status: { confirmed: true, block_height: t.block }, vout: [{ scriptpubkey: addressScript(coin, false, t.address), value: t.sats }] }) : missing;
  }
  return Response.json(kind === "address" ? [] : { "6": 2 });
}) as typeof fetch;

function start(which: Coin, list: Record<string, Source>) {
  coin = which;
  sources = list;
  saveRules(db, { enabledNetworks: [coin] });
  const key = HDKey.fromMasterSeed(Buffer.alloc(32, 5)).derive(`m/84'/${coin === "btc" ? 0 : 2}'/0'`);
  setXpub(db, coin, key.publicExtendedKey);
  db.prepare("INSERT INTO rates (asset, usd, sources, updated_at) VALUES (?, '100', '{}', ?)").run(coin.toUpperCase(), T0 + 600 * MIN);
  const make = () => new UtxoWatcher(db, coin, () => {}, new EsploraPool(Object.keys(list).map((h) => ({ name: h, base: `https://${h}`, minIntervalMs: 0 })), net));
  let w = make();
  let minute = 0;
  return {
    /** The server's loop, a pass a minute; how many outages were reported on the way. */
    async run(minutes: number): Promise<number> {
      let outages = 0;
      for (let i = 0; i < minutes; i++) {
        const was = silent();
        now = T0 + minute++ * MIN;
        await w.tick(now).catch(() => {});
        checkSources(db, T0, now);
        if (silent() && !was) outages++;
      }
      return outages;
    },
    restart: () => void (w = make()),
  };
}
const silent = () => (getSetting<string[]>(db, "silent_networks") ?? []).includes(coin);
const readTo = () => db.prepare("SELECT block FROM chain_cursors WHERE network = ?").pluck().get(coin) as number;
const invoice = () => {
  const inv = createInvoice(db, { amountCents: 5_000 }, now);
  return { id: inv.id, address: issueAddress(db, keys, inv.id, coin, now), sats: Number(db.prepare("SELECT amount_due FROM invoice_addresses WHERE invoice_id = ?").pluck().get(inv.id)) };
};
const status = (id: string) => (invoiceToApi(db, id) as { status: string }).status;

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  payments = [];
  fake = [];
  now = T0;
});

it("LTC: with the first source stuck the second is read, the payment counts and no outage is reported", async () => {
  const s = start("ltc", { a: { stuckAt: 104 }, b: {} });
  await s.run(15);
  const inv = invoice();
  payments.push({ address: inv.address, sats: inv.sats, block: chainTip() + 2 });
  expect(await s.run(45)).toBe(0);
  expect(readTo()).toBe(chainTip());
  expect(status(inv.id)).toBe("paid");
});

it("LTC: a second source that is stuck doesn't hold up the payment", async () => {
  const s = start("ltc", { a: {}, b: { stuckAt: 104 } });
  await s.run(15);
  const inv = invoice();
  payments.push({ address: inv.address, sats: inv.sats, block: chainTip() + 2 });
  expect(await s.run(45)).toBe(0);
  expect(status(inv.id)).toBe("paid");
});

it("LTC: the stuck source is used again once it catches up", async () => {
  const s = start("ltc", { a: { stuckAt: 104 }, b: {} });
  await s.run(60);
  sources.a!.stuckAt = undefined;
  await s.run(10);
  sources.b!.down = true;
  expect(await s.run(60)).toBe(0);
  expect(readTo()).toBe(chainTip());
});

it("LTC: stuck first source and a dead second one is an outage, over only when all blocks are read", async () => {
  const s = start("ltc", { a: { stuckAt: 104 }, b: {} });
  await s.run(60);
  sources.b!.down = true;
  s.restart(); // what was known about the sources is gone
  expect(await s.run(60)).toBe(1);
  expect(silent()).toBe(true);
  // The stuck one crawls on, still far behind: the network is not back.
  sources.a!.stuckAt = 130;
  await s.run(10);
  expect(silent()).toBe(true);
  sources.b!.down = false;
  await s.run(10);
  expect(silent()).toBe(false);
  expect(readTo()).toBe(chainTip());
});

it("LTC: a payment only one source knows is not confirmed while the other one is healthy", async () => {
  const s = start("ltc", { a: {}, b: { lies: true, ahead: 8 } });
  await s.run(2);
  const inv = invoice();
  fake.push({ address: inv.address, sats: inv.sats, block: chainTip() + 3 });
  await s.run(90);
  expect(status(inv.id)).not.toBe("paid");
});

it("BTC: one source with a wrong height doesn't push out the two good ones", async () => {
  const s = start("btc", { a: {}, b: {}, c: { ahead: 5000 } });
  await s.run(15);
  const inv = invoice();
  payments.push({ address: inv.address, sats: inv.sats, block: chainTip() + 1 });
  await s.run(60);
  expect(readTo()).toBe(chainTip());
  expect(status(inv.id)).toBe("paid");
});

it("BTC: with the first source stuck the payment counts by the other two", async () => {
  const s = start("btc", { a: { stuckAt: 101 }, b: {}, c: {} });
  await s.run(40);
  const inv = invoice();
  payments.push({ address: inv.address, sats: inv.sats, block: chainTip() + 1 });
  await s.run(60);
  expect(readTo()).toBe(chainTip());
  expect(status(inv.id)).toBe("paid");
});

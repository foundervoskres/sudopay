import { beforeEach, expect, it } from "vitest";
import { EsploraPool, utxoChain } from "../src/chain/utxo-sources.js";
import { UtxoWatcher } from "../src/chain/utxo-watcher.js";
import { setXpub } from "../src/chain/merchant-xpub.js";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { getSetting } from "../src/db/settings.js";
import { saveRules } from "../src/invoices/rules.js";
import { checkSources } from "../src/notify/reports.js";

const MIN = 60_000;
const T0 = Date.parse("2026-12-12T08:00:00Z");
const ZPUB = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
let db: DB;
/** Tip height per source host; null: the source is down. */
let tips: Record<string, number | null>;

const net = (async (url: string) => {
  const { host, pathname } = new URL(url);
  const tip = tips[host];
  if (tip == null) return new Response(null, { status: 502 });
  if (pathname.endsWith("/blocks/tip/height")) return new Response(String(tip));
  if (pathname.includes("/block-height/")) return new Response("aa");
  if (pathname.includes("/block/")) return Response.json({ timestamp: T0 / 1000 });
  return Response.json({ "6": 2 });
}) as typeof fetch;

/** Runs the server's loop for a while, then says whether Bitcoin is reported silent. */
async function silentAfter(minutes: number): Promise<boolean> {
  const sources = utxoChain("btc", false)!.sources.map((s) => ({ ...s, minIntervalMs: 0 }));
  const watcher = new UtxoWatcher(db, "btc", () => {}, new EsploraPool(sources, net));
  const full = { ...tips };
  tips = { "mempool.space": 100, "blockstream.info": 100, "mempool.emzy.de": 100 };
  await watcher.tick(T0); // the cursor starts at block 100
  tips = full;
  for (let m = 1; m <= minutes; m++) {
    await watcher.tick(T0 + m * MIN).catch(() => {});
    checkSources(db, T0, T0 + m * MIN);
  }
  return (getSetting<string[]>(db, "silent_networks") ?? []).includes("btc");
}

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  saveRules(db, { enabledNetworks: ["btc"] });
  setXpub(db, "btc", ZPUB);
});

it("an hour without a new block is not an outage", async () => {
  tips = { "mempool.space": 100, "blockstream.info": 100, "mempool.emzy.de": 100 };
  expect(await silentAfter(60)).toBe(false);
});

it("the backup source answering alone is not an outage", async () => {
  tips = { "mempool.space": null, "blockstream.info": 100, "mempool.emzy.de": null };
  expect(await silentAfter(60)).toBe(false);
});

it("every source down is reported", async () => {
  tips = { "mempool.space": null, "blockstream.info": null, "mempool.emzy.de": null };
  expect(await silentAfter(20)).toBe(true);
});

it("a first source stuck on an old block is reported", async () => {
  tips = { "mempool.space": 100, "blockstream.info": 103, "mempool.emzy.de": 103 };
  expect(await silentAfter(20)).toBe(true);
});

it("an invoice left open by a long outage is closed when the server comes back", async () => {
  tips = { "mempool.space": 100, "blockstream.info": 100, "mempool.emzy.de": 100 };
  await silentAfter(0); // the network was being read before the invoice was made
  db.prepare(
    `INSERT INTO invoices (id, status, amount_cents, networks, created_at, expires_at, late_until, updated_at)
     VALUES ('inv_1', 'pending', 1000, '["btc"]', ?, ?, ?, ?)`,
  ).run(T0 - 72 * 60 * MIN, T0 - 71 * 60 * MIN, T0 - 48 * 60 * MIN, T0 - 72 * 60 * MIN);
  db.prepare(
    `INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at)
     VALUES ('inv_1', 'btc', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', 0, '60000', 0, 1000, '16667', ?)`,
  ).run(T0 - 72 * 60 * MIN);
  await silentAfter(1);
  expect(db.prepare("SELECT status FROM invoices WHERE id = 'inv_1'").pluck().get()).toBe("expired");
});

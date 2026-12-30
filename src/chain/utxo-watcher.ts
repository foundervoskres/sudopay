import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { unitsToCents } from "../money/decimal.js";
import { getRate } from "../rates/rates.js";
import { getRules } from "../invoices/rules.js";
import { recomputeInvoice } from "../invoices/service.js";
import { getAml, initialAml } from "../aml/didit.js";
import { isTestnet } from "./chains.js";
import { observedUntilFor, someOf } from "./watcher.js";
import { openCheckouts } from "./open-checkouts.js";
import { ownedAddresses, ownerOf, readFrom } from "./owned.js";
import { parseBlock } from "./utxo-block.js";
import { EsploraPool, utxoChain, utxoSources, type UtxoChain } from "./utxo-sources.js";
import { addressScript, type Coin } from "./xpub.js";

/**
 * Watches BTC or LTC payments to our addresses.
 *
 * - New blocks: one raw block per request, parsed here, outputs matched against our address
 *   scripts. The cost does not depend on how many addresses we watch.
 * - Mempool: only the addresses of checkouts open right now, to show "transfer seen" at once, and
 *   of invoices whose timer runs out: the customer may have paid in time and closed the page.
 * - A payment counts after N confirmations (rules) and a second-source check by hash.
 * - The cursor keeps the last block's hash; a block whose parent differs means a reorg: step
 *   back and re-read.
 */

const MAX_BLOCKS_PER_TICK = 20;
const REORG_STEP_BACK = 6;
/** Addresses asked about in one pass, picked at random: with more pages open, each waits a few passes. */
const MEMPOOL_PER_PASS = 20;
/** A mempool payment not mined and gone from the network for this long is treated as dropped. */
const DROP_CHECK_AFTER_MS = 10 * 60_000;
/** Transactions looked up in one pass, for confirming and for dropping each: a flood of tiny outputs must not hold up the blocks. */
const LOOKUPS_PER_PASS = 20;
const INPUT_VBYTES = 68;
const FEE_REFRESH_MS = 30 * 60_000;
/** Blocks may be an hour apart, so without a new one the sources are confirmed alive this often. */
const ALIVE_MARK_MS = 5 * 60_000;
/** How often the sources' newest blocks are compared, and how long one may take to answer that. */
const COMPARE_MS = 5 * 60_000;
const COMPARE_WAIT_MS = 10_000;
/** Sources show a new block at slightly different times; from this many blocks on, one is stuck. */
const BEHIND_BLOCKS = 2;
/**
 * A newest block older than this many blocks (half an hour for LTC) means the source is stuck: a healthy
 * one hardly ever gets there. Only then its not knowing a payment is not a "no", whatever the other claims.
 */
const STUCK_BLOCKS = 12;
/** A late payment is valued at today's rate; an older one than this is not today's. */
const RATE_MAX_AGE_MS = 3 * 3_600_000;
/** A transfer that waits longer than this to be mined loses the rate it was sent at: whoever sent it could still take it back. */
const RATE_HOLD_MS = 24 * 3_600_000;
const BLOCK_SEC: Record<Coin, number> = { btc: 600, ltc: 150 };
export const DEFAULT_CONFIRMATIONS: Record<Coin, number> = { btc: 2, ltc: 6 };

interface EsploraTx {
  txid: string;
  status: { confirmed: boolean; block_height?: number };
  vin?: { prevout?: { scriptpubkey_address?: string } | null }[];
  vout: { scriptpubkey: string; value: number }[];
}

export class UtxoWatcher {
  readonly chain: UtxoChain;
  readonly pool: EsploraPool;
  private readonly mode: "mainnet" | "testnet";
  private readonly testnet: 0 | 1;
  /** How far the server's clock is ahead of the newest block, ms: addresses are dated by the first, payments by the second. */
  private ahead = 0;
  private comparedAt = 0;
  /** At the last comparison one source had a newer block than the one we read from. */
  private outrun = false;
  /** Only one of several sources answered then: nothing but the age of its blocks tells whether it is stuck. */
  private alone = false;

  constructor(
    private readonly db: DB,
    readonly coin: Coin,
    private readonly log: (m: string) => void = () => {},
    pool?: EsploraPool,
  ) {
    const chain = utxoChain(coin, isTestnet(db));
    if (!chain) throw new Error(`${coin}: no data source for this mode`);
    this.chain = chain;
    this.testnet = isTestnet(db) ? 1 : 0;
    this.mode = this.testnet ? "testnet" : "mainnet";
    this.pool = pool ?? new EsploraPool(utxoSources(db, coin, isTestnet(db)));
  }

  get network() {
    return this.coin;
  }

  async tick(now = Date.now()): Promise<{ tip: number; scannedTo: number }> {
    let cursor = this.cursor();
    if (now - this.comparedAt >= COMPARE_MS) await this.compareSources(cursor?.block ?? 0, now);
    const tip = Number(await this.pool.text("/blocks/tip/height"));
    if (!cursor) {
      // Begin at the tip, unless addresses were given out while no source answered. Blocks come unevenly: some to spare.
      const since = readFrom(this.db, this.coin, now);
      const from = since ? Math.max(1, tip - Math.ceil(((now - since) / 1000 / BLOCK_SEC[this.coin]) * 1.5) - 6) : tip;
      const hash = await this.pool.text(`/block-height/${from}`);
      const header = await this.pool.json<{ timestamp: number }>(`/block/${hash}`);
      cursor = { block: from, hash, block_time: header.timestamp * 1000 };
      this.saveCursor(from, hash, cursor.block_time, now);
      if (from === tip) return { tip, scannedTo: tip };
    }

    // By the time read up to, not by the clock: after weeks off, an invoice paid back then is still looked for.
    const scripts = this.watchedScripts(Math.min(now, cursor.block_time));
    const touched = new Set<string>();
    let blocks = 0;
    // A source that has not reached what we already read: compare them again on the next pass.
    const old = tip < cursor.block;
    if (old) this.comparedAt = 0;
    let countTo = Math.max(tip, cursor.block);
    if (cursor.block < tip - 1) {
      // Catching up: the blocks read now are old. The one before the last, because the last may not be served yet.
      const newest = await this.pool.json<{ timestamp: number }>(`/block/${await this.pool.text(`/block-height/${tip - 1}`)}`);
      this.ahead = Math.max(0, now - newest.timestamp * 1000);
    }
    while (cursor.block < tip && blocks++ < MAX_BLOCKS_PER_TICK) {
      const h: number = cursor.block + 1;
      let hash: string;
      let raw: Uint8Array;
      try {
        hash = await this.pool.text(`/block-height/${h}`);
        raw = await this.pool.bytes(`/block/${hash}/raw`);
      } catch (err) {
        if ((err as { status?: number }).status !== 404) throw err;
        // Announced but not served yet, common right after a new block. The rest of the pass goes
        // on, counting confirmations only up to what we have read; the block is read next time.
        this.log(`${this.coin}: block ${h} is not available yet`);
        countTo = cursor.block;
        break;
      }
      const block = parseBlock(raw);
      if (h === tip) this.ahead = Math.max(0, now - block.time);
      if (block.prevHash !== cursor.hash) {
        cursor = await this.stepBack(cursor.block, now, touched);
        continue;
      }
      this.db.transaction(() => {
        for (const tx of block.txs) {
          tx.outputs.forEach((o, vout) => {
            const address = scripts.get(o.script);
            if (!address) return;
            const id = this.upsert({ txid: tx.txid, vout, address, value: o.value, height: h, time: block.time }, now);
            if (id) touched.add(id);
          });
        }
        // Caught up only at the tip: until then the network counts as not read (checkSources).
        this.saveCursor(h, hash, block.time, h >= tip && this.upToDate(block.time, now) ? now : null);
      })();
      cursor = { block: h, hash, block_time: block.time };
    }
    if (cursor.block >= tip && !old && this.upToDate(cursor.block_time, now)) this.markAlive(now);

    await this.confirm(countTo, cursor.block_time, touched, now);
    try {
      await this.mempool(now, touched);
      await this.refreshFeeRate(now);
    } finally {
      // What is confirmed counts even when the mempool can't be asked.
      for (const id of new Set([...touched, ...this.openInvoiceIds(now)])) {
        recomputeInvoice(this.db, id, observedUntilFor(this.db, id, now), now);
      }
    }
    return { tip, scannedTo: cursor.block };
  }

  private upToDate(blockTime: number, now: number): boolean {
    return !this.outrun && !(this.alone && this.stuck(blockTime, now));
  }
  private stuck(blockTime: number, now: number): boolean {
    return now - blockTime > STUCK_BLOCKS * BLOCK_SEC[this.coin] * 1000;
  }

  /** No new block is not an outage: the read time moves on while the sources answer. */
  private markAlive(now: number): void {
    this.db
      .prepare("UPDATE chain_cursors SET updated_at = ? WHERE network = ? AND mode = ? AND updated_at <= ?")
      .run(now, this.coin, this.mode, now - ALIVE_MARK_MS);
  }

  /**
   * A source can answer without errors and still be stuck on an old block. Those that are behind
   * are left out until they catch up. With three or more sources two have to be ahead: one with a
   * wrong height must not push out the good ones.
   */
  private async compareSources(read: number, now: number): Promise<void> {
    this.comparedAt = now;
    const { sources, behind } = this.pool;
    if (sources.length < 2) return;
    const tips = (
      await Promise.all(sources.map(async ({ name }) => ({ name, tip: Number(await soon(this.pool.textFrom(name, "/blocks/tip/height"))) })))
    ).filter((s) => s.tip > 0);
    this.alone = tips.length === 1;
    const heights = tips.map((s) => s.tip).sort((a, b) => b - a);
    // One answer has nothing to be compared with: a stuck source is back when it has what we already read.
    const top = tips.length > 1 ? heights[sources.length > 2 ? 1 : 0]! : read;
    for (const { name, tip } of tips) {
      if (tips.length > 1 ? top - tip < BEHIND_BLOCKS : tip >= read) {
        if (behind.delete(name)) this.log(`${this.coin}: ${name} caught up at block ${tip}`);
      } else if (tips.length > 1) {
        const hash = await soon(this.pool.textFrom(name, `/block-height/${tip}`));
        const block = hash && (await soon(this.pool.jsonFrom<{ timestamp: number }>(name, `/block/${hash}`)));
        if (!behind.has(name)) this.log(`${this.coin}: ${name} is stuck at block ${tip}, others are at ${top}; not reading from it`);
        // Its block's time unknown: not old enough to be overruled.
        behind.set(name, block ? block.timestamp * 1000 : (behind.get(name) ?? now));
      }
    }
    const usable = tips.filter((s) => !behind.has(s.name));
    this.outrun = usable.length > 0 && heights[0]! - usable[0]!.tip >= BEHIND_BLOCKS;
  }

  // ---- confirmations, mempool, fee ---------------------------------------------

  /** Mined payments reach the required depth: recheck in another source, then confirm. */
  private async confirm(tip: number, chainTime: number, touched: Set<string>, now: number): Promise<void> {
    const need = getRules(this.db).confirmations[this.coin] ?? DEFAULT_CONFIRMATIONS[this.coin];
    const rows = this.db
      .prepare("SELECT id, invoice_id, address, tx_hash, output_index, amount, block_height, confirmations FROM payments WHERE network = ? AND testnet = ? AND status = 'detected' AND block_height IS NOT NULL ORDER BY usd_cents DESC, rowid")
      .all(this.coin, this.testnet) as { id: string; invoice_id: string | null; address: string; tx_hash: string; output_index: number; amount: string; block_height: number; confirmations: number }[];
    const count = this.db.prepare("UPDATE payments SET confirmations = ? WHERE id = ?");
    this.db.transaction(() => {
      for (const p of rows) {
        const confs = tip - p.block_height + 1;
        if (confs === p.confirmations) continue;
        count.run(confs, p.id);
        if (p.invoice_id) touched.add(p.invoice_id);
      }
    })();
    // Each transaction is asked about once, the rest on the next passes.
    const deep = rows.filter((p) => tip - p.block_height + 1 >= need);
    const chosen = new Set(someOf([...new Set(deep.map((p) => p.tx_hash))], LOOKUPS_PER_PASS));
    const asked = new Map<string, EsploraTx | null | undefined>();
    const revives = this.db.prepare("SELECT 1 FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id = ? AND i.status = 'expired' AND p.seen_at <= i.late_until");
    for (const p of deep) {
      if (!chosen.has(p.tx_hash)) continue;
      const confs = tip - p.block_height + 1;
      if (!(await this.recheck(p, asked, now))) continue;
      // AML screens the sender; a BTC/LTC output doesn't name one, so take the first input's address.
      if (getAml(this.db)) {
        const tx = asked.get(`aml ${p.tx_hash}`) ?? (await this.pool.json<EsploraTx>(`/tx/${p.tx_hash}`));
        asked.set(`aml ${p.tx_hash}`, tx);
        this.db.prepare("UPDATE payments SET from_address = ? WHERE id = ?").run(tx.vin?.[0]?.prevout?.scriptpubkey_address ?? null, p.id);
      }
      // Together: a stop or a failed lookup before the end of the pass must not leave a counted payment on an expired invoice.
      this.db.transaction(() => {
        this.db.prepare("UPDATE payments SET status = 'confirmed', confirmed_at = ? WHERE id = ?").run(chainTime, p.id);
        if (revives.get(p.id)) recomputeInvoice(this.db, p.invoice_id!, observedUntilFor(this.db, p.invoice_id!, now), now);
      })();
      this.log(`${this.coin}: confirmed ${p.amount} sat (tx ${p.tx_hash}:${p.output_index}, ${confs} conf.)`);
      if (p.invoice_id) touched.add(p.invoice_id);
    }
  }

  /**
   * The same output, mined at the same height, in the other sources. The block may have come from any of
   * them, and a source must not confirm itself, so all are asked. A coin with two sources (LTC) doesn't stop
   * when one is down or long stuck: the confirmations are enough then. With more, two have to agree.
   */
  private async recheck(p: { address: string; tx_hash: string; output_index: number; amount: string; block_height: number }, asked: Map<string, EsploraTx | null | undefined>, now: number): Promise<boolean> {
    const few = this.pool.sources.length < 3;
    let agree = 0;
    for (const s of this.pool.sources) {
      try {
        const key = `${s.name} ${p.tx_hash}`;
        if (!asked.has(key)) asked.set(key, await this.pool.jsonFrom<EsploraTx>(s.name, `/tx/${p.tx_hash}`).catch(() => undefined));
        const tx = asked.get(key);
        if (tx === undefined) continue; // didn't answer: try the next one
        if (!tx) {
          const stuckAt = this.pool.behind.get(s.name);
          if (stuckAt !== undefined && (!few || this.stuck(stuckAt, now))) continue; // it can't know
          return false;
        }
        const out = tx.vout[p.output_index];
        if (!(tx.status.confirmed && tx.status.block_height === p.block_height && String(out?.value) === p.amount && out?.scriptpubkey === addressScript(this.coin, this.chain.testnet, p.address))) return false;
        if (++agree === 2) return true;
      } catch {
        // try the next one
      }
    }
    if (few) return true;
    this.log(`${this.coin}: second source unavailable, ${p.tx_hash} waits`);
    return false;
  }

  /** "Transfer seen" for open checkouts; and payments that vanished from the network are dropped. */
  private async mempool(now: number, touched: Set<string>): Promise<void> {
    const rows = this.db
      .prepare(
        `WITH open AS (SELECT value AS id FROM json_each(@open))
         SELECT * FROM (
           SELECT a.address FROM invoice_addresses a JOIN invoices i ON i.id = a.invoice_id
           WHERE a.network = @coin AND i.testnet = @testnet
             AND (i.status IN ('pending', 'detected') OR i.status = 'expired' AND i.late_until > @now)
             AND (i.id IN open OR i.expires_at BETWEEN @now AND @now + 60000)
           UNION ALL SELECT address FROM deposit_addresses WHERE network = @coin AND testnet = @testnet AND id IN open)
         ORDER BY random() LIMIT ${MEMPOOL_PER_PASS}`,
      )
      .all({ open: JSON.stringify(openCheckouts(now)), coin: this.coin, testnet: this.testnet, now }) as { address: string }[];
    for (const { address } of rows) {
      const script = addressScript(this.coin, this.chain.testnet, address);
      const txs = await this.pool.json<EsploraTx[]>(`/address/${address}/txs/mempool`);
      for (const tx of txs) {
        tx.vout.forEach((o, vout) => {
          if (o.scriptpubkey !== script) return;
          const id = this.upsert({ txid: tx.txid, vout, address, value: BigInt(o.value), height: null, time: now }, now);
          if (id) touched.add(id);
        });
      }
    }
    const stale = this.db
      .prepare(
        `SELECT DISTINCT tx_hash FROM payments WHERE network = ? AND testnet = ? AND status = 'detected' AND block_height IS NULL AND seen_at < ?
         ORDER BY random() LIMIT ${LOOKUPS_PER_PASS}`,
      )
      .pluck()
      .all(this.coin, this.testnet, now - DROP_CHECK_AFTER_MS) as string[];
    for (const hash of stale) {
      const tx = await this.pool.json<EsploraTx>(`/tx/${hash}`).catch((err) => ((err as { status?: number }).status === 404 ? null : undefined));
      if (tx === undefined || tx) continue; // unknown or still there (mined ones are picked up by the block scan)
      const gone = this.db
        .prepare("UPDATE payments SET status = 'dropped' WHERE network = ? AND testnet = ? AND tx_hash = ? AND status = 'detected' AND block_height IS NULL RETURNING invoice_id")
        .pluck()
        .all(this.coin, this.testnet, hash) as (string | null)[];
      this.log(`${this.coin}: ${hash} left the mempool unmined, dropped`);
      for (const id of gone) if (id) touched.add(id);
    }
  }

  /** Fee for spending one input later, for the network fee shown to customers. */
  private async refreshFeeRate(now: number): Promise<void> {
    const rates = () => getSetting<Partial<Record<Coin, { satPerVb: number; at: number }>>>(this.db, "utxo_fee_rates") ?? {};
    if (now - (rates()[this.coin]?.at ?? 0) < FEE_REFRESH_MS) return;
    try {
      // Esplora: /fee-estimates by target blocks; mempool forks without it: /v1/fees/recommended.
      let satPerVb: number | undefined;
      try {
        const est = await this.pool.json<Record<string, number>>("/fee-estimates");
        satPerVb = est["6"] ?? est["3"] ?? est["1"];
      } catch (err) {
        if ((err as { status?: number }).status !== 404) throw err;
        satPerVb = (await this.pool.json<{ hourFee?: number }>("/v1/fees/recommended")).hourFee;
      }
      if (!satPerVb) return;
      // Read again: the other coin may have saved its rate while we waited.
      setSetting(this.db, "utxo_fee_rates", { ...rates(), [this.coin]: { satPerVb, at: now } });
    } catch (err) {
      this.log(`${this.coin}: fee estimate failed: ${(err as Error).message}`);
    }
  }

  // ---- storage ------------------------------------------------------------------

  private upsert(t: { txid: string; vout: number; address: string; value: bigint; height: number | null; time: number }, now: number): string | null {
    const id = `${this.coin}:${t.txid}:${t.vout}`;
    const addr = ownerOf(this.db, this.coin, t.address, t.time + (t.height === null ? 0 : this.ahead));
    const existing = this.db.prepare("SELECT status, block_height, seen_at, usd_cents FROM payments WHERE id = ?").get(id) as
      | { status: string; block_height: number | null; seen_at: number; usd_cents: number }
      | undefined;
    if (!existing) {
      // In time: the rate fixed when the customer picked the network. Late, or a deposit: today's rate.
      const inTime = addr?.rate && t.time <= addr.expires_at!;
      const rate = inTime ? addr.rate : getRate(this.db, this.coin === "btc" ? "BTC" : "LTC", RATE_MAX_AGE_MS, now);
      // Never value money at zero or at an old rate: stop here, the block is read again once a rate is in.
      if (!rate) throw new Error(`${this.coin}: no exchange rate yet`);
      if (unitsToCents(t.value, rate, 8) < 1) return null; // dust: nothing to count, only work for the server
      this.db
        .prepare(
          `INSERT INTO payments (id, invoice_id, deposit_id, network, address, from_address, tx_hash, output_index, amount, usd_cents,
             status, seen_at, block_height, confirmations, confirmed_at, created_at, aml, testnet)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'detected', ?, ?, 0, NULL, ?, ?, ?)`,
        )
        .run(id, addr?.invoice_id ?? null, addr?.deposit_id ?? null, this.coin, t.address, t.txid, t.vout, t.value.toString(), unitsToCents(t.value, rate, 8), t.time, t.height, now, initialAml(this.db), this.testnet);
      this.log(`${this.coin}: seen ${t.value} sat to ${t.address} (tx ${t.txid}${t.height ? `, block ${t.height}` : ", mempool"})`);
      return addr?.invoice_id ?? null;
    }
    if (t.height !== null && existing.block_height !== t.height && existing.status !== "confirmed") {
      let cents = existing.usd_cents;
      if (t.time - existing.seen_at > RATE_HOLD_MS) {
        const rate = getRate(this.db, this.coin === "btc" ? "BTC" : "LTC", RATE_MAX_AGE_MS, now);
        if (!rate) throw new Error(`${this.coin}: no exchange rate yet`);
        cents = Math.min(cents, unitsToCents(t.value, rate, 8));
      }
      this.db
        .prepare("UPDATE payments SET block_height = ?, status = 'detected', seen_at = MIN(seen_at, ?), usd_cents = ? WHERE id = ?")
        .run(t.height, t.time, cents, id);
      return addr?.invoice_id ?? null;
    }
    return null;
  }

  /** Reorg: forget the last blocks and read them again. */
  private async stepBack(from: number, now: number, touched: Set<string>): Promise<{ block: number; hash: string; block_time: number }> {
    const to = from - REORG_STEP_BACK;
    this.log(`${this.coin}: chain reorganized at ${from}, re-reading from ${to + 1}`);
    const rows = this.db
      .prepare("SELECT id, invoice_id FROM payments WHERE network = ? AND testnet = ? AND block_height > ? AND status IN ('detected', 'confirmed')")
      .all(this.coin, this.testnet, to) as { id: string; invoice_id: string | null }[];
    for (const r of rows) {
      this.db.prepare("UPDATE payments SET status = 'detected', block_height = NULL, confirmations = 0, confirmed_at = NULL WHERE id = ?").run(r.id);
      if (r.invoice_id) touched.add(r.invoice_id);
    }
    const hash = await this.pool.text(`/block-height/${to}`);
    const header = await this.pool.json<{ timestamp: number }>(`/block/${hash}`);
    this.saveCursor(to, hash, header.timestamp * 1000, null);
    return { block: to, hash, block_time: header.timestamp * 1000 };
  }

  private cursor(): { block: number; hash: string; block_time: number } | undefined {
    const r = this.db
      .prepare("SELECT block, block_hash AS hash, block_time FROM chain_cursors WHERE network = ? AND mode = ?")
      .get(this.coin, this.mode) as { block: number; hash: string | null; block_time: number } | undefined;
    return r?.hash ? { block: r.block, hash: r.hash, block_time: r.block_time } : undefined;
  }

  /** `readAt`: when everything up to the tip was read; null while still catching up. */
  private saveCursor(block: number, hash: string, blockTime: number, readAt: number | null): void {
    this.db
      .prepare(
        `INSERT INTO chain_cursors (network, mode, block, block_hash, block_time, updated_at) VALUES (?, ?, ?, ?, ?, COALESCE(?, 0))
         ON CONFLICT(network, mode) DO UPDATE SET block = excluded.block, block_hash = excluded.block_hash,
           block_time = excluded.block_time, updated_at = MAX(updated_at, excluded.updated_at)`,
      )
      .run(this.coin, this.mode, block, hash, blockTime, readAt);
  }

  private watchedScripts(now: number): Map<string, string> {
    const map = new Map<string, string>();
    for (const address of ownedAddresses(this.db, this.coin, now, this.testnet)) {
      try {
        map.set(addressScript(this.coin, this.chain.testnet, address), address);
      } catch {
        // an address of the other mode (testnet/mainnet): not watched here
      }
    }
    return map;
  }

  /** An open invoice stays here until it is closed, however long the server was off. */
  private openInvoiceIds(now: number): string[] {
    return (this.db
      .prepare(
        `SELECT DISTINCT i.id FROM invoices i JOIN invoice_addresses a ON a.invoice_id = i.id
         WHERE a.network = ? AND (i.status IN ('pending', 'detected') OR i.status = 'expired' AND i.late_until > ?
           AND EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.id))`,
      )
      .all(this.coin, now - 3_600_000) as { id: string }[]).map((r) => r.id);
  }
}

/** The answer, or null on an error or when it takes too long: a backup that hangs must not hold up the reading. */
async function soon<T>(p: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), COMPARE_WAIT_MS)));
  return Promise.race([p.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** Cost of spending one received input later, in coin; null until the first estimate. */
export function utxoInputCost(db: DB, coin: Coin): string | null {
  const r = getSetting<Partial<Record<Coin, { satPerVb: number }>>>(db, "utxo_fee_rates")?.[coin];
  if (!r) return null;
  const sats = Math.ceil(r.satPerVb * INPUT_VBYTES);
  return (sats / 1e8).toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

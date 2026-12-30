import type { DB } from "../db/index.js";
import { unitsToCents } from "../money/decimal.js";
import { recomputeInvoice } from "../invoices/service.js";
import { isTestnet, tokenChain, type TokenChain } from "./chains.js";
import { tronAddressFromEvmBytes, tronToEvmBytes } from "./keys.js";
import { RpcPool, type Endpoint } from "./rpc.js";
import { getSetting, setSetting } from "../db/settings.js";
import { notify } from "../notify/telegram.js";
import { chainGap } from "../notify/messages.js";
import { initialAml } from "../aml/didit.js";
import { getAddress } from "viem";
import { ownedAddresses, ownerOf, readFrom } from "./owned.js";
import { openCheckouts } from "./open-checkouts.js";

/**
 * Watches USDT transfers to our addresses on one network (TRON or BSC) via eth_getLogs.
 *
 * - Money is credited only from finalized blocks. The cursor moves only after a range is
 *   fully processed, so a restart neither loses nor double-counts anything.
 * - Blocks after the finalized head are scanned too, to show "transfer seen" quickly; those
 *   payments stay `detected` until a finalized scan confirms them, or are dropped if it doesn't.
 * - Before a payment is confirmed, the transaction is rechecked in a second source by hash.
 * - An empty answer may come from a node that lags behind the one that named the finalized block.
 *   So every pass reads the last minutes again, and a seen payment is dropped only by its receipt.
 */

export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const REREAD_SEC = 5 * 60;
/**
 * Transactions checked in the second source per range, biggest first. The rest are kept as `detected` and looked up on
 * the next passes, as many at a time: a flood of tiny transfers must not hold up everyone else's payments.
 */
const CHECKS_PER_PASS = 20;

interface Log {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  blockTimestamp?: string;
  transactionHash: string;
  logIndex: string;
  removed?: boolean;
}

interface Block {
  number: string;
  timestamp: string;
  hash: string;
}

interface Receipt {
  status: string;
  blockNumber: string;
  logs: Log[];
}

export interface Transfer {
  txHash: string;
  logIndex: number;
  from: string;
  to: string;
  amount: bigint;
  block: number;
  time: number;
  /** Who it was read from: the second-source check asks another one. */
  source?: string;
}

/** A payment already in the database. */
interface SeenPayment {
  id: string;
  invoice_id: string | null;
  address: string;
  from_address: string | null;
  tx_hash: string;
  output_index: number;
  amount: string;
  seen_at: number;
}

export interface TickResult {
  finalized: number;
  scannedTo: number;
  confirmed: number;
  detected: number;
  dropped: number;
}

export class TokenWatcher {
  readonly chain: TokenChain;
  readonly pool: RpcPool;
  private readonly mode: "mainnet" | "testnet";
  private readonly testnet: 0 | 1;
  private passBegan = 0;
  /** How far the server's clock runs ahead of the chain, ms: addresses are dated by the first, payments by the second. */
  private ahead = 0;

  constructor(
    private readonly db: DB,
    network: TokenChain["network"],
    private readonly log: (m: string) => void = () => {},
    pool?: RpcPool,
  ) {
    this.chain = tokenChain(db, network);
    this.testnet = isTestnet(db) ? 1 : 0;
    this.mode = this.testnet ? "testnet" : "mainnet";
    this.pool = pool ?? new RpcPool(this.chain.endpoints, { log });
  }

  /** One pass: finalized range (credits money), then the unfinalized tail (shows "seen"). */
  async tick(now = Date.now()): Promise<TickResult> {
    const head = await this.block("finalized");
    const finalized = Number(head.number);
    this.passBegan = Date.now();
    this.ahead = Math.max(0, now - Number(head.timestamp) * 1000);
    let cursor = this.cursor();
    if (!cursor) {
      // First start on this network: begin at the current head, unless addresses were given out while no source answered.
      const at = Number(head.timestamp) * 1000;
      const since = readFrom(this.db, this.chain.network, now);
      const block = since && since < at ? Math.max(1, finalized - Math.ceil((at - since) / 1000 / this.chain.blockTimeSec)) : finalized;
      cursor = { block, block_time: block === finalized ? at : await this.blockTime(block) };
      this.saveCursor(cursor.block, cursor.block_time, now);
      if (block === finalized) return { finalized, scannedTo: finalized, confirmed: 0, detected: 0, dropped: 0 };
    }

    // By the time read up to, not by the clock: after weeks off, an invoice paid back then is still looked for.
    const watched = this.watchedAddresses(Math.min(now, cursor.block_time));
    let confirmed = 0;
    let dropped = 0;
    let scannedTo = cursor.block;

    const headTime = Number(head.timestamp) * 1000;
    let reread = Math.ceil(REREAD_SEC / this.chain.blockTimeSec); // once a pass, not for every range
    while (scannedTo < finalized) {
      // Only sources that still keep logs this old. If none does (the server was off longer
      // than they keep history), skip ahead and tell the merchant which invoices to check.
      const age = headTime - cursor.block_time;
      const keeps = (e: Endpoint) => !e.logDepthSec || e.logDepthSec * 1000 >= age;
      if (watched.size && !this.pool.endpoints.some(keeps)) {
        const depth = Math.max(...this.pool.endpoints.map((e) => e.logDepthSec ?? 0));
        const jump = Math.max(scannedTo + 1, finalized - Math.floor(depth / this.chain.blockTimeSec) + 100);
        const jumpTime = await this.blockTime(jump);
        this.recordGap(cursor.block_time, jumpTime, now);
        this.saveCursor(jump, jumpTime, now);
        cursor = { block: jump, block_time: jumpTime };
        scannedTo = jump;
        continue;
      }
      const from = Math.max(1, scannedTo + 1 - reread);
      reread = 0;
      const to = Math.min(finalized, from + this.chain.logRange - 1);
      const transfers = watched.size ? await this.transfers(from, to, watched, keeps) : [];
      const receipts = new Map<string, Receipt>(); // one transaction can hold thousands of transfers
      const later = new Set<Transfer>();
      for (const t of transfers.filter((x) => !this.isConfirmed(x)).sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0))) {
        if (receipts.has(t.txHash) || receipts.size < CHECKS_PER_PASS) await this.recheck(t, receipts);
        else later.add(t);
      }
      const { found, gone } = await this.missing(transfers, to);
      const toTime = to === finalized ? Number(head.timestamp) * 1000 : await this.blockTime(to);
      this.db.transaction(() => {
        const ids = new Set<string>();
        for (const t of [...transfers, ...found]) {
          if (this.isConfirmed(t)) continue;
          const id = this.upsertPayment(t, later.has(t) ? "unchecked" : "confirmed", now);
          if (id) ids.add(id);
          if (!later.has(t)) confirmed++;
        }
        // A `detected` payment the finalized chain does not contain was replaced or dropped.
        for (const g of gone) {
          this.db.prepare("UPDATE payments SET status = 'dropped' WHERE id = ?").run(g.id);
          if (g.invoice_id) ids.add(g.invoice_id);
          dropped++;
        }
        this.saveCursor(to, toTime, now);
        this.recompute(ids, now);
      })();
      scannedTo = to;
      cursor = { block: to, block_time: toTime };
    }

    // Unfinalized tail: only worth it while someone may be paying right now.
    let detected = 0;
    if (watched.size && this.someonePaying(now)) {
      const latest = Number(await this.rpc<string>("eth_blockNumber", []));
      if (latest > finalized) {
        const from = Math.max(finalized + 1, latest - this.chain.logRange + 1);
        const transfers = await this.transfers(from, latest, watched);
        const touched = this.db.transaction(() => {
          const ids = new Set<string>();
          for (const t of transfers) {
            const id = this.upsertPayment(t, "detected", now);
            if (id) ids.add(id);
            detected++;
          }
          return ids;
        })();
        this.recompute(touched, now);
      }
    }

    // Deadlines move with chain time even when nothing arrives.
    this.recompute(this.openInvoiceIds(now), now);
    return { finalized, scannedTo, confirmed, detected, dropped };
  }

  /** Chain time up to which this network is fully read, ms. */
  observedUntil(): number | null {
    return this.cursor()?.block_time ?? null;
  }

  // ---- reading ----------------------------------------------------------------

  async transfers(from: number, to: number, watched: Map<string, string>, only?: (e: Endpoint) => boolean): Promise<Transfer[]> {
    const hexes = [...watched.keys()];
    const out: Transfer[] = [];
    const size = this.chain.addressChunk ?? 1_000;
    for (let i = 0; i < hexes.length; i += size) {
      const chunk = hexes.slice(i, i + size).map((h) => `0x${h.slice(2).padStart(64, "0")}`);
      for (const l of await this.logs(from, to, chunk, only)) {
        const t = this.parse(l, watched);
        if (t) out.push(t);
      }
    }
    // Logs without a timestamp (some sources omit it) get their block's time.
    for (const t of out) if (!t.time) t.time = await this.blockTime(t.block);
    return out;
  }

  /** Sources refuse a range with too many logs (20,000 at publicnode): read it in halves, or one flood stops the network. */
  private async logs(from: number, to: number, addresses: string[], only?: (e: Endpoint) => boolean): Promise<(Log & { source: string })[]> {
    const filter = { address: this.chain.token, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [TRANSFER_TOPIC, null, addresses] };
    try {
      const { result, source } = await this.pool.call<Log[]>("eth_getLogs", [filter], { only });
      return result.map((l) => ({ ...l, source }));
    } catch (err) {
      if (from >= to || !/max results|response size|more than \d+ (results|logs)/i.test((err as Error).message)) throw err;
      const middle = Math.floor((from + to) / 2);
      return [...(await this.logs(from, middle, addresses, only)), ...(await this.logs(middle + 1, to, addresses, only))];
    }
  }

  private parse(l: Log & { source: string }, watched: Map<string, string>): Transfer | null {
    if (l.removed) return null;
    if (l.address.toLowerCase() !== this.chain.token) return null;
    if (l.topics.length !== 3 || l.topics[0]!.toLowerCase() !== TRANSFER_TOPIC) return null;
    const toHex = `0x${l.topics[2]!.slice(-40).toLowerCase()}`;
    const to = watched.get(toHex);
    if (!to) return null;
    const amount = BigInt(l.data === "0x" ? 0 : l.data);
    if (unitsToCents(amount, "1", this.chain.decimals) < 1) return null; // dust: nothing to count, only work for the server
    return {
      txHash: this.storedHash(l.transactionHash),
      logIndex: Number(l.logIndex),
      from: this.formatAddress(`0x${l.topics[1]!.slice(-40)}`),
      to,
      amount,
      block: Number(l.blockNumber),
      time: l.blockTimestamp ? Number(l.blockTimestamp) * 1000 : 0,
      source: l.source,
    };
  }

  /**
   * Second-source check: the transaction must exist, have succeeded, and carry the same
   * transfer. Throws when it can't be confirmed, so the cursor does not move and the range
   * is retried. With a single configured source there is nothing to compare against.
   */
  async recheck(t: Transfer, receipts = new Map<string, Receipt>()): Promise<void> {
    if (this.pool.endpoints.length < 2) return;
    let receipt: Receipt | null = receipts.get(t.txHash) ?? null;
    // Not the one the transfer was read from. A spare source confirms itself only when no other answers.
    const [first] = this.pool.endpoints;
    const others = this.pool.endpoints.filter((e) => e.name !== t.source);
    const spare = this.pool.endpoints.filter((e) => e.name === t.source && e !== first);
    let unknown = false; // another source answered that there is no such transaction
    for (const ep of receipt ? [] : [...others, ...spare]) {
      if (unknown && spare.includes(ep)) break;
      try {
        receipt = await this.pool.callSource<Receipt | null>(ep.name, "eth_getTransactionReceipt", [this.rpcHash(t.txHash)]);
        if (receipt) break;
        // Older than what it keeps: that it doesn't know the transaction says nothing (as in lookUp()).
        if (!ep.logDepthSec || Date.now() - t.time <= ep.logDepthSec * 1000) unknown = true;
      } catch {
        // try the next one
      }
    }
    if (!receipt || !this.carries(receipt, t)) throw new Error(`${this.chain.network}: transfer ${t.txHash}:${t.logIndex} not confirmed by a second source`);
    receipts.set(t.txHash, receipt);
  }

  /** Payments seen before that the finalized logs up to `to` should contain and don't. */
  private async missing(transfers: Transfer[], to: number): Promise<{ found: Transfer[]; gone: SeenPayment[] }> {
    const here = new Set(transfers.map((t) => this.paymentId(t)));
    const rows = this.db
      .prepare(
        `SELECT id, invoice_id, address, from_address, tx_hash, output_index, amount, seen_at FROM payments
         WHERE network = ? AND testnet = ? AND status = 'detected' AND block_height IS NOT NULL AND block_height <= ?
         ORDER BY usd_cents DESC`,
      )
      .all(this.chain.network, this.testnet, to) as SeenPayment[];
    const found: Transfer[] = [];
    const gone: SeenPayment[] = [];
    for (const p of someOf(rows.filter((r) => !here.has(r.id)), CHECKS_PER_PASS)) {
      const t = await this.lookUp(p, to);
      if (t === "gone") gone.push(p);
      else if (t) found.push(t); // otherwise unclear: asked again on the next pass
    }
    return { found, gone };
  }

  /**
   * The transfer by its receipt. "gone": two sources don't know it, or say it failed. null: can't tell yet.
   * Two have to agree on a payment as well: it may have been read from any of them, and a source must not confirm
   * itself. One is enough only when no other answers, as in recheck().
   */
  private async lookUp(p: SeenPayment, finalized: number): Promise<Transfer | "gone" | null> {
    const [first, ...others] = this.pool.endpoints;
    const enough = Math.min(2, this.pool.endpoints.length);
    let against = 0;
    let seen: Transfer | null = null;
    let seenBy = 0;
    for (const ep of [...others, first!]) {
      let r: Receipt | null;
      try {
        r = await this.pool.callSource<Receipt | null>(ep.name, "eth_getTransactionReceipt", [this.rpcHash(p.tx_hash)]);
      } catch {
        continue;
      }
      // Older than what this source keeps: that it doesn't know the transaction says nothing.
      if (!r && ep.logDepthSec && Date.now() - p.seen_at > ep.logDepthSec * 1000) continue;
      const t: Transfer | null = r && {
        txHash: p.tx_hash,
        logIndex: p.output_index,
        from: p.from_address ?? "",
        to: p.address,
        amount: BigInt(p.amount),
        block: Number(r.blockNumber),
        time: p.seen_at,
      };
      if (!r || !t || !this.carries(r, t)) {
        against++;
        continue;
      }
      if (t.block > finalized) return null;
      seen = t;
      if (++seenBy === enough) return t;
      // Known to the first source only: the second one has to see it too.
      if (ep === first) return null;
    }
    // One still has it: not dropped, asked again.
    if (against) return !seen && against >= enough ? "gone" : null;
    return seen;
  }

  /** The transaction succeeded and holds this very transfer. */
  private carries(receipt: Receipt, t: Transfer): boolean {
    return (
      Number(receipt.status) === 1 &&
      receipt.logs.some(
        (l) =>
          l.address.toLowerCase() === this.chain.token &&
          Number(l.logIndex) === t.logIndex &&
          l.topics[0]?.toLowerCase() === TRANSFER_TOPIC &&
          `0x${l.topics[2]?.slice(-40).toLowerCase()}` === this.toHex(t.to) &&
          BigInt(l.data) === t.amount,
      )
    );
  }

  private async block(tag: string): Promise<Block> {
    const b = await this.rpc<Block | null>("eth_getBlockByNumber", [tag, false]);
    if (!b) throw new Error(`${this.chain.network}: no ${tag} block`);
    return b;
  }

  private async blockTime(n: number): Promise<number> {
    return Number((await this.block(`0x${n.toString(16)}`)).timestamp) * 1000;
  }

  private async rpc<T>(method: string, params: unknown[]): Promise<T> {
    return (await this.pool.call<T>(method, params)).result;
  }

  // ---- storage ----------------------------------------------------------------

  /** A period no source could read: shown among the notices with the invoices to check by hand. */
  private recordGap(fromTime: number, toTime: number, now: number): void {
    const invoices = (this.db
      .prepare(
        `SELECT DISTINCT i.id FROM invoices i JOIN invoice_addresses a ON a.invoice_id = i.id
         WHERE a.network = ? AND i.testnet = ? AND a.created_at <= ? AND i.late_until >= ?`,
      )
      .all(this.chain.network, this.testnet, toTime, fromTime) as { id: string }[]).map((r) => r.id);
    const gaps = getSetting<ChainGap[]>(this.db, "chain_gaps") ?? [];
    gaps.push({ network: this.chain.network, from: fromTime, to: toTime, invoices, at: now });
    setSetting(this.db, "chain_gaps", gaps);
    const hours = Math.round((toTime - fromTime) / 3_600_000);
    this.log(`${this.chain.network}: no source keeps logs that old, skipped ${hours} h; check ${invoices.length} invoice(s) by hand`);
    notify(this.db, chainGap, { network: this.chain.network, hours, invoices: invoices.length });
  }

  private cursor(): { block: number; block_time: number } | undefined {
    return this.db
      .prepare("SELECT block, block_time FROM chain_cursors WHERE network = ? AND mode = ?")
      .get(this.chain.network, this.mode) as { block: number; block_time: number } | undefined;
  }

  private saveCursor(block: number, blockTime: number, now: number): void {
    this.db
      .prepare(
        `INSERT INTO chain_cursors (network, mode, block, block_time, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(network, mode) DO UPDATE SET block = excluded.block, block_time = excluded.block_time,
           updated_at = excluded.updated_at`,
      )
      .run(this.chain.network, this.mode, block, blockTime, now);
  }

  /** 0x-hex (lowercase) -> address as we store it. */
  watchedAddresses(now: number): Map<string, string> {
    return new Map(ownedAddresses(this.db, this.chain.network, now, this.testnet).map((a) => [this.toHex(a), a]));
  }

  /** An unpaid invoice, or a customer looking at their top-up page. */
  private someonePaying(now: number): boolean {
    return this.openInvoiceIds(now, true).size > 0 || openCheckouts(now).some((id) => id.startsWith("dep_"));
  }

  /**
   * Invoices to judge on every pass. An expired one is done soon after its late window; an open one
   * stays until it is closed, however long the server was off. `payable`: can still be paid.
   * An expired one without a payment can't change until one arrives, and that recomputes it.
   */
  private openInvoiceIds(now: number, payable = false): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.id FROM invoices i JOIN invoice_addresses a ON a.invoice_id = i.id
         WHERE a.network = ? AND (i.status IN ('pending', 'detected', 'expired') AND i.late_until > ? OR i.status IN ('pending', 'detected') AND NOT ?)
           AND (? OR i.status <> 'expired' OR EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.id))${payable ? " LIMIT 1" : ""}`,
      )
      .all(this.chain.network, now - 3_600_000, Number(payable), Number(payable)) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  private paymentId(t: Transfer): string {
    return `${this.chain.network}:${t.txHash}:${t.logIndex}`;
  }

  private isConfirmed(t: Transfer): boolean {
    return this.db.prepare("SELECT status FROM payments WHERE id = ?").pluck().get(this.paymentId(t)) === "confirmed";
  }

  /**
   * Inserts or upgrades a payment. Returns the invoice it belongs to, if any. `unchecked`: read from a final block, the
   * second source is still to be asked. Kept as `detected`, with what the final block says.
   */
  private upsertPayment(t: Transfer, read: "detected" | "unchecked" | "confirmed", now: number): string | null {
    const status = read === "confirmed" ? "confirmed" : "detected";
    const id = this.paymentId(t);
    const owner = ownerOf(this.db, this.chain.network, t.to, t.time + this.ahead);
    const usdCents = unitsToCents(t.amount, "1", this.chain.decimals);
    const existing = this.db.prepare("SELECT status FROM payments WHERE id = ?").get(id) as { status: string } | undefined;
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO payments (id, invoice_id, deposit_id, network, address, from_address, tx_hash, output_index, amount, usd_cents,
             status, seen_at, block_height, confirmations, confirmed_at, created_at, aml, testnet)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          owner?.invoice_id ?? null,
          owner?.deposit_id ?? null,
          this.chain.network,
          t.to,
          t.from,
          t.txHash,
          t.logIndex,
          t.amount.toString(),
          usdCents,
          status,
          t.time,
          t.block,
          status === "confirmed" ? 1 : 0,
          status === "confirmed" ? t.time : null,
          now + Date.now() - this.passBegan, // when it was written, not when the pass began: a collection may have started in between
          initialAml(this.db),
          this.testnet,
        );
      this.log(`${this.chain.network}: ${status} ${t.amount} to ${t.to} (tx ${t.txHash})`);
    } else if (read !== "detected" && existing.status !== "confirmed") {
      // Everything the final block says, not only the status: the unfinalized transfer came from one source
      // and one fork, and the final one under the same id may carry another amount, recipient or sender.
      this.db
        .prepare(
          `UPDATE payments SET status = ?, confirmations = ?, confirmed_at = ?, block_height = ?, seen_at = MIN(seen_at, ?),
             aml = CASE WHEN from_address IS ? THEN aml ELSE ? END,
             invoice_id = ?, deposit_id = ?, address = ?, from_address = ?, amount = ?, usd_cents = ? WHERE id = ?`,
        )
        .run(status, status === "confirmed" ? 1 : 0, status === "confirmed" ? t.time : null, t.block, t.time, t.from, initialAml(this.db), owner?.invoice_id ?? null, owner?.deposit_id ?? null, t.to, t.from, t.amount.toString(), usdCents, id);
      if (status === "confirmed") this.log(`${this.chain.network}: confirmed ${t.amount} to ${t.to} (tx ${t.txHash})`);
    } else {
      return null;
    }
    return owner?.invoice_id ?? null;
  }

  private recompute(ids: Set<string>, now: number): void {
    for (const id of ids) recomputeInvoice(this.db, id, observedUntilFor(this.db, id, now), now);
  }

  // ---- addresses --------------------------------------------------------------

  private toHex(address: string): string {
    return this.chain.family === "tron"
      ? `0x${Buffer.from(tronToEvmBytes(address)).toString("hex")}`
      : address.toLowerCase();
  }

  /** TRON tx ids are shown without 0x (as explorers do), EVM hashes with it. */
  private storedHash(h: string): string {
    const bare = h.toLowerCase().replace(/^0x/, "");
    return this.chain.family === "tron" ? bare : `0x${bare}`;
  }

  private rpcHash(h: string): string {
    return h.startsWith("0x") ? h : `0x${h}`;
  }

  private formatAddress(hex: string): string {
    return this.chain.family === "tron" ? tronAddressFromEvmBytes(Buffer.from(hex.slice(2), "hex")) : getAddress(hex);
  }
}

/**
 * At most `max` of rows sorted by value: half are the biggest, half are picked at random, so rows that can't be
 * settled now don't keep the others waiting.
 */
export function someOf<T>(rows: T[], max: number): T[] {
  if (rows.length <= max) return rows;
  const picked = rows.slice(0, max / 2);
  const rest = rows.slice(max / 2);
  while (picked.length < max) picked.push(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]!);
  return picked;
}

/**
 * Chain time an invoice can be judged by: the slowest of the networks it has addresses on, in its own mode.
 * An invoice without addresses can't receive money, so the server clock is fine for it. So it is for a
 * test invoice once the shop takes real money: nobody reads the test networks then.
 */
export function observedUntilFor(db: DB, invoiceId: string, now: number): number {
  const testnet = db.prepare("SELECT testnet FROM invoices WHERE id = ?").pluck().get(invoiceId) === 1;
  if (testnet && !isTestnet(db)) return now;
  const row = db
    .prepare(
      `SELECT MIN(c.block_time) AS t, COUNT(c.block_time) AS seen, COUNT(a.network) AS n FROM invoice_addresses a
       LEFT JOIN chain_cursors c ON c.network = a.network AND c.mode = ?
       WHERE a.invoice_id = ?`,
    )
    .get(testnet ? "testnet" : "mainnet", invoiceId) as { t: number | null; seen: number; n: number };
  if (row.n === 0) return now;
  // A network not read yet holds the whole invoice: nothing is known about it.
  if (row.seen < row.n) return 0;
  return row.t ?? 0;
}

export interface ChainGap {
  network: string;
  /** The period nobody read, ms. */
  from: number;
  to: number;
  invoices: string[];
  at: number;
}


import { encodeFunctionData, keccak256, parseTransaction, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { DB } from "../db/index.js";
import { fromUnits, unitsToCents } from "../money/decimal.js";
import { isTestnet, tokenChain } from "../chain/chains.js";
import type { Keyring } from "../chain/keys.js";
import { RpcPool } from "../chain/rpc.js";
import { getRules, sweepThresholdCents } from "../invoices/rules.js";
import { notify } from "../notify/telegram.js";
import { sweepReview } from "../notify/messages.js";
import {
  createSweep,
  getCollectAddress,
  hasOpenSweep,
  noteBelowThreshold,
  noteSweepError,
  openSweeps,
  sweepCandidates,
  toCurrentAddress,
  updateSweep,
  type SweepRow,
  patient,
} from "./common.js";

/**
 * USDT collection on BSC:
 *   1. the gas wallet tops the receiving address up with exactly the BNB the transfer needs;
 *   2. the receiving address sends all its USDT to the merchant's address.
 * Each transaction is signed, stored, and only then broadcast. A retry re-broadcasts the
 * stored bytes. They are signed again only when they can't be mined any more: the network refuses
 * them (same nonce, so only one of the two can pass) or another transaction took their nonce.
 * An unclear outcome goes to `review`, not to a blind retry.
 */

const ERC20_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

const GAS_TOPUP_LIMIT = 21_000n;
const TRANSFER_GAS_FALLBACK = 100_000n;
const REBROADCAST_AFTER_MS = 3 * 60_000;
const REVIEW_AFTER_MS = 30 * 60_000;
/** Resends further apart than this mean the connection was gone in between. */
const RESEND_GAP_MS = 10 * 60_000;
/** BNB Chain asks for far less. A source that names more is wrong, and paying it would only burn the gas wallet. */
const MAX_GAS_PRICE = 20_000_000_000n;
/** The network won't take these bytes as they are, now or later. */
const REFUSED = /underpriced|insufficient funds|gas price|fee too low/i;

interface Receipt {
  status: string;
  gasUsed: string;
  effectiveGasPrice?: string;
}

export class EvmSweeper {
  private readonly chain;
  /** Kept for the sweeper's life: the mode may be switched in the middle of a round. */
  private readonly testnet: boolean;
  readonly pool: RpcPool;
  private readonly chainId: number;
  /** Per sweep: when the current run of resends began and the last one of it. */
  private readonly resends = new Map<string, { since: number; last: number }>();

  constructor(
    private readonly db: DB,
    private readonly keyring: Keyring,
    private readonly log: (m: string) => void = () => {},
    pool?: RpcPool,
  ) {
    this.chain = tokenChain(db, "usdt_bep20");
    this.pool = pool ?? new RpcPool(this.chain.endpoints, { log });
    this.testnet = isTestnet(db);
    this.chainId = this.testnet ? 97 : 56;
  }

  /** Starts sweeps for addresses that received money, then advances every open sweep. */
  async tick(now = Date.now()): Promise<void> {
    const destination = getCollectAddress(this.db, "usdt_bep20");
    if (destination) await this.startNew(destination, now);
    for (const s of openSweeps(this.db, "usdt_bep20", this.testnet)) {
      try {
        await this.advance(s, Date.now());
      } catch (err) {
        noteSweepError(this.db, s.id, (err as Error).message);
        this.log(`usdt_bep20 sweep ${s.id}: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Rescue: sweep every address we ever issued that still holds USDT, ignoring the spam
   * threshold and AML holds. Returns how many sweeps were started.
   */
  async startAll(destination: string, now = Date.now()): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT address, derivation_index FROM receiving_addresses a WHERE network = 'usdt_bep20'
         AND NOT EXISTS (SELECT 1 FROM sweeps s WHERE s.network = a.network AND s.address = a.address AND s.testnet = ? AND s.status IN ('gas', 'transfer'))`,
      )
      .all(Number(this.testnet)) as { address: string; derivation_index: number }[];
    let started = 0;
    for (const c of rows) {
      const balance = await patient(() => this.tokenBalance(c.address));
      if (balance === 0n || hasOpenSweep(this.db, "usdt_bep20", c.address, this.testnet)) continue;
      createSweep(
        this.db,
        { network: "usdt_bep20", testnet: Number(this.testnet), address: c.address, derivation_index: c.derivation_index, amount: balance.toString(), destination, status: "gas" },
        now,
      );
      this.log(`usdt_bep20: rescue ${fromUnits(balance, this.chain.decimals)} USDT from ${c.address}`);
      started++;
    }
    return started;
  }

  /** Advances open sweeps only (no new ones). */
  async advanceOpen(): Promise<number> {
    const open = openSweeps(this.db, "usdt_bep20", this.testnet);
    for (const s of open) {
      try {
        await this.advance(s, Date.now());
      } catch (err) {
        noteSweepError(this.db, s.id, (err as Error).message);
        this.log(`usdt_bep20 sweep ${s.id}: ${(err as Error).message}`);
      }
    }
    return openSweeps(this.db, "usdt_bep20", this.testnet).length;
  }

  private async startNew(destination: string, now: number): Promise<void> {
    const threshold = sweepThresholdCents(getRules(this.db), "usdt_bep20");
    for (const c of sweepCandidates(this.db, "usdt_bep20", this.testnet)) {
      const balance = await this.tokenBalance(c.address);
      if (balance === 0n || hasOpenSweep(this.db, "usdt_bep20", c.address, this.testnet)) continue;
      const base = { network: "usdt_bep20" as const, testnet: Number(this.testnet), address: c.address, derivation_index: c.derivation_index, amount: balance.toString() };
      if (unitsToCents(balance, "1", this.chain.decimals) < threshold) {
        noteBelowThreshold(this.db, base, now);
        continue;
      }
      createSweep(this.db, { ...base, destination, status: "gas" }, now);
      this.log(`usdt_bep20: sweeping ${fromUnits(balance, this.chain.decimals)} USDT from ${c.address}`);
    }
  }

  async advance(s: SweepRow, now: number): Promise<void> {
    s = toCurrentAddress(this.db, s);
    if (s.status === "gas") {
      if (!s.gas_raw) {
        const prepared = await this.prepareGas(s);
        if (!prepared) {
          updateSweep(this.db, s.id, { status: "transfer", error: null }, now);
          return this.advance({ ...s, status: "transfer" }, now);
        }
        updateSweep(this.db, s.id, { gas_raw: prepared.raw, gas_tx: prepared.hash, error: null }, now);
        s = { ...s, gas_raw: prepared.raw, gas_tx: prepared.hash, updated_at: now };
        await this.broadcast(prepared.raw);
      }
      const r = (await this.receipt(s.gas_tx!)) ?? (await this.unmined(s, now));
      if (!r) return;
      if (Number(r.status) !== 1) return this.toReview(s, "gas top-up reverted", now);
      updateSweep(this.db, s.id, { status: "transfer", error: null }, now);
      return this.advance({ ...s, status: "transfer", updated_at: now }, now);
    }

    if (s.status === "transfer") {
      if (!s.transfer_raw) {
        const prepared = await this.prepareTransfer(s);
        if (!prepared) return this.shortOfGas(s, now);
        updateSweep(this.db, s.id, { transfer_raw: prepared.raw, transfer_tx: prepared.hash, error: null }, now);
        s = { ...s, transfer_raw: prepared.raw, transfer_tx: prepared.hash, updated_at: now };
        await this.broadcast(prepared.raw);
      }
      const r = (await this.receipt(s.transfer_tx!)) ?? (await this.unmined(s, now));
      if (!r) return;
      if (Number(r.status) !== 1) return this.toReview(s, "USDT transfer reverted", now);
      const spent = await this.gasSpent(s, r);
      updateSweep(this.db, s.id, { status: "done", gas_spent: spent, finished_at: now, error: null }, now);
      this.resends.delete(s.id);
      this.log(`usdt_bep20: swept ${fromUnits(BigInt(s.amount), this.chain.decimals)} USDT from ${s.address}, gas ${spent} BNB`);
    }
  }

  // ---- building ---------------------------------------------------------------

  /** Signs the BNB top-up, or returns null when the address already has enough gas. */
  private async prepareGas(s: SweepRow, sameNonce?: number): Promise<{ raw: Hex; hash: Hex } | null> {
    const gasPrice = await this.gasPrice();
    const limit = await this.transferGasLimit(s);
    const need = limit * gasPrice;
    const have = BigInt(await this.rpc<string>("eth_getBalance", [s.address, "latest"]));
    if (have >= need) return null;
    const gas = this.keyring.gas("evm");
    const account = privateKeyToAccount(toHex(gas.privateKey));
    const nonce = sameNonce ?? Number(await this.rpc<string>("eth_getTransactionCount", [gas.address, "pending"]));
    const raw = await account.signTransaction({
      chainId: this.chainId,
      type: "legacy",
      to: s.address as Hex,
      value: need - have,
      gas: GAS_TOPUP_LIMIT,
      gasPrice,
      nonce,
    });
    return { raw, hash: keccak256(raw) };
  }

  /** Signs the USDT transfer, or returns null when the address holds too little gas for today's price. */
  private async prepareTransfer(s: SweepRow, sameNonce?: number): Promise<{ raw: Hex; hash: Hex } | null> {
    const key = this.keyring.receiving("evm", s.derivation_index);
    if (key.address !== s.address) throw new Error(`key ${s.derivation_index} does not match ${s.address}`);
    const account = privateKeyToAccount(toHex(key.privateKey));
    const gasPrice = await this.gasPrice();
    const limit = await this.transferGasLimit(s);
    // Fit the price to the gas the address actually holds (gas price may have moved since the top-up).
    const have = BigInt(await this.rpc<string>("eth_getBalance", [s.address, "latest"]));
    const price = have / limit < gasPrice ? have / limit : gasPrice;
    // Far below it the transfer would never be mined: an old balance, or the price jumped.
    if (price * 10n < gasPrice * 9n) return null;
    const nonce = sameNonce ?? Number(await this.rpc<string>("eth_getTransactionCount", [s.address, "pending"]));
    const raw = await account.signTransaction({
      chainId: this.chainId,
      type: "legacy",
      to: this.chain.token as Hex,
      data: this.transferData(s),
      gas: limit,
      gasPrice: price,
      nonce,
    });
    return { raw, hash: keccak256(raw) };
  }

  private async gasPrice(): Promise<bigint> {
    const price = BigInt(await this.rpc<string>("eth_gasPrice", []));
    if (price > MAX_GAS_PRICE) throw new Error(`gas price of ${price / 1_000_000_000n} gwei is not believable`);
    return price;
  }

  private transferData(s: SweepRow): Hex {
    return encodeFunctionData({ abi: ERC20_ABI, functionName: "transfer", args: [s.destination as Hex, BigInt(s.amount)] });
  }

  private async transferGasLimit(s: SweepRow): Promise<bigint> {
    try {
      const est = BigInt(
        await this.rpc<string>("eth_estimateGas", [{ from: s.address, to: this.chain.token, data: this.transferData(s) }]),
      );
      return (est * 12n) / 10n;
    } catch {
      return TRANSFER_GAS_FALLBACK;
    }
  }

  // ---- chain I/O --------------------------------------------------------------

  private async broadcast(raw: Hex): Promise<void> {
    try {
      await this.rpc("eth_sendRawTransaction", [raw]);
    } catch (err) {
      // The same bytes already in the pool or mined: that is success, not a failure.
      if (/already known|known transaction|nonce too low|already imported/i.test((err as Error).message)) return;
      throw err;
    }
  }

  private async receipt(hash: string): Promise<Receipt | null> {
    return this.rpc<Receipt | null>("eth_getTransactionReceipt", [hash]);
  }

  /**
   * No receipt yet. Waits, sends the same bytes again, and signs new ones when these can't be mined
   * any more. Returns the receipt if another source has it.
   */
  private async unmined(s: SweepRow, now: number): Promise<Receipt | null> {
    const age = now - s.updated_at;
    if (age <= REBROADCAST_AFTER_MS) return null;
    const isGas = s.status === "gas";
    const raw = (isGas ? s.gas_raw : s.transfer_raw) as Hex;
    const nonce = parseTransaction(raw).nonce ?? 0;
    const sender = isGas ? this.keyring.gas("evm").address : s.address;
    const used = Number(await this.rpc<string>("eth_getTransactionCount", [sender, "latest"]));

    if (used > nonce) {
      const found = await this.receiptAnywhere((isGas ? s.gas_tx : s.transfer_tx)!);
      if (found) return found;
      // Another transaction took the nonce, these bytes are dead. The USDT still here: sign anew.
      if (isGas || (await this.tokenBalance(s.address)) >= BigInt(s.amount)) {
        updateSweep(this.db, s.id, isGas ? { gas_raw: null, gas_tx: null } : { transfer_raw: null, transfer_tx: null }, now);
        this.log(`usdt_bep20 sweep ${s.id}: nonce ${nonce} went to another transaction, signing again`);
      } else if (age > REVIEW_AFTER_MS) this.toReview(s, "transaction not mined for 30 minutes", now);
      return null;
    }

    // Half an hour of silence counts only while we keep sending: after an outage, send first.
    const run = this.resends.get(s.id);
    const going = run && now - run.last <= RESEND_GAP_MS ? run : { since: now, last: now };
    if (age > REVIEW_AFTER_MS && now - going.since > REBROADCAST_AFTER_MS) {
      this.toReview(s, "transaction not mined for 30 minutes", now);
      return null;
    }
    this.resends.set(s.id, { since: going.since, last: now });
    const current = getCollectAddress(this.db, "usdt_bep20");
    if (!isGas && current && current !== s.destination && (await this.redirect(s, current, nonce, now))) return null;
    try {
      await this.broadcast(raw);
    } catch (err) {
      const why = (err as Error).message;
      // "replacement ...": another one with this nonce is already waiting to be mined.
      if (!REFUSED.test(why) || /replacement/i.test(why)) throw err;
      await this.signAgain(s, nonce, now);
    }
    return null;
  }

  /**
   * New bytes with the same nonce at today's price. A refused transfer keeps its time, so its wait for review
   * goes on. A refused top-up starts anew: the gas wallet is empty, and once it is filled collection goes on by itself.
   */
  private async signAgain(s: SweepRow, nonce: number, now: number): Promise<void> {
    if (s.status === "gas") {
      const next = await this.prepareGas(s, nonce);
      if (!next) return updateSweep(this.db, s.id, { status: "transfer", error: null }, now);
      updateSweep(this.db, s.id, { gas_raw: next.raw, gas_tx: next.hash, error: null }, now);
      return this.broadcast(next.raw);
    }
    const next = await this.prepareTransfer(s, nonce);
    if (!next) return this.shortOfGas(s, now);
    updateSweep(this.db, s.id, { transfer_raw: next.raw, transfer_tx: next.hash, error: null }, s.updated_at);
    return this.broadcast(next.raw);
  }

  /**
   * The merchant's address changed and the transfer to the old one was never mined: the same nonce goes to the
   * new one, so only one of the two can pass. False: the old one still waits in the network and can't be replaced.
   */
  private async redirect(s: SweepRow, destination: string, nonce: number, now: number): Promise<boolean> {
    const next = await this.prepareTransfer({ ...s, destination }, nonce);
    if (!next) return false;
    updateSweep(this.db, s.id, { destination, transfer_raw: next.raw, transfer_tx: next.hash, error: null }, now);
    try {
      await this.broadcast(next.raw);
      return true;
    } catch (err) {
      if (!/replacement|underpriced/i.test((err as Error).message)) throw err;
      updateSweep(this.db, s.id, { destination: s.destination, transfer_raw: s.transfer_raw, transfer_tx: s.transfer_tx }, s.updated_at);
      return false;
    }
  }

  /** The node may have answered with an old balance: try again, and after a while top up the difference. */
  private shortOfGas(s: SweepRow, now: number): void {
    if (now - s.updated_at <= REBROADCAST_AFTER_MS) throw new Error("receiving address has too little gas");
    const clean = { gas_raw: null, gas_tx: null, transfer_raw: null, transfer_tx: null };
    updateSweep(this.db, s.id, { ...clean, status: "gas", error: null }, now);
  }

  /** The receipt from any source; null only when two of them (or the only one) don't have it. */
  private async receiptAnywhere(hash: string): Promise<Receipt | null> {
    let without = 0;
    for (const e of this.pool.endpoints) {
      try {
        const r = await this.pool.callSource<Receipt | null>(e.name, "eth_getTransactionReceipt", [hash]);
        if (r) return r;
        without++;
      } catch {
        // try the next one
      }
    }
    if (without < Math.min(2, this.pool.endpoints.length)) throw new Error("second source unavailable");
    return null;
  }

  private toReview(s: SweepRow, reason: string, now: number): void {
    this.resends.delete(s.id);
    updateSweep(this.db, s.id, { status: "review", error: reason }, now);
    this.log(`usdt_bep20 sweep ${s.id} needs review: ${reason}`);
    notify(this.db, sweepReview, { network: "usdt_bep20", address: s.address, reason });
  }

  private async gasSpent(s: SweepRow, transfer: Receipt): Promise<string> {
    let wei = BigInt(transfer.gasUsed) * BigInt(transfer.effectiveGasPrice ?? "0");
    if (s.gas_tx) {
      const top = await this.receipt(s.gas_tx);
      if (top) wei += BigInt(top.gasUsed) * BigInt(top.effectiveGasPrice ?? "0");
    }
    return fromUnits(wei, 18, 0);
  }

  async nativeBalance(address: string): Promise<bigint> {
    return BigInt(await this.rpc<string>("eth_getBalance", [address, "latest"]));
  }

  async tokenBalance(address: string): Promise<bigint> {
    const data = `0x70a08231${address.slice(2).toLowerCase().padStart(64, "0")}`;
    const out = await this.rpc<string>("eth_call", [{ to: this.chain.token, data }, "latest"]);
    return BigInt(out === "0x" ? 0 : out);
  }

  private async rpc<T>(method: string, params: unknown[]): Promise<T> {
    return (await this.pool.call<T>(method, params)).result;
  }
}

function toHex(bytes: Uint8Array): Hex {
  return `0x${Buffer.from(bytes).toString("hex")}`;
}

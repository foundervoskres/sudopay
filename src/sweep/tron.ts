import type { DB } from "../db/index.js";
import { fromUnits, unitsToCents } from "../money/decimal.js";
import { isTestnet, sendsTron, tokenChain, type TokenChain } from "../chain/chains.js";
import { tronAddressFromEvmBytes, type Keyring } from "../chain/keys.js";
import { trc20Transfer, trxTransfer, transferCallData, bytesToHex, type RefBlock, type SignedTx } from "../chain/tron-tx.js";
import { countRequest } from "../chain/source-stats.js";
import { getRules, sweepThresholdCents } from "../invoices/rules.js";
import { notify } from "../notify/telegram.js";
import { sweepReview } from "../notify/messages.js";
import { energyProvider, getEnergy, rentAmount, type EnergySettings } from "./energy.js";
import {
  createSweep,
  getCollectAddress,
  hasOpenSweep,
  noteBelowThreshold,
  openSweeps,
  sweepCandidates,
  toCurrentAddress,
  updateSweep,
  type SweepRow,
  patient,
} from "./common.js";

/**
 * USDT collection on TRON:
 *   1. the gas wallet sends the receiving address the TRX its transfer will burn for energy
 *      (this also activates the address);
 *   2. the receiving address sends all its USDT to the merchant's address.
 * Transactions are built and signed locally (tron-tx.ts), stored, then broadcast. A stored
 * transaction is re-signed only once it has provably expired and is in no block.
 */


/** A USDT transfer takes 345 bytes of bandwidth; a byte costs 1000 SUN once the daily free 600 are used up. */
const TRANSFER_BYTES = 350;
const SUN_PER_BYTE = 1_000n;
const FEE_MARGIN_PCT = 120n; // energy estimate × 1.2
/** With rented energy the address only needs to exist (activation) and have a little TRX. */
const RENT_MODE_TRX_SUN = 1_000_000n;
/**
 * The most energy a transfer may use, in TRX. It counts rented energy too, so it can't be what the address holds:
 * with 1 TRX there, a transfer that needs 65,000 energy was cut off at 10,000. No more than the address holds is
 * ever burned: the network can't take what isn't there.
 */
const FEE_LIMIT_SUN = 100_000_000n;
/** Rental not delivered by then: burn TRX instead. */
const RENT_WAIT_MS = 3 * 60_000;
const REBROADCAST_AFTER_MS = 2 * 60_000;
const EXPIRY_GRACE_MS = 2 * 60_000;
const REVIEW_AFTER_MS = 30 * 60_000;

interface Endpoint {
  name: string;
  base: string;
  headers?: Record<string, string>;
  statsKey?: string;
}

export class TronSweeper {
  /** Kept for the sweeper's life: the mode may be switched in the middle of a round. */
  private readonly testnet: boolean;
  private readonly chain: TokenChain;
  private readonly endpoints: Endpoint[];
  private readonly tokenBase58: string;

  constructor(
    private readonly db: DB,
    private readonly keyring: Keyring,
    private readonly log: (m: string) => void = () => {},
  ) {
    this.testnet = isTestnet(db);
    this.chain = tokenChain(db, "usdt_trc20");
    // Sources with the native /wallet HTTP API (JSON-RPC can't send transactions on TRON).
    this.endpoints = this.chain.endpoints
      .filter(sendsTron)
      .map((e) => ({ name: e.name, base: e.url.slice(0, -"/jsonrpc".length), headers: e.headers, statsKey: e.statsKey }));
    this.tokenBase58 = tronAddressFromEvmBytes(Buffer.from(this.chain.token.slice(2), "hex"));
  }

  async tick(now = Date.now()): Promise<void> {
    const destination = getCollectAddress(this.db, "usdt_trc20");
    if (destination) await this.startNew(destination, now);
    for (const s of openSweeps(this.db, "usdt_trc20", this.testnet)) {
      try {
        await this.advance(s, Date.now());
      } catch (err) {
        updateSweep(this.db, s.id, { error: (err as Error).message });
        this.log(`usdt_trc20 sweep ${s.id}: ${(err as Error).message}`);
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
        `SELECT address, derivation_index FROM receiving_addresses a WHERE network = 'usdt_trc20'
         AND NOT EXISTS (SELECT 1 FROM sweeps s WHERE s.network = a.network AND s.address = a.address AND s.testnet = ? AND s.status IN ('gas', 'transfer'))`,
      )
      .all(Number(this.testnet)) as { address: string; derivation_index: number }[];
    let started = 0;
    for (const c of rows) {
      const balance = await patient(() => this.tokenBalance(c.address));
      if (balance === 0n || hasOpenSweep(this.db, "usdt_trc20", c.address, this.testnet)) continue;
      createSweep(
        this.db,
        { network: "usdt_trc20", testnet: Number(this.testnet), address: c.address, derivation_index: c.derivation_index, amount: balance.toString(), destination, status: "gas" },
        now,
      );
      this.log(`usdt_trc20: rescue ${fromUnits(balance, this.chain.decimals)} USDT from ${c.address}`);
      started++;
    }
    return started;
  }

  /** Advances open sweeps only (no new ones). */
  async advanceOpen(): Promise<number> {
    const open = openSweeps(this.db, "usdt_trc20", this.testnet);
    for (const s of open) {
      try {
        await this.advance(s, Date.now());
      } catch (err) {
        updateSweep(this.db, s.id, { error: (err as Error).message });
        this.log(`usdt_trc20 sweep ${s.id}: ${(err as Error).message}`);
      }
    }
    return openSweeps(this.db, "usdt_trc20", this.testnet).length;
  }

  private async startNew(destination: string, now: number): Promise<void> {
    const threshold = sweepThresholdCents(getRules(this.db), "usdt_trc20");
    for (const c of sweepCandidates(this.db, "usdt_trc20", this.testnet)) {
      const balance = await this.tokenBalance(c.address);
      if (balance === 0n || hasOpenSweep(this.db, "usdt_trc20", c.address, this.testnet)) continue;
      const base = { network: "usdt_trc20" as const, testnet: Number(this.testnet), address: c.address, derivation_index: c.derivation_index, amount: balance.toString() };
      if (unitsToCents(balance, "1", this.chain.decimals) < threshold) {
        noteBelowThreshold(this.db, base, now);
        continue;
      }
      createSweep(this.db, { ...base, destination, status: "gas" }, now);
      this.log(`usdt_trc20: sweeping ${fromUnits(balance, this.chain.decimals)} USDT from ${c.address}`);
    }
  }

  async advance(s: SweepRow, now: number): Promise<void> {
    s = toCurrentAddress(this.db, s);
    if (s.status === "gas") {
      if (!s.gas_raw) {
        const tx = await this.prepareGas(s);
        if (!tx) {
          updateSweep(this.db, s.id, { status: "transfer", error: null }, now);
          return this.advance({ ...s, status: "transfer" }, now);
        }
        updateSweep(this.db, s.id, { gas_raw: tx.hex, gas_tx: tx.txid, expires_at: tx.expiration, error: null }, now);
        s = { ...s, gas_raw: tx.hex, gas_tx: tx.txid, expires_at: tx.expiration, updated_at: now };
        await this.broadcast(tx.hex);
      }
      const state = await this.txState(s.gas_tx!, s, now);
      if (state === "pending") return;
      if (state === "expired") return void updateSweep(this.db, s.id, { gas_raw: null, gas_tx: null, expires_at: null }, now);
      if (state === "failed") return this.toReview(s, "gas top-up failed", now);
      updateSweep(this.db, s.id, { status: "transfer", expires_at: null, error: null }, now);
      return this.advance({ ...s, status: "transfer", expires_at: null, updated_at: now }, now);
    }

    if (s.status === "transfer") {
      if (!s.transfer_raw) {
        if (!(await this.energyReady(s, now))) return;
        const tx = await this.prepareTransfer(s);
        updateSweep(this.db, s.id, { transfer_raw: tx.hex, transfer_tx: tx.txid, expires_at: tx.expiration, error: null }, now);
        s = { ...s, transfer_raw: tx.hex, transfer_tx: tx.txid, expires_at: tx.expiration, updated_at: now };
        await this.broadcast(tx.hex);
      }
      const state = await this.txState(s.transfer_tx!, s, now);
      if (state === "pending") return;
      if (state === "expired") {
        return void updateSweep(this.db, s.id, { transfer_raw: null, transfer_tx: null, expires_at: null }, now);
      }
      if (state === "failed") return this.toReview(s, "USDT transfer failed (out of energy or reverted)", now);
      const spent = await this.gasSpent(s);
      updateSweep(this.db, s.id, { status: "done", gas_spent: spent, finished_at: now, error: null }, now);
      this.log(`usdt_trc20: swept ${fromUnits(BigInt(s.amount), this.chain.decimals)} USDT from ${s.address}, gas ${spent} TRX`);
    }
  }

  // ---- building ---------------------------------------------------------------

  /** TRX the transfer will burn, from the energy estimate and the current energy price. */
  private async transferCostSun(s: SweepRow): Promise<bigint> {
    const { energy, energyFee } = await this.transferEnergy(s);
    return (BigInt(energy) * energyFee * FEE_MARGIN_PCT) / 100n;
  }

  /**
   * The first transfer of the day from an address fits its free bandwidth; the next ones (a
   * customer's permanent address) burn TRX for it. A new address gets the free quota on activation.
   */
  private async bandwidthCostSun(address: string): Promise<bigint> {
    const r = await this.wallet<{ freeNetLimit?: number; freeNetUsed?: number }>("/wallet/getaccountresource", { address, visible: true });
    const free = r.freeNetLimit === undefined ? TRANSFER_BYTES : r.freeNetLimit - (r.freeNetUsed ?? 0);
    return free >= TRANSFER_BYTES ? 0n : BigInt(TRANSFER_BYTES) * SUN_PER_BYTE;
  }

  /** Energy the transfer needs and the current burn price of one unit, SUN. */
  private async transferEnergy(s: SweepRow): Promise<{ energy: number; energyFee: bigint }> {
    const param = bytesToHex(transferCallData(s.destination, BigInt(s.amount)).subarray(4));
    const est = await this.wallet<{ energy_used?: number; result?: { result?: boolean; message?: string } }>(
      "/wallet/triggerconstantcontract",
      {
        owner_address: s.address,
        contract_address: this.tokenBase58,
        function_selector: "transfer(address,uint256)",
        parameter: param,
        visible: true,
      },
    );
    if (!est.result?.result || !est.energy_used) throw new Error(`energy estimate failed: ${JSON.stringify(est.result)}`);
    const params = await this.wallet<{ chainParameter: { key: string; value?: number }[] }>("/wallet/getchainparameters", {});
    const energyFee = BigInt(params.chainParameter.find((p) => p.key === "getEnergyFee")?.value ?? 100);
    return { energy: est.energy_used, energyFee };
  }

  /**
   * Rent or burn: decided once, before the top-up. Rent only if it is cheaper than burning the
   * same energy and within the merchant's cap.
   */
  private async decideEnergy(s: SweepRow, now: number): Promise<"rent" | "burn"> {
    if (s.energy_order) return s.energy_order === "burn" ? "burn" : "rent";
    const settings = getEnergy(this.db);
    let mode: "rent" | "burn" = "burn";
    if (settings) {
      try {
        const { energy, energyFee } = await this.transferEnergy(s);
        const quote = await energyProvider(this.db, settings).quoteSun(rentAmount(energy), s.address, true);
        const burn = BigInt(energy) * energyFee;
        if (this.worthRenting(quote, { energy, energyFee }, settings)) mode = "rent";
        this.log(`usdt_trc20 sweep ${s.id}: energy ${energy}, rent ${fromUnits(quote, 6)} TRX vs burn ${fromUnits(burn, 6)} TRX -> ${mode}`);
      } catch (err) {
        this.log(`usdt_trc20 sweep ${s.id}: rental quote failed, burning: ${(err as Error).message}`);
      }
    }
    updateSweep(this.db, s.id, { energy_order: mode }, now);
    s.energy_order = mode;
    return mode;
  }

  /** Cheaper than burning, and within what the merchant agreed to pay for one rental. */
  private worthRenting(quote: bigint, need: { energy: number; energyFee: bigint }, settings: EnergySettings): boolean {
    return quote < BigInt(need.energy) * need.energyFee && quote <= BigInt(Math.round(Number(settings.maxTrx) * 1e6));
  }

  /**
   * Before the transfer is built: with rental, order the energy once and wait until it shows on
   * the address. Returns false while waiting. A failed order, or energy not there in 3 minutes,
   * sends the sweep back to top up TRX for burning. Never orders twice for one sweep: the order
   * is marked before it is sent, so a crash mid-request only means waiting it out.
   */
  private async energyReady(s: SweepRow, now: number): Promise<boolean> {
    const order = s.energy_order ?? "burn";
    if (order === "burn" || order.startsWith("got:")) return true;
    const fallBack = (why: string) => {
      this.log(`usdt_trc20 sweep ${s.id}: energy rental ${why}, burning TRX instead`);
      updateSweep(this.db, s.id, { energy_order: "burn", status: "gas", gas_raw: null, gas_tx: null, expires_at: null }, now);
      return false;
    };
    if (order === "rent") {
      const settings = getEnergy(this.db);
      if (!settings) return fallBack("turned off");
      let energy: number;
      try {
        const need = await this.transferEnergy(s);
        energy = need.energy;
        // Asked again: the wallet may need more energy than when renting was chosen, before the top-up.
        // This is what the order will cost, so an activation still in the quote counts toward the limit.
        const quote = await energyProvider(this.db, settings).quoteSun(rentAmount(energy), s.address);
        if (!this.worthRenting(quote, need, settings)) return fallBack(`now costs ${fromUnits(quote, 6)} TRX`);
      } catch (err) {
        return fallBack(`estimate failed: ${(err as Error).message}`);
      }
      updateSweep(this.db, s.id, { energy_order: `order:?:${now}` }, now);
      try {
        const o = await energyProvider(this.db, settings).order(rentAmount(energy), s.address, s.id);
        updateSweep(this.db, s.id, { energy_order: `order:${o.id}:${now}`, energy_sun: o.paidSun.toString() }, now);
        this.log(`usdt_trc20 sweep ${s.id}: rented ${rentAmount(energy)} energy (order ${o.id}, ${fromUnits(o.paidSun, 6)} TRX)`);
      } catch (err) {
        // Unknown outcome (timeout) is waited out like a placed order; a clear refusal falls back now.
        const msg = (err as Error).message;
        if (/^(TronPool|CatFee|Tronergy) /.test(msg)) return fallBack(`order refused: ${msg}`);
        this.log(`usdt_trc20 sweep ${s.id}: energy order outcome unknown (${msg}), waiting for energy`);
      }
      return false;
    }
    const [, id, at] = order.split(":");
    try {
      const { energy } = await this.transferEnergy(s);
      if ((await this.availableEnergy(s.address)) >= energy) {
        updateSweep(this.db, s.id, { energy_order: `got:${id}` }, now);
        return true;
      }
    } catch {
      // node hiccup: keep waiting
    }
    return now - Number(at) > RENT_WAIT_MS ? fallBack("not delivered in 3 min") : false;
  }

  async availableEnergy(address: string): Promise<number> {
    const r = await this.wallet<{ EnergyLimit?: number; EnergyUsed?: number }>("/wallet/getaccountresource", { address, visible: true });
    return (r.EnergyLimit ?? 0) - (r.EnergyUsed ?? 0);
  }

  private async prepareGas(s: SweepRow): Promise<SignedTx | null> {
    const mode = await this.decideEnergy(s, Date.now());
    const need = (mode === "rent" ? RENT_MODE_TRX_SUN : await this.transferCostSun(s)) + (await this.bandwidthCostSun(s.address));
    const have = await this.trxBalance(s.address);
    if (have >= need) return null;
    const gas = this.keyring.gas("tron");
    return trxTransfer({ from: gas.address, to: s.address, sun: need - have, ref: await this.refBlock(), key: gas.privateKey });
  }

  private async prepareTransfer(s: SweepRow): Promise<SignedTx> {
    const key = this.keyring.receiving("tron", s.derivation_index);
    if (key.address !== s.address) throw new Error(`key ${s.derivation_index} does not match ${s.address}`);
    const have = await this.trxBalance(s.address);
    if (have === 0n) throw new Error("receiving address has no TRX for energy");
    return trc20Transfer({
      from: s.address,
      token: this.tokenBase58,
      to: s.destination,
      amount: BigInt(s.amount),
      feeLimitSun: FEE_LIMIT_SUN,
      ref: await this.refBlock(),
      key: key.privateKey,
    });
  }

  // ---- chain I/O --------------------------------------------------------------

  private async refBlock(): Promise<RefBlock> {
    const b = await this.wallet<{ blockID: string; block_header: { raw_data: { number: number; timestamp: number } } }>(
      "/wallet/getnowblock",
      {},
    );
    return { number: b.block_header.raw_data.number, id: b.blockID, timestamp: b.block_header.raw_data.timestamp };
  }

  private async broadcast(hex: string): Promise<void> {
    const r = await this.wallet<{ result?: boolean; code?: string; message?: string }>("/wallet/broadcasthex", { transaction: hex });
    if (r.result || r.code === "DUP_TRANSACTION_ERROR") return;
    const msg = r.message ? Buffer.from(r.message, "hex").toString("utf8") : "";
    throw new Error(`broadcast rejected: ${r.code ?? "?"} ${msg}`.trim());
  }

  /**
   * success / failed: in a solidified block. expired: past its expiration and in no block, so it
   * can never be included and may be rebuilt. pending: anything else (re-broadcast meanwhile).
   * An empty answer may only mean a node that lags: it is never a failure, and for `expired` two
   * sources have to give it.
   */
  private async txState(txid: string, s: SweepRow, now: number): Promise<"success" | "failed" | "expired" | "pending"> {
    const info = await this.wallet<{ blockNumber?: number; receipt?: { result?: string } }>(
      "/walletsolidity/gettransactioninfobyid",
      { value: txid },
    );
    if (info.blockNumber) {
      const tx = await this.wallet<{ ret?: { contractRet?: string }[] }>("/walletsolidity/gettransactionbyid", { value: txid });
      const ret = tx.ret?.[0]?.contractRet;
      if (!ret) return "pending";
      const ok = ret === "SUCCESS" && (!info.receipt?.result || info.receipt.result === "SUCCESS");
      return ok ? "success" : "failed";
    }
    if (s.expires_at && now > s.expires_at + EXPIRY_GRACE_MS) {
      if (await this.inSomeBlock(txid)) return "pending"; // not solid yet
      // No such transaction, yet the USDT is gone: a person has to look, a new transfer can't help.
      if (s.status === "transfer" && (await this.tokenBalance(s.address)) < BigInt(s.amount)) {
        if (now > s.expires_at + REVIEW_AFTER_MS) this.toReview(s, "transaction not mined for 30 minutes", now);
        return "pending";
      }
      return "expired";
    }
    if (now - s.updated_at > REBROADCAST_AFTER_MS) {
      const raw = s.status === "gas" ? s.gas_raw : s.transfer_raw;
      if (raw) await this.broadcast(raw).catch(() => undefined);
    }
    return "pending";
  }

  /** False only when two sources (or the only one) don't have the transaction. */
  private async inSomeBlock(txid: string): Promise<boolean> {
    let without = 0;
    for (const ep of this.endpoints) {
      try {
        if ((await this.ask<{ blockNumber?: number }>(ep, "/wallet/gettransactioninfobyid", { value: txid })).blockNumber) return true;
        without++;
      } catch {
        // try the next one
      }
    }
    if (without < Math.min(2, this.endpoints.length)) throw new Error("second source unavailable");
    return false;
  }

  private toReview(s: SweepRow, reason: string, now: number): void {
    updateSweep(this.db, s.id, { status: "review", error: reason }, now);
    this.log(`usdt_trc20 sweep ${s.id} needs review: ${reason}`);
    notify(this.db, sweepReview, { network: "usdt_trc20", address: s.address, reason });
  }

  private async gasSpent(s: SweepRow): Promise<string> {
    let sun = 0n;
    for (const txid of [s.gas_tx, s.transfer_tx]) {
      if (!txid) continue;
      const info = await this.wallet<{ fee?: number }>("/walletsolidity/gettransactioninfobyid", { value: txid });
      sun += BigInt(info.fee ?? 0);
    }
    const row = this.db.prepare("SELECT energy_sun, energy_order FROM sweeps WHERE id = ?").get(s.id) as
      | { energy_sun: string | null; energy_order: string | null }
      | undefined;
    if (row?.energy_sun && row.energy_order?.startsWith("got:")) sun += BigInt(row.energy_sun);
    return fromUnits(sun, 6, 0);
  }

  async trxBalance(address: string): Promise<bigint> {
    const a = await this.wallet<{ balance?: number }>("/wallet/getaccount", { address, visible: true });
    return BigInt(a.balance ?? 0);
  }

  async tokenBalance(address: string): Promise<bigint> {
    const param = Buffer.from(transferCallData(address, 0n).subarray(4, 36)).toString("hex");
    const r = await this.wallet<{ constant_result?: string[] }>("/wallet/triggerconstantcontract", {
      owner_address: address,
      contract_address: this.tokenBase58,
      function_selector: "balanceOf(address)",
      parameter: param,
      visible: true,
    });
    const out = r.constant_result?.[0];
    if (out === undefined) throw new Error("balanceOf returned nothing");
    return BigInt(`0x${out || "0"}`);
  }

  /** POST to the first source that answers. */
  private async wallet<T>(path: string, body: unknown): Promise<T> {
    const errors: string[] = [];
    for (const ep of this.endpoints) {
      try {
        return await this.ask<T>(ep, path, body);
      } catch (err) {
        errors.push(`${ep.name}: ${(err as Error).message}`);
      }
    }
    throw new Error(`${path} failed on every source: ${errors.join("; ")}`);
  }

  private async ask<T>(ep: Endpoint, path: string, body: unknown): Promise<T> {
    try {
      const res = await fetch(`${ep.base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "SudoPay", ...ep.headers },
        redirect: ep.headers ? "manual" : "follow",
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const out = (await res.json()) as T & { Error?: string };
      // TRON nodes report some failures as HTTP 200 with this field.
      if (out.Error) throw new Error(out.Error);
      countRequest(ep.statsKey);
      return out;
    } catch (err) {
      countRequest(ep.statsKey, /^HTTP (\d+)/.exec((err as Error).message)?.[1] ?? "network");
      throw err;
    }
  }
}

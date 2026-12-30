import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getAddress, isAddress } from "viem";
import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { getOwner, setPassword, setTotpSecret, validatePassword } from "../auth/owner.js";
import { generateTotpSecret, otpauthUrl, verifyTotp } from "../auth/totp.js";
import { isTronAddress, seedPath, tronAddressFromEvmBytes, type Keyring } from "../chain/keys.js";
import { isTestnet, tokenChain, TOKEN_NETWORKS } from "../chain/chains.js";
import { formatCents, fromUnits } from "../money/decimal.js";
import { NETWORK_IDS, NETWORKS, type NetworkId } from "../money/networks.js";
import { getRules, saveRules, sweepThresholdCents, type Rules } from "../invoices/rules.js";
import { gasSpentSince, networkFee } from "../invoices/network-fee.js";
import { receivedOver, receivedTotals } from "../invoices/received.js";
import { acceptInvoice, cancelInvoice, createInvoice, invoiceToApi, listInvoiceRows, markRefunded } from "../invoices/service.js";
import { listRates, neededAssets } from "../rates/rates.js";
import { getCollectAddress, recheckSweep, setCollectAddress } from "../sweep/common.js";
import { gasBalances, hostPaysGas, lowGas, transferCosts } from "../sweep/gas.js";
import { depositAddress, depositAddressToApi, listDeposits, ORPHAN_SQL, resolvePayment, type DepositAddress } from "../invoices/deposits.js";
import { createLink, linkToApi, listLinks, setLinkActive } from "../invoices/links.js";
import { networkAvailable, networkReadable } from "../chain/available.js";
import { currencies, priceToCents } from "../rates/fiat.js";
import { Currency, CustomerId, LinkBody } from "./schemas.js";
import { connectBot, disconnectBot, getTelegram, notify, setTelegramLang, telegramLang } from "../notify/telegram.js";
import { getUpdate } from "../notify/updates.js";
import { collectAddressChanged, modeChanged, walletKeyChanged } from "../notify/messages.js";
import { explorerPrefix } from "../chain/explorer.js";
import { getWebhookConfig, resendEvent, rotateWebhookSecret } from "../webhooks/outbox.js";
import { ApiError } from "./errors.js";
import { Reauth, reauthGuard } from "./reauth.js";
import { saveAml, type AmlSettings } from "../aml/didit.js";
import { packBackup } from "../db/archive.js";
import { DAILY_KEEP, HOSTED_KEEP, listBackups, packedSize } from "../db/backup.js";
import { backupFileName, getAutoBackup, getR2Backup, MAX_FILE_BYTES, R2_KEEP_DAYS, readLock, setBackupPassword, startAutoBackup, startR2Backup, stopAutoBackup, stopR2Backup } from "../notify/auto-backup.js";
import { R2_URL } from "../notify/r2.js";
import { getXpubText, setXpub } from "../chain/merchant-xpub.js";
import { XpubError } from "../chain/xpub.js";
import type { Subscription } from "../hosted.js";
import { ENERGY_PROVIDERS, energyProvider, getEnergy, hasKeys, providerAvailable, providerOf, saveEnergy, type EnergySettings } from "../sweep/energy.js";
import type { ChainGap } from "../chain/watcher.js";

/**
 * Admin API (owner session required; registered under /api/admin). Dangerous actions
 * (collection address, backup key, withdraw all, 2FA on and off) need the 2FA code, or the password
 * when 2FA is off.
 */

interface AdminCtx {
  db: DB;
  keyring: Keyring;
  dataDir: string;
  publicUrl: string;
  now?: () => number;
  demo?: boolean;
  cloudUrl?: string | null;
  backedUp?: boolean;
  cashier?: boolean;
  /** This server's version, to say when a newer one is out. */
  version?: string;
  /** Starts "withdraw everything" in the background (set by main). */
  withdrawAll?: () => Promise<void>;
}

const Network = z.enum(NETWORK_IDS as [NetworkId, ...NetworkId[]]);
/** Long lists go page by page: `before` is the id the previous page ended with (its `next`). */
const PageQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), before: z.string().optional() });

export function registerAdmin(app: FastifyInstance, ctx: AdminCtx): void {
  const { db } = ctx;
  const now = () => (ctx.now ?? Date.now)();

  const { reauth, password: confirmPassword } = reauthGuard(db);

  // ---- overview -----------------------------------------------------------------

  app.get("/overview", async () => {
    const testnet = Number(isTestnet(db));
    const count = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n;
    const tg = getTelegram(db);
    const rules = getRules(db);
    const checklist = {
      telegram: !!tg?.chatId,
      backup_file: !!ctx.backedUp || !!getSetting<number>(db, "backup_downloaded_at") || !!getAutoBackup(db)?.lastAt || !!getR2Backup(db)?.lastAt,
      backup_key: getSetting<boolean>(db, "backup_key_confirmed") ?? false,
      two_fa: !!getOwner(db)?.totpSecret,
      domain: ctx.publicUrl.startsWith("https://"),
      /** Real coins came at least once: the owner has seen the whole way work. */
      payment: count("SELECT COUNT(*) AS n FROM payments WHERE status = 'confirmed' AND testnet = 0") > 0,
      shop: !!getSetting<{ name?: string }>(db, "shop")?.name,
      collect_addresses: rules.enabledNetworks.filter((n) => (TOKEN_NETWORKS as NetworkId[]).includes(n)).every((n) => !!getCollectAddress(db, n)),
    };
    const attention = [
      ...(db
        .prepare("SELECT id, network, address, error, COALESCE(transfer_tx, gas_tx) AS tx_hash FROM sweeps WHERE status = 'review' AND testnet = ? ORDER BY updated_at DESC")
        .all(testnet) as { id: string; network: string; address: string; error: string; tx_hash: string | null }[]).map((s) => ({
        kind: "sweep_review",
        ...s,
      })),
      ...(db.prepare("SELECT id, status FROM invoices WHERE status IN ('review', 'underpaid') AND testnet = ? ORDER BY updated_at DESC LIMIT 50").all(testnet) as {
        id: string;
        status: string;
      }[]).map((i) => ({ kind: `invoice_${i.status}`, id: i.id })),
      ...(db
        .prepare(
          `SELECT p.id, p.network, p.address, p.amount, p.tx_hash, p.invoice_id ${ORPHAN_SQL} ORDER BY p.created_at DESC LIMIT 50`,
        )
        .all() as { id: string }[]).map((p) => ({ kind: "payment_without_invoice", ...p })),
      ...(db
        .prepare(
          `SELECT p.id, p.network, p.address, p.amount, p.tx_hash, d.customer_id FROM payments p JOIN deposit_addresses d ON d.id = p.deposit_id
           WHERE p.status = 'confirmed' AND p.aml IN ('hit', 'error') AND p.credited_cents IS NULL AND p.handled_at IS NULL
           ORDER BY p.created_at DESC LIMIT 50`,
        )
        .all() as { id: string }[]).map((p) => ({ kind: "deposit_review", ...p })),
      ...lowGas(db)
        .filter((g) => !hostPaysGas(db, g.network))
        .map((g) => ({ kind: "low_gas", ...g })),
      ...(getSetting<ChainGap[]>(db, "chain_gaps") ?? []).map((g, i) => ({ kind: "chain_gap", index: i, ...g })),
    ];
    return {
      testnet: isTestnet(db),
      ...(ctx.demo ? { demo: true } : {}),
      paused: getSetting<boolean>(db, "paused") ?? false,
      /** The hosting has to be paid by this time; null when there is nothing to remind of. */
      pay_before: getSetting<number>(db, "pay_before") ?? null,
      subscription: ctx.cloudUrl ? (getSetting<Subscription>(db, "subscription") ?? null) : null,
      /** A newer release. The hosting updates its shops itself. */
      update: ctx.version && !ctx.cloudUrl && !ctx.demo ? getUpdate(db, ctx.version) : null,
      checklist,
      ...(ctx.cashier ? { cashier: true } : {}),
      backed_up: !!ctx.backedUp,
      backup_daily: getAutoBackup(db) ? "telegram" : getR2Backup(db) ? "r2" : null,
      two_fa_skipped: getSetting<boolean>(db, "two_fa_skipped") ?? false,
      attention,
      counts: {
        paid_today: count("SELECT COUNT(*) AS n FROM invoices WHERE status = 'paid' AND testnet = ? AND paid_at > ?", testnet, now() - 86_400_000),
        open: count("SELECT COUNT(*) AS n FROM invoices WHERE status IN ('new', 'pending', 'detected') AND testnet = ?", testnet),
      },
      volume_today: formatCents(
        (db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM invoices WHERE status = 'paid' AND testnet = ? AND paid_at > ?").get(
          testnet,
          now() - 86_400_000,
        ) as { n: number }).n,
      ),
    };
  });

  app.get("/received", async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    return receivedOver(db, days, now());
  });

  // "Done with it" on a skipped-period notice.
  app.delete("/attention/chain-gaps/:index", async (req) => {
    const i = Number((req.params as { index: string }).index);
    const gaps = getSetting<ChainGap[]>(db, "chain_gaps") ?? [];
    gaps.splice(i, 1);
    setSetting(db, "chain_gaps", gaps);
    return { ok: true };
  });

  // ---- invoices -------------------------------------------------------------------

  app.get("/invoices", async (req) => {
    const q = PageQuery.extend({ status: z.string().optional(), order_id: z.string().optional() }).parse(req.query);
    const rows = listInvoiceRows(db, { status: q.status as never, orderId: q.order_id, limit: q.limit, before: q.before });
    return { data: rows.map((r) => invoiceToApi(db, r.id, ctx.publicUrl)), next: rows.length === q.limit ? rows.at(-1)!.id : null };
  });

  app.get("/invoices/:id", async (req) => invoiceToApi(db, (req.params as { id: string }).id, ctx.publicUrl));

  app.get("/currencies", async () => ({ data: currencies(db, now()) }));

  /** "Create invoice" in the admin: the main scenario for merchants without an integration. */
  app.post("/invoices", async (req) => {
    const b = z
      .object({
        amount: z.string(),
        currency: Currency.optional(),
        description: z.string().trim().max(500).optional(),
        order_id: z.string().trim().max(128).optional(),
        /** Time to pay, seconds; the rules' timer when absent. */
        expires_in: z.number().int().min(300).max(7 * 24 * 3600).optional(),
      })
      .parse(req.body);
    const inv = createInvoice(
      db,
      { ...priceToCents(db, b.amount, b.currency, now()), description: b.description || undefined, orderId: b.order_id || undefined, expiresInSec: b.expires_in },
      now(),
    );
    return invoiceToApi(db, inv.id, ctx.publicUrl);
  });

  app.post("/invoices/:id/refund", async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ tx_hash: z.string().min(10).max(100) }).parse(req.body);
    markRefunded(db, id, b.tx_hash, now());
    return invoiceToApi(db, id, ctx.publicUrl);
  });

  /** "Accept as paid" for an underpaid invoice (or one held by AML). Otherwise the merchant refunds. */
  app.post("/invoices/:id/accept", async (req) => {
    const { id } = req.params as { id: string };
    acceptInvoice(db, id, now());
    return invoiceToApi(db, id, ctx.publicUrl);
  });

  app.post("/invoices/:id/cancel", async (req) => {
    const { id } = req.params as { id: string };
    cancelInvoice(db, id, now());
    return invoiceToApi(db, id, ctx.publicUrl);
  });

  /** A payment that waited for the merchant: credit a held deposit, or mark it as dealt with by hand. */
  app.post("/payments/:id/credit", async (req) => {
    resolvePayment(db, (req.params as { id: string }).id, true, now());
    return { ok: true };
  });
  app.post("/payments/:id/handled", async (req) => {
    resolvePayment(db, (req.params as { id: string }).id, false, now());
    return { ok: true };
  });

  // ---- payment links --------------------------------------------------------------

  app.get("/links", async () => ({ data: listLinks(db).map((l) => linkToApi(db, l, ctx.publicUrl)) }));
  app.post("/links", async (req) => {
    const b = LinkBody.parse(req.body);
    return linkToApi(db, createLink(db, b, now()), ctx.publicUrl);
  });
  app.put("/links/:id", async (req) => {
    const b = z.object({ active: z.boolean() }).strict().parse(req.body);
    return linkToApi(db, setLinkActive(db, (req.params as { id: string }).id, b.active), ctx.publicUrl);
  });

  // ---- deposits -------------------------------------------------------------------

  app.get("/deposits", async (req) => {
    const q = PageQuery.extend({ customer_id: z.string().trim().optional() }).parse(req.query);
    const data = listDeposits(db, { customerId: q.customer_id || undefined, before: q.before, limit: q.limit });
    return { data, next: data.length === q.limit ? data.at(-1)!.payment_id : null };
  });
  app.get("/deposits/addresses", async (req) => {
    const q = PageQuery.extend({ customer_id: z.string().trim().optional() }).parse(req.query);
    const rows = db
      .prepare(
        `SELECT id, customer_id, network, address, testnet, created_at FROM deposit_addresses
         WHERE (@customer IS NULL OR customer_id = @customer)
           AND (@before IS NULL OR (created_at, id) < (SELECT created_at, id FROM deposit_addresses WHERE id = @before))
         ORDER BY created_at DESC, id DESC LIMIT @limit`,
      )
      .all({ customer: q.customer_id || null, before: q.before ?? null, limit: q.limit }) as DepositAddress[];
    return { data: rows.map((a) => depositAddressToApi(db, a, ctx.publicUrl)), next: rows.length === q.limit ? rows.at(-1)!.id : null };
  });
  app.post("/deposits", async (req) => {
    const b = z.object({ customer_id: CustomerId, network: Network }).strict().parse(req.body);
    return depositAddressToApi(db, depositAddress(db, ctx.keyring, b.customer_id, b.network, now()), ctx.publicUrl);
  });

  // ---- rules ----------------------------------------------------------------------

  app.get("/rules", async () => {
    const rules = getRules(db);
    return {
      rules,
      network_fees: Object.fromEntries(
        rules.enabledNetworks.map((n) => {
          const f = networkFee(db, n);
          return [n, { usd: formatCents(f.cents), gas: f.gas, gas_asset: f.gasAsset, rate: f.rate, source: f.source }];
        }),
      ),
      sweep_thresholds: Object.fromEntries(rules.enabledNetworks.map((n) => [n, formatCents(sweepThresholdCents(rules, n))])),
    };
  });

  const RulesPatch = z
    .object({
      timerMinutes: z.number().int().min(5).max(7 * 24 * 60),
      lateWindowHours: z.number().int().min(0).max(24 * 7),
      underpayTolerance: z.object({ percent: z.number().min(0).max(10), maxCents: z.number().int().min(0).max(100_00) }),
      minAmountCents: z.partialRecord(Network, z.number().int().min(1)),
      clientPaysNetworkFee: z.boolean(),
      networkFeeOverride: z.partialRecord(Network, z.string().regex(/^\d+(\.\d+)?$/)),
      sweepMinCents: z.partialRecord(Network, z.number().int().min(0)),
      confirmations: z.partialRecord(Network, z.number().int().min(1).max(100)),
    })
    .partial()
    .strict();
  app.put("/rules", async (req) => {
    const patch = RulesPatch.parse(req.body) as Partial<Rules>;
    const cur = getRules(db);
    if (patch.minAmountCents) patch.minAmountCents = { ...cur.minAmountCents, ...patch.minAmountCents };
    if (patch.confirmations) patch.confirmations = { ...cur.confirmations, ...patch.confirmations };
    return { rules: saveRules(db, patch) };
  });

  // ---- networks -------------------------------------------------------------------

  app.get("/networks", async () => {
    const testnet = isTestnet(db);
    const tokens = Object.fromEntries(
      TOKEN_NETWORKS.map((n) => {
        const hex = tokenChain(db, n).token;
        const bytes = Uint8Array.from(Buffer.from(hex.replace(/^0x/, ""), "hex"));
        return [n, n === "usdt_trc20" ? tronAddressFromEvmBytes(bytes) : getAddress(hex)];
      }),
    );
    return {
      testnet,
      enabled: getRules(db).enabledNetworks,
      available: NETWORK_IDS.map((id) => ({ id, title: NETWORKS[id].title, released: networkReadable(id, testnet), ready: networkReady(id) })),
      /** How far each network has been read, and when: an old time means its sources don't answer. */
      read: Object.fromEntries(
        (db.prepare("SELECT network, block_time, updated_at FROM chain_cursors WHERE mode = ?").all(testnet ? "testnet" : "mainnet") as {
          network: string;
          block_time: number;
          updated_at: number;
        }[]).map((c) => [c.network, { block_time: c.block_time, updated_at: c.updated_at }]),
      ),
      /** Only what the networks in use need: a coin that was turned off keeps its last rate, and nobody has to see it go stale. */
      rates: listRates(db).filter((r) => (neededAssets(db) as string[]).includes(r.asset)),
      /** USDT contract per network in the current mode (testnet ones can be overridden by env). */
      tokens,
      /** Explorer prefix for a transaction hash, per network in the current mode. */
      explorer_tx: Object.fromEntries(NETWORK_IDS.map((n) => [n, explorerPrefix(db, n)])),
      gas: { tron: ctx.keyring.gas("tron").address, evm: ctx.keyring.gas("evm").address },
    };
  });

  app.put("/networks", async (req) => {
    const b = z.object({ enabled: z.array(Network).min(1).optional(), testnet: z.boolean().optional() }).strict().parse(req.body);
    if (b.enabled) {
      // Only newly added networks are checked: one that is on already may just not work in this mode.
      const current = getRules(db).enabledNetworks;
      const added = b.enabled.filter((n) => !current.includes(n));
      const unreadable = added.filter((n) => !networkReadable(n, b.testnet ?? isTestnet(db)));
      if (unreadable.length) throw new ApiError(400, "network_unavailable", `No data source in this mode: ${unreadable.join(", ")}`);
      const noXpub = added.filter((n) => (n === "btc" || n === "ltc") && !getXpubText(db, n));
      if (noXpub.length) throw new ApiError(400, "xpub_required", `Add the wallet's public key (xpub) first: ${noXpub.join(", ")}`);
      saveRules(db, { enabledNetworks: b.enabled });
    }
    if (b.testnet !== undefined && b.testnet !== isTestnet(db)) {
      // The test networks are read from now on: what happened on them while the shop took real money is of no interest.
      if (b.testnet) db.prepare("DELETE FROM chain_cursors WHERE mode = 'testnet'").run();
      // A repeated request must not get an invoice of the other mode: it can't be paid now.
      db.prepare("DELETE FROM idempotency_keys").run();
      // What was said about gas and stuck money of the other mode must not keep this one quiet for a day.
      db.prepare("DELETE FROM settings WHERE key LIKE 'low_gas_notified_%' OR key LIKE 'stuck_notified_%'").run();
      setSetting(db, "testnet", b.testnet);
      if (!b.testnet) {
        // A shop that has given out no real address yet: nothing to look for in the weeks spent in test mode,
        // and reading them would hide the first real payment for an hour.
        const real = db.prepare("SELECT 1 FROM invoice_addresses a JOIN invoices i ON i.id = a.invoice_id WHERE i.testnet = 0 UNION ALL SELECT 1 FROM deposit_addresses WHERE testnet = 0 LIMIT 1").get();
        if (!real) db.prepare("DELETE FROM chain_cursors WHERE mode = 'mainnet'").run();
        // Shops reuse an open invoice for the same order: they are told to make a new one, for real money.
        const open = db.prepare("SELECT id FROM invoices i WHERE testnet = 1 AND status IN ('new', 'pending') AND NOT EXISTS (SELECT 1 FROM payments WHERE invoice_id = i.id)");
        for (const id of open.pluck().all() as string[]) cancelInvoice(db, id, now());
      }
      notify(db, modeChanged, { testnet: b.testnet });
    }
    return { testnet: isTestnet(db), enabled: getRules(db).enabledNetworks };
  });

  /** Can take payments right now: set up (USDT: collection address; BTC/LTC: xpub) and readable in this mode. */
  function networkReady(n: NetworkId): boolean {
    return networkAvailable(db, n) && (n === "btc" || n === "ltc" || !!getCollectAddress(db, n));
  }

  // ---- wallet ---------------------------------------------------------------------

  app.get("/wallet", async () => ({
    collect: Object.fromEntries(TOKEN_NETWORKS.map((n) => [n, getCollectAddress(db, n)])),
    gas: { tron: ctx.keyring.gas("tron").address, evm: ctx.keyring.gas("evm").address },
    xpubs: Object.fromEntries((["btc", "ltc"] as const).map((c) => [c, getXpubText(db, c)])),
    /** How many collections there are, for the tabs of the log. */
    sweeps: db
      .prepare(
        `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'review') AS review,
           COUNT(*) FILTER (WHERE status IN ('gas', 'transfer')) AS open FROM sweeps WHERE testnet = ?`,
      )
      .get(Number(isTestnet(db))) as { total: number; review: number; open: number },
    /** Cost of the collections of the last 30 days. */
    spent: gasSpentSince(db, now() - 30 * 86_400_000),
    received: receivedTotals(db),
  }));

  /** The log of collections of the current mode: all, under review, under way. Or of one invoice, whatever its mode. */
  app.get("/wallet/sweeps", async (req) => {
    const q = PageQuery.extend({ status: z.enum(["review", "open"]).optional(), invoice_id: z.string().optional() }).parse(req.query);
    const rows = db
      .prepare(
        `SELECT id, network, address, destination, amount, status, gas_tx, transfer_tx, gas_spent, error, created_at, finished_at FROM sweeps
         WHERE (@status IS NULL OR (CASE WHEN status IN ('gas', 'transfer') THEN 'open' ELSE status END) = @status)
           AND (testnet = @testnet OR @invoice IS NOT NULL)
           AND (@invoice IS NULL OR address IN (SELECT address FROM invoice_addresses WHERE invoice_id = @invoice))
           AND (@before IS NULL OR (created_at, id) < (SELECT created_at, id FROM sweeps WHERE id = @before))
         ORDER BY created_at DESC, id DESC LIMIT @limit`,
      )
      .all({ testnet: Number(isTestnet(db)), status: q.status ?? null, invoice: q.invoice_id ?? null, before: q.before ?? null, limit: q.limit }) as { id: string; network: NetworkId; amount: string }[];
    return {
      data: rows.map((s) => ({ ...s, amount: fromUnits(BigInt(s.amount), NETWORKS[s.network].decimals) })),
      next: rows.length === q.limit ? rows.at(-1)!.id : null,
    };
  });

  app.get("/wallet/gas", async () => {
    const data = await gasBalances(db, ctx.keyring, now());
    return { data, costs: transferCosts(db, data) };
  });

  /** "Check again" on a collection under review. */
  app.post("/wallet/sweeps/:id/recheck", async (req) => {
    if (!recheckSweep(db, (req.params as { id: string }).id, now())) throw new ApiError(404, "not_found", "No such collection under review");
    return { ok: true };
  });

  // BTC/LTC: the merchant's public key; returns the first addresses to compare with the wallet.
  app.put("/wallet/xpub", async (req) => {
    const b = Reauth.extend({
      network: z.enum(["btc", "ltc"]),
      xpub: z.string().trim().min(20).max(200),
      type: z.enum(["p2wpkh", "p2sh-p2wpkh", "p2pkh"]).optional(),
    }).parse(req.body);
    await reauth(b);
    try {
      const r = setXpub(db, b.network, b.xpub, b.type);
      notify(db, walletKeyChanged, { network: b.network, firstAddress: r.first[0]! });
      return { network: b.network, type: r.type, first_addresses: r.first };
    } catch (err) {
      if (err instanceof XpubError) throw new ApiError(400, "invalid_xpub", err.message);
      throw err;
    }
  });

  app.put("/wallet/collect", async (req) => {
    const b = Reauth.extend({ network: z.enum(TOKEN_NETWORKS as [string, ...string[]]), address: z.string().trim() }).parse(req.body);
    await reauth(b);
    const network = b.network as NetworkId;
    let address = b.address;
    if (network === "usdt_trc20") {
      if (!isTronAddress(address)) throw new ApiError(400, "invalid_address", "Not a TRON address (starts with T)");
    } else {
      if (!isAddress(address)) throw new ApiError(400, "invalid_address", "Not a BSC address (starts with 0x), or a character in it is wrong");
      address = getAddress(address);
    }
    const prev = getCollectAddress(db, network);
    setCollectAddress(db, network, address);
    notify(db, collectAddressChanged, { network, address, prev: prev ?? null });
    return { network, address };
  });

  // Words to confirm are chosen when the key is shown and checked on confirmation.
  let pendingCheck: number[] | null = null;
  app.post("/wallet/backup-key", async (req) => {
    await reauth(req.body);
    const words = fs.readFileSync(seedPath(ctx.dataDir), "utf8").trim().split(/\s+/);
    pendingCheck = pickPositions(words.length, 3);
    return { words, confirm_positions: pendingCheck.map((i) => i + 1) };
  });

  app.post("/wallet/backup-key/confirm", async (req) => {
    const b = z.object({ answers: z.record(z.string(), z.string()) }).parse(req.body);
    if (!pendingCheck) throw new ApiError(400, "show_first", "Show the backup key first");
    const words = fs.readFileSync(seedPath(ctx.dataDir), "utf8").trim().split(/\s+/);
    const ok = pendingCheck.every((i) => (b.answers[String(i + 1)] ?? "").trim().toLowerCase() === words[i]);
    if (!ok) throw new ApiError(400, "wrong_words", "The words don't match. Check your copy of the key.");
    pendingCheck = null;
    setSetting(db, "backup_key_confirmed", true);
    return { ok: true };
  });

  // ---- backup ---------------------------------------------------------------------

  app.get("/backup", async () => {
    const dir = path.join(ctx.dataDir, "backups");
    const last = listBackups(dir).at(-1);
    const daily = getAutoBackup(db);
    const r2 = getR2Backup(db);
    return {
      backed_up: !!ctx.backedUp,
      size: await packedSize(dir),
      telegram: { max_size: MAX_FILE_BYTES, linked: !!getTelegram(db)?.chatId, on: !!daily, last_at: daily?.lastAt ?? null, error: daily?.error ?? null },
      r2: { on: !!r2, url: r2?.bucket.url ?? null, folder: r2?.folder ?? null, keep_days: R2_KEEP_DAYS, last_at: r2?.lastAt ?? null, error: r2?.error ?? null },
      downloaded_at: getSetting<number>(db, "backup_downloaded_at") ?? null,
      key_confirmed: getSetting<boolean>(db, "backup_key_confirmed") ?? false,
      /** The server's own daily copy of the database; it lies on the same server. */
      auto: { last_at: last ? fs.statSync(path.join(dir, last)).mtimeMs : null, keep: ctx.backedUp ? HOSTED_KEEP : DAILY_KEEP },
    };
  });

  // The file is useless without the login password, so an open session is enough to take it.
  const backupLock = () => {
    const lock = readLock(ctx.dataDir);
    if (!lock) throw new ApiError(409, "login_again", "Log out and log in again: the file is locked with the password from the login");
    return lock;
  };

  // "Download backup": database + receiving seed file.
  app.post("/backup", async (_req, reply) => {
    const file = await packBackup(db, ctx.dataDir, backupLock());
    setSetting(db, "backup_downloaded_at", now());
    return reply
      .header("content-type", "application/octet-stream")
      .header("content-disposition", `attachment; filename="${backupFileName(now())}"`)
      .send(file);
  });

  // The same file to Telegram every day.
  app.put("/backup/telegram", async () => {
    backupLock();
    if (!getTelegram(db)?.chatId) throw new ApiError(409, "telegram_not_linked", "Link Telegram first");
    const { error } = await startAutoBackup(db, ctx.dataDir);
    return { on: true, error };
  });
  app.delete("/backup/telegram", async () => {
    stopAutoBackup(db);
    return { on: false };
  });

  // The same file to the owner's Cloudflare R2 bucket every day.
  app.put("/backup/r2", async (req) => {
    const b = z
      .object({
        url: z.string().trim().max(300).transform((u) => u.replace(/\/+$/, "")),
        key_id: z.string().trim().min(1).max(200).regex(/^[\w-]+$/),
        secret: z.string().trim().min(1).max(200),
      })
      .parse(req.body);
    if (!R2_URL.test(b.url)) throw new ApiError(400, "r2_url", "Not the address of an R2 bucket");
    const lock = backupLock();
    try {
      await startR2Backup(db, ctx.dataDir, lock, { url: b.url, keyId: b.key_id, secret: b.secret }, ctx.publicUrl);
    } catch (err) {
      throw new ApiError(400, "r2_rejected", (err as Error).message);
    }
    return { on: true };
  });
  app.delete("/backup/r2", async () => {
    stopR2Backup(db);
    return { on: false };
  });

  app.post("/wallet/withdraw-all", async (req) => {
    await reauth(req.body);
    if (!ctx.withdrawAll) throw new ApiError(503, "unavailable", "Withdraw is not available in this mode");
    void ctx.withdrawAll();
    return { started: true };
  });

  // ---- access ---------------------------------------------------------------------

  app.post("/password", async (req) => {
    const b = z.object({ current: z.string().max(256), password: z.string().max(256) }).parse(req.body);
    await confirmPassword(b.current);
    const weak = validatePassword(b.password);
    if (weak) throw new ApiError(400, "weak_password", weak);
    await setPassword(db, b.password);
    setBackupPassword(db, ctx.dataDir, b.password);
    return { ok: true, logged_out: true };
  });

  let pendingTotp: string | null = null;
  app.post("/2fa/setup", async (req) => {
    const owner = getOwner(db)!;
    if (owner.totpSecret) throw new ApiError(409, "already_enabled", "2FA is already on");
    // From then on the code replaces the password, so a stolen session must not be able to set its own.
    await reauth(req.body);
    pendingTotp = generateTotpSecret();
    return { secret: pendingTotp, otpauth_url: otpauthUrl(pendingTotp, owner.username) };
  });

  app.post("/2fa/enable", async (req) => {
    const b = z.object({ code: z.string() }).parse(req.body);
    if (!pendingTotp) throw new ApiError(400, "setup_first", "Start 2FA setup first");
    if (!verifyTotp(pendingTotp, b.code, now())) throw new ApiError(400, "wrong_code", "Wrong code, try the next one");
    setTotpSecret(db, pendingTotp);
    setSetting(db, "two_fa_skipped", false); // turned off later: the checklist asks again
    pendingTotp = null;
    return { enabled: true };
  });

  // The owner decided to go without it: only the checklist stops asking.
  app.post("/2fa/skip", async () => {
    setSetting(db, "two_fa_skipped", true);
    return { ok: true };
  });

  app.post("/2fa/disable", async (req) => {
    await reauth(req.body);
    setTotpSecret(db, null);
    return { enabled: false };
  });

  // ---- shop -----------------------------------------------------------------------

  const Shop = z.object({
    name: z.string().trim().max(80).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    logo: z.string().max(200_000).optional(), // data URL
    /** The payment page's; "auto" or unset: each customer's browser decides. */
    language: z.enum(["auto", "en", "ru"]).optional(),
    /** Where customers ask for help: a link, @telegram or an email. Shown on the checkout. */
    support: z.string().trim().max(200).optional(),
  });
  app.get("/shop", async () => getSetting(db, "shop") ?? {});
  app.put("/shop", async (req) => {
    const b = Shop.parse(req.body);
    const next = { ...(getSetting<object>(db, "shop") ?? {}), ...b };
    setSetting(db, "shop", next);
    return next;
  });

  // ---- AML (Didit) ----------------------------------------------------------------

  app.get("/aml", async () => {
    const s = getSetting<AmlSettings>(db, "aml");
    return { enabled: !!s?.enabled, has_key: !!s?.apiKey, threshold: s?.threshold ?? 70 };
  });
  app.put("/aml", async (req) => {
    const b = z
      .object({ enabled: z.boolean().optional(), api_key: z.string().trim().max(200).optional(), threshold: z.number().int().min(1).max(100).optional() })
      .strict()
      .parse(req.body);
    const cur = getSetting<AmlSettings>(db, "aml");
    const willEnable = b.enabled ?? !!cur?.enabled;
    if (willEnable && !(b.api_key ?? cur?.apiKey)) throw new ApiError(400, "api_key_required", "Paste your Didit API key first");
    const next = saveAml(db, {
      ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
      ...(b.api_key !== undefined ? { apiKey: b.api_key } : {}),
      ...(b.threshold !== undefined ? { threshold: b.threshold } : {}),
    });
    return { enabled: next.enabled, has_key: !!next.apiKey, threshold: next.threshold };
  });

  // ---- TRON energy rental (CatFee, TronPool or Tronergy) ------------------------------------------

  app.get("/energy", async () => {
    const s = getSetting<EnergySettings>(db, "energy_rental");
    let balance: string | null = null;
    const on = getEnergy(db);
    if (on) balance = await energyProvider(db, on).balanceSun().then((b) => fromUnits(b, 6), () => null);
    return {
      provider: s ? providerOf(s) : "catfee",
      providers: ENERGY_PROVIDERS.map((id) => ({ id, available: providerAvailable(db, id) })),
      enabled: !!s?.enabled, has_key: !!s && hasKeys(s), max_trx: s?.maxTrx ?? "5", balance_trx: balance };
  });
  app.put("/energy", async (req) => {
    const b = z
      .object({
        enabled: z.boolean().optional(),
        provider: z.enum(ENERGY_PROVIDERS as ["catfee", "tronpool", "tronergy"]).optional(),
        api_key: z.string().trim().max(200).optional(),
        api_secret: z.string().trim().max(200).optional(),
        max_trx: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
      })
      .strict()
      .parse(req.body);
    const cur = getSetting<EnergySettings>(db, "energy_rental");
    const willEnable = b.enabled ?? !!cur?.enabled;
    const provider = b.provider ?? (cur ? providerOf(cur) : "catfee");
    // Another service: the saved key belongs to the old one and must never be sent to the new one.
    const switched = !!cur && provider !== providerOf(cur);
    const apiKey = b.api_key ?? (switched ? "" : cur?.apiKey ?? "");
    const apiSecret = b.api_secret ?? (switched ? "" : cur?.apiSecret ?? "");
    if (willEnable && !hasKeys({ provider, apiKey, apiSecret })) {
      throw new ApiError(400, "api_key_required", "Paste the rental service's API key (and secret, if it has one) first");
    }
    if (willEnable && !providerAvailable(db, provider)) {
      throw new ApiError(400, "provider_mainnet_only", "This rental service works on mainnet only; use CatFee on testnet");
    }
    const next = saveEnergy(db, {
      ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
      ...(b.provider !== undefined ? { provider: b.provider } : {}),
      apiKey,
      apiSecret,
      ...(b.max_trx !== undefined ? { maxTrx: b.max_trx } : {}),
    });
    return { provider: providerOf(next), enabled: next.enabled, has_key: hasKeys(next), max_trx: next.maxTrx };
  });

  // ---- telegram -------------------------------------------------------------------

  app.get("/telegram", async () => {
    const tg = getTelegram(db);
    if (!tg) return { connected: false };
    return { connected: true, bot: tg.botUsername, linked: !!tg.chatId, chat_id: tg.chatId, name: tg.user?.name || null, username: tg.user?.username ?? null, lang: telegramLang(db) };
  });
  app.post("/telegram", async (req) => {
    const b = z.object({ bot_token: z.string().trim().regex(/^\d+:[\w-]+$/, "Looks like not a bot token"), lang: z.enum(["en", "ru"]).optional() }).parse(req.body);
    try {
      return { link: await connectBot(db, b.bot_token, b.lang) };
    } catch (err) {
      throw new ApiError(400, "telegram_rejected", (err as Error).message);
    }
  });
  app.put("/telegram/lang", async (req) => {
    const { lang } = z.object({ lang: z.enum(["en", "ru"]) }).parse(req.body);
    setTelegramLang(db, lang);
    return { lang };
  });
  app.delete("/telegram", async () => {
    disconnectBot(db);
    return { connected: false };
  });

  // ---- webhooks -------------------------------------------------------------------

  app.get("/webhooks", async () => {
    const cfg = getWebhookConfig(db);
    return { url: cfg.url, secret: cfg.secret };
  });
  /** The log of deliveries: all, or of one invoice. */
  app.get("/webhooks/events", async (req) => {
    const q = PageQuery.extend({ invoice_id: z.string().optional() }).parse(req.query);
    const data = db
      .prepare(
        `SELECT id, invoice_id, type, status, attempts, last_status, last_error, created_at, delivered_at FROM webhook_events
         WHERE (@invoice IS NULL OR invoice_id = @invoice)
           AND (@before IS NULL OR rowid < (SELECT rowid FROM webhook_events WHERE id = @before))
         ORDER BY rowid DESC LIMIT @limit`,
      )
      .all({ invoice: q.invoice_id ?? null, before: q.before ?? null, limit: q.limit }) as { id: string }[];
    return { data, next: data.length === q.limit ? data.at(-1)!.id : null };
  });
  app.put("/webhooks", async (req) => {
    const b = z.object({ url: z.url({ protocol: /^https?$/ }).max(2048).nullable() }).parse(req.body);
    setSetting(db, "webhook_url", b.url);
    return { url: b.url };
  });
  // The old one leaked, or somebody who has left knows it: whoever holds it can tell the shop "paid".
  app.post("/webhooks/secret", async (req) => {
    await reauth(req.body);
    return { secret: rotateWebhookSecret(db) };
  });
  app.post("/webhooks/:id/resend", async (req) => {
    if (!resendEvent(db, (req.params as { id: string }).id, now())) throw new ApiError(404, "not_found", "Event not found");
    return { ok: true };
  });
}

function pickPositions(total: number, count: number): number[] {
  const set = new Set<number>();
  while (set.size < count) set.add(crypto.randomInt(total));
  return [...set].sort((a, b) => a - b);
}


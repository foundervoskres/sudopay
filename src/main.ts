import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { scheduleBackups } from "./db/backup.js";
import { applyPendingRestore, skipAddressIndexes } from "./db/archive.js";
import fs from "node:fs";
import { createOwner, getOwner } from "./auth/owner.js";
import { seedDemo } from "./demo.js";
import { randomToken } from "./auth/tokens.js";
import { buildApp } from "./http/app.js";
import { refreshRates } from "./rates/rates.js";
import { deliverDue } from "./webhooks/outbox.js";
import { Keyring, loadOrCreateMnemonic } from "./chain/keys.js";
import { isTestnet, TOKEN_NETWORKS } from "./chain/chains.js";
import { TokenWatcher } from "./chain/watcher.js";
import { UtxoWatcher } from "./chain/utxo-watcher.js";
import { utxoChain } from "./chain/utxo-sources.js";
import { EvmSweeper } from "./sweep/evm.js";
import { TronSweeper } from "./sweep/tron.js";
import { withSweepLock } from "./sweep/lock.js";
import { getCollectAddress } from "./sweep/common.js";
import { notify, say, telegramTick } from "./notify/telegram.js";
import { amlTick } from "./aml/didit.js";
import { getSetting, setSetting } from "./db/settings.js";
import { fromUnits } from "./money/decimal.js";
import type { Keyring as KeyringT } from "./chain/keys.js";
import { getRules } from "./invoices/rules.js";
import { recomputeInvoice } from "./invoices/service.js";
import type { DB } from "./db/index.js";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

async function main() {
  const cfg = loadConfig();
  // The live demo starts from scratch every time: a fresh database with the demo shop.
  if (cfg.demo) for (const f of ["", "-wal", "-shm"]) fs.rmSync(cfg.dbFile + f, { force: true });
  const restored = applyPendingRestore(cfg.dataDir, cfg.dbFile, cfg.backupDir);
  const db = openDb(cfg.dbFile);
  const m = migrate(db, { snapshotDir: cfg.backupDir });
  if (m.from !== m.to) log(`database migrated v${m.from} -> v${m.to}${m.snapshot ? ` (snapshot: ${m.snapshot})` : ""}`);
  if (restored) {
    skipAddressIndexes(db);
    log("restored from backup (previous files kept in the backups folder)");
  }

  const keyring = new Keyring(loadOrCreateMnemonic(cfg.dataDir));
  if (cfg.demo) {
    await createOwner(db, "demo", randomToken(24));
    const counts = seedDemo(db, keyring, { lang: process.env.SUDOPAY_DEMO_LANG === "ru" ? "ru" : "en", testnet: true });
    log(`demo mode: ${Object.values(counts).reduce((a, b) => a + b, 0)} demo invoices, testnets, open login`);
  }

  let setupCode: string | undefined;
  if (!getOwner(db)) {
    setupCode = randomToken(9);
    log("=".repeat(60));
    log(`First start. Open ${cfg.publicUrl} and enter this install code:`);
    log(`    ${setupCode}`);
    log("=".repeat(60));
  }

  const withdrawAll = () => withdrawEverything(db, keyring);
  const app = await buildApp({
    db,
    keyring,
    withdrawAll,
    dataDir: cfg.dataDir,
    dbFile: cfg.dbFile,
    publicUrl: cfg.publicUrl,
    setupCode,
    trustProxy: process.env.SUDOPAY_TRUST_PROXY === "1",
    restart: () => void shutdown("restore"),
    demo: cfg.demo,
  });
  await app.listen({ port: cfg.port, host: cfg.host });
  log(`SudoPay listening on ${cfg.host}:${cfg.port}`);

  // The demo has no gas, no Telegram and nothing worth backing up: it only watches the testnets.
  const stopBackups = cfg.demo ? () => undefined : scheduleBackups(db, cfg.backupDir, log);
  const loops = [
    every(60_000, () => refreshRates(db, { log })),
    every(2_000, () => deliverDue(db)),
    every(5_000, () => watchNetworks(db)),
    every(60_000, async () => expireUnopened(db)),
    ...(cfg.demo
      ? []
      : [
          every(15_000, () => sweepNetworks(db, keyring)),
          every(5_000, () => telegramTick(db, fetch, log)),
          every(30_000, () => amlTick(db, { log })),
          every(10 * 60_000, () => checkGas(db, keyring)),
        ]),
  ];
  // Once a day the demo exits; the host starts it again with fresh data.
  if (cfg.demo) setTimeout(() => void shutdown("daily demo reset"), 24 * 60 * 60_000).unref();

  const shutdown = async (signal: string) => {
    log(`${signal} received, shutting down`);
    stopBackups();
    loops.forEach((stop) => stop());
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

const watchers = new Map<string, { watcher: TokenWatcher | UtxoWatcher; lastTick: number }>();
const IDLE_POLL_MS = 30_000;

/** Reads every enabled USDT network: every 5 s while invoices are open, every 30 s otherwise. */
async function watchNetworks(db: DB): Promise<void> {
  const mode = isTestnet(db) ? "testnet" : "mainnet";
  const enabled = getRules(db).enabledNetworks;
  const now = Date.now();
  const open = (db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE status IN ('pending', 'detected')").get() as {
    n: number;
  }).n;
  for (const network of [...TOKEN_NETWORKS, "btc", "ltc"] as const) {
    if (!enabled.includes(network)) continue;
    const key = `${network}:${mode}`;
    let w = watchers.get(key);
    if (!w) {
      if ((network === "btc" || network === "ltc") && !utxoChain(network, mode === "testnet")) continue;
      const watcher = network === "btc" || network === "ltc" ? new UtxoWatcher(db, network, log) : new TokenWatcher(db, network, log);
      w = { watcher, lastTick: 0 };
      watchers.set(key, w);
    }
    if (!open && now - w.lastTick < IDLE_POLL_MS) continue;
    try {
      await w.watcher.tick(now);
      w.lastTick = now;
    } catch (err) {
      log(`${network}: ${(err as Error).message}`);
    }
  }
}

const sweepers = new Map<string, EvmSweeper | TronSweeper>();

/** Collects USDT from receiving addresses to the merchant's addresses. */
async function sweepNetworks(db: DB, keyring: KeyringT): Promise<void> {
  const mode = isTestnet(db) ? "testnet" : "mainnet";
  const enabled = getRules(db).enabledNetworks;
  for (const network of TOKEN_NETWORKS) {
    if (!enabled.includes(network)) continue;
    const sweeper = sweeperFor(db, keyring, network);
    try {
      // Skips this round while `rescue` runs from the console.
      await withSweepLock(db, "server", () => sweeper.tick());
    } catch (err) {
      log(`${network} sweep: ${(err as Error).message}`);
    }
  }
}

function sweeperFor(db: DB, keyring: KeyringT, network: (typeof TOKEN_NETWORKS)[number]): EvmSweeper | TronSweeper {
  const key = `${network}:${isTestnet(db) ? "testnet" : "mainnet"}`;
  let s = sweepers.get(key);
  if (!s) {
    s = network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log);
    sweepers.set(key, s);
  }
  return s;
}

/** "Withdraw everything" from the admin: start sweeps for every address; the sweep loop finishes them. */
async function withdrawEverything(db: DB, keyring: KeyringT): Promise<void> {
  for (const network of TOKEN_NETWORKS) {
    const destination = getCollectAddress(db, network);
    if (!destination) continue;
    const sweeper = sweeperFor(db, keyring, network);
    try {
      await withSweepLock(db, "server", async () => {
        const n = await sweeper.startAll(destination);
        log(`${network}: withdraw all started for ${n} address(es)`);
      });
    } catch (err) {
      log(`${network} withdraw all: ${(err as Error).message}`);
    }
  }
}

/** Gas wallet running low: one Telegram message a day per network. */
const LOW_GAS: Record<string, { min: bigint; decimals: number; coin: string }> = {
  usdt_trc20: { min: 30_000_000n, decimals: 6, coin: "TRX" },
  usdt_bep20: { min: 2_000_000_000_000_000n, decimals: 18, coin: "BNB" },
};

async function checkGas(db: DB, keyring: KeyringT): Promise<void> {
  const enabled = getRules(db).enabledNetworks;
  for (const network of TOKEN_NETWORKS) {
    if (!enabled.includes(network)) continue;
    const s = sweeperFor(db, keyring, network);
    const address = keyring.gas(network === "usdt_trc20" ? "tron" : "evm").address;
    const balance = s instanceof TronSweeper ? await s.trxBalance(address) : await s.nativeBalance(address);
    const cfg = LOW_GAS[network]!;
    const key = `low_gas_notified_${network}`;
    if (balance >= cfg.min) continue;
    const last = getSetting<number>(db, key) ?? 0;
    if (Date.now() - last < 86_400_000) continue;
    setSetting(db, key, Date.now());
    const have = `${fromUnits(balance, cfg.decimals, 0)} ${cfg.coin}`;
    notify(db, "low_gas", say(db, {
      en: `Gas wallet is low: ${have}. Top up ${address} or collections will stop.`,
      ru: `Мало газа: ${have}. Пополните ${address}, иначе сбор остановится.`,
    }));
  }
}

/** Invoices nobody opened have no address to watch; they expire by the server clock. */
function expireUnopened(db: DB): void {
  const now = Date.now();
  const ids = db.prepare("SELECT id FROM invoices WHERE status = 'new' AND expires_at <= ?").all(now) as { id: string }[];
  for (const { id } of ids) recomputeInvoice(db, id, now, now);
}

/** Runs `fn` now and then `ms` after each run finishes (never overlapping). */
function every(ms: number, fn: () => Promise<unknown>): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const run = async () => {
    try {
      await fn();
    } catch (err) {
      log(`background task failed: ${(err as Error).message}`);
    }
    if (!stopped) timer = setTimeout(run, ms);
  };
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

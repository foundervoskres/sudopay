import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { DAILY_KEEP, HOSTED_KEEP, scheduleBackups } from "./db/backup.js";
import { afterRestore, applyPendingRestore } from "./db/archive.js";
import fs from "node:fs";
import { createOwner, getOwner } from "./auth/owner.js";
import { hostedDefaults, releaseFromHosting } from "./hosted.js";
import { seedDemo } from "./demo.js";
import { randomToken } from "./auth/tokens.js";
import { buildApp } from "./http/app.js";
import { refreshFiat } from "./rates/fiat.js";
import { refreshRates } from "./rates/rates.js";
import { deliverDue } from "./webhooks/outbox.js";
import { Keyring, loadOrCreateMnemonic } from "./chain/keys.js";
import { isTestnet, TOKEN_NETWORKS } from "./chain/chains.js";
import { sourcesRev } from "./chain/sources.js";
import { WATCHED_NETWORKS, watchNetwork } from "./chain/watch-network.js";
import { EvmSweeper } from "./sweep/evm.js";
import { TronSweeper } from "./sweep/tron.js";
import { withSweepLock } from "./sweep/lock.js";
import { getCollectAddress } from "./sweep/common.js";
import { notify, telegramTick } from "./notify/telegram.js";
import { restoredFromBackup } from "./notify/messages.js";
import { autoBackupTick } from "./notify/auto-backup.js";
import { checkSources, checkStuck, dailySummary } from "./notify/reports.js";
import { checkUpdate } from "./notify/updates.js";
import { amlTick } from "./aml/didit.js";
import type { Keyring as KeyringT } from "./chain/keys.js";
import { recomputeInvoice } from "./invoices/service.js";
import { settlePayments } from "./invoices/deposits.js";
import { checkGas } from "./sweep/gas.js";
import type { DB } from "./db/index.js";

const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

async function main() {
  const startedAt = Date.now();
  const cfg = loadConfig();
  // The live demo starts from scratch every time: a fresh database with the demo shop.
  if (cfg.demo) for (const f of ["", "-wal", "-shm"]) fs.rmSync(cfg.dbFile + f, { force: true });
  const restored = applyPendingRestore(cfg.dataDir, cfg.dbFile, cfg.backupDir);
  const db = openDb(cfg.dbFile);
  if (restored) afterRestore(db);
  const m = migrate(db, { snapshotDir: cfg.backupDir });
  if (m.from !== m.to) log(`database migrated v${m.from} -> v${m.to}${m.snapshot ? ` (snapshot: ${m.snapshot})` : ""}`);
  if (restored) {
    log("restored from backup (previous files kept in the backups folder)");
    notify(db, restoredFromBackup, { addresses: TOKEN_NETWORKS.flatMap((network) => ({ network, address: getCollectAddress(db, network) ?? "" })).filter((a) => a.address) });
  }

  if (cfg.cloudUrl) hostedDefaults(db);
  else releaseFromHosting(db);

  const keyring = new Keyring(loadOrCreateMnemonic(cfg.dataDir));
  if (cfg.demo) {
    await createOwner(db, "demo", randomToken(24));
    const counts = seedDemo(db, keyring, { lang: process.env.SUDOPAY_DEMO_LANG === "ru" ? "ru" : "en", testnet: true });
    log(`demo mode: ${Object.values(counts).reduce((a, b) => a + b, 0)} demo invoices, testnets, open login`);
  }

  let setupCode: string | undefined;
  if (!getOwner(db) && cfg.setupCode) {
    setupCode = cfg.setupCode;
    log("First start: the install code is the one from SUDOPAY_SETUP_CODE");
  } else if (!getOwner(db)) {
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
    cloudUrl: cfg.cloudUrl,
    backedUp: cfg.backedUp,
    cashier: cfg.cashier,
    version,
  });
  await app.listen({ port: cfg.port, host: cfg.host });
  log(`SudoPay listening on ${cfg.host}:${cfg.port}`);

  // The demo has no gas, no Telegram and nothing worth backing up: it only watches the testnets.
  const stopBackups = cfg.demo ? () => undefined : scheduleBackups(db, cfg.backupDir, log, cfg.backedUp ? HOSTED_KEEP : DAILY_KEEP);
  const loops = [
    every(60_000, () => refreshRates(db, { log })),
    every(10 * 60_000, () => refreshFiat(db, { log })),
    every(2_000, () => deliverDue(db)),
    ...WATCHED_NETWORKS.map((network) =>
      every(5_000, async () => {
        await watchNetwork(db, network, log);
        settlePayments(db);
      }),
    ),
    every(60_000, async () => expireUnopened(db)),
    ...(cfg.demo
      ? []
      : [
          every(15_000, () => sweepNetworks(db, keyring)),
          every(5_000, () => telegramTick(db, cfg.publicUrl, fetch, log)),
          every(60_000, () => autoBackupTick(db, cfg.dataDir)),
          every(30_000, async () => {
            await amlTick(db, { log });
            settlePayments(db);
          }),
          every(10 * 60_000, () => checkGas(db, keyring)),
          // Hosted shops are updated by the hosting.
          ...(cfg.cloudUrl ? [] : [every(3_600_000, () => checkUpdate(db, version))]),
          every(60_000, async () => {
            checkSources(db, startedAt);
            checkStuck(db);
            dailySummary(db);
          }),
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

const sweepers = new Map<string, { sweeper: EvmSweeper | TronSweeper; rev: number }>();

/** Collects USDT from receiving addresses to the merchant's addresses. */
async function sweepNetworks(db: DB, keyring: KeyringT): Promise<void> {
  for (const network of TOKEN_NETWORKS) {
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
  const rev = sourcesRev(db, network, isTestnet(db));
  let s = sweepers.get(key);
  if (!s || s.rev !== rev) {
    s = { sweeper: network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log), rev };
    sweepers.set(key, s);
  }
  return s.sweeper;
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

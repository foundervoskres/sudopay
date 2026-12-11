import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { scheduleBackups } from "./db/backup.js";
import { getOwner } from "./auth/owner.js";
import { randomToken } from "./auth/tokens.js";
import { buildApp } from "./http/app.js";
import { refreshRates } from "./rates/rates.js";
import { deliverDue } from "./webhooks/outbox.js";
import { Keyring, loadOrCreateMnemonic } from "./chain/keys.js";
import { isTestnet, TOKEN_NETWORKS } from "./chain/chains.js";
import { TokenWatcher } from "./chain/watcher.js";
import { EvmSweeper } from "./sweep/evm.js";
import { TronSweeper } from "./sweep/tron.js";
import { withSweepLock } from "./sweep/lock.js";
import type { Keyring as KeyringT } from "./chain/keys.js";
import { getRules } from "./invoices/rules.js";
import { recomputeInvoice } from "./invoices/service.js";
import type { DB } from "./db/index.js";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

async function main() {
  const cfg = loadConfig();
  const db = openDb(cfg.dbFile);
  const m = migrate(db, { snapshotDir: cfg.backupDir });
  if (m.from !== m.to) log(`database migrated v${m.from} -> v${m.to}${m.snapshot ? ` (snapshot: ${m.snapshot})` : ""}`);

  let setupCode: string | undefined;
  if (!getOwner(db)) {
    setupCode = randomToken(9);
    log("=".repeat(60));
    log(`First start. Open ${cfg.publicUrl} and enter this install code:`);
    log(`    ${setupCode}`);
    log("=".repeat(60));
  }

  const keyring = new Keyring(loadOrCreateMnemonic(cfg.dataDir));
  const app = await buildApp({ db, keyring, publicUrl: cfg.publicUrl, setupCode, trustProxy: process.env.SUDOPAY_TRUST_PROXY === "1" });
  await app.listen({ port: cfg.port, host: cfg.host });
  log(`SudoPay listening on ${cfg.host}:${cfg.port}`);

  const stopBackups = scheduleBackups(db, cfg.backupDir, log);
  const loops = [
    every(60_000, () => refreshRates(db, { log })),
    every(2_000, () => deliverDue(db)),
    every(5_000, () => watchNetworks(db)),
    every(15_000, () => sweepNetworks(db, keyring)),
    every(60_000, async () => expireUnopened(db)),
  ];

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

const watchers = new Map<string, { watcher: TokenWatcher; lastTick: number }>();
const IDLE_POLL_MS = 30_000;

/** Reads every enabled USDT network: every 5 s while invoices are open, every 30 s otherwise. */
async function watchNetworks(db: DB): Promise<void> {
  const mode = isTestnet(db) ? "testnet" : "mainnet";
  const enabled = getRules(db).enabledNetworks;
  const now = Date.now();
  const open = (db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE status IN ('pending', 'detected')").get() as {
    n: number;
  }).n;
  for (const network of TOKEN_NETWORKS) {
    if (!enabled.includes(network)) continue;
    const key = `${network}:${mode}`;
    let w = watchers.get(key);
    if (!w) {
      w = { watcher: new TokenWatcher(db, network, log), lastTick: 0 };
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
    const key = `${network}:${mode}`;
    let s = sweepers.get(key);
    if (!s) {
      s = network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log);
      sweepers.set(key, s);
    }
    const sweeper = s;
    try {
      // Skips this round while `rescue` runs from the console.
      await withSweepLock(db, "server", () => sweeper.tick());
    } catch (err) {
      log(`${network} sweep: ${(err as Error).message}`);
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

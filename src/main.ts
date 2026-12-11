import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { scheduleBackups } from "./db/backup.js";
import { getOwner } from "./auth/owner.js";
import { randomToken } from "./auth/tokens.js";
import { buildApp } from "./http/app.js";
import { refreshRates } from "./rates/rates.js";
import { deliverDue } from "./webhooks/outbox.js";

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

  const app = await buildApp({ db, publicUrl: cfg.publicUrl, setupCode, trustProxy: process.env.SUDOPAY_TRUST_PROXY === "1" });
  await app.listen({ port: cfg.port, host: cfg.host });
  log(`SudoPay listening on ${cfg.host}:${cfg.port}`);

  const stopBackups = scheduleBackups(db, cfg.backupDir, log);
  const loops = [
    every(60_000, () => refreshRates(db, { log })),
    every(2_000, () => deliverDue(db)),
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

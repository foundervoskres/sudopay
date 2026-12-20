import path from "node:path";
import { buildCloud } from "./app.js";
import { loadCloudConfig } from "./config.js";
import { allShops, openCloudDb } from "./db.js";
import { dockerHost } from "./docker.js";
import { bnbBalance, bnbSender } from "./gas.js";
import { mailer, telegramToUs } from "./mail.js";
import { weeklyReport } from "./report.js";
import { alertAdmin, backupAll, checkAll, type Deps } from "./watch.js";

const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

const cfg = loadCloudConfig();
const db = openCloudDb(path.join(cfg.dataDir, "cloud.db"));
const host = dockerHost(db, cfg);
const deps: Deps = { db, cfg, host, mail: mailer(cfg, log), us: cfg.telegram && telegramToUs(cfg.telegram), sendBnb: cfg.gas && bnbSender(cfg.gas), bnbLeft: cfg.gas && bnbBalance(cfg.gas), log };
for (const [what, on] of Object.entries({ mail: cfg.mail, "Telegram for us": cfg.telegram, cashier: cfg.cashier, "BNB gas": cfg.gas, "off-server backup": cfg.backup })) {
  if (!on) log(`not configured: ${what}`);
}

await host.prepare();
const app = buildCloud(deps);
await app.listen({ port: cfg.port, host: "127.0.0.1" });
await host.route().catch((err: Error) => alertAdmin(deps, "Caddy refused the sites", err.message)); // the old ones still work
log(`cloud is at ${cfg.url}, shops run ${cfg.image}`);

// A new CLOUD_IMAGE reaches the shops here, one by one.
for (const shop of allShops(db)) {
  await host.ensure(shop).catch((err: Error) => alertAdmin(deps, `${shop.name} did not start`, err.message));
}

const every = (ms: number, fn: () => Promise<void>) => {
  const loop = async () => {
    await fn().catch((err: Error) => log(`background task failed: ${err.message}`));
    setTimeout(loop, ms);
  };
  void loop();
};
every(5 * 60_000, () => checkAll(deps));
if (cfg.backup) every(3_600_000, () => backupAll(deps));
every(10 * 60_000, () => weeklyReport(deps));

for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));

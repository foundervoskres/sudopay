import path from "node:path";

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  dbFile: string;
  backupDir: string;
  /** Public base URL used in checkout links, e.g. https://pay.example.com */
  publicUrl: string;
  /** Public live demo: fresh demo data on every start, open login, dangerous actions off. */
  demo: boolean;
  /** The install code, when whoever starts the server has to know it beforehand. Default: a random one, printed in the log. */
  setupCode: string | null;
  /** Set when someone hosts this shop for the owner: where they reset the password and pay for the hosting. */
  cloudUrl: string | null;
  /** Whoever runs the server copies this shop elsewhere by itself, so the owner is not asked to. */
  backedUp: boolean;
  /** The hosting's own shop, where the others pay for it: the admin says so, not to be taken for a customer's. */
  cashier: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.SUDOPAY_DATA_DIR ?? "./data");
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT must be a valid port number, got "${env.PORT}"`);
  }
  return {
    port,
    host: env.HOST ?? "0.0.0.0",
    dataDir,
    dbFile: path.join(dataDir, "sudopay.db"),
    backupDir: path.join(dataDir, "backups"),
    publicUrl: (env.SUDOPAY_PUBLIC_URL ?? env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`).replace(/\/+$/, ""),
    demo: env.SUDOPAY_DEMO === "1",
    setupCode: env.SUDOPAY_SETUP_CODE?.trim() || null,
    cloudUrl: env.SUDOPAY_CLOUD_URL?.replace(/\/+$/, "") || null,
    backedUp: !!env.SUDOPAY_CLOUD_URL || env.SUDOPAY_CASHIER === "1",
    cashier: env.SUDOPAY_CASHIER === "1",
  };
}

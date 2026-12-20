/** Everything the cloud needs to know, from the environment. `.env.example` explains each line. */
export interface CloudConfig {
  /** The sign-up site, like https://example.com; shops live at https://<name>.example.com. */
  url: string;
  port: number;
  dataDir: string;
  /** The same folder as Docker knows it (a volume name or a host path), to put it into the backup. */
  dataMount: string;
  /** The ordinary SudoPay image every shop runs. */
  image: string;
  caddyAdmin: string;
  maxShops: number;
  mail: { key: string; from: string } | null;
  /** Where we hear about trouble and the week: a bot and the chat it writes to. */
  telegram: { token: string; chat: string } | null;
  /** Our own SudoPay that takes the monthly payments. */
  cashier: { url: string; key: string; secret: string } | null;
  /** The wallet that fills the shops' BNB gas wallets. */
  gas: { key: `0x${string}`; rpc: string } | null;
  backup: boolean;
}

export function loadCloudConfig(env: NodeJS.ProcessEnv = process.env): CloudConfig {
  const need = (name: string) => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  return {
    url: need("CLOUD_URL").replace(/\/+$/, ""),
    port: Number(env.CLOUD_PORT ?? 3000),
    dataDir: env.CLOUD_DATA_DIR ?? "./data/cloud",
    dataMount: env.CLOUD_DATA_MOUNT ?? "cloud-data",
    image: need("CLOUD_IMAGE"),
    caddyAdmin: env.CLOUD_CADDY_ADMIN ?? "http://127.0.0.1:2019",
    maxShops: Number(env.CLOUD_MAX_SHOPS ?? 100),
    mail: env.CLOUD_MAIL_KEY ? { key: env.CLOUD_MAIL_KEY, from: need("CLOUD_MAIL_FROM") } : null,
    telegram: env.CLOUD_TELEGRAM_TOKEN ? { token: env.CLOUD_TELEGRAM_TOKEN, chat: need("CLOUD_TELEGRAM_CHAT") } : null,
    cashier: env.CASHIER_KEY ? { url: need("CASHIER_URL").replace(/\/+$/, ""), key: env.CASHIER_KEY, secret: need("CASHIER_SECRET") } : null,
    gas: env.CLOUD_GAS_KEY ? { key: env.CLOUD_GAS_KEY as `0x${string}`, rpc: env.CLOUD_BSC_RPC || "https://bsc-dataseed.bnbchain.org" } : null,
    backup: !!env.RESTIC_REPOSITORY,
  };
}

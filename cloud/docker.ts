import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { HostedStatus } from "../src/hosted.js";
import type { CloudConfig } from "./config.js";
import { orderFor } from "./billing.js";
import { allShops, type CloudDB, type Shop } from "./db.js";

const run = promisify(execFile);
const NETWORK = "shops";
const PRIVATE = "169.254.0.0/16,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16";

async function docker(args: string[], timeout = 60_000): Promise<string> {
  const { stdout } = await run("docker", args, { timeout, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

/** The container, its volume and nothing else belong to one shop. */
const box = (shop: Pick<Shop, "name">) => `shop-${shop.name}`;
const portOf = (shop: Pick<Shop, "id">) => 20_000 + shop.id;

export function shopUrl(cfg: CloudConfig, name: string): string {
  const u = new URL(cfg.url);
  return `${u.protocol}//${name}.${u.host}`;
}

/** Everything that touches Docker and Caddy, so tests can stand in for it. */
export interface Host {
  prepare(): Promise<void>;
  /** Starts the shop if it isn't running, or runs an image other than the configured one. */
  ensure(shop: Shop): Promise<void>;
  tell(shop: Shop, now: number): Promise<HostedStatus>;
  resetPassword(shop: Shop): Promise<string>;
  route(): Promise<void>;
  backup(): Promise<void>;
}

export function dockerHost(db: CloudDB, cfg: CloudConfig): Host {
  return {
    /** Shops share a network where containers can't reach each other; Caddy gets to them through the host. */
    async prepare() {
      await docker(["network", "inspect", NETWORK]).catch(() =>
        docker(["network", "create", "--opt", "com.docker.network.bridge.enable_icc=false", "--opt", "com.docker.network.bridge.name=br-shops", NETWORK]),
      );
      // Owners choose where webhooks go: not into the provider's internal network. Docker forgets the rule on a reboot, so it is set on every start.
      const rule = `DOCKER-USER -i br-shops -d ${PRIVATE} -j DROP`;
      const check = PRIVATE.split(",").map((net) => `iptables -C DOCKER-USER -i br-shops -d ${net} -j DROP`).join(" && ");
      await docker(["run", "--rm", "--network", "host", "--cap-add", "NET_ADMIN", "--entrypoint", "sh", "docker:28-dind", "-c", `(${check}) 2>/dev/null || iptables -I ${rule}`], 300_000);
    },

    async ensure(shop) {
      const want = await docker(["image", "inspect", "--format", "{{.Id}}", cfg.image]);
      const have = await docker(["inspect", "--format", "{{.Image}} {{.State.Running}}", box(shop)]).catch(() => null);
      if (have !== `${want} true`) {
        if (have) await docker(["rm", "-f", box(shop)]);
        const env = {
          SUDOPAY_PUBLIC_URL: shopUrl(cfg, shop.name),
          SUDOPAY_TRUST_PROXY: "1",
          SUDOPAY_CLOUD_URL: cfg.url,
          SUDOPAY_SETUP_CODE: shop.setup_code,
        };
        await docker([
          ...["run", "-d", "--name", box(shop), "--restart", "unless-stopped", "--network", NETWORK],
          ...["-p", `127.0.0.1:${portOf(shop)}:8080`, "-v", `${box(shop)}:/data`],
          ...["--memory", "256m", "--cpus", "1", "--pids-limit", "128", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"],
          ...["--log-opt", "max-size=10m", "--log-opt", "max-file=3"],
          ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
          cfg.image,
        ]);
      }
      for (let i = 0; i < 120; i++) {
        const ok = await fetch(`http://127.0.0.1:${portOf(shop)}/healthz`, { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => false);
        if (ok) return;
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error(`${box(shop)} did not start in a minute`);
    },

    async tell(shop, now) {
      const out = await docker(["exec", box(shop), "node", "dist/cli.js", "hosted", JSON.stringify(orderFor(shop, now))]);
      return JSON.parse(out.split("\n").at(-1)!) as HostedStatus;
    },

    async resetPassword(shop) {
      const out = await docker(["exec", box(shop), "reset-password"]);
      const password = /^New password: (\S+)$/m.exec(out)?.[1];
      if (!password) throw new Error(`reset-password in ${box(shop)} gave no password`);
      return password;
    },

    /** One site per shop. Caddy gets a certificate for each by itself. */
    async route() {
      const sites = [[cfg.url, cfg.port], ...allShops(db).map((s) => [shopUrl(cfg, s.name), portOf(s)])];
      const res = await fetch(`${cfg.caddyAdmin}/load`, {
        method: "POST",
        headers: { "content-type": "text/caddyfile", origin: cfg.caddyAdmin }, // Caddy checks it, and fetch leaves it out
        body: sites.map(([site, port]) => `${site} {\n\treverse_proxy 127.0.0.1:${port}\n}\n`).join(""),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Caddy refused the sites: ${(await res.text()).slice(0, 300)}`);
    },

    /**
     * Off the server, encrypted by restic. Each shop first writes a consistent copy of its database
     * to /data/backups; the live file is left out, it can't be copied safely. restore.sh reads it back.
     */
    async backup() {
      const failed: string[] = [];
      for (const s of allShops(db)) {
        await docker(["exec", box(s), "node", "dist/cli.js", "backup"]).catch((err: Error) => failed.push(`${s.name}: ${err.message}`));
      }
      await db.backup(`${cfg.dataDir}/backup.db`);
      const env = Object.keys(process.env).filter((k) => /^(RESTIC|AWS|B2)_/.test(k)).flatMap((k) => ["-e", k]);
      const restic = (mounts: string[], ...args: string[]) => docker(["run", "--rm", "--hostname", "cloud", ...env, ...mounts, "restic/restic:0.18.1", ...args], 3_600_000);
      await restic([], "cat", "config").catch(() => restic([], "init"));
      const mounts = [`${cfg.dataMount}:/backup/cloud:ro`, ...allShops(db).map((s) => `${box(s)}:/backup/shops/${s.name}:ro`)].flatMap((m) => ["-v", m]);
      await restic(mounts, "backup", "/backup", "--exclude", "sudopay.db*", "--exclude", "cloud.db*");
      await restic([], "forget", "--keep-last", "8", "--keep-daily", "7", "--keep-weekly", "4", "--prune");
      if (failed.length) throw new Error(`sent, but with an old copy of: ${failed.join("; ")}`);
    },
  };
}

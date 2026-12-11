import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { getOwner, setPassword } from "./auth/owner.js";
import { randomToken } from "./auth/tokens.js";
import { Keyring, loadOrCreateMnemonic, isTronAddress } from "./chain/keys.js";
import { isTestnet, TOKEN_NETWORKS } from "./chain/chains.js";
import { EvmSweeper } from "./sweep/evm.js";
import { TronSweeper } from "./sweep/tron.js";
import { getCollectAddress } from "./sweep/common.js";
import { tryLock, unlock } from "./sweep/lock.js";
import type { DB } from "./db/index.js";

/**
 * Server-side maintenance commands, run inside the container:
 *   docker exec sudopay reset-password
 *   docker exec sudopay rescue                      collect all USDT to the merchant's addresses now
 *   docker exec sudopay rescue export-key <address> print one receiving address's private key
 * Whoever can run commands on the server is the owner, so no email or questions.
 */
async function main() {
  const [command, ...args] = process.argv.slice(2);
  const cfg = loadConfig();
  const db = openDb(cfg.dbFile);
  migrate(db, { snapshotDir: cfg.backupDir });

  switch (command) {
    case "reset-password": {
      const owner = getOwner(db);
      if (!owner) {
        console.log("SudoPay is not set up yet: open the admin page and use the install code from the logs.");
        return;
      }
      const password = randomToken(15);
      await setPassword(db, password);
      console.log(`Password for "${owner.username}" was reset. All sessions were logged out.`);
      console.log(`New password: ${password}`);
      console.log("Change it in the admin after logging in.");
      return;
    }
    case "rescue": {
      const keyring = new Keyring(loadOrCreateMnemonic(cfg.dataDir));
      if (args[0] === "export-key") return exportKey(db, keyring, args[1]);
      return rescue(db, keyring);
    }
    default:
      console.log("Usage: sudopay-cli reset-password | rescue | rescue export-key <address>");
      process.exitCode = 1;
  }
}

/**
 * Moves every USDT left on receiving addresses to the merchant's collection addresses,
 * ignoring the spam threshold. Waits until each transfer is final.
 */
async function rescue(db: DB, keyring: Keyring): Promise<void> {
  const owner = `rescue-${process.pid}`;
  const log = (m: string) => console.log(m);
  console.log(`Rescue on ${isTestnet(db) ? "TESTNET" : "mainnet"}.`);
  for (let i = 0; !tryLock(db, owner); i++) {
    if (i === 0) console.log("The server is collecting right now; waiting for it to pause...");
    if (i > 60) throw new Error("could not get the sweep lock in 5 minutes");
    await sleep(5_000);
  }
  try {
    for (const network of TOKEN_NETWORKS) {
      const destination = getCollectAddress(db, network);
      if (!destination) {
        console.log(`${network}: no collection address set, skipped. Set it in the admin under Wallet.`);
        continue;
      }
      const sweeper = network === "usdt_trc20" ? new TronSweeper(db, keyring, log) : new EvmSweeper(db, keyring, log);
      const started = await sweeper.startAll(destination);
      console.log(`${network}: ${started} address(es) to collect -> ${destination}`);
      const deadline = Date.now() + 20 * 60_000;
      while ((await sweeper.advanceOpen()) > 0) {
        if (Date.now() > deadline) {
          console.log(`${network}: still in progress; run rescue again later to continue.`);
          break;
        }
        tryLock(db, owner); // extend the lease
        await sleep(5_000);
      }
      const review = db.prepare("SELECT COUNT(*) AS n FROM sweeps WHERE network = ? AND status = 'review'").get(network) as { n: number };
      if (review.n) console.log(`${network}: ${review.n} sweep(s) need a look (status "review" in the admin journal).`);
    }
    console.log("Done.");
  } finally {
    unlock(db, owner);
  }
}

/** Prints one receiving address's private key, to import it into any wallet. */
function exportKey(db: DB, keyring: Keyring, address: string | undefined): void {
  if (!address) throw new Error("Usage: rescue export-key <address>");
  const row = db.prepare("SELECT derivation_index FROM invoice_addresses WHERE address = ?").get(address) as
    | { derivation_index: number }
    | undefined;
  if (!row) throw new Error(`${address} is not one of this server's receiving addresses`);
  const family = isTronAddress(address) ? "tron" : "evm";
  const key = keyring.receiving(family, row.derivation_index);
  if (key.address !== address) throw new Error("key does not match the address (wrong receiving seed?)");
  console.log(`Address:     ${address}`);
  console.log(`Private key: ${Buffer.from(key.privateKey).toString("hex")}`);
  console.log("Import it into TronLink / MetaMask / Trust as a private key. Anyone with this key controls the address.");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

import readline from "node:readline/promises";
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { getOwner, setPassword, setTotpSecret } from "./auth/owner.js";
import { setBackupPassword } from "./notify/auto-backup.js";
import { randomToken } from "./auth/tokens.js";
import { Keyring, loadOrCreateMnemonic, isTronAddress } from "./chain/keys.js";
import { isTestnet, TOKEN_NETWORKS } from "./chain/chains.js";
import { EvmSweeper } from "./sweep/evm.js";
import { TronSweeper } from "./sweep/tron.js";
import { getCollectAddress, setCollectAddress } from "./sweep/common.js";
import { setSetting } from "./db/settings.js";
import { keepLock, tryLock, unlock } from "./sweep/lock.js";
import type { DB } from "./db/index.js";
import { applyHosting } from "./hosted.js";
import { backupNow, DAILY_KEEP, HOSTED_KEEP } from "./db/backup.js";
import { getXpub, getXpubText, xpubFamily } from "./chain/merchant-xpub.js";
import { EsploraPool, utxoChain, utxoSources } from "./chain/utxo-sources.js";
import { deriveAddress } from "./chain/xpub.js";

/**
 * Server-side maintenance commands, run inside the container:
 *   docker exec sudopay reset-password
 *   docker exec sudopay node dist/cli.js backup     a consistent copy of the database in /data/backups now
 *   docker exec sudopay node dist/cli.js hosted ... called by whoever hosts this shop, see hosted.ts
 *   docker exec sudopay rescue                      collect all USDT now; list BTC/LTC addresses with coins
 *   docker exec sudopay rescue export-key <address> print one receiving address's private key
 *   docker exec -it sudopay rescue words            the old server is gone: collect its USDT with its written-down words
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
      setBackupPassword(db, cfg.dataDir, password);
      console.log(`Password for "${owner.username}" was reset. All sessions were logged out.`);
      console.log(`New password: ${password}`);
      console.log("Change it in the admin after logging in.");
      return;
    }
    case "reset-2fa":
      setTotpSecret(db, null);
      console.log("2FA is off: log in with the password only, then turn it on again in Settings → Access.");
      return;
    case "hosted":
      console.log(JSON.stringify(applyHosting(db, JSON.parse(args[0] ?? "{}"))));
      return;
    case "backup":
      console.log(backupNow(db, cfg.backupDir, new Date(), cfg.backedUp ? HOSTED_KEEP : DAILY_KEEP));
      return;
    case "rescue": {
      if (args[0] === "words") return rescueWords(db, Number(args[1] ?? 2000));
      const keyring = new Keyring(loadOrCreateMnemonic(cfg.dataDir));
      if (args[0] === "export-key") return exportKey(db, keyring, args[1]);
      return rescue(db, keyring);
    }
    default:
      console.log("Usage: sudopay-cli reset-password | reset-2fa | backup | rescue | rescue words [how many addresses] | rescue export-key <address>");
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
  const stop = keepLock(db, owner);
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
        await sleep(5_000);
      }
      const review = db.prepare("SELECT COUNT(*) AS n FROM sweeps WHERE network = ? AND testnet = ? AND status = 'review'").get(network, Number(isTestnet(db))) as { n: number };
      if (review.n) console.log(`${network}: ${review.n} sweep(s) need a look (status "review" in the admin journal).`);
    }
    await utxoReport(db);
    console.log("Done.");
  } finally {
    stop();
    unlock(db, owner);
  }
}

/**
 * A new server and only the words from the old one: there is no database that knows which
 * addresses were given out, so check the first `count` of them. The gas comes from the old
 * server's gas wallet (same words), the money goes to this server's collection addresses.
 */
async function rescueWords(db: DB, count: number): Promise<void> {
  if (!Number.isInteger(count) || count < 1) throw new Error("Usage: rescue words [how many addresses to check, 2000 by default]");
  if (!TOKEN_NETWORKS.some((n) => getCollectAddress(db, n))) throw new Error("Finish the setup wizard first: it asks where to collect the money.");
  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  const words = (await input.question("The old receiving wallet's words, separated by spaces: ")).trim().toLowerCase().split(/\s+/).join(" ");
  input.close();
  if (!validateMnemonic(words, wordlist)) throw new Error("These words are not a valid key: check the spelling and the order.");

  const keyring = new Keyring(words);
  const old = openDb(":memory:");
  migrate(old);
  setSetting(old, "testnet", isTestnet(db));
  const add = old.prepare(
    "INSERT INTO deposit_addresses (id, customer_id, network, family, address, derivation_index, created_at) VALUES (?, ?, ?, ?, ?, ?, 0)",
  );
  for (const network of TOKEN_NETWORKS) {
    const destination = getCollectAddress(db, network);
    if (!destination) continue;
    setCollectAddress(old, network, destination);
    const family = network === "usdt_trc20" ? "tron" : "evm";
    for (let i = 0; i < count; i++) add.run(`${network}:${i}`, String(i), network, family, keyring.receiving(family, i).address, i);
    console.log(`${network}: gas is taken from ${keyring.gas(family).address}`);
  }
  console.log(`Checking the first ${count} addresses of each network. It takes about ${Math.ceil(count / 60)} min.`);
  await rescue(old, keyring);
}

/**
 * BTC/LTC: the money is already in the merchant's wallet, but a wallet stops looking after
 * 20 unused addresses in a row. List the addresses that hold coins and the gap limit to set.
 */
async function utxoReport(db: DB): Promise<void> {
  for (const coin of ["btc", "ltc"] as const) {
    const xpub = getXpubText(db, coin);
    const chain = utxoChain(coin, isTestnet(db));
    if (!xpub || !chain) continue;
    const family = xpubFamily(coin, xpub.xpub);
    const counter = db.prepare("SELECT next_index FROM key_counters WHERE family = ?").get(family) as { next_index: number } | undefined;
    if (!counter) continue;
    const pool = new EsploraPool(utxoSources(db, coin, isTestnet(db)));
    const info = getXpub(db, coin)!;
    let funded = 0;
    let lastUsed = -1;
    for (let i = 0; i < counter.next_index; i++) {
      const address = deriveAddress(info, i);
      const a = await pool.json<{ chain_stats: { funded_txo_sum: number; spent_txo_sum: number; tx_count: number } }>(`/address/${address}`);
      if (a.chain_stats.tx_count > 0) lastUsed = i;
      const balance = a.chain_stats.funded_txo_sum - a.chain_stats.spent_txo_sum;
      if (balance > 0) {
        funded++;
        console.log(`${coin}: #${i} ${address}  ${(balance / 1e8).toFixed(8)}`);
      }
    }
    // Longest run of unused addresses before a used one decides the gap limit.
    let gap = 0;
    let run = 0;
    for (let i = 0; i <= lastUsed; i++) {
      const used = (db.prepare("SELECT 1 FROM payments WHERE network = ? AND address = ? LIMIT 1").get(coin, deriveAddress(info, i)) ?? null) !== null;
      run = used ? 0 : run + 1;
      gap = Math.max(gap, run);
    }
    console.log(
      `${coin}: ${counter.next_index} address(es) issued, ${funded} hold coins. ` +
        (gap >= 20
          ? `Set the gap limit in Electrum or Sparrow to at least ${gap + 5} to see them all.`
          : "Your wallet sees them with the default settings."),
    );
  }
}

/** Prints one receiving address's private key, to import it into any wallet. */
function exportKey(db: DB, keyring: Keyring, address: string | undefined): void {
  if (!address) throw new Error("Usage: rescue export-key <address>");
  const row = db.prepare("SELECT derivation_index FROM receiving_addresses WHERE address = ?").get(address) as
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

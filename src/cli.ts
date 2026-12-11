import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db/index.js";
import { getOwner, setPassword } from "./auth/owner.js";
import { randomToken } from "./auth/tokens.js";

/**
 * Server-side maintenance commands, run inside the container:
 *   docker exec sudopay reset-password
 * Whoever can run commands on the server is the owner, so no email or questions.
 */
async function main() {
  const [command] = process.argv.slice(2);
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
    default:
      console.log("Usage: sudopay-cli reset-password");
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

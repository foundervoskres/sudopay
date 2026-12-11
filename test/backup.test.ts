import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { Keyring, loadOrCreateMnemonic, seedPath } from "../src/chain/keys.js";
import { applyPendingRestore, skipAddressIndexes } from "../src/db/archive.js";
import { getOwner } from "../src/auth/owner.js";

const PASSWORD = "correct horse battery";
const BACKUP_PASSWORD = "backup password 123";

async function server(dataDir: string) {
  const dbFile = path.join(dataDir, "sudopay.db");
  const db = openDb(dbFile);
  migrate(db);
  const keyring = new Keyring(loadOrCreateMnemonic(dataDir));
  const app = await buildApp({ db, keyring, dataDir, dbFile, publicUrl: "https://pay.example.com", setupCode: getOwner(db) ? undefined : "CODE" });
  return { db, app, dbFile };
}

describe("backup archive", () => {
  it("moves a shop to a new server: download, restore in the wizard, swap on start", async () => {
    // Old server: owner, an invoice, one issued address index.
    const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-old-"));
    const old = await server(oldDir);
    const setup = await old.app.inject({ method: "POST", url: "/api/setup", payload: { code: "CODE", username: "owner", password: PASSWORD } });
    const cookies = { [SESSION_COOKIE]: setup.cookies.find((c) => c.name === SESSION_COOKIE)!.value };
    const inv = (await old.app.inject({ method: "POST", url: "/api/admin/invoices", cookies, payload: { amount: "12.00" } })).json();
    old.db.prepare("INSERT INTO key_counters (family, next_index) VALUES ('tron', 7)").run();

    expect((await old.app.inject({ method: "POST", url: "/api/admin/backup", cookies, payload: { backup_password: BACKUP_PASSWORD } })).statusCode).toBe(403);
    const short = await old.app.inject({ method: "POST", url: "/api/admin/backup", cookies, payload: { password: PASSWORD, backup_password: "short" } });
    expect(short.json().error.code).toBe("weak_password");
    const dl = await old.app.inject({ method: "POST", url: "/api/admin/backup", cookies, payload: { password: PASSWORD, backup_password: BACKUP_PASSWORD } });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-disposition"]).toMatch(/sudopay-backup-\d{4}-\d{2}-\d{2}\.sudopay/);
    const archive = dl.rawPayload;
    expect(archive.includes(Buffer.from("SQLite format 3"))).toBe(false); // encrypted
    const oldSeed = fs.readFileSync(seedPath(oldDir), "utf8");
    await old.app.close();
    old.db.close();

    // New server: fresh install with its own seed, restore from the wizard.
    const newDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-new-"));
    const fresh = await server(newDir);
    const file = archive.toString("base64");
    const wrong = await fresh.app.inject({ method: "POST", url: "/api/setup/restore", payload: { code: "CODE", password: "nope nope nope", file } });
    expect(wrong.json().error.code).toBe("wrong_password");
    const junk = await fresh.app.inject({ method: "POST", url: "/api/setup/restore", payload: { code: "CODE", password: BACKUP_PASSWORD, file: "aGVsbG8=" } });
    expect(junk.json().error.code).toBe("not_a_backup");
    const ok = await fresh.app.inject({ method: "POST", url: "/api/setup/restore", payload: { code: "CODE", password: BACKUP_PASSWORD, file } });
    expect(ok.json()).toEqual({ ok: true, restarting: false });
    await fresh.app.close();
    fresh.db.close();

    // Next start: files swapped, counters moved ahead, old files kept.
    expect(applyPendingRestore(newDir, fresh.dbFile, path.join(newDir, "backups"))).toBe(true);
    expect(fs.readFileSync(seedPath(newDir), "utf8").trim()).toBe(oldSeed.trim());
    const db = openDb(fresh.dbFile);
    migrate(db);
    skipAddressIndexes(db);
    expect(getOwner(db)?.username).toBe("owner");
    expect(db.prepare("SELECT amount_cents FROM invoices WHERE id = ?").get(inv.id)).toEqual({ amount_cents: 1200 });
    expect(db.prepare("SELECT next_index FROM key_counters WHERE family = 'tron'").get()).toEqual({ next_index: 1007 });
    expect(fs.readdirSync(path.join(newDir, "backups")).some((f) => f.startsWith("before-restore-"))).toBe(true);
    expect(applyPendingRestore(newDir, fresh.dbFile, path.join(newDir, "backups"))).toBe(false);
    db.close();
  }, 30_000);
});

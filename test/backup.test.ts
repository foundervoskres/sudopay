import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { Keyring, loadOrCreateMnemonic, seedPath } from "../src/chain/keys.js";
import { applyPendingRestore, skipAddressIndexes } from "../src/db/archive.js";
import { nextIndex } from "../src/invoices/addresses.js";
import { getOwner } from "../src/auth/owner.js";

const PASSWORD = "correct horse battery";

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

    const admin = (method: "GET" | "POST", url: string, payload?: object) => old.app.inject({ method, url: `/api/admin${url}`, cookies, ...(payload ? { payload } : {}) });
    expect((await admin("GET", "/backup")).json()).toEqual({
      downloaded_at: null,
      key_confirmed: false,
      backed_up: false,
      size: null,
      telegram: { max_size: 50_000_000, linked: false, on: false, last_at: null, error: null },
      r2: { on: false, url: null, folder: null, keep_days: 30, last_at: null, error: null },
      auto: { last_at: null, keep: 14 },
    });
    expect((await admin("GET", "/overview")).json().checklist.backup_file).toBe(false);
    const dl = await admin("POST", "/backup", {});
    expect((await admin("GET", "/backup")).json().downloaded_at).toBeGreaterThan(0);
    expect((await admin("GET", "/overview")).json().checklist.backup_file).toBe(true);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-disposition"]).toMatch(/sudopay-backup-\d{4}-\d{2}-\d{2}\.sudopay/);
    const archive = dl.rawPayload;
    expect(archive.includes(Buffer.from("SQLite format 3"))).toBe(false); // encrypted
    // A working shop refuses before reading the body: not even the JSON is looked at.
    const busy = await old.app.inject({ method: "POST", url: "/api/setup/restore", headers: { "content-type": "application/json" }, payload: "{not json" });
    expect(busy.json().error.code).toBe("already_set_up");
    const oldSeed = fs.readFileSync(seedPath(oldDir), "utf8");
    await old.app.close();
    old.db.close();

    // New server: fresh install with its own seed, restore from the wizard.
    const newDir = fs.mkdtempSync(path.join(os.tmpdir(), "sudopay-new-"));
    const fresh = await server(newDir);
    const file = archive.toString("base64");
    const wrong = await fresh.app.inject({ method: "POST", url: "/api/setup/restore", payload: { code: "CODE", password: "nope nope nope", file } });
    expect(wrong.json().error.code).toBe("wrong_password");
    const junk = await fresh.app.inject({ method: "POST", url: "/api/setup/restore", payload: { code: "CODE", password: PASSWORD, file: "aGVsbG8=" } });
    expect(junk.json().error.code).toBe("not_a_backup");
    const ok = await fresh.app.inject({ method: "POST", url: "/api/setup/restore", payload: { code: "CODE", password: PASSWORD, file } });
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
    // No BSC address was given out before the copy was made: later ones may have been.
    expect(nextIndex(db, "evm")).toBe(1000);
    expect(fs.readdirSync(path.join(newDir, "backups")).some((f) => f.startsWith("before-restore-"))).toBe(true);
    expect(applyPendingRestore(newDir, fresh.dbFile, path.join(newDir, "backups"))).toBe(false);
    db.close();
  }, 30_000);
});

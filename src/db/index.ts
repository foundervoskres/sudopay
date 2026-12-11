import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from "./migrations.js";

export type DB = Database.Database;

export class SchemaTooNewError extends Error {
  constructor(dbVersion: number, codeVersion: number) {
    super(
      `Database schema v${dbVersion} is newer than this SudoPay build supports (v${codeVersion}). ` +
        `You are probably running an older image on a newer database. Start the newer image, ` +
        `or restore a backup made by this version.`,
    );
  }
}

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  return db;
}

export function schemaVersion(db: DB): number {
  return db.pragma("user_version", { simple: true }) as number;
}

export interface MigrateResult {
  from: number;
  to: number;
  snapshot?: string;
}

/**
 * Brings the schema up to date. Before touching an existing database it takes a
 * consistent snapshot (VACUUM INTO), so a failed upgrade can always be rolled back.
 */
export function migrate(db: DB, opts: { snapshotDir?: string; migrations?: Migration[] } = {}): MigrateResult {
  const migrations = opts.migrations ?? MIGRATIONS;
  const latest = migrations.length ? migrations[migrations.length - 1]!.version : 0;
  const from = schemaVersion(db);
  if (from > latest) throw new SchemaTooNewError(from, latest);
  if (from === latest) return { from, to: from };

  let snapshot: string | undefined;
  if (from > 0 && opts.snapshotDir) {
    fs.mkdirSync(opts.snapshotDir, { recursive: true });
    snapshot = path.join(opts.snapshotDir, `pre-migration-v${from}-${stamp(new Date())}.db`);
    db.prepare("VACUUM INTO ?").run(snapshot);
  }

  for (const m of migrations) {
    if (m.version <= from) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
  return { from, to: latest, snapshot };
}

export function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export { LATEST_SCHEMA_VERSION };

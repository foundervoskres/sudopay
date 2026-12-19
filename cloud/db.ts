import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { Lang } from "./texts.js";

export type CloudDB = Database.Database;

export interface Shop {
  id: number;
  name: string;
  email: string;
  lang: Lang;
  setup_code: string;
  set_up: 0 | 1;
  /** The free month counts from here. */
  first_payment_at: number | null;
  paid_until: number | null;
  /** `paid_until` the reminder (the pause letter) was sent for, so each goes out once per period. */
  reminded_for: number | null;
  paused_for: number | null;
  /** Last answer of the shop's container. */
  seen_at: number;
  created_at: number;
}

export function openCloudDb(file: string): CloudDB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS shops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      lang TEXT NOT NULL,
      setup_code TEXT NOT NULL,
      set_up INTEGER NOT NULL DEFAULT 0,
      first_payment_at INTEGER,
      paid_until INTEGER,
      reminded_for INTEGER,
      paused_for INTEGER,
      seen_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS links (
      hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      lang TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      shop_id INTEGER NOT NULL REFERENCES shops (id),
      days INTEGER NOT NULL,
      paid_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS topups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shop_id INTEGER NOT NULL REFERENCES shops (id),
      tx_hash TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS alerts (key TEXT PRIMARY KEY, sent_at INTEGER NOT NULL);
  `);
  return db;
}

export const allShops = (db: CloudDB) => db.prepare("SELECT * FROM shops ORDER BY id").all() as Shop[];
export const shopByName = (db: CloudDB, name: string) => db.prepare("SELECT * FROM shops WHERE name = ?").get(name) as Shop | undefined;
export const shopByEmail = (db: CloudDB, email: string) => db.prepare("SELECT * FROM shops WHERE email = ?").get(email) as Shop | undefined;
export const shopById = (db: CloudDB, id: number) => db.prepare("SELECT * FROM shops WHERE id = ?").get(id) as Shop;

export function updateShop(db: CloudDB, id: number, patch: Partial<Shop>): void {
  const keys = Object.keys(patch);
  db.prepare(`UPDATE shops SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...patch, id });
}

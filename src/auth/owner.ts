import { hash, verify } from "@node-rs/argon2";
import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { randomToken, safeEqual, sha256 } from "./tokens.js";
import { verifyTotp } from "./totp.js";

export const MIN_PASSWORD_LENGTH = 10;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface Owner {
  username: string;
  passwordHash: string;
  totpSecret: string | null;
}

export function getOwner(db: DB): Owner | undefined {
  const row = db.prepare("SELECT username, password_hash, totp_secret FROM owner WHERE id = 1").get() as
    | { username: string; password_hash: string; totp_secret: string | null }
    | undefined;
  return row && { username: row.username, passwordHash: row.password_hash, totpSecret: row.totp_secret };
}

export function validatePassword(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  return undefined;
}

export async function createOwner(db: DB, username: string, password: string, now = Date.now()): Promise<void> {
  if (getOwner(db)) throw new Error("Owner already exists");
  const passwordHash = await hash(password);
  db.prepare(
    "INSERT INTO owner (id, username, password_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?)",
  ).run(username, passwordHash, now, now);
}

export async function setPassword(db: DB, password: string, now = Date.now()): Promise<void> {
  const passwordHash = await hash(password);
  const res = db.prepare("UPDATE owner SET password_hash = ?, updated_at = ? WHERE id = 1").run(passwordHash, now);
  if (res.changes !== 1) throw new Error("Owner does not exist yet");
  // A password reset must log out every existing session.
  db.prepare("DELETE FROM sessions").run();
}

/** Re-confirmation for dangerous actions: the 2FA code when 2FA is on, else the password. */
export async function checkReauth(db: DB, input: { password?: string; code?: string }): Promise<boolean> {
  const owner = getOwner(db);
  if (!owner) return false;
  if (owner.totpSecret) return !!input.code && verifyTotp(owner.totpSecret, input.code);
  return !!input.password && (await verifyPassword(db, input.password));
}

export async function verifyPassword(db: DB, password: string): Promise<boolean> {
  const owner = getOwner(db);
  return !!owner && (await verify(owner.passwordHash, password));
}

export function setTotpSecret(db: DB, secret: string | null, now = Date.now()): void {
  db.prepare("UPDATE owner SET totp_secret = ?, updated_at = ? WHERE id = 1").run(secret, now);
}

export async function checkPassword(db: DB, username: string, password: string): Promise<boolean> {
  const owner = getOwner(db);
  if (!owner) return false;
  const ok = await verify(owner.passwordHash, password);
  return ok && safeEqual(owner.username, username);
}

// ---- sessions ---------------------------------------------------------------

export function createSession(db: DB, now = Date.now()): string {
  const token = randomToken();
  db.prepare("INSERT INTO sessions (id, created_at, expires_at) VALUES (?, ?, ?)").run(
    sha256(token),
    now,
    now + SESSION_TTL_MS,
  );
  return token;
}

export function checkSession(db: DB, token: string | undefined, now = Date.now()): boolean {
  if (!token) return false;
  const id = sha256(token);
  const row = db.prepare("SELECT expires_at FROM sessions WHERE id = ?").get(id) as { expires_at: number } | undefined;
  if (!row) return false;
  if (row.expires_at <= now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    return false;
  }
  return true;
}

export function deleteSession(db: DB, token: string | undefined): void {
  if (token) db.prepare("DELETE FROM sessions WHERE id = ?").run(sha256(token));
}

// ---- API key ----------------------------------------------------------------

/** Issues a new API key, invalidating the old one. The key is returned once and only its hash is stored. */
export function rotateApiKey(db: DB): string {
  const key = `sk_${randomToken(24)}`;
  setSetting(db, "api_key_hash", sha256(key));
  return key;
}

export function checkApiKey(db: DB, key: string | undefined): boolean {
  const stored = getSetting<string>(db, "api_key_hash");
  if (!stored || !key) return false;
  return safeEqual(stored, sha256(key));
}

// ---- login throttling ---------------------------------------------------------

/** In-memory limiter: one process serves one merchant, so no shared store is needed. */
export class LoginLimiter {
  private failures = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly maxFailures = 10,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  blocked(ip: string, now = Date.now()): boolean {
    const f = this.failures.get(ip);
    if (!f) return false;
    if (f.resetAt <= now) {
      this.failures.delete(ip);
      return false;
    }
    return f.count >= this.maxFailures;
  }

  fail(ip: string, now = Date.now()): void {
    const f = this.failures.get(ip);
    if (!f || f.resetAt <= now) this.failures.set(ip, { count: 1, resetAt: now + this.windowMs });
    else f.count += 1;
  }

  /** Takes one attempt back: it turned out not to be a guess. */
  undo(ip: string): void {
    const f = this.failures.get(ip);
    if (f) f.count -= 1;
  }

  succeed(ip: string): void {
    this.failures.delete(ip);
  }
}

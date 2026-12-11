import crypto from "node:crypto";
import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { base32 } from "@scure/base";

/** RFC 6238 TOTP (Google Authenticator, Authy, 1Password): 6 digits, 30-second steps, SHA-1. */

const STEP_SEC = 30;
const DIGITS = 6;

export function generateTotpSecret(): string {
  return base32.encode(crypto.randomBytes(20)).replace(/=+$/, "");
}

export function totpCode(secret: string, timeMs: number): string {
  const counter = Math.floor(timeMs / 1000 / STEP_SEC);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const mac = hmac(sha1, base32.decode(padBase32(secret)), msg);
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin =
    ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 10 ** DIGITS).padStart(DIGITS, "0");
}

/** Accepts the current code and one step either side (clock drift). */
export function verifyTotp(secret: string, code: string, nowMs = Date.now()): boolean {
  const clean = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  return [-1, 0, 1].some((d) => totpCode(secret, nowMs + d * STEP_SEC * 1000) === clean);
}

export function otpauthUrl(secret: string, account: string): string {
  const label = encodeURIComponent(`SudoPay:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=SudoPay&digits=${DIGITS}&period=${STEP_SEC}`;
}

function padBase32(s: string): string {
  return s.toUpperCase() + "=".repeat((8 - (s.length % 8)) % 8);
}

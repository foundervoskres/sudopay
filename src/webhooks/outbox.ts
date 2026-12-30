import crypto from "node:crypto";
import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { randomToken } from "../auth/tokens.js";

/**
 * Webhooks go through an outbox: the event row is written in the same DB transaction
 * as the status change that caused it, so a crash can never lose or invent an event.
 * A separate loop delivers them, strictly in order per invoice.
 */

export const SIGNATURE_HEADER = "SudoPay-Signature";
export const SIGNATURE_TOLERANCE_SEC = 5 * 60;
const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
const RETRY_DELAYS_MS = [10e3, 30e3, 60e3, 5 * 60e3, 15 * 60e3, 30 * 60e3, 60 * 60e3];
const RETRY_LATER_MS = 2 * 60 * 60e3;
const TIMEOUT_MS = 10e3;

export interface WebhookConfig {
  url: string | null;
  secret: string;
}

export function getWebhookConfig(db: DB): WebhookConfig {
  const secret = getSetting<string>(db, "webhook_secret") ?? rotateWebhookSecret(db);
  return { url: getSetting<string>(db, "webhook_url") ?? null, secret };
}

/** Events waiting to be sent are signed when they go out, so they get the new one too. */
export function rotateWebhookSecret(db: DB): string {
  const secret = `whsec_${randomToken(24)}`;
  setSetting(db, "webhook_secret", secret);
  return secret;
}

/**
 * The id comes from what happened, not from chance: a server restored from a backup reads the
 * same payments again, and the shop must recognize the event it has already handled.
 * `about`: the invoice or the payment. An invoice can get the same event twice, so they are counted.
 */
function eventId(db: DB, type: string, about: string): string {
  const nth = db.prepare("SELECT COUNT(*) FROM webhook_events WHERE invoice_id = ? AND type = ?").pluck().get(about, type) as number;
  return `evt_${crypto.createHash("sha256").update(`${type} ${about} ${nth}`).digest("base64url").slice(0, 16)}`;
}

export function enqueueEvent(
  db: DB,
  ev: { type: string; data: unknown } & ({ invoiceId: string } | { invoiceId: null; paymentId: string }),
  now = Date.now(),
): string {
  const id = eventId(db, ev.type, ev.invoiceId ?? ev.paymentId);
  const payload = JSON.stringify({ id, type: ev.type, created_at: new Date(now).toISOString(), data: ev.data });
  const status = getWebhookConfig(db).url ? "pending" : "skipped";
  db.prepare(
    `INSERT INTO webhook_events (id, invoice_id, type, payload, status, next_attempt_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, ev.invoiceId, ev.type, payload, status, now, now);
  return id;
}

export function sign(secret: string, body: string, timestampSec: number): string {
  const mac = crypto.createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return `t=${timestampSec},v1=${mac}`;
}

/** Reference check for merchants; the same code ships in the docs examples. */
export function verifySignature(secret: string, body: string, header: string, nowSec = Date.now() / 1000): boolean {
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return false;
  if (Math.abs(nowSec - t) > SIGNATURE_TOLERANCE_SEC) return false;
  const expected = Buffer.from(sign(secret, body, t).split("v1=")[1]!);
  const given = Buffer.from(parts.v1);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

interface EventRow {
  id: string;
  payload: string;
  attempts: number;
  created_at: number;
}

/** Delivers due events. Returns how many were attempted. */
export async function deliverDue(
  db: DB,
  opts: { now?: () => number; fetchImpl?: typeof fetch; limit?: number } = {},
): Promise<number> {
  const now = opts.now ?? Date.now;
  const doFetch = opts.fetchImpl ?? fetch;
  const cfg = getWebhookConfig(db);
  if (!cfg.url) return 0;

  // Skip an event while an older event of the same invoice is still undelivered.
  // rowid is the creation order: events are never deleted, so it only grows.
  // Expired invoices go last: a crowd of abandoned ones must not hold up a paid one.
  const due = db
    .prepare(
      `SELECT e.id, e.payload, e.attempts, e.created_at FROM webhook_events e
       WHERE e.status = 'pending' AND e.next_attempt_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM webhook_events p
           WHERE p.invoice_id = e.invoice_id AND p.rowid < e.rowid AND p.status = 'pending')
       ORDER BY e.type = 'invoice.expired' AND NOT EXISTS (SELECT 1 FROM webhook_events l WHERE l.invoice_id = e.invoice_id AND l.rowid > e.rowid AND l.status = 'pending'), e.rowid LIMIT ?`,
    )
    .all(now(), opts.limit ?? 20) as EventRow[];

  for (const ev of due) {
    let status: number | null = null;
    let error: string | null = null;
    try {
      const request: RequestInit = {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "SudoPay-Webhook/1",
          [SIGNATURE_HEADER]: sign(cfg.secret, ev.payload, Math.floor(now() / 1000)),
        },
        body: ev.payload,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "manual",
      };
      let url = cfg.url;
      let res = await doFetch(url, request);
      // 307 and 308 ask for the same request elsewhere. After any other redirect the event would arrive without
      // its body, and the page that answers "200" knows nothing of it: that is not a delivery.
      for (let hop = 0; hop < 3 && (res.status === 307 || res.status === 308) && res.headers.get("location"); hop++) {
        url = new URL(res.headers.get("location")!, url).href;
        res = await doFetch(url, request);
      }
      status = res.status;
      const to = res.headers.get("location");
      if (!res.ok) error = `HTTP ${res.status}${res.status < 400 && to ? `: redirects to ${new URL(to, url).href.slice(0, 200)}, set that address instead` : ""}`;
    } catch (err) {
      error = (err as Error).message;
    }
    const t = now();
    if (!error) {
      db.prepare(
        "UPDATE webhook_events SET status = 'delivered', attempts = attempts + 1, last_status = ?, last_error = NULL, delivered_at = ? WHERE id = ?",
      ).run(status, t, ev.id);
      continue;
    }
    const attempts = ev.attempts + 1;
    const giveUp = t - ev.created_at >= GIVE_UP_AFTER_MS;
    const next = t + (RETRY_DELAYS_MS[attempts - 1] ?? RETRY_LATER_MS);
    db.prepare(
      "UPDATE webhook_events SET status = ?, attempts = ?, last_status = ?, last_error = ?, next_attempt_at = ? WHERE id = ?",
    ).run(giveUp ? "failed" : "pending", attempts, status, error, next, ev.id);
  }
  return due.length;
}

/** Admin "send again": puts a delivered or failed event back in the queue. */
export function resendEvent(db: DB, id: string, now = Date.now()): boolean {
  const res = db
    .prepare("UPDATE webhook_events SET status = 'pending', next_attempt_at = ?, created_at = ? WHERE id = ?")
    .run(now, now, id);
  return res.changes === 1;
}

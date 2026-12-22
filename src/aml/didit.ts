import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import type { NetworkId } from "../money/networks.js";
import { recomputeInvoice } from "../invoices/service.js";
import { observedUntilFor } from "../chain/watcher.js";
import { notify } from "../notify/telegram.js";
import { held } from "../notify/messages.js";

/**
 * Optional AML: the sender of each payment is screened with Didit (merchant's own account and
 * key, ~$0.15 per check) before the payment counts. Off by default.
 *
 * payments.aml: 'off' (AML disabled when it arrived) | NULL (waiting for a check) |
 *               'clear' | 'hit' (risk above threshold or sanctions) | 'error' (Didit kept failing) |
 *               'accepted' (a held deposit the merchant credited by hand)
 * A payment waiting for a check counts as "seen, not yet confirmed". 'hit' and 'error' put the
 * invoice on `review` (a deposit is not credited) and the address is not collected until the
 * merchant decides. BTC/LTC: the sender is known once the payment has its confirmations.
 */

export interface AmlSettings {
  enabled: boolean;
  apiKey: string;
  /** Didit risk_score (0-100) from which a sender is held. 70 = HIGH and CRITICAL. */
  threshold: number;
}

const ENDPOINT = "https://verification.didit.me/v3/wallet-screening/";
const CACHE_MS = 24 * 3_600_000;
const GIVE_UP_AFTER_MS = 60 * 60_000;
/** Payment id -> when its check first failed. After a restart the hour starts again. */
const failingSince = new Map<string, number>();
const BLOCKCHAIN: Partial<Record<NetworkId, string>> = { usdt_trc20: "TRX", usdt_bep20: "BNB", btc: "BTC", ltc: "LTC" };

export function getAml(db: DB): AmlSettings | null {
  const s = getSetting<AmlSettings>(db, "aml");
  return s?.enabled && s.apiKey ? s : null;
}

export function saveAml(db: DB, patch: Partial<AmlSettings>): AmlSettings {
  const cur = getSetting<AmlSettings>(db, "aml") ?? { enabled: false, apiKey: "", threshold: 70 };
  const next = { ...cur, ...patch };
  setSetting(db, "aml", next);
  return next;
}

/** Value for payments.aml when a payment is first recorded. */
export function initialAml(db: DB): string | null {
  return getAml(db) ? null : "off";
}

interface Screening {
  status: string;
  risk_score: number;
  sanctions_hit: boolean;
  severity?: string;
}

/** Screens waiting payments. Run from a loop; each sender is checked at most once a day. */
export async function amlTick(db: DB, opts: { fetchImpl?: typeof fetch; now?: number; log?: (m: string) => void } = {}): Promise<void> {
  const aml = getAml(db);
  // Turned off while payments were waiting for a check: they count like any other.
  if (!aml) return void db.prepare("UPDATE payments SET aml = 'off' WHERE aml IS NULL").run();
  const now = opts.now ?? Date.now();
  const waiting = db
    .prepare(
      `SELECT id, invoice_id, network, amount, from_address FROM payments
       WHERE aml IS NULL AND status != 'dropped' AND (from_address IS NOT NULL OR status = 'confirmed')`,
    )
    .all() as { id: string; invoice_id: string | null; network: NetworkId; amount: string; from_address: string | null }[];

  for (const p of waiting) {
    let verdict: "clear" | "hit" | "error" | null = null;
    try {
      if (!p.from_address) throw new Error(`${p.id}: sender unknown`);
      const s = await screen(db, aml, p.network, p.from_address, now, opts.fetchImpl ?? fetch);
      verdict = s.sanctions_hit || s.risk_score >= aml.threshold ? "hit" : "clear";
    } catch (err) {
      opts.log?.(`aml: ${p.from_address}: ${(err as Error).message}`);
      const since = failingSince.get(p.id) ?? now;
      failingSince.set(p.id, since);
      if (now - since > GIVE_UP_AFTER_MS) verdict = "error";
    }
    if (!verdict) continue;
    failingSince.delete(p.id);
    db.prepare("UPDATE payments SET aml = ? WHERE id = ?").run(verdict, p.id);
    if (verdict !== "clear") {
      notify(db, held, { payment: p, from: p.from_address, risk: verdict === "hit", invoiceId: p.invoice_id });
    }
    if (p.invoice_id) recomputeInvoice(db, p.invoice_id, observedUntilFor(db, p.invoice_id, now), now);
  }
}

async function screen(db: DB, aml: AmlSettings, network: NetworkId, address: string, now: number, fetchImpl: typeof fetch): Promise<Screening> {
  const cached = db.prepare("SELECT result, checked_at FROM aml_checks WHERE address = ?").get(address) as
    | { result: string; checked_at: number }
    | undefined;
  if (cached && now - cached.checked_at < CACHE_MS) return JSON.parse(cached.result) as Screening;

  const res = await fetchImpl(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": aml.apiKey },
    body: JSON.stringify({ wallet_address: address, blockchain: BLOCKCHAIN[network], direction: "inbound" }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Didit HTTP ${res.status}`);
  const body = (await res.json()) as Partial<Screening>;
  if (body.status !== "SCREENED" || typeof body.risk_score !== "number" || typeof body.sanctions_hit !== "boolean") {
    throw new Error(`Didit screening not finished (status ${body.status ?? "?"})`);
  }
  const s: Screening = { status: body.status, risk_score: body.risk_score, sanctions_hit: body.sanctions_hit, severity: body.severity };
  db.prepare(
    `INSERT INTO aml_checks (address, result, checked_at) VALUES (?, ?, ?)
     ON CONFLICT(address) DO UPDATE SET result = excluded.result, checked_at = excluded.checked_at`,
  ).run(address, JSON.stringify(s), now);
  return s;
}

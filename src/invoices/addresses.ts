import type { DB } from "../db/index.js";
import type { Keyring, Family } from "../chain/keys.js";
import { centsToUnits } from "../money/decimal.js";
import { NETWORKS, type NetworkId } from "../money/networks.js";
import { getRate } from "../rates/rates.js";
import { customerFeeCents } from "./network-fee.js";
import { getInvoiceRow, InvoiceError, recomputeInvoice } from "./service.js";
import { isTestnet } from "../chain/chains.js";
import { ownerOf } from "../chain/owned.js";
import { observedUntilFor } from "../chain/watcher.js";
import { getXpub, getXpubText, xpubFamily } from "../chain/merchant-xpub.js";
import { deriveAddress } from "../chain/xpub.js";

const RATE_MAX_AGE_MS = 10 * 60_000;

export function familyOf(network: NetworkId): Family | null {
  const chain = NETWORKS[network].chain;
  return chain === "tron" ? "tron" : chain === "bsc" ? "evm" : null;
}

/** Next derivation index for a key family. Never reused, never moves back. */
export function nextIndex(db: DB, family: string): number {
  const row = db
    .prepare(
      `INSERT INTO key_counters (family, next_index) VALUES (?, 1)
       ON CONFLICT(family) DO UPDATE SET next_index = next_index + 1
       RETURNING next_index - 1 AS idx`,
    )
    .get(family) as { idx: number };
  return row.idx;
}

/** The next address nobody has yet: the owner's wallet key pasted again in another format counts from 0 once more. */
export function nextAddress(db: DB, network: NetworkId, family: string, derive: (index: number) => string): { index: number; address: string } {
  for (;;) {
    const index = nextIndex(db, family);
    const address = derive(index);
    if (!ownerOf(db, network, address)) return { index, address };
  }
}

/**
 * The customer picked a network: give the invoice its address there (or the one already given,
 * so switching back and forth never creates more than one address per network).
 */
export function issueAddress(db: DB, keyring: Keyring, invoiceId: string, network: NetworkId, now = Date.now()) {
  return db.transaction(() => {
    const inv = getInvoiceRow(db, invoiceId);
    if (!inv) throw new InvoiceError("not_found", "Invoice not found");
    const existing = db
      .prepare("SELECT address FROM invoice_addresses WHERE invoice_id = ? AND network = ?")
      .get(invoiceId, network) as { address: string } | undefined;
    if (existing) return existing.address;

    if (!["new", "pending"].includes(inv.status)) {
      throw new InvoiceError("invoice_closed", `Invoice is ${inv.status}`);
    }
    if (now >= inv.expires_at) throw new InvoiceError("invoice_expired", "Invoice has expired");
    if (inv.testnet !== Number(isTestnet(db))) {
      throw new InvoiceError("network_unavailable", `The invoice was made ${inv.testnet ? "in test mode" : "for real money"} and can't be paid in the current mode`);
    }
    const allowed = JSON.parse(inv.networks) as NetworkId[];
    if (!allowed.includes(network)) throw new InvoiceError("network_not_allowed", `Network ${network} is not offered`);
    const family = familyOf(network);
    const coin = network === "btc" || network === "ltc" ? network : null;
    const xpub = coin ? getXpub(db, coin) : null;
    if (!family && !xpub) throw new InvoiceError("network_unavailable", `Network ${network} is not set up`);

    const info = NETWORKS[network];
    const rate = info.rateAsset ? getRate(db, info.rateAsset, RATE_MAX_AGE_MS, now) : "1";
    if (!rate) throw new InvoiceError("rate_unavailable", "Exchange rate is temporarily unavailable");
    const feeCents = customerFeeCents(db, network);
    const totalCents = inv.amount_cents + feeCents;
    // BTC/LTC: straight into the merchant's own wallet.
    const { index, address } = family
      ? nextAddress(db, network, family, (i) => keyring.receiving(family, i).address)
      : nextAddress(db, network, xpubFamily(coin!, getXpubText(db, coin!)!.xpub), (i) => deriveAddress(xpub!, i));

    db.prepare(
      `INSERT INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents,
         total_cents, amount_due, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      invoiceId,
      network,
      address,
      index,
      rate,
      feeCents,
      totalCents,
      centsToUnits(totalCents, rate, info.decimals).toString(),
      now,
    );
    recomputeInvoice(db, invoiceId, observedUntilFor(db, invoiceId, now), now);
    return address;
  })();
}

import { describe, expect, it } from "vitest";
import type { Invoice } from "../web/src/api.js";
import { fundingOptions } from "../web/src/funding.js";

const now = Date.parse("2026-12-30T12:00:00Z");
function invoice(network = "usdt_trc20"): Invoice {
  return {
    id: "synthetic-order", shop: { name: "Fixture", color: null, logo: null, support: null, language: "en", testnet: false, bitpontFunding: true },
    order_id: "private-order-id", status: "pending", amount: "50.00", currency: "USD", price: null,
    received: "0.00", overpaid_amount: "0.00", late: false, description: null,
    expires_at: new Date(now + 60_000).toISOString(), late_until: new Date(now + 120_000).toISOString(), created_at: new Date(now - 1000).toISOString(),
    paid_at: null, success_url: null, cancel_url: null,
    networks: [{ id: network, title: "USDT", asset: "USDT", network_fee: "0.00" }],
    addresses: [{ network, address: "synthetic-address", network_fee: "0.00", total: "50.00", amount_due: "50.00" }], payments: [],
  };
}

describe("optional wallet funding markets", () => {
  it("maps only the requested mainnet USDT destination without passing invoice data", () => {
    expect(fundingOptions(invoice(), "usdt_trc20", now, now - 100)).toEqual([
      { label: "TRX → USDT · TRON", href: "https://www.bitpont.com/swap/tron/trx/usdt/" },
    ]);
    const bnb = fundingOptions(invoice("usdt_bep20"), "usdt_bep20", now, now - 100);
    expect(bnb.map((r) => r.href)).toEqual([
      "https://www.bitpont.com/bridge/ethereum/usdt/evm-56/usdt/",
      "https://www.bitpont.com/bridge/arbitrum/usdt/evm-56/usdt/",
    ]);
    for (const { href } of bnb) {
      const url = new URL(href);
      expect(url.origin).toBe("https://www.bitpont.com");
      expect(url.search).toBe("");
      expect(url.hash).toBe("");
      expect(href).not.toContain("synthetic");
    }
  });

  it("requires explicit merchant opt-in and known mainnet, not just a missing testnet flag", () => {
    for (const [enabled, testnet] of [[false, false], [undefined, false], [true, true], [true, undefined]] as const) {
      const inv = invoice();
      inv.shop.bitpontFunding = enabled;
      inv.shop.testnet = testnet;
      expect(fundingOptions(inv, "usdt_trc20", now, now)).toEqual([]);
    }
  });

  it("does not offer routes for other networks, wrong assets or missing/ambiguous addresses", () => {
    const inv = invoice();
    expect(fundingOptions(inv, "usdt_bep20", now, now)).toEqual([]);
    expect(fundingOptions(invoice("btc"), "btc", now, now)).toEqual([]);
    inv.networks[0]!.asset = "USDC";
    expect(fundingOptions(inv, "usdt_trc20", now, now)).toEqual([]);
    const duplicate = invoice();
    duplicate.addresses.push(duplicate.addresses[0]!);
    expect(fundingOptions(duplicate, "usdt_trc20", now, now)).toEqual([]);
    const blank = invoice();
    blank.addresses[0]!.address = " ";
    expect(fundingOptions(blank, "usdt_trc20", now, now)).toEqual([]);
  });

  it("hides after any detected transfer, including when a partial payment is recorded", () => {
    const inv = invoice();
    inv.received = "1.00";
    expect(fundingOptions(inv, "usdt_trc20", now, now)).toEqual([]);
    inv.received = "0.00";
    inv.payments.push({ network: "usdt_trc20", amount: "1", value_usd: "1", status: "detected", confirmations: null, confirmations_required: null, seen_at: inv.created_at, tx_hash: "synthetic", explorer_url: null });
    expect(fundingOptions(inv, "usdt_trc20", now, now)).toEqual([]);
  });

  it("fails closed on terminal statuses, expired or late invoices and stale reads", () => {
    for (const status of ["new", "detected", "paid", "underpaid", "expired", "review", "refunded", "cancelled"] as const) {
      expect(fundingOptions({ ...invoice(), status }, "usdt_trc20", now, now)).toEqual([]);
    }
    expect(fundingOptions({ ...invoice(), expires_at: new Date(now).toISOString() }, "usdt_trc20", now, now)).toEqual([]);
    expect(fundingOptions({ ...invoice(), late: true }, "usdt_trc20", now, now)).toEqual([]);
    for (const read of [0, NaN, now - 10_001, now + 1]) expect(fundingOptions(invoice(), "usdt_trc20", now, read)).toEqual([]);
    for (const amount of ["0", "0.00", "-1", "1e2", "garbage"]) {
      const inv = invoice();
      inv.addresses[0]!.amount_due = amount;
      expect(fundingOptions(inv, "usdt_trc20", now, now)).toEqual([]);
    }
  });
});

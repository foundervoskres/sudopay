import { useEffect, useState } from "react";
import type { Invoice, Shop } from "./api";
import { App } from "./App";

// /pay/preview: the real checkout with a made-up invoice, shown in a frame in Settings → Payment page.
// The admin sends the form as it is being filled; nothing is read from or written to the server.

export interface PreviewState {
  shop: Shop;
  networks: string[];
  screen: "net" | "pay" | "paid";
}
export const PREVIEW_READY = "sudopay:preview-ready";

// Wrong checksums on purpose: a wallet refuses to send to them.
const SAMPLES: Record<string, { asset: string; due: string; address: string }> = {
  usdt_trc20: { asset: "USDT", due: "60.00", address: "TExamp1eQr7VnYb3KdW9sLh2JcXf5GzMu8" },
  usdt_bep20: { asset: "USDT", due: "60.00", address: "0xE7a4c1B09d3F5826eA71b0C94D2f68305aB9e1C7" },
  btc: { asset: "BTC", due: "0.0006", address: "bc1qexamp1e7v5k2d9w3s8h4j6n0c5fg2mzu7ytrx4" },
  ltc: { asset: "LTC", due: "0.52", address: "ltc1qexamp1e7v5k2d9w3s8h4j6n0c5fg2mzu7ytrx4" },
};

function sample({ shop, networks, screen }: PreviewState, now: number): Invoice {
  const ids = networks.filter((n) => SAMPLES[n]);
  const id = ids[0] ?? "usdt_trc20";
  const { asset, due, address } = SAMPLES[id]!;
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    id: "preview",
    shop,
    order_id: "1074",
    status: screen === "net" ? "new" : screen === "pay" ? "pending" : "paid",
    amount: "60.00",
    currency: "USD",
    price: null,
    received: screen === "paid" ? "60.00" : "0.00",
    overpaid_amount: "0.00",
    late: false,
    description: null,
    expires_at: iso(now + 30 * 60_000),
    late_until: iso(now + 24 * 3_600_000),
    created_at: iso(now),
    paid_at: screen === "paid" ? iso(now) : null,
    success_url: null,
    cancel_url: null,
    networks: (ids.length ? ids : [id]).map((n) => ({ id: n, title: n, asset: SAMPLES[n]!.asset, network_fee: "0.00" })),
    addresses: screen === "net" ? [] : [{ network: id, address, network_fee: "0.00", total: "60.00", amount_due: due }],
    payments:
      screen === "paid"
        ? [{ network: id, amount: due, value_usd: "60.00", status: "confirmed", confirmations: null, confirmations_required: null, seen_at: iso(now), tx_hash: "e7a4c1b09d3f5826ea71b0c94d2f68305ab9e1c7d8f2460b3a95c7e1d4f8b206", explorer_url: null }]
        : [],
  };
}

export function Preview() {
  const [state, setState] = useState<PreviewState | null>(null);
  const [start, setStart] = useState(Date.now());
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin === window.location.origin && e.source === window.parent) setState(e.data as PreviewState);
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage(PREVIEW_READY, window.location.origin);
    const id = setInterval(() => setStart(Date.now()), 10 * 60_000); // the example never expires
    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(id);
    };
  }, []);
  if (!state) return <div className="page" aria-busy="true" />;
  return <App key={state.screen} sample={sample(state, start)} />;
}

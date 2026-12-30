import type { Invoice } from "./api.js";

const ROUTES = {
  // SudoPay's mainnet TRC20 contract: TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t.
  usdt_trc20: [{ label: "TRX → USDT · TRON", href: "https://www.bitpont.com/swap/tron/trx/usdt/" }],
  // SudoPay's BNB Chain contract: 0x55d398326f99059ff775485246999027b3197955.
  usdt_bep20: [
    { label: "USDT · Ethereum → BNB Chain", href: "https://www.bitpont.com/bridge/ethereum/usdt/evm-56/usdt/" },
    { label: "USDT · Arbitrum → BNB Chain", href: "https://www.bitpont.com/bridge/arbitrum/usdt/evm-56/usdt/" },
  ],
} as const;

/** These fixed markets are not payment instructions or quotes. A payer chooses a route only after checking their own wallet. */
export function fundingOptions(inv: Invoice, network: string, now: number, lastReadAt: number) {
  const expiry = Date.parse(inv.expires_at);
  if (
    inv.shop.bitpontFunding !== true || inv.shop.testnet !== false || inv.status !== "pending" || inv.late ||
    !Number.isFinite(now) || !Number.isFinite(expiry) || expiry <= now || !Number.isFinite(lastReadAt) || lastReadAt <= 0 || lastReadAt > now || now - lastReadAt > 10_000 ||
    inv.payments.length !== 0 || !/^0(?:\.0+)?$/.test(inv.received) ||
    (network !== "usdt_trc20" && network !== "usdt_bep20") ||
    !inv.networks.some((n) => n.id === network && n.asset === "USDT")
  ) return [];
  const addresses = inv.addresses.filter((a) => a.network === network);
  if (addresses.length !== 1 || !addresses[0]!.address.trim() ||
    !/^\d+(?:\.\d{1,18})?$/.test(addresses[0]!.amount_due) || /^0+(?:\.0+)?$/.test(addresses[0]!.amount_due)) return [];
  return ROUTES[network];
}

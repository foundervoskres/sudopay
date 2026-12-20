import { createPublicClient, createWalletClient, formatEther, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import { DAY, everPaid, orderFor } from "./billing.js";
import type { CloudConfig } from "./config.js";
import type { CloudDB, Shop } from "./db.js";

/**
 * About 90 collections at 0.0000034 BNB each; small, because the owner has the words of this wallet.
 * Not less: a shop without collections yet counts 0.0001 for each and would ask again at once.
 */
export const TOPUP_BNB = "0.0003";
/** For 30 days. Less for shops that never paid us or are paused: their owners could keep taking the BNB out for free. */
const MAX_PAYING = 35;
const MAX_OTHERS = 5;
/** For all the shops that never paid us together: many of them must not empty the wallet that those who pay live on. */
const FREE_A_DAY = 10;
const WAIT_MS = 30 * 60_000;

export type SendBnb = (to: string, bnb: string) => Promise<string>;

export function bnbSender(gas: NonNullable<CloudConfig["gas"]>): SendBnb {
  const wallet = createWalletClient({ account: privateKeyToAccount(gas.key), chain: bsc, transport: http(gas.rpc) });
  return (to, bnb) => wallet.sendTransaction({ to: to as `0x${string}`, value: parseEther(bnb), gas: 21_000n });
}

export const bnbBalance = (gas: NonNullable<CloudConfig["gas"]>) => async (): Promise<string> =>
  formatEther(await createPublicClient({ chain: bsc, transport: http(gas.rpc) }).getBalance({ address: privateKeyToAccount(gas.key).address }));

/** Sends BNB to a shop that runs low. Written down before sending: a crash may skip one top-up, never repeat it. */
export async function topUp(db: CloudDB, shop: Shop, address: string, send: SendBnb, now: number): Promise<"sent" | "waiting" | "limit" | "free limit"> {
  const recent = db.prepare("SELECT created_at, tx_hash FROM topups WHERE shop_id = ? AND created_at > ? ORDER BY created_at DESC").all(shop.id, now - 30 * DAY) as { created_at: number; tx_hash: string | null }[];
  if (recent[0] && now - recent[0].created_at < WAIT_MS) return "waiting";
  // Only what was sent counts: while our wallet is empty, the tries don't use the month up.
  const max = everPaid(db, shop.id) && !orderFor(shop, now).paused ? MAX_PAYING : MAX_OTHERS;
  if (recent.filter((r) => r.tx_hash).length >= max) return "limit";
  if (!everPaid(db, shop.id)) {
    const free = db.prepare("SELECT COUNT(*) FROM topups t WHERE tx_hash IS NOT NULL AND created_at > ? AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.shop_id = t.shop_id AND o.paid_at IS NOT NULL)").pluck().get(now - DAY) as number;
    if (free >= FREE_A_DAY) return "free limit";
  }
  const { lastInsertRowid } = db.prepare("INSERT INTO topups (shop_id, created_at) VALUES (?, ?)").run(shop.id, now);
  const tx = await send(address, TOPUP_BNB);
  db.prepare("UPDATE topups SET tx_hash = ? WHERE id = ?").run(tx, lastInsertRowid);
  return "sent";
}

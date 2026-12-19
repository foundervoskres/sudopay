import { createWalletClient, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import type { CloudConfig } from "./config.js";
import type { CloudDB, Shop } from "./db.js";

/** Enough for dozens of collections; small, because the owner has the words of this wallet. */
const TOPUP_BNB = "0.001";
const MAX_PER_MONTH = 10;
const WAIT_MS = 30 * 60_000;

export type SendBnb = (to: string, bnb: string) => Promise<string>;

export function bnbSender(gas: NonNullable<CloudConfig["gas"]>): SendBnb {
  const wallet = createWalletClient({ account: privateKeyToAccount(gas.key), chain: bsc, transport: http(gas.rpc) });
  return (to, bnb) => wallet.sendTransaction({ to: to as `0x${string}`, value: parseEther(bnb) });
}

/** Sends BNB to a shop that runs low. Written down before sending: a crash may skip one top-up, never repeat it. */
export async function topUp(db: CloudDB, shop: Shop, address: string, send: SendBnb, now: number): Promise<"sent" | "waiting" | "limit"> {
  const recent = db.prepare("SELECT created_at FROM topups WHERE shop_id = ? AND created_at > ? ORDER BY created_at DESC").pluck().all(shop.id, now - 30 * 24 * 3_600_000) as number[];
  if (recent[0] && now - recent[0] < WAIT_MS) return "waiting";
  if (recent.length >= MAX_PER_MONTH) return "limit";
  const { lastInsertRowid } = db.prepare("INSERT INTO topups (shop_id, created_at) VALUES (?, ?)").run(shop.id, now);
  const tx = await send(address, TOPUP_BNB);
  db.prepare("UPDATE topups SET tx_hash = ? WHERE id = ?").run(tx, lastInsertRowid);
  return "sent";
}

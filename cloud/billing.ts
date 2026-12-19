import { randomToken } from "../src/auth/tokens.js";
import type { CloudConfig } from "./config.js";
import { shopById, updateShop, type CloudDB, type Shop } from "./db.js";

export const DAY = 24 * 3_600_000;
export const FREE_DAYS = 30;
const REMIND_DAYS = 5;
const GRACE_DAYS = 7;
export const PLANS = {
  month: { usd: "29.00", days: 30 },
  year: { usd: "290.00", days: 365 },
} as const;
export type Plan = keyof typeof PLANS;

/** What the shop has to know now. Before the first real payment nothing is counted. */
export function orderFor(shop: Pick<Shop, "paid_until">, now: number): { paused: boolean; pay_before: number | null } {
  if (!shop.paid_until) return { paused: false, pay_before: null };
  const pauseAt = shop.paid_until + GRACE_DAYS * DAY;
  return { paused: now >= pauseAt, pay_before: now >= shop.paid_until - REMIND_DAYS * DAY ? pauseAt : null };
}

/** Paid in time or in the grace days: the next period follows the last one. Paid after a pause: it starts now. */
export function extend(shop: Pick<Shop, "paid_until">, days: number, now: number): number {
  const from = shop.paid_until && !orderFor(shop, now).paused ? shop.paid_until : now;
  return from + days * DAY;
}

/** An invoice in our own SudoPay. Returns the page to send the customer to. */
export async function createOrder(db: CloudDB, cfg: CloudConfig, shop: Shop, plan: Plan, backTo: string, now = Date.now()): Promise<string> {
  const { url, key } = cfg.cashier!;
  const id = `cloud_${randomToken(12)}`;
  db.prepare("INSERT INTO orders (id, shop_id, days, created_at) VALUES (?, ?, ?, ?)").run(id, shop.id, PLANS[plan].days, now);
  const res = await fetch(`${url}/v1/invoices`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": id },
    body: JSON.stringify({ amount: PLANS[plan].usd, order_id: id, description: `SudoPay: ${shop.name}`, success_url: backTo, cancel_url: backTo }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`cashier answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return ((await res.json()) as { checkout_url: string }).checkout_url;
}

/** `invoice.paid` from our SudoPay. The same order counts once, however often the webhook comes. Returns the shop it paid for. */
export function orderPaid(db: CloudDB, orderId: string, now = Date.now()): Shop | null {
  return db.transaction(() => {
    const order = db.prepare("SELECT shop_id, days FROM orders WHERE id = ? AND paid_at IS NULL").get(orderId) as { shop_id: number; days: number } | undefined;
    if (!order) return null;
    db.prepare("UPDATE orders SET paid_at = ? WHERE id = ?").run(now, orderId);
    updateShop(db, order.shop_id, { paid_until: extend(shopById(db, order.shop_id), order.days, now) });
    return shopById(db, order.shop_id);
  })();
}

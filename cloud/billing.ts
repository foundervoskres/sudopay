import { randomToken } from "../src/auth/tokens.js";
import type { Subscription } from "../src/hosted.js";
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

export const pauseAt = (paidUntil: number): number => paidUntil + GRACE_DAYS * DAY;

/** What the shop has to know now. Before the first real payment nothing is counted. */
export function orderFor(shop: Pick<Shop, "paid_until">, now: number): { paused: boolean; pay_before: number | null } {
  if (!shop.paid_until) return { paused: false, pay_before: null };
  const pause = pauseAt(shop.paid_until);
  return { paused: now >= pause, pay_before: now >= shop.paid_until - REMIND_DAYS * DAY ? pause : null };
}

/** The same and what its owner sees on the Subscription page. */
export const tellShop = (db: CloudDB, shop: Shop, now: number) => ({
  ...orderFor(shop, now),
  subscription: { paid_until: shop.paid_until, free: !everPaid(db, shop.id), month: String(Number(PLANS.month.usd)), year: String(Number(PLANS.year.usd)) } satisfies Subscription,
});

/** Paid in time or in the grace days: the next period follows the last one. Paid after a pause: it starts now. */
export function extend(shop: Pick<Shop, "paid_until">, days: number, now: number): number {
  const from = shop.paid_until && !orderFor(shop, now).paused ? shop.paid_until : now;
  return from + days * DAY;
}

/** Paid at least once, so not a shop made for the free month only. */
export const everPaid = (db: CloudDB, shopId: number): boolean => db.prepare("SELECT 1 FROM orders WHERE shop_id = ? AND paid_at IS NOT NULL").get(shopId) !== undefined;

/** An invoice in our own SudoPay. Returns the page to send the customer to. */
export async function createOrder(db: CloudDB, cfg: CloudConfig, shop: Shop, plan: Plan, description: string, backTo: string, now = Date.now()): Promise<string> {
  const { url, key } = cfg.cashier!;
  const id = `${shop.name}_${randomToken(9)}`; // the cashier's own bot names the order when it is paid
  db.prepare("INSERT INTO orders (id, shop_id, days, created_at) VALUES (?, ?, ?, ?)").run(id, shop.id, PLANS[plan].days, now);
  const res = await fetch(`${url}/v1/invoices`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": id },
    body: JSON.stringify({ amount: PLANS[plan].usd, order_id: id, description, success_url: backTo, cancel_url: backTo }),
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

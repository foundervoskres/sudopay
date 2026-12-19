import { fromUnits } from "../src/money/decimal.js";
import { NETWORKS } from "../src/money/networks.js";
import { DAY, FREE_DAYS, orderFor } from "./billing.js";
import type { CloudConfig } from "./config.js";
import { allShops, shopById, updateShop, type CloudDB, type Shop } from "./db.js";
import { shopUrl, type Host } from "./docker.js";
import { topUp, type SendBnb } from "./gas.js";
import type { SendMail } from "./mail.js";
import { letters } from "./texts.js";

const DOWN_MS = 15 * 60_000;

export interface Deps {
  db: CloudDB;
  cfg: CloudConfig;
  host: Host;
  mail: SendMail;
  sendBnb: SendBnb | null;
  log: (m: string) => void;
}

/** To us, once a day per problem. */
export async function alertAdmin(d: Deps, key: string, text: string, now = Date.now()): Promise<void> {
  if (!oncePerDay(d.db, key, now)) return;
  d.log(`ALERT ${key}: ${text}`);
  if (d.cfg.adminEmail) await d.mail(d.cfg.adminEmail, { subject: `SudoPay cloud: ${key}`, text });
}

function oncePerDay(db: CloudDB, key: string, now: number): boolean {
  return db.prepare("INSERT INTO alerts (key, sent_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET sent_at = excluded.sent_at WHERE excluded.sent_at - sent_at >= ?").run(key, now, DAY).changes > 0;
}

/** Tells the shop whether it is paid for, hears how it is doing and acts on it. */
export async function checkShop(d: Deps, id: number, now = Date.now()): Promise<void> {
  const { db, host } = d;
  let shop = shopById(db, id);
  let status;
  try {
    status = await host.tell(shop, now);
  } catch (err) {
    if (now - shop.seen_at > DOWN_MS) await alertAdmin(d, `${shop.name} is down`, (err as Error).message, now);
    return;
  }
  updateShop(db, id, { seen_at: now, set_up: status.set_up ? 1 : 0 });
  if (status.first_payment_at && !shop.first_payment_at) {
    updateShop(db, id, { first_payment_at: status.first_payment_at, paid_until: shop.paid_until ?? status.first_payment_at + FREE_DAYS * DAY });
  }
  shop = shopById(db, id);
  await remind(d, shop, now);

  for (const s of status.stuck) {
    const key = `${shop.name}: ${s.network} stuck`;
    const sum = `${fromUnits(BigInt(s.amount), NETWORKS[s.network].decimals)} ${NETWORKS[s.network].asset}`;
    if (oncePerDay(db, `${key} (owner)`, now)) await d.mail(shop.email, letters[shop.lang].stuck(sum, `${shopUrl(d.cfg, shop.name)}/admin/wallet`));
    await alertAdmin(d, key, `${sum} in ${s.payments} payment(s) has not been forwarded for 30 minutes`, now);
  }

  // Only after the first real payment, so empty sign-ups don't cost us anything.
  if (status.gas && status.first_payment_at) {
    if (!d.sendBnb) return alertAdmin(d, `${shop.name}: no gas`, `CLOUD_GAS_KEY is not set, send BNB to ${status.gas.address}`, now);
    const r = await topUp(db, shop, status.gas.address, d.sendBnb, now);
    d.log(`${shop.name}: gas is low (${status.gas.balance} BNB), top-up: ${r}`);
    if (r === "limit") await alertAdmin(d, `${shop.name}: gas limit`, `10 top-ups in 30 days, look at what it spends. ${status.gas.address}`, now);
  }
}

async function remind(d: Deps, shop: Shop, now: number): Promise<void> {
  const { paused, pay_before } = orderFor(shop, now);
  const pay = `${d.cfg.url}/pay/${shop.name}`;
  if (paused && shop.paused_for !== shop.paid_until) {
    await d.mail(shop.email, letters[shop.lang].paused(pay));
    updateShop(d.db, shop.id, { paused_for: shop.paid_until });
  } else if (!paused && pay_before && shop.reminded_for !== shop.paid_until) {
    await d.mail(shop.email, letters[shop.lang].remind(pay, pay_before));
    updateShop(d.db, shop.id, { reminded_for: shop.paid_until });
  }
}

export async function checkAll(d: Deps, now?: number): Promise<void> {
  for (const { id, name } of allShops(d.db)) {
    await checkShop(d, id, now).catch((err: Error) => alertAdmin(d, `${name}: check failed`, err.message, now));
  }
}

/** A lost backup is found out on the day it was lost. */
export async function backupAll(d: Deps): Promise<void> {
  try {
    await d.host.backup();
    d.log("backup sent off the server");
  } catch (err) {
    await alertAdmin(d, "backup failed", (err as Error).message);
  }
}

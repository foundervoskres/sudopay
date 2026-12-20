import fs from "node:fs";
import { fromUnits } from "../src/money/decimal.js";
import { NETWORKS } from "../src/money/networks.js";
import { DAY, everPaid, FREE_DAYS, orderFor } from "./billing.js";
import type { CloudConfig } from "./config.js";
import { allShops, shopById, updateShop, type CloudDB, type Shop } from "./db.js";
import { shopUrl, type Host } from "./docker.js";
import { topUp, type SendBnb } from "./gas.js";
import type { Mail, SendMail } from "./mail.js";
import { letters } from "./texts.js";

const DOWN_MS = 15 * 60_000;
/** The link in the letter works for a day; a wizard nobody finished by then is an empty shop that holds a place. */
const UNFINISHED_MS = 2 * DAY;
/** Half a million invoices. The disk is shared, and a flood from one shop would stop them all. */
const MAX_SHOP_BYTES = 1024 ** 3;

export interface Deps {
  db: CloudDB;
  cfg: CloudConfig;
  host: Host;
  mail: SendMail;
  /** To ourselves; null when Telegram is not set up. */
  us: ((mail: Mail) => Promise<void>) | null;
  sendBnb: SendBnb | null;
  /** What the wallet that fills the shops has left. */
  bnbLeft: (() => Promise<string>) | null;
  log: (m: string) => void;
}

/** To us, once a day per problem. Never throws: one message that fails must not stop the rest. */
export async function alertAdmin(d: Deps, key: string, text: string, now = Date.now()): Promise<void> {
  if (!due(d.db, key, now)) return;
  d.log(`ALERT ${key}: ${text}`);
  try {
    await d.us?.({ subject: `SudoPay cloud: ${key}`, text });
    sent(d.db, key, now);
  } catch (err) {
    d.log(`the message to us was not sent, trying again later: ${(err as Error).message}`);
  }
}

/** Good and bad news worth knowing at once. Payments to us are told by the cashier's own bot. */
export const news = (d: Deps, subject: string, text: string): Promise<void> =>
  d.us?.({ subject, text }).catch((err: Error) => d.log(`not told: ${subject}: ${err.message}`)) ?? Promise.resolve();

const due = (db: CloudDB, key: string, now: number) => now - ((db.prepare("SELECT sent_at FROM alerts WHERE key = ?").pluck().get(key) as number | undefined) ?? -Infinity) >= DAY;
const sent = (db: CloudDB, key: string, now: number) => db.prepare("INSERT INTO alerts (key, sent_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET sent_at = excluded.sent_at").run(key, now);

/** To the owner. False when it was not sent: the next round tries again. */
const letter = (d: Deps, shop: Shop, mail: Mail, now: number): Promise<boolean> =>
  d.mail(shop.email, mail).then(
    () => true,
    async (err: Error) => (await alertAdmin(d, `${shop.name}: a letter to the owner was not sent`, err.message, now), false),
  );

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
  if (!status.set_up && !shop.set_up && now - shop.created_at > UNFINISHED_MS) {
    await host.remove(shop);
    db.prepare("DELETE FROM shops WHERE id = ?").run(id);
    d.log(`${shop.name} was never set up, removed`);
    return host.route();
  }
  if (status.bytes > MAX_SHOP_BYTES) {
    const paying = everPaid(db, id);
    if (!paying) await host.stop(shop);
    await alertAdmin(d, `${shop.name}: the database is over 1 GB`, paying ? "It pays us, so it still runs. Look at what fills it." : "It never paid us, so it is stopped.", now);
    if (!paying) return;
  }
  updateShop(db, id, { seen_at: now, set_up: status.set_up ? 1 : 0 });
  if (status.first_payment_at && !shop.first_payment_at) {
    // The date is the shop's word. A shop moved here has old payments, and an owner can make one up in the future.
    const first = Math.min(now, Math.max(status.first_payment_at, shop.created_at));
    updateShop(db, id, { first_payment_at: first, paid_until: shop.paid_until ?? first + FREE_DAYS * DAY });
    await news(d, `Первый платёж: ${shop.name}`, `Магазин принял первые настоящие деньги, бесплатный месяц пошёл.\n${shop.email}`);
    await host.tell(shopById(db, id), now); // the owner is looking at the Subscription page right now
  }
  shop = shopById(db, id);

  // Only after the first real payment, so empty sign-ups don't cost us anything.
  if (status.gas && status.first_payment_at) await fillGas(d, shop, status.gas, now);
  for (const s of status.stuck) {
    const key = `${shop.name}: ${s.network} stuck`;
    const sum = `${fromUnits(BigInt(s.amount), NETWORKS[s.network].decimals)} ${NETWORKS[s.network].asset}`;
    if (due(db, `${key} (owner)`, now) && (await letter(d, shop, letters[shop.lang].stuck(sum, `${shopUrl(d.cfg, shop.name)}/admin/wallet`), now))) sent(db, `${key} (owner)`, now);
    await alertAdmin(d, key, `${sum} in ${s.payments} payment(s) has not been forwarded for 30 minutes`, now);
  }
  await remind(d, shop, now);
}

async function fillGas(d: Deps, shop: Shop, gas: { address: string; balance: string | null }, now: number): Promise<void> {
  if (!d.sendBnb) return alertAdmin(d, `${shop.name}: no gas`, `CLOUD_GAS_KEY is not set, send BNB to ${gas.address}`, now);
  try {
    const r = await topUp(d.db, shop, gas.address, d.sendBnb, now);
    d.log(`${shop.name}: gas is low (${gas.balance} BNB), top-up: ${r}`);
    if (r === "limit") await alertAdmin(d, `${shop.name}: gas limit`, `All top-ups for 30 days are used, look at what it spends. ${gas.address}`, now);
    if (r === "free limit") await alertAdmin(d, "BNB for free shops", "The day's top-ups for shops that never paid us are used up, look for shops made only to take the BNB", now);
  } catch (err) {
    await alertAdmin(d, `${shop.name}: BNB was not sent`, (err as Error).message.slice(0, 500), now);
  }
}

async function remind(d: Deps, shop: Shop, now: number): Promise<void> {
  const { paused, pay_before } = orderFor(shop, now);
  const pay = `${d.cfg.url}/pay/${shop.name}`;
  if (paused && shop.paused_for !== shop.paid_until) {
    if (!(await letter(d, shop, letters[shop.lang].paused(pay), now))) return;
    updateShop(d.db, shop.id, { paused_for: shop.paid_until });
    await news(d, `На паузе: ${shop.name}`, `Не оплатил хостинг, новые платежи не принимает.\n${shop.email}`);
  } else if (!paused && pay_before && shop.reminded_for !== shop.paid_until) {
    if (await letter(d, shop, letters[shop.lang].remind(pay, pay_before), now)) updateShop(d.db, shop.id, { reminded_for: shop.paid_until });
  }
}

export async function checkAll(d: Deps, now?: number): Promise<void> {
  for (const { id, name } of allShops(d.db)) {
    await checkShop(d, id, now).catch((err: Error) => alertAdmin(d, `${name}: check failed`, err.message, now));
  }
}

/** A lost backup is found out on the day it was lost. */
export async function backupAll(d: Deps): Promise<void> {
  const { bavail, blocks } = fs.statfsSync(d.cfg.dataDir);
  if (bavail < blocks / 5) await alertAdmin(d, "disk is filling up", `${Math.round((bavail / blocks) * 100)}% free`);
  try {
    await d.host.backup();
    d.log("backup sent off the server");
  } catch (err) {
    await alertAdmin(d, "backup failed", (err as Error).message);
  }
}

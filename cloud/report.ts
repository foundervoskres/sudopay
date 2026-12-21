import fs from "node:fs/promises";
import { DAY, orderFor, PLANS } from "./billing.js";
import { allShops, type Shop } from "./db.js";
import { TOPUP_BNB } from "./gas.js";
import type { Message } from "../src/notify/messages.js";
import type { Deps } from "./watch.js";

const WEEK = 7 * DAY;
const KEY = "weekly report";
const FREE_STORAGE_GB = 10; // Cloudflare R2
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes < 1024 ** 3 ? 2 : 1)} ГБ`;
const day = (ms: number) => new Date(ms).toLocaleDateString("ru", { day: "numeric", month: "long", timeZone: "UTC" });

/** The last Monday, 02:00 UTC. */
export function lastMonday(now: number): number {
  const d = new Date(now - 2 * 3_600_000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7), 2);
}

/** Every Monday, to us: what happened in the week. One that could not be sent goes out on the next check. */
export async function weeklyReport(d: Deps, now = Date.now()): Promise<void> {
  if (!d.us) return;
  const sent = d.db.prepare("SELECT sent_at FROM alerts WHERE key = ?").pluck().get(KEY) as number | undefined;
  if (sent && sent >= lastMonday(now)) return;
  await d.us(await report(d, now));
  d.db.prepare("INSERT INTO alerts (key, sent_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET sent_at = excluded.sent_at").run(KEY, now);
  d.log("weekly report sent");
}

export async function report(d: Deps, now: number): Promise<Message> {
  const { db, cfg, host } = d;
  const since = now - WEEK;
  const shops = allShops(db);
  const recent = (at: number | null) => !!at && at > since;
  const names = (list: Shop[], more: (s: Shop) => string = (s) => s.email) => list.map((s) => `  ${s.name} – ${more(s)}`);

  const fresh = shops.filter((s) => recent(s.created_at));
  const unfinished = shops.filter((s) => !s.set_up);
  const live = shops.filter((s) => recent(s.first_payment_at));
  const ending = shops.filter((s) => s.paid_until && s.paid_until > now && s.paid_until < now + WEEK);
  const paused = shops.filter((s) => orderFor(s, now).paused);
  const paid = db
    .prepare("SELECT o.days, o.paid_at, s.name FROM orders o JOIN shops s ON s.id = o.shop_id WHERE o.paid_at IS NOT NULL ORDER BY o.paid_at")
    .all() as { days: number; paid_at: number; name: string }[];
  const usd = (list: typeof paid) => list.reduce((sum, o) => sum + Number(Object.values(PLANS).find((p) => p.days === o.days)?.usd ?? 0), 0);
  const weekPaid = paid.filter((o) => recent(o.paid_at));
  const alerts = db
    .prepare("SELECT key, sent_at FROM alerts WHERE sent_at > ? AND key <> ? AND key NOT LIKE '%(owner)' ORDER BY sent_at")
    .all(since, KEY) as { key: string; sent_at: number }[];

  const fail = (err: Error) => `не удалось проверить (${err.message.split("\n")[0]!.slice(0, 120)})`;
  const copies = !cfg.backup
    ? "не настроены"
    : await host.backupInfo().then(
        ({ at, bytes }) =>
          `${now - at < 2 * 3_600_000 ? "в порядке" : "ДАВНО НЕ БЫЛО"}, последняя ${day(at)} в ${new Date(at).toISOString().slice(11, 16)} UTC, занято ${gb(bytes)} из ${FREE_STORAGE_GB} бесплатных`,
        fail,
      );
  const gas = d.bnbLeft ? await d.bnbLeft().then((b) => `${Number(b).toFixed(4)} BNB, хватит на ${Math.floor(Number(b) / Number(TOPUP_BNB))} пополнений`, fail) : "кошелёк не настроен";
  const topups = db.prepare("SELECT COUNT(*) FROM topups WHERE created_at > ?").pluck().get(since) as number;
  const disk = await fs.statfs(cfg.dataDir).then((s) => `свободно ${gb(s.bavail * s.bsize)} из ${gb(s.blocks * s.bsize)}`, fail);

  const text = [
    "РЕГИСТРАЦИИ",
    `Новых за неделю: ${fresh.length}, всего магазинов: ${shops.length}`,
    ...names(fresh),
    ...(unfinished.length ? [`Не закончили настройку: ${unfinished.length}`, ...names(unfinished)] : []),
    ...(live.length ? ["Первый настоящий платёж от покупателя:", ...names(live, (s) => day(s.first_payment_at!))] : []),
    "",
    "ДЕНЬГИ",
    `За неделю: $${usd(weekPaid)} (оплат: ${weekPaid.length}), за всё время: $${usd(paid)}`,
    ...weekPaid.map((o) => `  ${o.name} – ${day(o.paid_at)}, ${o.days > 31 ? "год" : "месяц"}`),
    ...(ending.length ? ["На этой неделе заканчивается:", ...names(ending, (s) => day(s.paid_until!))] : []),
    ...(paused.length ? ["На паузе, не оплатили:", ...names(paused)] : []),
    "",
    "СЕРВЕР",
    `Копии: ${copies}`,
    `Кошелёк на комиссии: ${gas}; за неделю отправлено пополнений: ${topups}`,
    `Диск: ${disk}`,
    alerts.length ? "Были проблемы:" : "Проблем не было",
    ...alerts.map((a) => `  ${day(a.sent_at)} – ${a.key}`),
  ].join("\n");
  return { dot: "blue", title: `За неделю: новых магазинов ${fresh.length}, оплат $${usd(weekPaid)}`, lines: text.split("\n") };
}

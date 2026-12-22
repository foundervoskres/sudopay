import { beforeEach, expect, it } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { connectBot, getTelegram, notify, render, setTelegramLang, telegramTick } from "../src/notify/telegram.js";
import { closedInvoice, held, paid, summary, underpaid } from "../src/notify/messages.js";

const URL_ = "https://pay.example.com";

let db: DB;
let updates: { update_id: number; message: { text: string; chat: { id: number; first_name?: string; username?: string } } }[];
let sent: { chat_id: number; text: string }[];
let chat: object;

/** Telegram as the bot sees it: updates below the requested offset are gone. */
const telegram = (async (url: string, init?: RequestInit) => {
  const u = new URL(url);
  if (u.pathname.endsWith("/getMe")) return Response.json({ ok: true, result: { username: "shop_bot" } });
  if (u.pathname.endsWith("/getUpdates")) {
    const offset = Number(u.searchParams.get("offset"));
    updates = updates.filter((x) => x.update_id >= offset);
    return Response.json({ ok: true, result: updates });
  }
  if (u.pathname.endsWith("/getChat")) return Response.json({ ok: true, result: chat });
  sent.push(JSON.parse(String(init!.body)));
  return Response.json({ ok: true });
}) as typeof fetch;

const start = (link: string, updateId: number, id = 7) =>
  updates.push({ update_id: updateId, message: { text: `/start ${new URL(link).searchParams.get("start")}`, chat: { id, first_name: "Ann", username: "ann" } } });

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  updates = [];
  sent = [];
  chat = {};
});

it("links the chat that pressed Start and confirms it in the same step", async () => {
  const link = await connectBot(db, "1:a", "ru", telegram);
  await telegramTick(db, URL_, telegram);
  expect(getTelegram(db)?.chatId).toBeNull();
  updates.push({ update_id: 10, message: { text: "/start wrong", chat: { id: 666 } } });
  start(link, 11);
  await telegramTick(db, URL_, telegram);
  expect(getTelegram(db)).toMatchObject({ chatId: 7, linkCode: null, user: { name: "Ann", username: "ann" } });
  expect(sent).toEqual([expect.objectContaining({ chat_id: 7, text: expect.stringContaining("Чат привязан") })]);
});

it("links when Telegram didn't answer at first", async () => {
  const link = await connectBot(db, "1:a", "ru", telegram);
  start(link, 12);
  const down = (async () => {
    throw new Error("down");
  }) as unknown as typeof fetch;
  await expect(telegramTick(db, URL_, down)).rejects.toThrow("down");
  await telegramTick(db, URL_, telegram);
  expect(getTelegram(db)?.chatId).toBe(7);
});

it("links another bot whose updates are numbered lower", async () => {
  start(await connectBot(db, "1:a", "ru", telegram), 900);
  await telegramTick(db, URL_, telegram);
  updates = [];
  start(await connectBot(db, "2:b", "ru", telegram), 5, 8);
  await telegramTick(db, URL_, telegram);
  expect(getTelegram(db)?.chatId).toBe(8);
});

it("asks who the chat is when it was linked before names were kept", async () => {
  setSetting(db, "telegram", { botToken: "1:a", botUsername: "b", chatId: 7, linkCode: null });
  chat = { id: 7, first_name: "Ann", last_name: "Lee" };
  await telegramTick(db, URL_, telegram);
  expect(getTelegram(db)?.user).toEqual({ name: "Ann Lee", username: null });
});

const invoice = { id: "inv_1", order_id: "<1042>", description: null };
const payment = { network: "usdt_trc20" as const, amount: "149000000" };

it("writes in the chosen language, with buttons to the invoice and the transaction", async () => {
  setSetting(db, "telegram", { botToken: "1:a", botUsername: "b", chatId: 7, linkCode: null, user: { name: "Ann", username: null } });
  const data = { invoice, amountCents: 14900, late: false, testnet: false, payments: [payment], txUrl: "https://tronscan.org/#/transaction/ab" };
  notify(db, paid, data);
  setTelegramLang(db, "ru");
  notify(db, paid, data);
  notify(db, paid, { ...data, testnet: true });
  await telegramTick(db, URL_, telegram);
  expect(sent.map((m) => m.text)).toEqual([
    "🟢 <b>Paid $149.00</b>\nOrder &lt;1042&gt;\n149.00 USDT · TRON",
    "🟢 <b>Оплачено $149.00</b>\nЗаказ &lt;1042&gt;\n149.00 USDT · TRON",
    "🟢 <b>Оплачено $149.00</b>\nТестовые монеты, не настоящие деньги\nЗаказ &lt;1042&gt;\n149.00 USDT · TRON",
  ]);
  expect(sent[1]).toMatchObject({
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        { text: "Открыть счёт", url: "https://pay.example.com/admin/invoices/inv_1" },
        { text: "Транзакция ↗", url: "https://tronscan.org/#/transaction/ab" },
      ]],
    },
  });
});

it("leaves out admin buttons when the server has no public address: Telegram refuses them", () => {
  const m = closedInvoice("en", { invoice, payment });
  expect(render(m, "http://localhost:8080").reply_markup).toBeUndefined();
  expect(render(m, URL_).reply_markup).toBeDefined();
});

it("puts the sums and what is missing in the messages", () => {
  expect(underpaid("ru", { invoice, receivedCents: 14500, totalCents: 14900 })).toMatchObject({ title: "Недоплата $4.00", lines: ["Заказ <1042>", "Пришло $145.00 из $149.00"] });
  expect(held("ru", { payment, from: "TSender", risk: true, invoiceId: null }).lines).toContainEqual({ code: "TSender" });
  expect(summary("en", { invoices: { n: 9, sum: 123456700 }, topUps: { n: 0, sum: 0 }, waiting: 0 })).toMatchObject({ title: "Last 24 hours: $1,234,567.00", lines: ["Invoices: 9, $1,234,567.00"] });
});

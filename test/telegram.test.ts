import { beforeEach, expect, it } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { connectBot, getTelegram, telegramTick } from "../src/notify/telegram.js";

let db: DB;
let updates: { update_id: number; message: { text: string; chat: { id: number } } }[];
let sent: { chat_id: number; text: string }[];

/** Telegram as the bot sees it: updates below the requested offset are gone. */
const telegram = (async (url: string, init?: RequestInit) => {
  const u = new URL(url);
  if (u.pathname.endsWith("/getMe")) return Response.json({ ok: true, result: { username: "shop_bot" } });
  if (u.pathname.endsWith("/getUpdates")) {
    const offset = Number(u.searchParams.get("offset"));
    updates = updates.filter((x) => x.update_id >= offset);
    return Response.json({ ok: true, result: updates });
  }
  sent.push(JSON.parse(String(init!.body)));
  return Response.json({ ok: true });
}) as typeof fetch;

const start = (link: string, updateId: number, chat = 7) =>
  updates.push({ update_id: updateId, message: { text: `/start ${new URL(link).searchParams.get("start")}`, chat: { id: chat } } });

beforeEach(() => {
  db = openDb(":memory:");
  migrate(db);
  updates = [];
  sent = [];
});

it("links the chat that pressed Start and confirms it in the same step", async () => {
  const link = await connectBot(db, "1:a", telegram);
  await telegramTick(db, telegram);
  expect(getTelegram(db)?.chatId).toBeNull();
  updates.push({ update_id: 10, message: { text: "/start wrong", chat: { id: 666 } } });
  start(link, 11);
  await telegramTick(db, telegram);
  expect(getTelegram(db)).toMatchObject({ chatId: 7, linkCode: null });
  expect(sent).toEqual([expect.objectContaining({ chat_id: 7, text: expect.stringContaining("linked") })]);
});

it("links when Telegram didn't answer at first", async () => {
  const link = await connectBot(db, "1:a", telegram);
  start(link, 12);
  const down = (async () => {
    throw new Error("down");
  }) as unknown as typeof fetch;
  await expect(telegramTick(db, down)).rejects.toThrow("down");
  await telegramTick(db, telegram);
  expect(getTelegram(db)?.chatId).toBe(7);
});

it("links another bot whose updates are numbered lower", async () => {
  start(await connectBot(db, "1:a", telegram), 900);
  await telegramTick(db, telegram);
  updates = [];
  start(await connectBot(db, "2:b", telegram), 5, 8);
  await telegramTick(db, telegram);
  expect(getTelegram(db)?.chatId).toBe(8);
});

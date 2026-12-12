import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { randomToken } from "../auth/tokens.js";

/**
 * Telegram notifications, one way only (no commands). Setup from the admin:
 *   1. the merchant creates a bot in @BotFather and pastes its token;
 *   2. "Link" opens t.me/<bot>?start=<code>; pressing Start links that chat.
 * Messages are queued in memory and sent by a loop; a failed send is retried a few times.
 */

export interface TelegramSettings {
  botToken: string;
  botUsername: string;
  chatId: number | null;
  linkCode: string | null;
}

export type NotifyKind = "paid" | "attention" | "low_gas" | "address_changed" | "sources" | "summary";

const API = "https://api.telegram.org";
const queue: { text: string; tries: number }[] = [];
let updateOffset = 0;

export function getTelegram(db: DB): TelegramSettings | null {
  return getSetting<TelegramSettings>(db, "telegram") ?? null;
}

/** Validates the token with getMe and starts linking. Returns the deep link to open. */
export async function connectBot(db: DB, botToken: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const me = (await (await fetchImpl(`${API}/bot${botToken}/getMe`)).json()) as {
    ok: boolean;
    result?: { username: string };
  };
  if (!me.ok || !me.result) throw new Error("Telegram did not accept this bot token");
  updateOffset = 0; // every bot numbers its updates on its own
  const linkCode = randomToken(9).replace(/[^A-Za-z0-9]/g, "");
  setSetting(db, "telegram", { botToken, botUsername: me.result.username, chatId: null, linkCode } satisfies TelegramSettings);
  return `https://t.me/${me.result.username}?start=${linkCode}`;
}

export function disconnectBot(db: DB): void {
  db.prepare("DELETE FROM settings WHERE key = 'telegram'").run();
}

/** Picks the merchant's language (shop settings), English by default. */
export function say(db: DB, text: { en: string; ru: string }): string {
  return getSetting<{ language?: "en" | "ru" }>(db, "shop")?.language === "ru" ? text.ru : text.en;
}

/** Queues a message; it is sent only once a chat is linked. */
export function notify(db: DB, _kind: NotifyKind, text: string): void {
  const tg = getTelegram(db);
  if (!tg?.chatId) return;
  queue.push({ text, tries: 0 });
}

/** One loop step: catch the /start <code> that links a chat, then send what is queued. */
export async function telegramTick(db: DB, fetchImpl: typeof fetch = fetch, log: (m: string) => void = () => {}): Promise<void> {
  let tg = getTelegram(db);
  if (tg?.linkCode) {
    await pollLink(db, tg, fetchImpl, log);
    tg = getTelegram(db); // just linked: the confirmation goes out right away
  }
  if (!tg?.chatId) return;
  while (queue.length) {
    const item = queue[0]!;
    try {
      const res = (await (
        await fetchImpl(`${API}/bot${tg.botToken}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: tg.chatId, text: item.text, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(15_000),
        })
      ).json()) as { ok: boolean; description?: string };
      if (!res.ok) throw new Error(res.description ?? "sendMessage failed");
      queue.shift();
    } catch (err) {
      item.tries++;
      if (item.tries >= 5) {
        queue.shift();
        log(`telegram: dropped a message after 5 tries: ${(err as Error).message}`);
      }
      return;
    }
  }
}

async function pollLink(db: DB, tg: TelegramSettings, fetchImpl: typeof fetch, log: (m: string) => void): Promise<void> {
  const res = (await (
    await fetchImpl(`${API}/bot${tg.botToken}/getUpdates?offset=${updateOffset}&timeout=0`, {
      signal: AbortSignal.timeout(15_000),
    })
  ).json()) as { ok: boolean; result?: { update_id: number; message?: { text?: string; chat: { id: number } } }[] };
  if (!res.ok || !res.result) return;
  for (const u of res.result) {
    updateOffset = u.update_id + 1;
    const text = u.message?.text ?? "";
    if (u.message && text.trim() === `/start ${tg.linkCode}`) {
      setSetting(db, "telegram", { ...tg, chatId: u.message.chat.id, linkCode: null } satisfies TelegramSettings);
      queue.push({ text: "SudoPay: this chat is linked. Payment notifications will come here.", tries: 0 });
      log("telegram: chat linked");
      return;
    }
  }
}

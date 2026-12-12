import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { randomToken } from "../auth/tokens.js";
import { linked, type Lang, type Message } from "./messages.js";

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
  /** Who pressed Start. Missing for chats linked by an older version: asked once. */
  user?: TelegramUser;
  /** The language of the messages; the shop's one until chosen. */
  lang?: Lang;
}

export interface TelegramUser {
  name: string;
  username: string | null;
}

interface Chat {
  id: number;
  first_name?: string;
  last_name?: string;
  title?: string;
  username?: string;
}

const API = "https://api.telegram.org";
const DOTS = { green: "🟢", yellow: "🟡", red: "🔴", blue: "🔵" } as const;
const queue: { message: Message; tries: number }[] = [];
let updateOffset = 0;

export function getTelegram(db: DB): TelegramSettings | null {
  return getSetting<TelegramSettings>(db, "telegram") ?? null;
}

/** Validates the token with getMe and starts linking. Returns the deep link to open. */
export async function connectBot(db: DB, botToken: string, lang?: Lang, fetchImpl: typeof fetch = fetch): Promise<string> {
  const me = (await (await fetchImpl(`${API}/bot${botToken}/getMe`)).json()) as {
    ok: boolean;
    result?: { username: string };
  };
  if (!me.ok || !me.result) throw new Error("Telegram did not accept this bot token");
  updateOffset = 0; // every bot numbers its updates on its own
  const linkCode = randomToken(9).replace(/[^A-Za-z0-9]/g, "");
  setSetting(db, "telegram", { botToken, botUsername: me.result.username, chatId: null, linkCode, ...(lang ? { lang } : {}) } satisfies TelegramSettings);
  return `https://t.me/${me.result.username}?start=${linkCode}`;
}

export function disconnectBot(db: DB): void {
  db.prepare("DELETE FROM settings WHERE key = 'telegram'").run();
}

export function telegramLang(db: DB): Lang {
  return getTelegram(db)?.lang ?? (getSetting<{ language?: string }>(db, "shop")?.language === "ru" ? "ru" : "en");
}

export function setTelegramLang(db: DB, lang: Lang): void {
  const tg = getTelegram(db);
  if (tg) setSetting(db, "telegram", { ...tg, lang } satisfies TelegramSettings);
}

/** Queues a message in the owner's language; it is sent only once a chat is linked. */
export function notify<D>(db: DB, template: (lang: Lang, data: D) => Message, data: D): void {
  if (!getTelegram(db)?.chatId) return;
  queue.push({ message: template(telegramLang(db), data), tries: 0 });
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The message as sendMessage takes it. Telegram refuses buttons to localhost, so those are left out. */
export function render(m: Message, publicUrl = "http://localhost"): { text: string; reply_markup?: object } {
  const host = new URL(publicUrl).hostname;
  const reachable = host.includes(".") && host !== "127.0.0.1";
  const buttons = (m.buttons ?? []).flatMap((b) => ("url" in b ? [{ text: b.text, url: b.url }] : reachable ? [{ text: b.text, url: `${publicUrl}${b.to}` }] : []));
  return {
    text: [`${DOTS[m.dot]} <b>${esc(m.title)}</b>`, ...m.lines.map((l) => (typeof l === "string" ? esc(l) : `<code>${esc(l.code)}</code>`))].join("\n"),
    ...(buttons.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
  };
}

/** One loop step: catch the /start <code> that links a chat, then send what is queued. */
export async function telegramTick(db: DB, publicUrl: string, fetchImpl: typeof fetch = fetch, log: (m: string) => void = () => {}): Promise<void> {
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
          body: JSON.stringify({ chat_id: tg.chatId, parse_mode: "HTML", disable_web_page_preview: true, ...render(item.message, publicUrl) }),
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
  if (!tg.user) await learnUser(db, tg, fetchImpl);
}

/** Sends a file to the linked chat without a sound. Throws with Telegram's reason when it is refused. */
export async function sendFile(db: DB, file: Buffer, name: string, caption: Message, fetchImpl: typeof fetch = fetch): Promise<void> {
  const tg = getTelegram(db);
  if (!tg?.chatId) throw new Error("no chat is linked");
  const form = new FormData();
  form.set("chat_id", String(tg.chatId));
  form.set("caption", render(caption).text);
  form.set("parse_mode", "HTML");
  form.set("disable_notification", "true");
  form.set("document", new Blob([new Uint8Array(file)]), name);
  const res = (await (
    await fetchImpl(`${API}/bot${tg.botToken}/sendDocument`, { method: "POST", body: form, signal: AbortSignal.timeout(120_000) })
  ).json()) as { ok: boolean; description?: string };
  if (!res.ok) throw new Error(res.description ?? "sendDocument failed");
}

async function pollLink(db: DB, tg: TelegramSettings, fetchImpl: typeof fetch, log: (m: string) => void): Promise<void> {
  const res = (await (
    await fetchImpl(`${API}/bot${tg.botToken}/getUpdates?offset=${updateOffset}&timeout=0`, {
      signal: AbortSignal.timeout(15_000),
    })
  ).json()) as { ok: boolean; result?: { update_id: number; message?: { text?: string; chat: Chat } }[] };
  if (!res.ok || !res.result) return;
  const now = getTelegram(db);
  if (now?.linkCode !== tg.linkCode) return; // disconnected or connected anew meanwhile
  for (const u of res.result) {
    updateOffset = u.update_id + 1;
    const text = u.message?.text ?? "";
    if (u.message && text.trim() === `/start ${tg.linkCode}`) {
      setSetting(db, "telegram", { ...now, chatId: u.message.chat.id, linkCode: null, user: userOf(u.message.chat) } satisfies TelegramSettings);
      queue.push({ message: linked(telegramLang(db)), tries: 0 });
      log("telegram: chat linked");
      return;
    }
  }
}

const userOf = (c: Chat): TelegramUser => ({ name: [c.first_name, c.last_name].filter(Boolean).join(" ") || c.title || "", username: c.username ?? null });

/** A chat linked before names were kept: ask Telegram who it is. */
async function learnUser(db: DB, tg: TelegramSettings, fetchImpl: typeof fetch): Promise<void> {
  const res = (await (
    await fetchImpl(`${API}/bot${tg.botToken}/getChat?chat_id=${tg.chatId}`, { signal: AbortSignal.timeout(15_000) })
  ).json()) as { ok: boolean; result?: Chat };
  const now = getTelegram(db);
  if (now?.chatId !== tg.chatId) return;
  setSetting(db, "telegram", { ...now, user: res.ok && res.result ? userOf(res.result) : { name: "", username: null } } satisfies TelegramSettings);
}

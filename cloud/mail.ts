import type { Message } from "../src/notify/messages.js";
import { render } from "../src/notify/telegram.js";
import type { CloudConfig } from "./config.js";

export interface Mail {
  subject: string;
  text: string;
}
export type SendMail = (to: string, mail: Mail) => Promise<void>;

/** Resend's HTTP API. Without a key (local runs) letters go to the log. */
export function mailer(cfg: CloudConfig, log: (m: string) => void): SendMail {
  return async (to, { subject, text }) => {
    if (!cfg.mail) return log(`mail to ${to}: ${subject}\n${text}`);
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.mail.key}`, "content-type": "application/json" },
      body: JSON.stringify({ from: cfg.mail.from, to, subject, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`mail to the customer was refused: ${res.status} ${(await res.text()).slice(0, 200)}`);
  };
}

/** To ourselves, by a Telegram bot, drawn like the shops' own messages: the cashier's payments come to the same chat. The errors must not carry the address: the bot's token is in it. */
export function telegramToUs({ token, chat }: NonNullable<CloudConfig["telegram"]>): (m: Message) => Promise<void> {
  return async (m) => {
    const { text, reply_markup } = render(m);
    // Telegram takes 4096 characters. Cut at a line end: a tag or an &amp; is never split across lines.
    const fits = text.length <= 4000 ? text : `${text.slice(0, text.lastIndexOf("\n", 4000))}\n…`;
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, parse_mode: "HTML", link_preview_options: { is_disabled: true }, text: fits, reply_markup }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res?.ok) throw new Error(`Telegram refused the message: ${res ? `${res.status} ${(await res.text()).slice(0, 200)}` : "no answer"}`);
  };
}

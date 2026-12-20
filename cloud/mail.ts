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

/** To ourselves, by a Telegram bot. The errors must not carry the address: the bot's token is in it. */
export function telegramToUs({ token, chat }: NonNullable<CloudConfig["telegram"]>): (mail: Mail) => Promise<void> {
  return async ({ subject, text }) => {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: `${subject}\n\n${text}`.slice(0, 4000), link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res?.ok) throw new Error(`Telegram refused the message: ${res ? `${res.status} ${(await res.text()).slice(0, 200)}` : "no answer"}`);
  };
}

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

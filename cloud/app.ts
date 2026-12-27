import fs from "node:fs";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import { LoginLimiter } from "../src/auth/owner.js";
import { sha256, randomToken } from "../src/auth/tokens.js";
import { SIGNATURE_HEADER, verifySignature } from "../src/webhooks/outbox.js";
import { createOrder, everPaid, orderPaid, pauseAt, PLANS, type Plan } from "./billing.js";
import { allShops, shopByEmail, shopById, shopByName, type Shop } from "./db.js";
import { shopUrl } from "./docker.js";
import { COMPARE } from "./comparisons.js";
import { comparePage, contactPage, foot, front, head, legalPage } from "./front.js";
import { html, LETTER, LOCK, OOPS, page, SHOP, type Html } from "./html.js";
import { contact, legal, LEGAL_PAGES } from "./legal.js";
import { LANGS, letters, pages, type Lang, type PageError } from "./texts.js";
import { alertAdmin, checkShop, news, type Deps } from "./watch.js";
import type { Mail } from "./mail.js";

const HOUR = 3_600_000;
/** me+1@ and me+2@ are one mailbox, and one mailbox has one shop. */
const Email = z.string().trim().toLowerCase().max(200).pipe(z.email()).transform((e) => e.replace(/(?<=.)\+[^@]*@/, "@"));
/** No "--": Caddy takes "xn--..." for an encoded name, and one it can't read makes it refuse every site. */
const Name = z.string().trim().toLowerCase().regex(/^(?!.*--)[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/);
/** Files the pages show; nothing else is served. */
const FILES: Record<string, [file: string, type: string]> = {
  "/favicon.svg": ["web/public/favicon.svg", "image/svg+xml"],
  "/social.png": ["docs/brand/social.png", "image/png"],
  ...Object.fromEntries(
    ["latin-400", "latin-600", "cyrillic-400", "cyrillic-600"].map((f) => [`/inter-${f}.woff2`, [`node_modules/@fontsource/inter/files/inter-${f}-normal.woff2`, "font/woff2"]]),
  ),
};
/** Ours, or looks like ours. `demo` and `pay` really are: see docker.ts. */
const RESERVED = new Set(["www", "api", "app", "admin", "pay", "mail", "cloud", "demo", "docs", "help", "support", "status", "sudopay", "login", "reset", "billing", "cashier"]);

interface Link {
  kind: "signup" | "reset";
  email: string;
  name: string;
  lang: Lang;
}

class Refused extends Error {
  constructor(readonly code: PageError) {
    super(code);
  }
}

export function buildCloud(d: Deps): FastifyInstance {
  const { db, cfg, host } = d;
  const app = Fastify({ trustProxy: "127.0.0.1", bodyLimit: 1024 * 1024 });
  const limiter = new LoginLimiter();
  const letterLimiter = new LoginLimiter(3);
  // Places and letters run out for everybody, so one visitor gets only a few a day.
  const lettersADay = new LoginLimiter(10, 24 * HOUR);
  const shopsADay = new LoginLimiter(3, 24 * HOUR);

  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
  // The webhook's signature covers the exact bytes.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));

  /** Chosen by the link or the switch (remembered for a year), else the browser's. */
  const chosen = (req: FastifyRequest): Lang | null => {
    const { lang } = (req.query ?? {}) as { lang?: unknown };
    if (lang === "ua") return "uk";
    return LANGS.find((l) => l === lang) ?? null;
  };
  /** The first of ours in the browser's own order: "uk,ru;q=0.9" is Ukrainian. Neither there: English. */
  const fromBrowser = (accept: string | undefined): Lang => (/(?:^|,)\s*(uk|ru|en)\b/i.exec(accept ?? "")?.[1]?.toLowerCase() ?? "en") as Lang;
  const langOf = (req: FastifyRequest): Lang =>
    chosen(req) ?? (/(?:^|;\s*)lang=(ru|en|uk)\b/.exec(req.headers.cookie ?? "")?.[1] as Lang | undefined) ?? fromBrowser(req.headers["accept-language"]);
  app.addHook("onRequest", async (req, reply) => {
    const lang = chosen(req);
    if (lang) reply.header("set-cookie", `lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax; Secure; HttpOnly`);
  });
  const send = (reply: FastifyReply, status: number, text: string) =>
    reply
      .status(status)
      .headers({
        "content-security-policy": "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
      })
      .type("text/html; charset=utf-8")
      .send(text);
  const show = (req: FastifyRequest, reply: FastifyReply, title: string, body: Html, status = 200, seo?: { tab: string; text: string }, path?: string) =>
    send(reply, status, page(langOf(req), title, body, { head: head(langOf(req), path), foot: foot(langOf(req)), seo: seo && { url: cfg.url, path: "/", ...seo } }));

  app.setErrorHandler(async (err, req, reply) => {
    const t = pages[langOf(req)];
    const { statusCode } = err as { statusCode?: number };
    if (statusCode && statusCode < 500) return reply.status(statusCode).send({ ok: false });
    const code = err instanceof Refused ? err.code : "broken";
    if (code === "broken") {
      d.log(`${req.method} ${req.routeOptions.url}: ${(err as Error).message}`);
      await alertAdmin(d, `Ошибка в ${req.method} ${req.routeOptions.url}`, (err as Error).message).catch(() => undefined);
    }
    return show(req, reply, t.err[code], html`${OOPS}<h1>${t.err[code]}</h1><p><a class="button second" href="/">${t.toFront}</a></p>`, code === "broken" ? 500 : 400);
  });

  /** Form fields; anything else sent by a bot is an empty form. */
  const form = (req: FastifyRequest) => (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, string | undefined>;
  const limit = (req: FastifyRequest) => {
    if (limiter.blocked(req.ip)) throw new Refused("many");
    limiter.fail(req.ip);
  };
  /** Letters to one address, so nobody floods someone else's inbox from many places. */
  const limitLetters = (req: FastifyRequest, email: string) => {
    if (letterLimiter.blocked(email) || lettersADay.blocked(req.ip)) throw new Refused("many");
    letterLimiter.fail(email);
    lettersADay.fail(req.ip);
  };
  const makeLink = (link: Link, ttl: number): string => {
    const token = randomToken(24);
    db.prepare("DELETE FROM links WHERE expires_at < ?").run(Date.now());
    db.prepare("INSERT INTO links (hash, kind, email, name, lang, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(sha256(token), link.kind, link.email, link.name, link.lang, Date.now() + ttl);
    return `${cfg.url}/open?t=${token}&lang=${link.lang}`;
  };
  const findLink = (token: unknown): Link => {
    const link = db.prepare("SELECT * FROM links WHERE hash = ? AND expires_at > ?").get(sha256(String(token ?? "")), Date.now()) as Link | undefined;
    if (!link) throw new Refused("link");
    return link;
  };

  /** `to` is what was typed in: the page says the same whether such a shop exists or not. */
  const sent = (req: FastifyRequest, reply: FastifyReply, text: string[], to: string, again: string) => {
    const t = pages[langOf(req)];
    return show(req, reply, t.sentTitle, html`${LETTER}<h1>${t.sentTitle}</h1><p>${text[0]!}<b>${to}</b>${text[1]!}</p><p class="note">${t.notThere} <a href="${again}">${t.otherEmail}</a>.</p>`);
  };

  // ---- sign-up ----------------------------------------------------------------

  app.get("/", (req, reply) => {
    const t = pages[langOf(req)];
    return show(req, reply, t.title, front(cfg, langOf(req)), 200, { tab: t.front.tab, text: t.front.about });
  });
  app.get("/contact", (req, reply) => show(req, reply, contact[langOf(req)].title, contactPage(langOf(req)), 200, undefined, "/contact"));
  for (const name of LEGAL_PAGES) app.get(`/${name}`, (req, reply) => show(req, reply, legal[langOf(req)][name].title, legalPage(name, langOf(req)), 200, undefined, `/${name}`));
  for (const { path } of COMPARE.en.pages) {
    app.get(path, (req, reply) => {
      const lang = langOf(req);
      const c = COMPARE[lang].pages.find((p) => p.path === path)!;
      return send(reply, 200, page(lang, c.h1, comparePage(cfg, c, lang), { head: head(lang, path), foot: foot(lang), seo: { url: cfg.url, path, tab: c.tab, text: c.text } }));
    });
  }
  app.get("/robots.txt", (_req, reply) => reply.type("text/plain").send(`User-agent: *\nAllow: /\nSitemap: ${cfg.url}/sitemap.xml\n`));
  app.get("/sitemap.xml", (_req, reply) =>
    reply.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${["/", ...COMPARE.en.pages.map((c) => c.path)].flatMap((path) => LANGS.map((l) => `<url><loc>${cfg.url}${path}${l === "en" ? "" : `?lang=${l}`}</loc></url>`)).join("")}</urlset>`,
    ),
  );
  for (const [url, [file, type]] of Object.entries(FILES)) {
    const body = fs.readFileSync(new URL(`../${file}`, import.meta.url));
    app.get(url, (_req, reply) => reply.header("cache-control", "public, max-age=86400").type(type).send(body));
  }

  app.post("/signup", async (req, reply) => {
    limit(req);
    const t = pages[langOf(req)];
    const body = form(req);
    const email = Email.safeParse(body.email);
    if (!email.success) throw new Refused("email");
    const name = Name.safeParse(body.name);
    if (!name.success) throw new Refused("name");
    limitLetters(req, email.data);
    const existing = shopByEmail(db, email.data);
    // The page says the same either way, so nobody learns who is registered here: the name is judged first.
    const named = shopByName(db, name.data);
    if (RESERVED.has(name.data) || (named && named.id !== existing?.id)) throw new Refused("taken");
    if (!named && allShops(db).length >= cfg.maxShops) throw new Refused("full");
    if (existing?.set_up) await d.mail(email.data, letters[langOf(req)].already(`${shopUrl(cfg, existing.name)}/login`, `${cfg.url}/reset`));
    else {
      await d.mail(email.data, letters[langOf(req)].signup(makeLink({ kind: "signup", email: email.data, name: existing?.name ?? name.data, lang: langOf(req) }, 24 * HOUR)));
    }
    return sent(req, reply, pages[langOf(req)].sentTo, email.data, "/");
  });

  // Mail scanners open links by themselves: opening shows a button, only the button does something.
  app.get("/open", (req, reply) => {
    const t = pages[langOf(req)];
    const token = (req.query as { t?: string }).t;
    const { kind, name } = findLink(token);
    const title = kind === "signup" ? t.openTitle : t.resetTitle;
    return show(
      req,
      reply,
      title,
      html`${kind === "signup" ? SHOP : LOCK}<h1>${title}</h1>${kind === "signup" ? html`<p>${t.openText[0]!}<b>${new URL(shopUrl(cfg, name)).host}</b>${t.openText[1]!}</p>` : ""}
        <form method="post" action="/open"><input type="hidden" name="t" value="${token!}"><button>${kind === "signup" ? t.open : t.resetGo}</button></form>
        ${kind === "signup" ? html`<p class="note">${t.openNote}</p>` : ""}`,
    );
  });

  app.post("/open", async (req, reply) => {
    const t = pages[langOf(req)];
    const token = form(req).t;
    const link = findLink(token);
    if (link.kind === "signup") {
      const shop = await openShop(link, req.ip);
      return reply.redirect(`${shopUrl(cfg, shop.name)}/setup?lang=${link.lang}#code=${shop.setup_code}`, 303);
    }
    const shop = shopByEmail(db, link.email);
    if (!shop) throw new Refused("link");
    db.prepare("DELETE FROM links WHERE hash = ?").run(sha256(token!)); // once
    const { username, password } = await host.resetPassword(shop);
    return show(req, reply, t.resetTitle, html`${LOCK}<h1>${t.resetTitle}</h1><p>${t.username}: <b>${username}</b></p><p class="secret">${password}</p><p>${t.resetDone}</p><p class="note">${t.lost2fa}</p><p><a class="button" href="${shopUrl(cfg, shop.name)}/login">${t.login}</a></p>`);
  });

  /** The link works again while the wizard isn't finished: the shop is the same, only made once. */
  const opening = new Map<string, Promise<Shop>>();
  const openShop = (link: Link, ip: string): Promise<Shop> => {
    const running = opening.get(link.email);
    if (running) return running;
    const p = (async () => {
      let shop = shopByEmail(db, link.email);
      if (!shop) {
        if (shopByName(db, link.name)) throw new Refused("taken");
        if (allShops(db).length >= cfg.maxShops) throw new Refused("full");
        if (shopsADay.blocked(ip)) throw new Refused("many");
        shopsADay.fail(ip);
        const now = Date.now();
        const { lastInsertRowid } = db
          .prepare("INSERT INTO shops (name, email, lang, setup_code, seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(link.name, link.email, link.lang, randomToken(18), now, now);
        shop = shopById(db, Number(lastInsertRowid));
        d.log(`new shop: ${shop.name}`);
        void news(d, { dot: "green", title: `Новый магазин: ${shop.name}`, lines: [shopUrl(cfg, shop.name), shop.email, `Всего магазинов: ${allShops(db).length}`] });
      }
      await host.ensure(shop);
      await host.route();
      await host.opened(shop);
      return shop;
    })().finally(() => opening.delete(link.email));
    opening.set(link.email, p);
    return p;
  };

  // ---- password ---------------------------------------------------------------

  app.get("/reset", (req, reply) => {
    const t = pages[langOf(req)];
    return show(req, reply, t.resetTitle, html`${LOCK}<h1>${t.resetTitle}</h1><p>${t.resetText}</p><form method="post" action="/reset"><label>${t.email}<input name="email" type="email" required autocomplete="email" autofocus></label><button>${t.resetSend}</button></form>`);
  });

  app.post("/reset", async (req, reply) => {
    limit(req);
    const t = pages[langOf(req)];
    const email = Email.safeParse(form(req).email);
    if (!email.success) throw new Refused("email");
    limitLetters(req, email.data);
    const shop = shopByEmail(db, email.data);
    const lang = langOf(req);
    // Before the wizard is finished there is no password yet: the link to the wizard again.
    // Not waited for: a slower answer would tell that the address is registered here.
    const send = (mail: Mail) => void d.mail(email.data, mail).catch((err: Error) => alertAdmin(d, "Письмо не отправлено", err.message).catch(() => undefined));
    if (shop && !shop.set_up) send(letters[lang].signup(makeLink({ kind: "signup", email: shop.email, name: shop.name, lang }, 24 * HOUR)));
    else if (shop) send(letters[lang].reset(makeLink({ kind: "reset", email: shop.email, name: shop.name, lang }, HOUR)));
    return sent(req, reply, pages[langOf(req)].sentReset, email.data, "/reset");
  });

  const plan = ([name, note, price]: string[]) => html`${name!}${note ? html` <i>${note}</i>` : ""}<b>${price!}</b>`;

  // ---- paying for the hosting -------------------------------------------------

  // No login: anybody may pay for any shop.
  app.get("/pay/:name", (req, reply) => {
    const t = pages[langOf(req)];
    const shop = shopByName(db, (req.params as { name: string }).name);
    if (!shop) throw new Refused("shop");
    const title = t.payTitle(shop.name);
    if (!shop.paid_until) return show(req, reply, title, html`<h1>${title}</h1><p>${t.freeNow}</p>`);
    return show(
      req,
      reply,
      title,
      html`<h1>${title}</h1><p>${(everPaid(db, shop.id) ? t.paidUntil : t.freeUntil)(shop.paid_until)} ${t.pauseFrom(pauseAt(shop.paid_until))}</p>
        <form class="plans" method="post" action="/pay/${shop.name}"><button name="plan" value="month">${plan(t.month)}</button><button name="plan" value="year" class="second">${plan(t.year)}</button></form>
        <p class="aside">${t.payJoke}</p>
        <p class="note">${t.payNote}</p>`,
    );
  });

  app.post("/pay/:name", async (req, reply) => {
    limit(req);
    const shop = shopByName(db, (req.params as { name: string }).name);
    const { plan } = form(req);
    if (!shop?.paid_until || !plan || !Object.hasOwn(PLANS, plan)) throw new Refused("shop");
    if (!cfg.cashier) throw new Error("CASHIER_URL is not set");
    return reply.redirect(`${await createOrder(db, cfg, shop, plan as Plan, pages[langOf(req)].order(shop.name, plan as Plan), `${shopUrl(cfg, shop.name)}/admin`)}?lang=${langOf(req)}`, 303);
  });

  app.post("/webhook", async (req, reply) => {
    const raw = String(req.body);
    if (!cfg.cashier || !verifySignature(cfg.cashier.secret, raw, String(req.headers[SIGNATURE_HEADER.toLowerCase()] ?? ""))) return reply.status(401).send({ ok: false });
    const event = JSON.parse(raw) as { type: string; data: { invoice?: { order_id: string | null; testnet?: boolean } } };
    // Test coins don't pay for the hosting, even if our own cashier is in test mode.
    const shop = event.type === "invoice.paid" && !event.data.invoice?.testnet ? orderPaid(db, event.data.invoice?.order_id ?? "") : null;
    if (shop) {
      d.log(`${shop.name} paid until ${new Date(shop.paid_until!).toISOString()}`);
      // Back on at once; if the shop doesn't answer now, the next round of checks tells it.
      void checkShop(d, shop.id)
        .then(() => d.mail(shop.email, letters[shop.lang].paid(shop.paid_until!, `${shopUrl(cfg, shop.name)}/admin`)))
        .catch((err: Error) => d.log(`${shop.name} after payment: ${err.message}`));
    }
    return { ok: true };
  });

  app.get("/healthz", () => ({ ok: true }));
  return app;
}

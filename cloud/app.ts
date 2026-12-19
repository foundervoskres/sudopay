import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import { LoginLimiter } from "../src/auth/owner.js";
import { sha256, randomToken } from "../src/auth/tokens.js";
import { SIGNATURE_HEADER, verifySignature } from "../src/webhooks/outbox.js";
import { createOrder, orderPaid, PLANS, type Plan } from "./billing.js";
import { allShops, shopByEmail, shopById, shopByName, type Shop } from "./db.js";
import { shopUrl } from "./docker.js";
import { html, page, type Html } from "./html.js";
import { letters, pages, type Lang, type PageError } from "./texts.js";
import { alertAdmin, checkShop, type Deps } from "./watch.js";

const HOUR = 3_600_000;
const Email = z.string().trim().toLowerCase().max(200).pipe(z.email());
const Name = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/);
/** Ours, or looks like ours. */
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

  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
  // The webhook's signature covers the exact bytes.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));

  const langOf = (req: FastifyRequest): Lang => (/^ru\b/i.test(req.headers["accept-language"] ?? "") ? "ru" : "en");
  const show = (req: FastifyRequest, reply: FastifyReply, title: string, body: Html, status = 200) =>
    reply
      .status(status)
      .headers({
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
      })
      .type("text/html; charset=utf-8")
      .send(page(langOf(req), title, body));

  app.setErrorHandler(async (err, req, reply) => {
    const t = pages[langOf(req)];
    const { statusCode } = err as { statusCode?: number };
    if (statusCode && statusCode < 500) return reply.status(statusCode).send({ ok: false });
    const code = err instanceof Refused ? err.code : "broken";
    if (code === "broken") {
      d.log(`${req.method} ${req.routeOptions.url}: ${(err as Error).message}`);
      await alertAdmin(d, `${req.method} ${req.routeOptions.url} failed`, (err as Error).message).catch(() => undefined);
    }
    return show(req, reply, t.err[code], html`<h1>${t.err[code]}</h1><p><a href="/">${cfg.url.replace(/^https?:\/\//, "")}</a></p>`, code === "broken" ? 500 : 400);
  });

  /** Form fields; anything else sent by a bot is an empty form. */
  const form = (req: FastifyRequest) => (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, string | undefined>;
  const limit = (req: FastifyRequest) => {
    if (limiter.blocked(req.ip)) throw new Refused("many");
    limiter.fail(req.ip);
  };
  const makeLink = (link: Link, ttl: number): string => {
    const token = randomToken(24);
    db.prepare("DELETE FROM links WHERE expires_at < ?").run(Date.now());
    db.prepare("INSERT INTO links (hash, kind, email, name, lang, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(sha256(token), link.kind, link.email, link.name, link.lang, Date.now() + ttl);
    return `${cfg.url}/open?t=${token}`;
  };
  const findLink = (token: unknown): Link => {
    const link = db.prepare("SELECT * FROM links WHERE hash = ? AND expires_at > ?").get(sha256(String(token ?? "")), Date.now()) as Link | undefined;
    if (!link) throw new Refused("link");
    return link;
  };

  // ---- sign-up ----------------------------------------------------------------

  app.get("/", (req, reply) => {
    const t = pages[langOf(req)];
    return show(
      req,
      reply,
      t.title,
      html`<h1>${t.title}</h1><p>${t.sub}</p>
        <form method="post" action="/signup">
          <label>${t.email}<input name="email" type="email" required autocomplete="email" autofocus></label>
          <label>${t.name}<span class="addr"><input name="name" required minlength="3" maxlength="30" pattern="[A-Za-z0-9\\-]+" autocapitalize="off" spellcheck="false" autocomplete="off"><i>.${new URL(cfg.url).host}</i></span><small>${t.nameHint}</small></label>
          <button>${t.start}</button>
        </form>`,
    );
  });

  app.post("/signup", async (req, reply) => {
    limit(req);
    const t = pages[langOf(req)];
    const body = form(req);
    const email = Email.safeParse(body.email);
    if (!email.success) throw new Refused("email");
    const name = Name.safeParse(body.name);
    if (!name.success) throw new Refused("name");
    const existing = shopByEmail(db, email.data);
    // The page says the same either way, so nobody learns who is registered here.
    if (existing?.set_up) await d.mail(email.data, letters[langOf(req)].already(`${shopUrl(cfg, existing.name)}/login`, `${cfg.url}/reset`));
    else {
      if (!existing && (RESERVED.has(name.data) || shopByName(db, name.data))) throw new Refused("taken");
      if (!existing && allShops(db).length >= cfg.maxShops) throw new Refused("full");
      await d.mail(email.data, letters[langOf(req)].signup(makeLink({ kind: "signup", email: email.data, name: existing?.name ?? name.data, lang: langOf(req) }, 24 * HOUR)));
    }
    return show(req, reply, t.sentTitle, html`<h1>${t.sentTitle}</h1><p>${t.sent}</p>`);
  });

  // Mail scanners open links by themselves: opening shows a button, only the button does something.
  app.get("/open", (req, reply) => {
    const t = pages[langOf(req)];
    const token = (req.query as { t?: string }).t;
    const { kind } = findLink(token);
    const title = kind === "signup" ? t.openTitle : t.resetTitle;
    return show(
      req,
      reply,
      title,
      html`<h1>${title}</h1>
        <form method="post" action="/open"><input type="hidden" name="t" value="${token!}"><button>${kind === "signup" ? t.open : t.resetGo}</button></form>
        ${kind === "signup" ? html`<p class="note">${t.openNote}</p>` : ""}`,
    );
  });

  app.post("/open", async (req, reply) => {
    const t = pages[langOf(req)];
    const token = form(req).t;
    const link = findLink(token);
    if (link.kind === "signup") {
      const shop = await openShop(link);
      return reply.redirect(`${shopUrl(cfg, shop.name)}/setup#code=${shop.setup_code}`, 303);
    }
    const shop = shopByEmail(db, link.email);
    if (!shop) throw new Refused("link");
    db.prepare("DELETE FROM links WHERE hash = ?").run(sha256(token!)); // once
    const password = await host.resetPassword(shop);
    return show(req, reply, t.resetTitle, html`<h1>${t.resetTitle}</h1><p class="secret">${password}</p><p>${t.resetDone}</p><p><a class="button" href="${shopUrl(cfg, shop.name)}/login">${t.login}</a></p>`);
  });

  /** The link works again while the wizard isn't finished: the shop is the same, only made once. */
  const opening = new Map<string, Promise<Shop>>();
  const openShop = (link: Link): Promise<Shop> => {
    const running = opening.get(link.email);
    if (running) return running;
    const p = (async () => {
      let shop = shopByEmail(db, link.email);
      if (!shop) {
        if (shopByName(db, link.name)) throw new Refused("taken");
        if (allShops(db).length >= cfg.maxShops) throw new Refused("full");
        const now = Date.now();
        const { lastInsertRowid } = db
          .prepare("INSERT INTO shops (name, email, lang, setup_code, seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(link.name, link.email, link.lang, randomToken(18), now, now);
        shop = shopById(db, Number(lastInsertRowid));
        d.log(`new shop: ${shop.name}`);
      }
      await host.ensure(shop);
      await host.route();
      return shop;
    })().finally(() => opening.delete(link.email));
    opening.set(link.email, p);
    return p;
  };

  // ---- password ---------------------------------------------------------------

  app.get("/reset", (req, reply) => {
    const t = pages[langOf(req)];
    return show(req, reply, t.resetTitle, html`<h1>${t.resetTitle}</h1><p>${t.resetText}</p><form method="post" action="/reset"><label>${t.email}<input name="email" type="email" required autocomplete="email" autofocus></label><button>${t.resetSend}</button></form>`);
  });

  app.post("/reset", async (req, reply) => {
    limit(req);
    const t = pages[langOf(req)];
    const email = Email.safeParse(form(req).email);
    if (!email.success) throw new Refused("email");
    const shop = shopByEmail(db, email.data);
    if (shop) await d.mail(shop.email, letters[langOf(req)].reset(makeLink({ kind: "reset", email: shop.email, name: shop.name, lang: shop.lang }, HOUR)));
    return show(req, reply, t.sentTitle, html`<h1>${t.sentTitle}</h1><p>${t.sent}</p>`);
  });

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
      html`<h1>${title}</h1><p>${t.paidUntil(shop.paid_until)}</p>
        <form method="post" action="/pay/${shop.name}"><button name="plan" value="month">${t.month}</button><button name="plan" value="year" class="second">${t.year}</button></form>
        <p class="note">${t.payNote}</p>`,
    );
  });

  app.post("/pay/:name", async (req, reply) => {
    limit(req);
    const shop = shopByName(db, (req.params as { name: string }).name);
    const { plan } = form(req);
    if (!shop?.paid_until || !plan || !Object.hasOwn(PLANS, plan)) throw new Refused("shop");
    if (!cfg.cashier) throw new Error("CASHIER_URL is not set");
    return reply.redirect(await createOrder(db, cfg, shop, plan as Plan, `${shopUrl(cfg, shop.name)}/admin`), 303);
  });

  app.post("/webhook", async (req, reply) => {
    const raw = String(req.body);
    if (!cfg.cashier || !verifySignature(cfg.cashier.secret, raw, String(req.headers[SIGNATURE_HEADER.toLowerCase()] ?? ""))) return reply.status(401).send({ ok: false });
    const event = JSON.parse(raw) as { type: string; data: { invoice?: { order_id: string | null } } };
    const shop = event.type === "invoice.paid" ? orderPaid(db, event.data.invoice?.order_id ?? "") : null;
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

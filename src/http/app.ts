import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import { z } from "zod";
import type { DB } from "../db/index.js";
import {
  LoginLimiter,
  checkPassword,
  checkSession,
  createOwner,
  createSession,
  deleteSession,
  getOwner,
  rotateApiKey,
  validatePassword,
} from "../auth/owner.js";
import { safeEqual } from "../auth/tokens.js";
import { verifyTotp } from "../auth/totp.js";
import { registerAdmin } from "./admin.js";
import { registerSources } from "./admin-sources.js";
import { registerApiV1 } from "./api-v1.js";
import { registerCheckout } from "./checkout.js";
import type { Keyring } from "../chain/keys.js";
import { InvoiceError } from "../invoices/service.js";
import { ApiError } from "./errors.js";
import { OWNER } from "./reauth.js";
import { BackupError, stageRestore, unpackBackup } from "../db/archive.js";
import { readLock, setBackupPassword } from "../notify/auto-backup.js";
import path from "node:path";
import fs from "node:fs";
import fastifyStatic from "@fastify/static";
import { getSetting } from "../db/settings.js";
import { createInvoice } from "../invoices/service.js";
import { DEMO_PRODUCTS } from "../demo.js";
import { langFromHeader } from "../lang.js";

export const SESSION_COOKIE = "sudopay_session";

export interface AppContext {
  db: DB;
  keyring: Keyring;
  /** Starts "withdraw everything" in the background. */
  withdrawAll?: () => Promise<void>;
  /** Data volume: the receiving seed file lives here. */
  dataDir: string;
  publicUrl: string;
  trustProxy?: boolean;
  /** One-time install code; present only until the owner is created. */
  setupCode?: string;
  /** Database file (default: <dataDir>/sudopay.db); a restore is staged next to it. */
  dbFile?: string;
  /** Built web pages; default web/dist next to the code. */
  webDir?: string;
  /** Stops the process so Docker starts it again (used after a restore). */
  restart?: () => void;
  now?: () => number;
  /** Public live demo (SUDOPAY_DEMO=1): open login, dangerous actions off, a fresh invoice at /demo/pay. */
  demo?: boolean;
  /** Hosted for the owner: no server commands in the admin, links to the hosting instead. */
  cloudUrl?: string | null;
  /** The shop is copied off the server without the owner. */
  backedUp?: boolean;
  /** The shop where the hosted ones pay. */
  cashier?: boolean;
  version?: string;
}

/** In the demo only these admin changes are allowed; everything else that writes is refused. */
const DEMO_ALLOWED = [
  /^POST \/api\/admin\/invoices$/,
  /^POST \/api\/admin\/invoices\/[^/]+\/(accept|refund|cancel)$/,
  /^POST \/api\/admin\/payments\/[^/]+\/(credit|handled)$/,
  /^POST \/api\/admin\/webhooks\/[^/]+\/resend$/,
  /^DELETE \/api\/admin\/attention\/chain-gaps\/[^/]+$/,
];

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  // The visitor's address is what the nearest proxy says, and a proxy is on this server or in its private network.
  // Trusting anybody would let a visitor write any address, and so get past the login limit.
  const trustProxy = ctx.trustProxy ? "loopback, linklocal, uniquelocal, 100.64.0.0/10" : false;
  const app = Fastify({ logger: false, trustProxy, bodyLimit: 256 * 1024 });
  await app.register(cookie);
  const limiter = new LoginLimiter();
  const codes = new LoginLimiter();

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
    if (err instanceof BackupError) return reply.status(400).send({ error: { code: err.code, message: err.message } });
    if (err instanceof InvoiceError) {
      return reply.status(err.code === "not_found" ? 404 : 400).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof z.ZodError) {
      return reply.status(400).send({ error: { code: "invalid_request", message: z.prettifyError(err) } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: { code: "invalid_request", message: (err as Error).message } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: "internal_error", message: "Internal error" } });
  });

  app.get("/healthz", async () => ({ ok: true }));

  // Built web pages (web/dist): the checkout at /pay/:id. Absent in API-only runs and tests.
  const webDir = ctx.webDir ?? path.resolve(import.meta.dirname, "../../web/dist");
  if (fs.existsSync(path.join(webDir, "index.html"))) {
    await app.register(fastifyStatic, { root: webDir, prefix: "/", index: false, wildcard: false });
    const csp = (frames: "'none'" | "'self'") =>
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
      `connect-src 'self'; font-src 'self'; frame-ancestors ${frames}; base-uri 'none'; form-action 'self'`;
    // Only the example checkout may be framed, and only by the admin itself (Settings → Payment page).
    const page = (req: FastifyRequest, reply: FastifyReply) =>
      reply
        .header("cache-control", "no-store")
        .header("content-security-policy", csp(req.url === "/pay/preview" ? "'self'" : "'none'"))
        .header("referrer-policy", "no-referrer")
        .sendFile("index.html", { cacheControl: false });
    // One page app: the checkout, payment links, top-up pages, the owner's login, the setup wizard and the admin.
    for (const route of ["/pay/:id", "/l/:slug", "/d/:id", "/", "/login", "/setup", "/admin", "/admin/*"]) app.get(route, page);
  }

  // ---- first-run setup ------------------------------------------------------
  app.get("/api/setup", async () => ({ needed: !getOwner(ctx.db), ...(ctx.demo ? { demo: true } : {}), ...(ctx.cloudUrl ? { cloud_url: ctx.cloudUrl } : {}) }));

  // ---- live demo ----------------------------------------------------------------
  if (ctx.demo) {
    app.post("/api/demo/login", async (req, reply) => {
      if (!getOwner(ctx.db)) throw new ApiError(409, "not_set_up", "The demo is starting, try again in a moment");
      setSessionCookie(req, reply, createSession(ctx.db));
      return { ok: true };
    });
    // A new invoice for each visitor, so nobody lands on someone else's half-paid one.
    app.get("/demo/pay", async (req, reply) => {
      const asked = (req.query as { lang?: unknown }).lang;
      const lang = asked === "ru" || asked === "en" ? asked : langFromHeader(req.headers["accept-language"]);
      const list = DEMO_PRODUCTS[lang];
      const [description, amountCents] = list[Math.floor(Math.random() * list.length)]!;
      const inv = createInvoice(ctx.db, { amountCents, description, expiresInSec: 30 * 60 }, ctx.now?.() ?? Date.now());
      return reply.redirect(`/pay/${inv.id}?lang=${lang}`);
    });
    app.addHook("preHandler", async (req) => {
      if (req.method === "GET" || req.method === "HEAD") return;
      // The route that will run, not the address as it was typed: "/api/%61dmin/shop" gets to the same one.
      const url = req.routeOptions.url ?? "";
      if (!url.startsWith("/api/admin")) return;
      if (DEMO_ALLOWED.some((re) => re.test(`${req.method} ${url}`))) return;
      throw new ApiError(403, "demo_disabled", "Turned off in the demo");
    });
  }

  const SetupBody = z.object({
    code: z.string().min(1),
    username: z.string().trim().min(1).max(64),
    password: z.string().max(256),
  });
  app.post("/api/setup", async (req, reply) => {
    const body = SetupBody.parse(req.body);
    if (getOwner(ctx.db) || !ctx.setupCode) throw new ApiError(409, "already_set_up", "SudoPay is already set up");
    if (limiter.blocked(req.ip)) throw new ApiError(429, "too_many_attempts", "Too many attempts, try again later");
    if (!safeEqual(body.code.trim(), ctx.setupCode)) {
      limiter.fail(req.ip);
      throw new ApiError(403, "invalid_setup_code", "Wrong install code. It is printed in the server logs.");
    }
    const weak = validatePassword(body.password);
    if (weak) throw new ApiError(400, "weak_password", weak);
    await createOwner(ctx.db, body.username, body.password);
    setBackupPassword(ctx.db, ctx.dataDir, body.password);
    ctx.setupCode = undefined;
    setSessionCookie(req, reply, createSession(ctx.db));
    return { ok: true };
  });

  // Restore from a downloaded backup instead of setting up from scratch (moving to a new server).
  const RestoreBody = z.object({ code: z.string().min(1), password: z.string().min(1).max(256), file: z.string().min(1) });
  // Refused before the body is read: on a working shop nobody may fill the memory with a huge "backup".
  const onlyFresh = async () => {
    if (getOwner(ctx.db) || !ctx.setupCode) throw new ApiError(409, "already_set_up", "SudoPay is already set up");
  };
  app.post("/api/setup/restore", { bodyLimit: 512 * 1024 * 1024, onRequest: onlyFresh }, async (req) => {
    const body = RestoreBody.parse(req.body);
    if (getOwner(ctx.db) || !ctx.setupCode) throw new ApiError(409, "already_set_up", "SudoPay is already set up");
    if (limiter.blocked(req.ip)) throw new ApiError(429, "too_many_attempts", "Too many attempts, try again later");
    if (!safeEqual(body.code.trim(), ctx.setupCode)) {
      limiter.fail(req.ip);
      throw new ApiError(403, "invalid_setup_code", "Wrong install code. It is printed in the server logs.");
    }
    let parts;
    try {
      parts = unpackBackup(Buffer.from(body.file, "base64"), body.password);
    } catch (err) {
      if (err instanceof BackupError && err.code === "wrong_password") limiter.fail(req.ip);
      throw err;
    }
    stageRestore(ctx.dataDir, ctx.dbFile ?? path.join(ctx.dataDir, "sudopay.db"), parts);
    ctx.setupCode = undefined;
    if (ctx.restart) setTimeout(ctx.restart, 300);
    return { ok: true, restarting: !!ctx.restart };
  });

  // ---- owner session --------------------------------------------------------
  const LoginBody = z.object({ username: z.string().max(64), password: z.string().max(256), code: z.string().max(10).optional() });
  app.post("/api/login", async (req, reply) => {
    const body = LoginBody.parse(req.body);
    if (limiter.blocked(req.ip)) throw new ApiError(429, "too_many_attempts", "Too many attempts, try again later");
    // Counted before the slow check: a hundred requests at once are a hundred attempts.
    limiter.fail(req.ip);
    if (!(await checkPassword(ctx.db, body.username, body.password))) throw new ApiError(401, "invalid_credentials", "Wrong username or password");
    const totp = getOwner(ctx.db)!.totpSecret;
    if (totp) {
      const wrong = () => new ApiError(401, "totp_required", "Enter the code from your authenticator app");
      if (!body.code) throw wrong();
      // Whoever gets here knows the password, so wrong codes are counted together, from whatever address they come.
      if (codes.blocked(OWNER)) throw new ApiError(429, "too_many_attempts", "Too many attempts, try again later");
      if (!verifyTotp(totp, body.code)) {
        codes.fail(OWNER);
        throw wrong();
      }
      codes.succeed(OWNER);
    }
    limiter.succeed(req.ip);
    if (!readLock(ctx.dataDir)) setBackupPassword(ctx.db, ctx.dataDir, body.password);
    setSessionCookie(req, reply, createSession(ctx.db));
    return { ok: true };
  });

  app.post("/api/logout", async (req, reply) => {
    deleteSession(ctx.db, req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  const requireOwner = async (req: FastifyRequest) => {
    if (!checkSession(ctx.db, req.cookies[SESSION_COOKIE])) throw new ApiError(401, "unauthorized", "Log in first");
  };

  app.get("/api/me", { preHandler: requireOwner }, async () => ({ username: getOwner(ctx.db)!.username }));

  app.post("/api/admin/api-key", { preHandler: requireOwner }, async () => ({ api_key: rotateApiKey(ctx.db) }));
  await app.register(async (admin) => {
    admin.addHook("preHandler", requireOwner);
    registerAdmin(admin, ctx);
    registerSources(admin, ctx.db);
  }, { prefix: "/api/admin" });

  // ---- checkout (public) ------------------------------------------------------
  registerCheckout(app, ctx);

  // ---- merchant API -----------------------------------------------------------
  await app.register(async (api) => registerApiV1(api, ctx), { prefix: "/v1" });

  return app;
}

function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "strict",
    secure: req.protocol === "https",
    maxAge: 30 * 24 * 60 * 60,
  });
}

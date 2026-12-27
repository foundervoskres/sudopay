import http from "node:http";
import type { AddressInfo } from "node:net";
import { parseEther, parseTransaction } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { HostedStatus } from "../src/hosted.js";
import { START_GAS } from "../src/invoices/network-fee.js";
import { collectionsLeft } from "../src/sweep/gas.js";
import { sign, SIGNATURE_HEADER } from "../src/webhooks/outbox.js";
import { buildCloud } from "../cloud/app.js";
import { DAY, orderFor, tellShop } from "../cloud/billing.js";
import { COMPARE } from "../cloud/comparisons.js";
import { LANGS } from "../cloud/texts.js";
import { loadCloudConfig } from "../cloud/config.js";
import { allShops, openCloudDb, shopByName, updateShop, type CloudDB } from "../cloud/db.js";
import type { Host } from "../cloud/docker.js";
import { telegramToUs, type Mail } from "../cloud/mail.js";
import { bnbSender, TOPUP_BNB } from "../cloud/gas.js";
import { weeklyReport } from "../cloud/report.js";
import { checkAll, type Deps } from "../cloud/watch.js";

const T0 = Date.parse("2027-01-01T00:00:00Z");
const OK: HostedStatus = { set_up: true, first_payment_at: null, stuck: [], bytes: 400_000, gas: null };
let db: CloudDB;
let app: FastifyInstance;
let deps: Deps;
let mails: (Mail & { to: string })[];
let status: HostedStatus;
let told: { paused: boolean; pay_before: number | null }[];
let started: string[];
let opened: string[];
let bnb: string[];
let removed: string[];
let stopped: string[];

beforeEach(() => {
  db = openCloudDb(":memory:");
  [mails, told, started, opened, bnb, removed, stopped, status] = [[], [], [], [], [], [], [], OK];
  const host: Host = {
    prepare: async () => undefined,
    ensure: async (s) => void started.push(s.name),
    tell: async (s, now) => (told.push(orderFor(s, now)), status),
    resetPassword: async () => ({ username: "boss", password: "new-password" }),
    stop: async (s) => void stopped.push(s.name),
    remove: async (s) => void removed.push(s.name),
    route: async () => undefined,
    opened: async (s) => void opened.push(s.name),
    backup: async () => undefined,
    backupInfo: async () => ({ at: Date.parse("2027-01-11T01:30:00Z"), bytes: 12 * 1024 ** 2 }),
  };
  deps = {
    db,
    cfg: loadCloudConfig({ CLOUD_URL: "https://example.com", CLOUD_IMAGE: "sudopay:test", CLOUD_MAX_SHOPS: "2", CASHIER_URL: "https://cashier.example.com", CASHIER_KEY: "sk_test", CASHIER_SECRET: "whsec_test" }),
    host,
    mail: async (to, mail) => void mails.push({ to, ...mail }),
    us: async (m) => void mails.push({ to: "us", subject: m.title, text: m.lines.join("\n") }),
    sendBnb: async (to, amount) => (bnb.push(`${to} ${amount}`), "0xtx"),
    bnbLeft: async () => "0.0205",
    log: () => undefined,
  };
  app = buildCloud(deps);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
});

const post = (url: string, body: Record<string, string>, ip = "10.0.0.1") =>
  app.inject({ method: "POST", url, remoteAddress: ip, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams(body).toString() });
const tokenFrom = (m: Mail) => /open\?t=([^&\s]+)/.exec(m.text)![1]!;
async function newShop(name = "coffee", email = `${name}@example.com`) {
  await post("/signup", { email, name }, name);
  const res = await post("/open", { t: tokenFrom(mails.at(-1)!) });
  mails = mails.filter((m) => !m.subject.startsWith("Новый магазин")); // has its own test
  return res;
}
const at = (now: number) => checkAll(deps, now);
const subjects = (to: string) => mails.filter((m) => m.to === to).map((m) => m.subject);

it("sign-up: a letter, a button, then the shop's own wizard with the code in the link", async () => {
  expect((await post("/signup", { email: " Ann@Example.com ", name: "Coffee" })).statusCode).toBe(200);
  expect(mails[0]!.to).toBe("ann@example.com");
  const t = tokenFrom(mails[0]!);
  // Opening the link (a mail scanner does it too) creates nothing.
  expect((await app.inject(`/open?t=${t}`)).body).toContain("Create and set a password");
  expect(allShops(db)).toEqual([]);

  const [a, b] = await Promise.all([post("/open", { t }), post("/open", { t })]);
  const shop = shopByName(db, "coffee")!;
  expect(a.headers.location).toBe(`https://coffee.example.com/setup?lang=en#code=${shop.setup_code}`);
  expect(b.headers.location).toBe(a.headers.location);
  expect(allShops(db)).toHaveLength(1);
  expect(new Set(started)).toEqual(new Set(["coffee"]));
  expect(new Set(opened)).toEqual(new Set(["coffee"])); // the browser is sent there only once HTTPS works
});

it("the contact page opens without an account, in every language, from every page", async () => {
  for (const [lang, title] of [["en", "Contact"], ["ru", "Контакты"], ["uk", "Контакти"]] as const) {
    const res = await app.inject(`/contact?lang=${lang}`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`<h1>${title}</h1>`);
    expect(res.body).toContain('<p><a href="mailto:hello@sudopay.app">');
    expect((await app.inject(`/?lang=${lang}`)).body).toContain(`href="/contact?lang=${lang}"`);
  }
});

it("the terms and the privacy page are under every page, in every language", async () => {
  const front = (await app.inject("/?lang=en")).body;
  for (const [page, en, ru] of [["terms", "$29 a month", "$29 в месяц"], ["privacy", "seed phrase is never asked for", "Сид-фразу"]] as const) {
    expect(front).toContain(`href="/${page}?lang=en"`);
    expect((await app.inject(`/${page}?lang=en`)).body).toContain(en);
    const body = (await app.inject(`/${page}?lang=ru`)).body;
    expect(body).toContain(ru);
    expect(body).toContain(`href="/${page}?lang=en"`); // the language switch stays on the page
    const uk = (await app.inject(`/${page}?lang=uk`)).body;
    expect(uk).toContain('<html lang="uk">');
    expect(uk).toContain(`href="/${page}?lang=uk"`);
    expect(uk).not.toContain(en);
  }
});

it("front page: the form, the demo, both languages, its own files", async () => {
  const ru = (await app.inject("/?lang=ru")).body;
  expect(ru).toContain('action="/signup?lang=ru"');
  expect(ru).toContain("https://demo.example.com/demo/pay?lang=ru");
  expect(ru).toContain("https://moway.dev/ru/");
  expect((await app.inject("/")).body).toContain("Take crypto straight to your wallet");
  expect(ru).toContain('<link rel="canonical" href="https://example.com/?lang=ru">');
  for (const l of LANGS) expect(ru).toContain(`<link rel="alternate" hreflang="${l}" href="https://example.com/${l === "en" ? "" : `?lang=${l}`}">`);
  const uk = (await app.inject("/?lang=uk")).body;
  expect(uk).toContain("https://moway.dev/ua/");
  expect(uk).toContain('action="/signup?lang=uk"');
  expect(uk).toContain(">UA</a>");
  expect(JSON.parse(/ld\+json">(.*?)<\/script>/.exec(ru)![1]!)).toMatchObject({ name: "SudoPay", url: "https://example.com/" });
  expect((await app.inject("/sitemap.xml")).body).toContain("<loc>https://example.com/</loc>");
  expect((await app.inject("/reset")).body).toContain("noindex");
  const files = [...ru.matchAll(/(?:url\(|href=")(\/[a-z0-9-]+\.[a-z0-9]+)/g)].map((m) => m[1]!);
  expect(files).toHaveLength(5);
  for (const file of files) expect((await app.inject(file)).statusCode).toBe(200);
  expect((await app.inject("/social.png")).headers["content-type"]).toBe("image/png");
});

it("comparison pages: in every language, for search engines, in the sitemap, linked from every page", async () => {
  const sitemap = (await app.inject("/sitemap.xml")).body;
  const paths = COMPARE.en.pages.map((c) => c.path);
  for (const lang of LANGS) {
    const { pages } = COMPARE[lang];
    expect(pages.map((c) => c.path)).toEqual(paths); // the same pages, in the same order
    const q = lang === "en" ? "" : `?lang=${lang}`;
    const front = (await app.inject(`/?lang=${lang}`)).body;
    for (const [i, c] of pages.entries()) {
      const en = COMPARE.en.pages[i]!.table;
      expect([c.table.head.length, c.table.rows.length, ...c.table.rows.map((row) => row.length)]).toEqual([en.head.length, en.rows.length, ...en.rows.map((row) => row.length)]);
      const res = await app.inject(`${c.path}?lang=${lang}`);
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain(`<html lang="${lang}">`);
      expect(res.body).toContain(`<link rel="canonical" href="https://example.com${c.path}${q}">`);
      expect(res.body).toContain(`<link rel="alternate" hreflang="x-default" href="https://example.com${c.path}">`);
      for (const l of LANGS) expect(res.body).toContain(`<link rel="alternate" hreflang="${l}" href="https://example.com${c.path}${l === "en" ? "" : `?lang=${l}`}">`);
      expect(res.body).not.toContain("noindex");
      expect(res.body).toContain(`<h1>${c.h1}</h1>`);
      expect(res.body).toContain(`action="/signup?lang=${lang}"`);
      expect(res.body).toContain(`https://demo.example.com/demo/pay?lang=${lang}`);
      expect(c.tab.length).toBeLessThanOrEqual(62);
      expect(c.text.length).toBeLessThanOrEqual(160);
      expect(front).toContain(`href="${c.path}${q}"`);
      expect(sitemap).toContain(`<loc>https://example.com${c.path}${q}</loc>`);
    }
  }
  const before = await app.inject({ url: paths[0]!, headers: { cookie: "lang=uk" } });
  expect(before.body).toContain('<html lang="uk">'); // the language chosen earlier holds here too
});

it("language: the link, then the choice made earlier, then the browser's own order, else English", async () => {
  const h1 = async (url: string, headers: Record<string, string> = {}) => /<html lang="(..)"/.exec((await app.inject({ url, headers })).body)![1];
  const browser = { "accept-language": "uk-UA,uk;q=0.9,ru;q=0.8,en;q=0.7" };
  expect(await h1("/", browser)).toBe("uk");
  expect(await h1("/", { "accept-language": "ru-RU,ru;q=0.9,uk;q=0.8" })).toBe("ru");
  expect(await h1("/?lang=ua")).toBe("uk"); // the way people write it
  expect(await h1("/", { "accept-language": "en-US,en;q=0.9,ru;q=0.8" })).toBe("en");
  expect(await h1("/", { "accept-language": "de,fr;q=0.9" })).toBe("en");
  expect(await h1("/")).toBe("en");
  expect((await app.inject("/?lang=en")).headers["set-cookie"]).toContain("lang=en;");
  expect(await h1("/reset", { ...browser, cookie: "a=b; lang=en" })).toBe("en");
  expect(await h1("/?lang=ru", { cookie: "lang=en" })).toBe("ru");
  await post("/signup?lang=ru", { email: "ivan@example.com", name: "ivan" });
  expect(mails.at(-1)!.text).toMatch(/&lang=ru\s/); // the wizard opens in the same language, on any device
});

it("refuses bad, reserved and taken names, a full server, dead links and floods", async () => {
  await newShop();
  const say = async (name: string, email = `${name.replace(/\W/g, "")}-new@example.com`) => (await post("/signup", { email, name }, `ip-${name}`)).body;
  expect(await say("-a")).toContain("This address won");
  expect(await say("xn--999")).toContain("This address won"); // Caddy would refuse every site because of it
  expect(await say("<script>")).not.toContain("<script>");
  expect(await say("admin")).toContain("taken");
  expect(await say("coffee")).toContain("taken");
  await newShop("tea");
  expect(await say("third")).toContain("No places");
  expect((await post("/open", { t: "nope" })).body).toContain("out of date");
  for (const url of ["/signup", "/open", "/reset", "/pay/coffee"]) {
    expect((await app.inject({ method: "POST", url, remoteAddress: "bot" })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url, remoteAddress: "bot", headers: { "content-type": "text/xml" }, payload: "<a/>" })).statusCode).toBe(415);
  }
  expect(mails.filter((m) => m.to === "us")).toEqual([]);
  for (let i = 0; i < 10; i++) await post("/reset", { email: `x${i}@example.com` }, "flood");
  expect((await post("/reset", { email: "x@example.com" }, "flood")).body).toContain("Too many");
});

it("doesn't tell who is registered, and resets the password once per link", async () => {
  await newShop();
  updateShop(db, 1, { set_up: 1 });
  const known = await post("/signup", { email: "coffee@example.com", name: "other" }, "a");
  const unknown = await post("/signup", { email: "b@example.com", name: "other" }, "b");
  // Only the address they typed in differs.
  expect(known.body).toContain("coffee@example.com");
  expect(known.body.replace("coffee@example.com", "b@example.com")).toBe(unknown.body);
  expect(mails.at(-2)!.subject).toBe("You already have a SudoPay shop");

  const before = mails.length;
  const nobody = await post("/reset", { email: "nobody@example.com" });
  expect(mails).toHaveLength(before);
  const somebody = await post("/reset", { email: "coffee@example.com" });
  expect(somebody.body.replace("coffee@example.com", "nobody@example.com")).toBe(nobody.body);
  const t = tokenFrom(mails.at(-1)!);
  const reset = (await post("/open", { t })).body;
  expect(reset).toContain("new-password");
  expect(reset).toContain("<b>boss</b>"); // the username is their own, not the email
  expect((await post("/open", { t })).body).toContain("out of date");
});

it("free month from the first payment, a reminder, a pause, and payment turns it back on", async () => {
  await newShop();
  const mine = () => subjects("coffee@example.com").slice(1);
  await at(T0 + 300 * DAY);
  expect(told.at(-1)).toEqual({ paused: false, pay_before: null });
  expect(tellShop(db, shopByName(db, "coffee")!, T0).subscription).toMatchObject({ paid_until: null, free: true });

  status = { ...OK, first_payment_at: T0 };
  told = [];
  await at(T0 + DAY);
  expect(shopByName(db, "coffee")!.paid_until).toBe(T0 + 30 * DAY);
  expect(told).toHaveLength(2); // its Subscription page shows the date at once, not on the next round
  expect((await app.inject("/pay/coffee")).body).toContain("Free until January 31. Without a payment the shop is paused on February 7.");
  await at(T0 + 24 * DAY);
  expect(mine()).toEqual([]);
  await at(T0 + 25 * DAY);
  await at(T0 + 36 * DAY);
  expect(told.at(-1)).toEqual({ paused: false, pay_before: T0 + 37 * DAY });
  expect(mine()).toEqual(["Pay for SudoPay by February 7"]);
  await at(T0 + 37 * DAY);
  await at(T0 + 38 * DAY);
  expect(told.at(-1)!.paused).toBe(true);
  expect(mine().slice(1)).toEqual(["Your SudoPay shop is paused"]);

  let order: { order_id: string; amount: string } | undefined;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    order = JSON.parse(String(init.body));
    return Response.json({ checkout_url: "https://cashier.example.com/pay/inv_1" });
  });
  expect((await post("/pay/coffee", { plan: "month" })).headers.location).toBe("https://cashier.example.com/pay/inv_1?lang=en");
  expect(order!.amount).toBe("29.00");
  expect(order).toMatchObject({ description: "SudoPay hosting for a month, shop coffee" });
  expect(order!.order_id).toMatch(/^coffee_/); // what the cashier's bot shows us

  const paidEvent = (testnet: boolean) => JSON.stringify({ type: "invoice.paid", data: { invoice: { order_id: order!.order_id, testnet } } });
  const hook = (secret: string, body = paidEvent(false)) =>
    app.inject({ method: "POST", url: "/webhook", headers: { "content-type": "application/json", [SIGNATURE_HEADER]: sign(secret, body, Math.floor(Date.now() / 1000)) }, payload: body });
  expect((await hook("whsec_wrong")).statusCode).toBe(401);
  expect((await hook("whsec_test", paidEvent(true))).statusCode).toBe(200); // test coins buy nothing
  const unpaid = shopByName(db, "coffee")!.paid_until;
  expect(unpaid).toBe(T0 + 30 * DAY);
  await hook("whsec_test");
  const paid = shopByName(db, "coffee")!.paid_until!;
  expect(tellShop(db, shopByName(db, "coffee")!, T0).subscription).toEqual({ paid_until: paid, free: false, month: "29", year: "290" });
  expect(paid).toBe(T0 + 60 * DAY); // the test's clock is still before the pause, so it follows the last period
  await hook("whsec_test");
  expect(shopByName(db, "coffee")!.paid_until).toBe(paid);
  await at(T0 + 38 * DAY);
  expect(told.at(-1)).toEqual({ paused: false, pay_before: null });
});

it("reports stuck USDT to the owner and to us once a day", async () => {
  await newShop();
  status = { ...OK, stuck: [{ network: "usdt_bep20", payments: 2, amount: "49000000000000000000" }] };
  await at(T0);
  await at(T0 + DAY / 2);
  expect(subjects("coffee@example.com").slice(1)).toEqual(["49.00 USDT has not reached your wallet yet"]);
  expect(subjects("us")).toEqual(["coffee: деньги застряли (usdt_bep20)"]);
  await at(T0 + DAY);
  expect(subjects("us")).toHaveLength(2);
});

it("sends BNB only after a real payment, not twice in a row and not without end", async () => {
  await newShop();
  const gas = { address: "0xabc", balance: "0" };
  status = { ...OK, gas };
  await at(T0);
  expect(bnb).toEqual([]);
  status = { ...OK, gas, first_payment_at: T0 };
  await at(T0);
  await at(T0 + 5 * 60_000);
  expect(bnb).toEqual(["0xabc 0.0003"]);
  for (let h = 1; h < 24; h++) await at(T0 + h * 3_600_000);
  expect(bnb).toHaveLength(5);
  expect(subjects("us")).toContain("coffee: лимит пополнений BNB");
  // One is enough for a shop that has not collected anything yet: it would not ask again at once.
  expect(collectionsLeft(parseEther(TOPUP_BNB), parseEther(START_GAS.usdt_bep20))).toBeGreaterThanOrEqual(3);
  // Whoever paid us gets more, until the shop is paused.
  db.prepare("INSERT INTO orders (id, shop_id, days, paid_at, created_at) VALUES ('a', 1, 30, 1, 1)").run();
  for (let h = 24; h < 72; h++) await at(T0 + h * 3_600_000);
  expect(bnb).toHaveLength(35);
  for (let h = 0; h < 48; h++) await at(T0 + 70 * DAY + h * 3_600_000);
  expect(bnb).toHaveLength(40);
});

it("an empty wallet of ours does not use up the shop's top-ups, and a dead mail does not stop them", async () => {
  await newShop();
  status = { ...OK, gas: { address: "0xabc", balance: "0" }, first_payment_at: T0 };
  const { sendBnb, mail } = deps;
  deps.sendBnb = async () => Promise.reject(new Error("insufficient funds"));
  for (let h = 0; h < 24; h++) await at(T0 + h * 3_600_000);
  expect(subjects("us")).toEqual(["Первый платёж: coffee", "coffee: BNB не отправлен"]);
  deps.sendBnb = sendBnb;
  deps.mail = async () => Promise.reject(new Error("mail is down"));
  const late = T0 + 26 * DAY; // the reminder is due too
  await at(late);
  expect(bnb).toHaveLength(1);
  expect(shopByName(db, "coffee")!.reminded_for).toBeNull();
  deps.mail = mail;
  await at(late + 5 * 60_000);
  expect(subjects("coffee@example.com").at(-1)).toBe("Pay for SudoPay by February 7");
});

it("the free month starts here and now, whatever date the shop names", async () => {
  await newShop();
  const { created_at } = shopByName(db, "coffee")!;
  for (const [named, start] of [[T0 - 900 * DAY, created_at], [T0 + 9000 * DAY, T0]] as const) {
    updateShop(db, 1, { first_payment_at: null, paid_until: null });
    status = { ...OK, first_payment_at: named };
    await at(T0);
    expect(shopByName(db, "coffee")!.paid_until).toBe(start + 30 * DAY);
  }
});

it("Telegram at once: a new shop, its first real payment, a pause, each once", async () => {
  await post("/signup", { email: "coffee@example.com", name: "coffee" });
  expect(subjects("us")).toEqual([]);
  const t = tokenFrom(mails.at(-1)!);
  for (let i = 0; i < 2; i++) await post("/open", { t });
  expect(mails.filter((m) => m.to === "us")).toEqual([{ to: "us", subject: "Новый магазин: coffee", text: "https://coffee.example.com\ncoffee@example.com\nВсего магазинов: 1" }]);
  status = { ...OK, first_payment_at: T0 };
  for (const d of [0, 1, 37, 38]) await at(T0 + d * DAY);
  expect(subjects("us")).toEqual(["Новый магазин: coffee", "Первый платёж: coffee", "На паузе: coffee"]);
  // Telegram being down does not stop a sign-up.
  deps.us = async () => Promise.reject(new Error("down"));
  await post("/signup", { email: "tea@example.com", name: "tea" }, "tea");
  expect((await post("/open", { t: tokenFrom(mails.at(-1)!) })).headers.location).toContain("https://tea.example.com/setup");
});

it("a shop nobody has set up in two days is removed, and only such a shop", async () => {
  await newShop();
  await newShop("tea");
  updateShop(db, 2, { set_up: 1 });
  const { created_at } = shopByName(db, "coffee")!;
  status = { ...OK, set_up: false };
  await at(created_at + 1.9 * DAY);
  expect(removed).toEqual([]);
  // Tea has worked before and says "not set up" now, too: its volume is not ours to delete.
  await at(created_at + 2.1 * DAY);
  expect(removed).toEqual(["coffee"]);
  expect(allShops(db).map((s) => s.name)).toEqual(["tea"]);
});

it("three letters to one address, then a pause, from wherever they are asked for", async () => {
  for (let i = 0; i < 5; i++) await post("/signup", { email: "victim@example.com", name: `shop${i}` }, `ip-${i}`);
  expect(subjects("victim@example.com")).toHaveLength(3);
});

it("forgot the password before finishing the wizard: the wizard's link again", async () => {
  await newShop();
  await post("/reset", { email: "coffee@example.com" });
  expect(mails.at(-1)!.subject).toBe("Open your SudoPay shop");
  expect((await post("/open", { t: tokenFrom(mails.at(-1)!) })).headers.location).toContain("https://coffee.example.com/setup");
});

it("a shop that stops answering is reported, the others are still checked", async () => {
  await newShop();
  await newShop("tea");
  const tell = deps.host.tell;
  deps.host.tell = async (s, now) => {
    if (s.name === "coffee") throw new Error("no such container");
    return tell(s, now);
  };
  const now = Date.now();
  await at(now + 10 * 60_000);
  expect(subjects("us")).toEqual([]);
  expect(told).toHaveLength(1);
  await at(now + 16 * 60_000);
  expect(subjects("us")).toEqual(["coffee не отвечает"]);
});

it("the week in Telegram every Monday with the week in it, sent again if it failed", async () => {
  await newShop();
  await newShop("tea");
  const monday = Date.parse("2027-01-11T02:00:00Z");
  updateShop(db, 1, { created_at: monday - 2 * DAY, set_up: 1, first_payment_at: monday - DAY, paid_until: monday + 3 * DAY });
  updateShop(db, 2, { created_at: monday - 90 * DAY, set_up: 1, paid_until: monday - 8 * DAY });
  db.prepare("INSERT INTO orders (id, shop_id, days, paid_at, created_at) VALUES ('a', 1, 30, ?, 0), ('b', 2, 365, ?, 0), ('c', 2, 30, NULL, 0)").run(monday - DAY, monday - 60 * DAY);
  db.prepare("INSERT INTO alerts (key, sent_at) VALUES ('tea не отвечает', ?), ('coffee: usdt_bep20 stuck (owner)', ?)").run(monday - DAY, monday - DAY);
  deps.cfg = { ...deps.cfg, backup: true };
  const letters = () => mails.filter((m) => m.to === "us");

  const { us } = deps;
  deps.us = async () => Promise.reject(new Error("Telegram is down"));
  await expect(weeklyReport(deps, monday)).rejects.toThrow("Telegram is down");
  deps.us = us;
  await weeklyReport(deps, monday);
  await weeklyReport(deps, monday + 6.9 * DAY);
  expect(letters()).toHaveLength(1);
  const { subject, text } = letters()[0]!;
  expect(subject).toBe("За неделю: новых магазинов 1, оплат $29");
  for (const line of [
    "Новых за неделю: 1, всего магазинов: 2",
    "  coffee – coffee@example.com",
    "За неделю: $29 (оплат: 1), за всё время: $319",
    "  coffee – 14 января",
    "На паузе, не оплатили:\n  tea – tea@example.com",
    "Копии: в порядке, последняя 11 января в 01:30 UTC, занято 0.01 ГБ из 10 бесплатных",
    "0.0205 BNB, хватит на 68 пополнений",
    "Были проблемы:\n  10 января – tea не отвечает",
  ]) expect(text).toContain(line);
  expect(text).not.toContain("(owner)");
  await weeklyReport(deps, monday + 7 * DAY);
  expect(letters()).toHaveLength(2);
  expect(letters()[1]!.text).toContain("ДАВНО НЕ БЫЛО");
});

it("Telegram: to our chat, and a refusal never shows the bot's token", async () => {
  let body = "";
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => ((body = String(init.body)), new Response('{"description":"chat not found"}', { status: body.includes("bad") ? 400 : 200 })));
  const us = telegramToUs({ token: "1:secret", chat: "7" });
  await us({ dot: "blue", title: "Week <1>", lines: Array(900).fill("x & y") });
  expect(JSON.parse(body)).toMatchObject({ chat_id: "7", parse_mode: "HTML", text: expect.stringMatching(/^🔵 <b>Week &lt;1&gt;<\/b>\n(x &amp; y\n)+…$/) });
  expect(JSON.parse(body).text.length).toBeLessThanOrEqual(4096);
  const err = await us({ dot: "red", title: "bad", lines: [] }).catch((e: Error) => e.message);
  expect(err).toContain("chat not found");
  expect(err).not.toContain("secret");
});

it("the BNB transfer it signs is for BNB Chain, to the shop, of the right size", async () => {
  let raw = "";
  const answers: Record<string, unknown> = { eth_chainId: "0x38", eth_getTransactionCount: "0x1", eth_gasPrice: "0x2faf080", eth_estimateGas: "0x5208", eth_maxPriorityFeePerGas: "0x2faf080", eth_getBlockByNumber: { baseFeePerGas: "0x0", number: "0x1" } };
  const node = http.createServer(async (req, res) => {
    const { id, method, params } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    if (method === "eth_sendRawTransaction") raw = params[0];
    res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, result: raw ? `0x${"ab".repeat(32)}` : (answers[method] ?? null) }));
  });
  await new Promise<void>((r) => node.listen(0, "127.0.0.1", r));
  const to = "0x348d30959d47d5f1bfc5512ee16a34262856a3a7";
  const send = bnbSender({ key: `0x${"11".repeat(32)}`, rpc: `http://127.0.0.1:${(node.address() as AddressInfo).port}` });
  expect(await send(to, "0.001")).toBe(`0x${"ab".repeat(32)}`);
  expect(parseTransaction(raw as `0x${string}`)).toMatchObject({ chainId: 56, to, value: parseEther("0.001") });
  node.close();
});

it("one visitor can't take all the places or all the letters", async () => {
  deps.cfg.maxShops = 100;
  const open = async (i: number) => {
    await post("/signup", { email: `me${i}@example.com`, name: `shop${i}` }, `ip-${i}`);
    return post("/open", { t: tokenFrom(mails.findLast((m) => m.to !== "us")!) }, "bot");
  };
  for (let i = 0; i < 3; i++) expect((await open(i)).statusCode).toBe(303);
  expect((await open(3)).body).toContain("Too many");
  expect(allShops(db)).toHaveLength(3);
  // Another address with a "+" is the same mailbox, so the same shop.
  await post("/signup", { email: "me0+2@example.com", name: "another" }, "plus");
  expect(mails.at(-1)!.to).toBe("me0@example.com");
  expect((await post("/open", { t: tokenFrom(mails.at(-1)!) }, "bot")).headers.location).toContain("https://shop0.");

  vi.useFakeTimers({ toFake: ["Date"] });
  const before = mails.length;
  for (let i = 0; i < 40; i++) {
    vi.advanceTimersByTime(5 * 60_000);
    await post("/signup", { email: `victim${i}@example.com`, name: `name${i}` }, "flood");
  }
  expect(mails.length - before).toBe(10);
  vi.useRealTimers();
});

it("free shops together can't empty the BNB wallet, and a shop that pays still gets its own", async () => {
  deps.cfg.maxShops = 100;
  for (let i = 0; i < 3; i++) await newShop(`shop${i}`);
  status = { ...OK, first_payment_at: T0, gas: { address: "0xabc", balance: "0" } };
  for (let h = 0; h < 12; h++) await at(T0 + h * 3_600_000);
  expect(bnb).toHaveLength(10);
  expect(subjects("us")).toContain("BNB для бесплатных магазинов");
  db.prepare("INSERT INTO orders (id, shop_id, days, paid_at, created_at) VALUES ('a', 3, 30, 1, 1)").run();
  await at(T0 + 13 * 3_600_000);
  expect(bnb.length).toBeGreaterThan(10);
});

it("a free shop that floods the shared disk is stopped, a paying one is only reported", async () => {
  await newShop();
  await newShop("tea");
  db.prepare("INSERT INTO orders (id, shop_id, days, paid_at, created_at) VALUES ('a', 2, 30, 1, 1)").run();
  status = { ...OK, bytes: 2 * 1024 ** 3 };
  await at(T0);
  expect(stopped).toEqual(["coffee"]);
  expect(subjects("us")).toEqual(["coffee: занимает больше 1 ГБ", "tea: занимает больше 1 ГБ"]);
});

it("a first payment dated 1970 starts the free month too: a restored copy can say anything", async () => {
  await newShop();
  status = { ...OK, first_payment_at: 0 };
  await checkAll(deps, T0);
  expect(shopByName(db, "coffee")!.paid_until).toBeGreaterThan(0);
});

it("a name that is taken is refused to a registered address and to a new one alike", async () => {
  await newShop();
  updateShop(db, 1, { set_up: 1 });
  const answers = [await post("/signup", { email: "coffee@example.com", name: "demo" }, "a"), await post("/signup", { email: "b@example.com", name: "demo" }, "b")];
  expect(answers.map((a) => a.statusCode)).toEqual([400, 400]);
});

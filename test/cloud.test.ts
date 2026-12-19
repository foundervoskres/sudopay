import http from "node:http";
import type { AddressInfo } from "node:net";
import { parseEther, parseTransaction } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { HostedStatus } from "../src/hosted.js";
import { sign, SIGNATURE_HEADER } from "../src/webhooks/outbox.js";
import { buildCloud } from "../cloud/app.js";
import { DAY, orderFor } from "../cloud/billing.js";
import { loadCloudConfig } from "../cloud/config.js";
import { allShops, openCloudDb, shopByName, updateShop, type CloudDB } from "../cloud/db.js";
import type { Host } from "../cloud/docker.js";
import type { Mail } from "../cloud/mail.js";
import { bnbSender } from "../cloud/gas.js";
import { checkAll, type Deps } from "../cloud/watch.js";

const T0 = Date.parse("2027-01-01T00:00:00Z");
const OK: HostedStatus = { set_up: true, first_payment_at: null, stuck: [], gas: null };
let db: CloudDB;
let app: FastifyInstance;
let deps: Deps;
let mails: (Mail & { to: string })[];
let status: HostedStatus;
let told: { paused: boolean; pay_before: number | null }[];
let started: string[];
let bnb: string[];

beforeEach(() => {
  db = openCloudDb(":memory:");
  [mails, told, started, bnb, status] = [[], [], [], [], OK];
  const host: Host = {
    prepare: async () => undefined,
    ensure: async (s) => void started.push(s.name),
    tell: async (s, now) => (told.push(orderFor(s, now)), status),
    resetPassword: async () => "new-password",
    route: async () => undefined,
    backup: async () => undefined,
  };
  deps = {
    db,
    cfg: loadCloudConfig({ CLOUD_URL: "https://example.com", CLOUD_IMAGE: "sudopay:test", CLOUD_ADMIN_EMAIL: "us@example.com", CLOUD_MAX_SHOPS: "2", CASHIER_URL: "https://cashier.example.com", CASHIER_KEY: "sk_test", CASHIER_SECRET: "whsec_test" }),
    host,
    mail: async (to, mail) => void mails.push({ to, ...mail }),
    sendBnb: async (to, amount) => (bnb.push(`${to} ${amount}`), "0xtx"),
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
const tokenFrom = (m: Mail) => /open\?t=(\S+)/.exec(m.text)![1]!;
async function newShop(name = "coffee", email = `${name}@example.com`) {
  await post("/signup", { email, name }, name);
  return post("/open", { t: tokenFrom(mails.at(-1)!) });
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
  expect(a.headers.location).toBe(`https://coffee.example.com/setup#code=${shop.setup_code}`);
  expect(b.headers.location).toBe(a.headers.location);
  expect(allShops(db)).toHaveLength(1);
  expect(new Set(started)).toEqual(new Set(["coffee"]));
});

it("refuses bad, reserved and taken names, a full server, dead links and floods", async () => {
  await newShop();
  const say = async (name: string, email = "new@example.com") => (await post("/signup", { email, name }, `ip-${name}`)).body;
  expect(await say("-a")).toContain("This address won");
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
  expect(mails.filter((m) => m.to === "us@example.com")).toEqual([]);
  for (let i = 0; i < 10; i++) await post("/reset", { email: "x@example.com" }, "flood");
  expect((await post("/reset", { email: "x@example.com" }, "flood")).body).toContain("Too many");
});

it("doesn't tell who is registered, and resets the password once per link", async () => {
  await newShop();
  updateShop(db, 1, { set_up: 1 });
  const known = await post("/signup", { email: "coffee@example.com", name: "other" }, "a");
  const unknown = await post("/signup", { email: "b@example.com", name: "other" }, "b");
  expect(known.body).toBe(unknown.body);
  expect(mails.at(-2)!.subject).toBe("You already have a SudoPay shop");

  const before = mails.length;
  await post("/reset", { email: "nobody@example.com" });
  expect(mails).toHaveLength(before);
  await post("/reset", { email: "coffee@example.com" });
  const t = tokenFrom(mails.at(-1)!);
  expect((await post("/open", { t })).body).toContain("new-password");
  expect((await post("/open", { t })).body).toContain("out of date");
});

it("free month from the first payment, a reminder, a pause, and payment turns it back on", async () => {
  await newShop();
  const mine = () => subjects("coffee@example.com").slice(1);
  await at(T0 + 300 * DAY);
  expect(told.at(-1)).toEqual({ paused: false, pay_before: null });

  status = { ...OK, first_payment_at: T0 };
  await at(T0 + DAY);
  expect(shopByName(db, "coffee")!.paid_until).toBe(T0 + 30 * DAY);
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
  expect((await post("/pay/coffee", { plan: "month" })).headers.location).toBe("https://cashier.example.com/pay/inv_1");
  expect(order!.amount).toBe("29.00");

  const body = JSON.stringify({ type: "invoice.paid", data: { invoice: { order_id: order!.order_id } } });
  const hook = (secret: string) =>
    app.inject({ method: "POST", url: "/webhook", headers: { "content-type": "application/json", [SIGNATURE_HEADER]: sign(secret, body, Math.floor(Date.now() / 1000)) }, payload: body });
  expect((await hook("whsec_wrong")).statusCode).toBe(401);
  const unpaid = shopByName(db, "coffee")!.paid_until;
  expect(unpaid).toBe(T0 + 30 * DAY);
  await hook("whsec_test");
  const paid = shopByName(db, "coffee")!.paid_until!;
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
  expect(subjects("us@example.com")).toEqual(["SudoPay cloud: coffee: usdt_bep20 stuck"]);
  await at(T0 + DAY);
  expect(subjects("us@example.com")).toHaveLength(2);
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
  expect(bnb).toEqual(["0xabc 0.001"]);
  for (let h = 1; h < 24; h++) await at(T0 + h * 3_600_000);
  expect(bnb).toHaveLength(10);
  expect(subjects("us@example.com")).toContain("SudoPay cloud: coffee: gas limit");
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
  expect(subjects("us@example.com")).toEqual([]);
  expect(told).toHaveLength(1);
  await at(now + 16 * 60_000);
  expect(subjects("us@example.com")).toEqual(["SudoPay cloud: coffee is down"]);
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

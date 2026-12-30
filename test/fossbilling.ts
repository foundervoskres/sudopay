/**
 * The FOSSBilling gateway (fossbilling/) in a real FOSSBilling against a real SudoPay: its API, its signed
 * webhooks and their delivery. Payments are written into SudoPay's database the way its watchers do.
 * Needs an empty, installed FOSSBilling in USD with the gateway in library/Payment/Adapter/Sudopay
 * and an API token of its admin:
 *
 *   FOSSBILLING=http://127.0.0.1:8189 TOKEN=... npx tsx test/fossbilling.ts
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { migrate, openDb } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { Keyring } from "../src/chain/keys.js";
import { acceptInvoice, getInvoiceRow, recomputeInvoice } from "../src/invoices/service.js";
import { deliverDue, getWebhookConfig, resendEvent, sign } from "../src/webhooks/outbox.js";

const fb = process.env.FOSSBILLING ?? "http://127.0.0.1:8189";
const token = process.env.TOKEN ?? "";

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

const root = fs.mkdtempSync(path.join(os.tmpdir(), "fossbilling-"));
const sport = await freePort();
const db = openDb(":memory:");
migrate(db);
const app = await buildApp({
  db,
  keyring: new Keyring("test test test test test test test test test test test junk"),
  dataDir: root,
  publicUrl: `http://127.0.0.1:${sport}`,
  setupCode: "setup-code-123",
});
await app.listen({ port: sport, host: "127.0.0.1" });
const setup = await app.inject({ method: "POST", url: "/api/setup", payload: { code: "setup-code-123", username: "owner", password: "correct horse battery" } });
const session = setup.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
const apiKey = (await app.inject({ method: "POST", url: "/api/admin/api-key", cookies: { [SESSION_COOKIE]: session } })).json().api_key as string;
setSetting(db, "fiat_rates", { at: Date.now(), usd: { EUR: "1.08" } });
const secret = getWebhookConfig(db).secret;

const raw = async (method: string, data: object = {}) => {
  const res = await fetch(`${fb}/api/admin/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`admin:${token}`).toString("base64")}` },
    body: JSON.stringify(data),
  });
  return (await res.json()) as { result: any; error: { message: string } | null };
};
const api = async (method: string, data: object = {}) => {
  const { result, error } = await raw(method, data);
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
};

let failed = 0;
const is = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  failed += ok ? 0 : 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

// The gateway, set up the way the owner does it in the admin.
if (((await api("invoice/gateway_get_available")) as string[]).includes("Sudopay")) await api("invoice/gateway_install", { code: "Sudopay" });
const pairs = (await api("invoice/gateway_get_pairs")) as Record<string, string>;
let gid = 0;
for (const id of Object.keys(pairs)) if ((await api("invoice/gateway_get", { id })).code === "Sudopay") gid = Number(id);
const config = { server_url: `http://127.0.0.1:${sport}/`, api_key: apiKey, signing_secret: secret };
const configure = (more: object = {}) => api("invoice/gateway_update", { id: gid, title: "Crypto (USDT, BTC, LTC)", enabled: 1, allow_single: 1, allow_recurrent: 0, test_mode: 0, config, ...more });
if (!(await api("invoice/gateway_get", { id: gid })).enabled) {
  const empty = await raw("invoice/gateway_update", { id: gid, enabled: 1, config: { server_url: "", api_key: "", signing_secret: "" } });
  is("not enabled until everything is filled in", empty.error?.message.includes("SudoPay address"), true);
}
await configure();
const gateway = await api("invoice/gateway_get", { id: gid });
is("the key and the secret are not shown back", [gateway.config.api_key, gateway.config.signing_secret, gateway.config.api_key_set], [null, null, true]);
const callback = gateway.callback as string;
is("the callback URL to paste into SudoPay", callback, `${fb}/ipn.php?gateway_id=${gid}`);
/** PHP-FPM answers before FOSSBilling processes the call: CALLBACK_HOST is the same FOSSBilling behind it. */
const hook = process.env.CALLBACK_HOST ? callback.replace(fb, process.env.CALLBACK_HOST) : callback;
const settled = () => new Promise((r) => setTimeout(r, process.env.CALLBACK_HOST ? 700 : 0));
setSetting(db, "webhook_url", hook);
// The client opens invoices by their link, without signing in.
await api("system/update_params", { invoice_accessible_from_hash: "1" });

const run = crypto.randomBytes(3).toString("hex");
const client = async (currency = "USD") => Number(await api("client/create", { email: `c${crypto.randomBytes(4).toString("hex")}@example.com`, first_name: "A", password: "Passw0rdX", currency }));
const invoice = async (client_id: number, price: number, more: object = {}) => {
  const id = Number(await api("invoice/prepare", { client_id, items: [{ title: "Hosting", price, quantity: 1 }], ...more }));
  // 0.8 calls it "approve", later versions "issue".
  const done = await raw("invoice/approve", { id, use_credits: false });
  if (done.error) await api("invoice/issue", { id, use_credits: false });
  return id;
};
const get = (id: number) => api("invoice/get", { id });
const status = async (id: number) => (await get(id)).status as string;
const txs = async (id: number) =>
  ((await api("invoice/transaction_get_list", { invoice_id: id, per_page: 100 })).list as any[]).map((t) => ({ txn: t.txn_id, amount: Number(t.amount), status: t.status, error: t.error ?? "" }));
const count = async () => Number((await api("invoice/transaction_get_list", { per_page: 1 })).total);
const balance = async (id: number) => Number((await api("client/get", { id })).balance);
/** The client presses Pay. */
const press = async (id: number) => {
  const res = await fetch(`${fb}/invoice/banklink/${(await get(id)).hash}/${gid}`);
  const text = await res.text();
  return { status: res.status, to: /id="sudopay-button" href="([^"]+)"/.exec(text)?.[1] ?? "", text };
};
const sudopayId = (to: string) => to.split("/pay/")[1]!;
const read = async (id: string) => (await app.inject({ method: "GET", url: `/v1/invoices/${id}`, headers: { authorization: `Bearer ${apiKey}` } })).json();
let index = 0;
/** A transfer as the watchers record it; returns the invoice's new status. */
const transfer = (id: string, cents: number, opts: { at?: number; confirmed?: boolean } = {}) => {
  const inv = getInvoiceRow(db, id)!;
  const at = opts.at ?? Date.now();
  const address = `0xaddress${id}`;
  const confirmed = opts.confirmed !== false;
  db.prepare(
    `INSERT OR IGNORE INTO invoice_addresses (invoice_id, network, address, derivation_index, rate, network_fee_cents, total_cents, amount_due, created_at)
     VALUES (?, 'usdt_bep20', ?, ?, '1', 0, ?, ?, ?)`,
  ).run(id, address, index++, inv.amount_cents, String(BigInt(inv.amount_cents) * 10n ** 16n), inv.created_at);
  const tx = `0x${crypto.randomBytes(32).toString("hex")}`;
  db.prepare(
    `INSERT INTO payments (id, invoice_id, network, address, tx_hash, output_index, amount, usd_cents, status, seen_at, confirmations, confirmed_at, created_at, aml, testnet)
     VALUES (?, ?, 'usdt_bep20', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'off', ?)`,
  ).run(`usdt_bep20:${tx}:0`, id, address, tx, String(BigInt(cents) * 10n ** 16n), cents, confirmed ? "confirmed" : "detected", at, confirmed ? 20 : 0, confirmed ? at : null, at, inv.testnet);
  return recomputeInvoice(db, id, at + 1000).status;
};
const deliver = async () => {
  while ((await deliverDue(db)) > 0) await settled();
};
const deliveries = () => db.prepare("SELECT status, last_status FROM webhook_events ORDER BY rowid").all() as { status: string; last_status: number }[];
const post = (body: string, signature?: string) =>
  fetch(hook, { method: "POST", body, headers: { "content-type": "application/json", ...(signature ? { "SudoPay-Signature": signature } : {}) } }).then(async (r) => (await settled(), r.status));
const now = () => Math.floor(Date.now() / 1000);
const paidTwice = (id: string) => db.prepare("SELECT id FROM webhook_events WHERE invoice_id = ? AND type = 'invoice.paid'").pluck().get(id) as string;

try {
  const c = await client();

  // Paid once.
  const i1 = await invoice(c, 20);
  const first = await press(i1);
  const a = sudopayId(first.to);
  const inv = await read(a);
  is("Pay leads to a SudoPay invoice", first.to, `http://127.0.0.1:${sport}/pay/${a}`);
  is("for what is due, without the client's name or email", [inv.amount, inv.currency, inv.order_id, Object.keys(inv.metadata).sort(), JSON.stringify(inv).includes("@")], ["20.00", "USD", String(i1), ["fossbilling_gateway", "fossbilling_invoice", "fossbilling_ref"], false]);
  is("back links lead to FOSSBilling", [inv.success_url.startsWith(fb), inv.cancel_url.startsWith(fb)], [true, true]);
  is("they open", [(await fetch(inv.success_url)).status, (await fetch(inv.cancel_url)).status], [200, 200]);
  is("pressing Pay again gives the same invoice", (await press(i1)).to, first.to);
  const before = await count();
  is("the transfer is seen", transfer(a, 2000, { confirmed: false }), "detected");
  await deliver();
  is("seen: not paid, no transaction left", [await status(i1), (await count()) - before], ["unpaid", 0]);
  const again = await press(i1);
  is("seen: Pay doesn't ask for money again, it leads to the same payment", [again.to, again.text.includes("do not pay again"), again.text.includes(first.to)], ["", true, true]);
  db.prepare("UPDATE payments SET status = 'confirmed', confirmations = 20, confirmed_at = ? WHERE invoice_id = ?").run(Date.now(), a);
  recomputeInvoice(db, a, Date.now() + 1000);
  is("paid in SudoPay, the call not here yet: no second payment either", (await press(i1)).text.includes("do not pay again"), true);
  await deliver();
  is("paid", [await status(i1), await txs(i1), await balance(c)], ["paid", [{ txn: a, amount: 20, status: "processed", error: "" }], 0]);
  resendEvent(db, paidTwice(a));
  await deliver();
  is("the same webhook again: 200, recorded once", [deliveries().at(-1)!.last_status, (await txs(i1)).length, await balance(c)], [200, 1, 0]);

  is("a paid invoice: Pay gives no page to pay on", (await press(i1)).to, "");

  // Paid in two parts.
  const ip = await invoice(c, 40);
  const part = sudopayId((await press(ip)).to);
  transfer(part, 1500);
  recomputeInvoice(db, part, getInvoiceRow(db, part)!.expires_at + 1000);
  is("a part came and the time is over: Pay leads to the same page for the rest", sudopayId((await press(ip)).to), part);
  transfer(part, 2500);
  await deliver();
  is("the rest came: paid", [await status(ip), await balance(c)], ["paid", 0]);

  // Made through a gateway that was deleted and added again since.
  const io = await invoice(c, 23);
  const po = await read(sudopayId((await press(io)).to));
  const old = JSON.stringify({ id: "evt_old", type: "invoice.paid", data: { invoice: { ...po, status: "paid", metadata: { ...po.metadata, fossbilling_gateway: 999 } } } });
  await post(old, sign(secret, old, now()));
  is("another gateway of this FOSSBilling: recorded", [await status(io), await balance(c)], ["paid", 0]);

  // Two calls at the same moment.
  const i2 = await invoice(c, 31);
  const p2 = await read(sudopayId((await press(i2)).to));
  const paid = (more: object = {}, type = "invoice.paid") => JSON.stringify({ id: `evt_${run}`, type, data: { invoice: { ...p2, status: "paid", ...more } } });
  const both = await Promise.all([0, 1, 2, 3].map((n) => post(paid({ n }), sign(secret, paid({ n }), now()))));
  is("four calls at once: recorded once", [both, await status(i2), (await txs(i2)).length, await balance(c)], [[200, 200, 200, 200], "paid", 1, 0]);

  // Signatures.
  const i3 = await invoice(c, 99);
  const p3 = await read(sudopayId((await press(i3)).to));
  const forged = JSON.stringify({ id: "evt_forged", type: "invoice.paid", data: { invoice: { ...p3, status: "paid" } } });
  const bad = [await post(forged), await post(forged, sign("whsec_other", forged, now())), await post(forged, sign(secret, forged, now() - 600)), await post(forged.replace("99.00", "1.00"), sign(secret, forged, now()))];
  is("no signature, another secret, an old one, a changed body: refused", [bad.map((s) => (process.env.CALLBACK_HOST ? 400 : s)), await status(i3), await balance(c)], [[400, 400, 400, 400], "unpaid", 0]);
  await configure({ config: { signing_secret: "whsec_wrong" } });
  const i0 = await invoice(c, 17);
  const p0 = JSON.stringify({ id: "evt_0", type: "invoice.paid", data: { invoice: { ...(await read(sudopayId((await press(i0)).to))), status: "paid" } } });
  await post(p0, sign(secret, p0, now()));
  await configure();
  const kept = ((await api("invoice/transaction_get_list", { per_page: 1, status: "error" })).list as any[])[0];
  if (kept?.error?.includes("bad signature")) await api("invoice/transaction_process", { id: kept.id });
  else await post(p0, sign(secret, p0, now()));
  is("the wrong secret in the settings, then the right one: paid", [await status(i0), await balance(c)], ["paid", 0]);
  const n = await count();
  const deposit = JSON.stringify({ id: "evt_d", type: "deposit", data: { deposit: { customer_id: "x", credited: "5.00" } } });
  const foreign = JSON.stringify({ id: "evt_f", type: "invoice.paid", data: { invoice: { id: "inv_f", status: "paid", amount: "5.00", metadata: { woocommerce_order: 7 } } } });
  is("deposits and other shops' invoices: 200, left alone", [await post(deposit, sign(secret, deposit, now())), await post(foreign, sign(secret, foreign, now())), (await count()) - n], [200, 200, 0]);

  // Another FOSSBilling on the same SudoPay.
  const other = JSON.stringify({ id: "evt_o", type: "invoice.paid", data: { invoice: { ...p3, id: `inv_other${run}`, status: "paid", metadata: { ...p3.metadata, fossbilling_ref: "0".repeat(24) } } } });
  await post(other, sign(secret, other, now()));
  await post(other, sign(secret, other, now() - 1));
  const refused = await txs(i3);
  is("made for another FOSSBilling: not recorded, the reason is listed once", [await status(i3), refused.length, refused[0]?.status, refused[0]?.error.startsWith("Made for another")], ["unpaid", 1, "error", true]);

  // Underpaid, then accepted by the owner in SudoPay.
  const i4 = await invoice(c, 30);
  const u = sudopayId((await press(i4)).to);
  transfer(u, 1000);
  recomputeInvoice(db, u, getInvoiceRow(db, u)!.late_until + 1000);
  await deliver();
  is("underpaid: not paid", [await status(i4), (await txs(i4)).length], ["unpaid", 0]);
  is("underpaid: Pay doesn't ask for the whole price again", await press(i4).then((r) => [r.to, r.text.includes("needs a check by us")]), ["", true]);
  acceptInvoice(db, u);
  await deliver();
  is("accepted: paid in full", [await status(i4), (await txs(i4)).map((t) => t.amount), await balance(c)], ["paid", [30], 0]);

  // Two SudoPay invoices for one, both paid.
  const i5 = await invoice(c, 10);
  const x = sudopayId((await press(i5)).to);
  recomputeInvoice(db, x, getInvoiceRow(db, x)!.expires_at + 1000);
  const y = sudopayId((await press(i5)).to);
  is("expired: Pay makes a new invoice", y !== x, true);
  transfer(y, 1000);
  transfer(x, 1000, { at: getInvoiceRow(db, x)!.expires_at + 60_000 });
  await deliver();
  is("paid twice: the second goes to the client's balance", [await status(i5), (await txs(i5)).length, await balance(c)], ["paid", 2, 10]);

  // The invoice grew after the client pressed Pay.
  const c2 = await client();
  const i6 = await invoice(c2, 50);
  const g = sudopayId((await press(i6)).to);
  await raw("invoice/update", { id: i6, new_item: { title: "More", price: 30, quantity: 1 } });
  const grown = Number((await get(i6)).total);
  transfer(g, 5000);
  await deliver();
  if (grown === 80) is("the invoice grew: not paid, the money is kept", [await status(i6), (await txs(i6)).map((t) => [t.amount, t.status])], ["unpaid", [[50, "processed"]]]);
  else is("this version doesn't let an issued invoice grow: paid", await status(i6), "paid");

  // Adding funds.
  const c3 = await client();
  const jar = new Map<string, string>();
  const asClient = async (method: string, data: object) => {
    const res = await fetch(`${fb}/api/${method}`, { method: "POST", headers: { "content-type": "application/json", cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") }, body: JSON.stringify({ CSRFToken: jar.get("fossbilling_csrf"), ...data }) });
    for (const c of res.headers.getSetCookie()) jar.set(c.split("=")[0]!, c.split(";")[0]!.split("=").slice(1).join("="));
    const { result, error } = (await res.json()) as { result: any; error: { message: string } | null };
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  };
  for (const v of (await fetch(`${fb}/login`)).headers.getSetCookie()) jar.set(v.split("=")[0]!, v.split(";")[0]!.split("=").slice(1).join("="));
  await asClient("guest/client/login", { email: (await api("client/get", { id: c3 })).email, password: "Passw0rdX" });
  const fundsHash = await asClient("client/invoice/funds_invoice", { amount: 25 });
  const i7 = Number(((await api("invoice/get_list", { client_id: c3 })).list as any[]).find((i) => i.hash === fundsHash).id);
  transfer(sudopayId((await press(i7)).to), 2500);
  await deliver();
  is("adding funds: paid, the money is on the balance once", [await status(i7), await balance(c3)], ["paid", 25]);

  // Test coins.
  const mode = (testnet: boolean) => app.inject({ method: "PUT", url: "/api/admin/networks", cookies: { [SESSION_COOKIE]: session }, payload: { testnet } });
  await mode(true);
  const i8 = await invoice(c3, 12);
  const live = await press(i8);
  is("SudoPay in test mode, the gateway not: clients are not sent to pay with free coins", [live.to, live.text.includes("not available right now")], ["", true]);
  await configure({ test_mode: 1 });
  const t1 = sudopayId((await press(i8)).to);
  await configure({ test_mode: 0 });
  transfer(t1, 1200);
  await deliver();
  const coins = await txs(i8);
  is("test coins on a live gateway: not paid, the reason is listed", [await status(i8), coins.map((t) => t.status), coins[0]?.error.startsWith("Paid with free test coins")], ["unpaid", ["error"], true]);
  await configure({ test_mode: 1 });
  const list = (await api("invoice/transaction_get_list", { invoice_id: i8 })).list as any[];
  await api("invoice/transaction_process", { id: list[0].id });
  is("test mode on, the owner presses Process: paid", [await status(i8), (await txs(i8)).map((t) => t.status), await balance(c3)], ["paid", ["processed"], 25]);
  await configure({ test_mode: 0 });
  await mode(false);
  await deliver();

  // Euros.
  await raw("currency/create", { code: "EUR", format: "{{price}} EUR", conversion_rate: 0.9 });
  const ce = await client("EUR");
  const i9 = await invoice(ce, 19.99);
  if ((await get(i9)).currency === "EUR") {
    const e = sudopayId((await press(i9)).to);
    const row = getInvoiceRow(db, e)!;
    is("EUR goes as it is, SudoPay converts it", [row.price, row.currency, row.amount_cents], ["19.99", "EUR", 2159]);
    transfer(e, 2659);
    await deliver();
    is("paid in EUR, overpaid: the price is recorded", [await status(i9), (await txs(i9)).map((t) => t.amount), await balance(ce)], ["paid", [19.99], 0]);
  } else is("a client in EUR gets invoices in EUR", (await get(i9)).currency, "EUR");

  is("SudoPay got 200 for every call", deliveries().every((d) => d.status === "delivered" && d.last_status === 200), true);

  // What the client sees when it doesn't work.
  const small = await press(await invoice(c, 0.5));
  is("too small: the client sees why", [small.to, small.text.includes("Minimum amount")], ["", true]);
  await configure({ config: { server_url: "http://127.0.0.1:1" } });
  const down = await press(await invoice(c, 15));
  is("SudoPay is down: a plain message", [down.status, down.to, down.text.includes("not available right now")], [200, "", true]);
} finally {
  await configure().catch(() => {});
  await app.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);

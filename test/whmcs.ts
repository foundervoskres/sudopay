/**
 * The WHMCS module (whmcs/) against a real SudoPay: its API, its signed webhooks and their delivery.
 * WHMCS is commercial, so the few of its functions the module calls are stubs (test/whmcs-stub) that keep
 * invoices in a JSON file; the module runs in PHP under Docker. Payments are written into SudoPay's
 * database the way its watchers do. Needs Docker:
 *
 *   npx tsx test/whmcs.ts
 */
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openDb } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { buildApp, SESSION_COOKIE } from "../src/http/app.js";
import { Keyring } from "../src/chain/keys.js";
import { acceptInvoice, getInvoiceRow, recomputeInvoice } from "../src/invoices/service.js";
import { deliverDue, getWebhookConfig, resendEvent, sign } from "../src/webhooks/outbox.js";

const DOCKER = process.env.DOCKER ?? "docker";
const PHP = process.env.PHP_IMAGE ?? "php:8.2-cli";
/** How PHP in the container reaches SudoPay out here. On Linux (CI) it shares the network instead. */
const linux = process.platform === "linux";
const here = linux ? "127.0.0.1" : "host.docker.internal";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

interface Invoice { userid: number; status: string; total: number; balance: number }
interface State {
  config: Record<string, string>;
  gateway: Record<string, unknown>;
  clients: Record<string, { currency_code: string }>;
  invoices: Record<string, Invoice>;
  transactions: { invoice: number; transid: string; amount: string; fee: string; gateway: string }[];
  log: { status: string; data: unknown }[];
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

// SudoPay: a fresh one, listening for real.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "whmcs-"));
const sport = await freePort();
const db = openDb(":memory:");
migrate(db);
fs.mkdirSync(path.join(root, "sudopay"));
const app = await buildApp({
  db,
  keyring: new Keyring("test test test test test test test test test test test junk"),
  dataDir: path.join(root, "sudopay"),
  publicUrl: `http://127.0.0.1:${sport}`,
  setupCode: "setup-code-123",
});
await app.listen({ port: sport, host: "127.0.0.1" });
const setup = await app.inject({ method: "POST", url: "/api/setup", payload: { code: "setup-code-123", username: "owner", password: "correct horse battery" } });
const session = setup.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
const apiKey = (await app.inject({ method: "POST", url: "/api/admin/api-key", cookies: { [SESSION_COOKIE]: session } })).json().api_key as string;
setSetting(db, "fiat_rates", { at: Date.now(), usd: { EUR: "1.08" } });
const secret = getWebhookConfig(db).secret;

// WHMCS: the stubs and the module, served by PHP's own web server.
fs.cpSync(path.join(repo, "test/whmcs-stub"), path.join(root, "whmcs"), { recursive: true });
fs.cpSync(path.join(repo, "whmcs/modules"), path.join(root, "whmcs/modules"), { recursive: true });
const wport = await freePort();
const container = execFileSync(DOCKER, ["run", "-d", "--rm", ...(linux ? ["--network", "host"] : ["-p", `127.0.0.1:${wport}:8080`]), "-v", `${path.join(root, "whmcs")}:/whmcs:ro`, "-w", "/whmcs", PHP, "php", "-d", "display_errors=0", "-d", "log_errors=1", "-d", "error_reporting=-1", "-S", linux ? `127.0.0.1:${wport}` : "0.0.0.0:8080"])
  .toString()
  .trim();
const whmcs = `http://127.0.0.1:${wport}`;
const callback = `${whmcs}/modules/gateways/callback/sudopay.php`;
setSetting(db, "webhook_url", callback);

const state = async (): Promise<State> => {
  const s = ((await (await fetch(`${whmcs}/state.php`)).json()) ?? {}) as State;
  // PHP writes an empty map as [].
  return { ...s, invoices: Array.isArray(s.invoices) ? {} : s.invoices };
};
const change = async (f: (s: State) => void) => {
  const s = await state();
  f(s);
  await fetch(`${whmcs}/state.php`, { method: "PUT", body: JSON.stringify(s) });
};
for (let i = 0; !(await fetch(`${whmcs}/state.php`).then(() => true, () => false)); i++) {
  if (i > 50) throw new Error("PHP did not start");
  await new Promise((r) => setTimeout(r, 200));
}
await change((s) => {
  Object.assign(s, {
    config: { SystemURL: `${whmcs}/` },
    gateway: { active: true, serverUrl: `http://${here}:${sport}/`, apiKey, webhookSecret: secret },
    clients: { 1: { currency_code: "USD" }, 2: { currency_code: "EUR" } },
    invoices: {},
    transactions: [],
    log: [],
  });
});

const invoice = (id: number, total: number, userid = 1) =>
  change((s) => {
    s.invoices[id] = { userid, status: "Unpaid", total, balance: total };
  });
const whmcsInvoice = async (id: number) => (await state()).invoices[id]!;
const paidOf = async (id: number) => (await state()).transactions.filter((t) => t.invoice === id);
const lastLog = async () => (await state()).log.at(-1)!;
const key = (id: number) => crypto.createHmac("sha256", apiKey).update(`pay ${id}`).digest("hex");
/** The client presses Pay. */
const press = async (id: number, k = key(id)) => {
  const res = await fetch(`${callback}?invoice=${id}&key=${k}`, { redirect: "manual" });
  return { status: res.status, to: res.headers.get("location") ?? "", text: await res.text() };
};
/** Where a client comes back to: says which WHMCS and which invoice a payment was made for. */
const returnTo = (id: number, base = whmcs) => `${base}/viewinvoice.php?id=${id}&paymentsuccess=true`;
const sudopayId = (to: string) => to.split("/pay/")[1]!;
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
/** SudoPay's webhook sender; an event waits for the earlier ones of its invoice. */
const deliver = async () => {
  while ((await deliverDue(db)) > 0);
};
const expiresAt = (id: string) => getInvoiceRow(db, id)!.expires_at;
const deliveries = () => db.prepare("SELECT status, last_status FROM webhook_events ORDER BY rowid").all() as { status: string; last_status: number }[];
const post = (body: string, signature?: string) =>
  fetch(callback, { method: "POST", body, headers: { "content-type": "application/json", ...(signature ? { "SudoPay-Signature": signature } : {}) } }).then((r) => r.status);
const now = () => Math.floor(Date.now() / 1000);

let failed = 0;
const is = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  failed += ok ? 0 : 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

try {
  // The button.
  const link = (params: Record<string, unknown>) =>
    execFileSync(DOCKER, ["exec", container, "php", "-r", "define('WHMCS', 1); require 'modules/gateways/sudopay.php'; echo sudopay_link(json_decode($argv[1], true));", JSON.stringify(params)]).toString();
  const button = link({ serverUrl: "https://pay.example.com", apiKey, invoiceid: 1001, systemurl: `${whmcs}/`, langpaynow: "Pay Now" });
  is("the button leads to the callback with a key for this invoice", [button.includes(`action="${callback}"`), button.includes(`value="${key(1001)}"`), button.includes('value="Pay Now"')], [true, true, true]);
  is("no button until the address and the key are filled in", link({ serverUrl: "", apiKey: "", invoiceid: 1001, systemurl: `${whmcs}/`, langpaynow: "Pay Now" }), "");

  // A USD invoice, paid once.
  await invoice(1001, 20);
  is("a key from another invoice is refused", (await press(1001, key(1002))).status, 403);
  const first = await press(1001);
  const a = sudopayId(first.to);
  const inv = (await app.inject({ method: "GET", url: `/v1/invoices/${a}`, headers: { authorization: `Bearer ${apiKey}` } })).json();
  is("Pay leads to a SudoPay invoice", [first.status, first.to], [303, `http://127.0.0.1:${sport}/pay/${a}`]);
  is("for what is due, with the WHMCS invoice id", [inv.amount, inv.currency, inv.order_id, inv.metadata, inv.description], ["20.00", "USD", "1001", { whmcs_invoice: 1001 }, "Invoice #1001"]);
  is("back links lead to the invoice", [inv.success_url, inv.cancel_url], [`${whmcs}/viewinvoice.php?id=1001&paymentsuccess=true`, `${whmcs}/viewinvoice.php?id=1001`]);
  is("pressing Pay again gives the same invoice", (await press(1001)).to, first.to);

  is("the transfer is seen", transfer(a, 2000, { confirmed: false }), "detected");
  await deliver();
  is("seen: logged, not paid", [(await paidOf(1001)).length, (await whmcsInvoice(1001)).status, (await lastLog()).status], [0, "Unpaid", "Seen, waiting for confirmations"]);
  is("Pay while it waits for confirmations: the same page, not a second invoice", (await press(1001)).to, first.to);
  db.prepare("UPDATE payments SET status = 'confirmed', confirmations = 20, confirmed_at = ? WHERE invoice_id = ?").run(Date.now(), a);
  is("confirmed", recomputeInvoice(db, a, Date.now() + 1000).status, "paid");
  is("Pay before the call has reached WHMCS: the same page", (await press(1001)).to, first.to);
  await deliver();
  is("paid: one payment for the whole price", [await paidOf(1001), (await whmcsInvoice(1001)).status], [[{ invoice: 1001, transid: a, amount: "20.00", fee: "0", gateway: "sudopay" }], "Paid"]);

  const paidEvent = db.prepare("SELECT id FROM webhook_events WHERE invoice_id = ? AND type = 'invoice.paid'").pluck().get(a) as string;
  resendEvent(db, paidEvent);
  await deliver();
  is("the same webhook again: answered 200, nothing paid twice", [deliveries().at(-1)!.last_status, (await paidOf(1001)).length], [200, 1]);
  is("a paid invoice: Pay leads back to it", (await press(1001)).to, `${whmcs}/viewinvoice.php?id=1001`);

  // Signatures.
  await invoice(1006, 99);
  const forged = JSON.stringify({ id: "evt_forged", type: "invoice.paid", created_at: new Date().toISOString(), data: { invoice: { id: "inv_forged", status: "paid", amount: "99.00", price: null, metadata: { whmcs_invoice: 1006 }, success_url: returnTo(1006) } } });
  is("no signature: 400", await post(forged), 400);
  is("signed with another secret: 400", await post(forged, sign("whsec_other", forged, now())), 400);
  is("an old signature: 400", await post(forged, sign(secret, forged, now() - 600)), 400);
  is("a body changed after signing: 400", await post(forged.replace("99.00", "1.00"), sign(secret, forged, now())), 400);
  is("nothing is paid by them", [(await paidOf(1006)).length, (await whmcsInvoice(1006)).status, (await lastLog()).status], [0, "Unpaid", "Bad signature: check the signing secret"]);
  is("signed with the secret: believed", [await post(forged, sign(secret, forged, now())), (await paidOf(1006)).length], [200, 1]);
  const logged = (await state()).log.length;
  const deposit = JSON.stringify({ id: "evt_d", type: "deposit", data: { deposit: { customer_id: "x", credited: "5.00" } } });
  const foreign = JSON.stringify({ id: "evt_f", type: "invoice.paid", data: { invoice: { id: "inv_f", status: "paid", amount: "5.00", metadata: { woocommerce_order: 7 } } } });
  is("deposits and other shops' invoices: 200, left alone", [await post(deposit, sign(secret, deposit, now())), await post(foreign, sign(secret, foreign, now())), (await state()).log.length], [200, 200, logged]);
  await change((s) => void (s.gateway.webhookSecret = ""));
  is("no secret in the settings: SudoPay will call again", [await post(forged, sign(secret, forged, now())), (await lastLog()).status], [503, "Not set up"]);
  await change((s) => void (s.gateway.webhookSecret = secret));

  // Underpaid, then accepted by the owner in SudoPay.
  await invoice(1002, 30);
  const u = sudopayId((await press(1002)).to);
  transfer(u, 1000);
  db.prepare("UPDATE invoices SET expires_at = ? WHERE id = ?").run(Date.now() + 60_000, u);
  is("a part came, the time is almost over: the rest goes to the same invoice", sudopayId((await press(1002)).to), u);
  is("less than needed, time is over", recomputeInvoice(db, u, getInvoiceRow(db, u)!.late_until + 1000).status, "underpaid");
  await deliver();
  is("underpaid: logged, not paid", [(await paidOf(1002)).length, (await lastLog()).status], [0, "Underpaid: decide in SudoPay"]);
  is("and Pay leads to it until the owner decides", sudopayId((await press(1002)).to), u);
  acceptInvoice(db, u);
  await deliver();
  is("accepted: paid in full", [(await paidOf(1002)).map((t) => t.amount), (await whmcsInvoice(1002)).status], [["30.00"], "Paid"]);

  // A price in euros, overpaid.
  await invoice(1003, 19.99, 2);
  const e = sudopayId((await press(1003)).to);
  const eur = getInvoiceRow(db, e)!;
  is("EUR goes as it is, SudoPay converts it", [eur.price, eur.currency, eur.amount_cents], ["19.99", "EUR", 2159]);
  transfer(e, 2659);
  await deliver();
  const details = (await lastLog()).data as Record<string, string>;
  is("paid in EUR, the extra is in the log", [(await paidOf(1003)).map((t) => t.amount), (await whmcsInvoice(1003)).status, details.price, details.overpaid_usd], [["19.99"], "Paid", "19.99 EUR", "5.00"]);

  // The first invoice expired, the second was paid, then late money came to the first.
  await invoice(1004, 10);
  const x = sudopayId((await press(1004)).to);
  is("expired", recomputeInvoice(db, x, expiresAt(x) + 1000).status, "expired");
  const y = sudopayId((await press(1004)).to);
  is("Pay after that: a new invoice", y !== x, true);
  transfer(y, 1000);
  is("late money for the first one", transfer(x, 1000, { at: expiresAt(x) + 60_000 }), "paid");
  await deliver();
  is("paid once, the owner is told about the second", [(await paidOf(1004)).map((t) => t.transid), (await lastLog()).status], [[y], "Paid twice: check whether to return it"]);

  // The invoice grew after the client pressed Pay.
  await invoice(1005, 50);
  const g = sudopayId((await press(1005)).to);
  await change((s) => void (s.invoices[1005] = { ...s.invoices[1005]!, total: 80, balance: 80 }));
  transfer(g, 5000);
  await deliver();
  is("the old price is recorded, the rest stays due", [(await paidOf(1005)).map((t) => t.amount), (await whmcsInvoice(1005)).status, (await whmcsInvoice(1005)).balance], [["50.00"], "Unpaid", 30]);
  const rest = getInvoiceRow(db, sudopayId((await press(1005)).to))!;
  is("Pay again: an invoice for the rest", [rest.id !== g, rest.amount_cents], [true, 3000]);

  // A payment counts only for the WHMCS, the invoice and the currency it was made for.
  await invoice(1011, 100, 3);
  await change((s) => void (s.clients[3] = { currency_code: "EUR" }));
  const c = sudopayId((await press(1011)).to);
  await change((s) => void (s.clients[3] = { currency_code: "USD" }));
  transfer(c, 10800);
  await deliver();
  is("the client's currency changed since: logged, not recorded", [(await paidOf(1011)).length, (await whmcsInvoice(1011)).status, (await lastLog()).status], [0, "Unpaid", "Paid in another currency than the invoice: record it by hand"]);
  const back = sudopayId((await press(1011)).to);
  is("and Pay makes an invoice in the new currency", [back !== c, getInvoiceRow(db, back)!.currency], [true, null]);

  await invoice(1012, 40);
  const paidEventFor = (more: object) => JSON.stringify({ id: "evt_o", type: "invoice.paid", data: { invoice: { id: "inv_other", status: "paid", amount: "40.00", price: null, metadata: { whmcs_invoice: 1012 }, ...more } } });
  const elsewhere = [{ success_url: returnTo(1012, "https://other.example.com") }, { success_url: returnTo(1001) }, { success_url: null }, {}];
  for (const more of elsewhere) await post(paidEventFor(more), sign(secret, paidEventFor(more), now()));
  is("made for another WHMCS or another invoice: not recorded", [(await paidOf(1012)).length, (await lastLog()).status], [0, "Made for another WHMCS or another address of this one: record it by hand if it is yours"]);
  const theirs = await app.inject({ method: "POST", url: "/v1/invoices", headers: { authorization: `Bearer ${apiKey}` }, payload: { amount: "40.00", order_id: "1012", metadata: { whmcs_invoice: 1012 }, success_url: returnTo(1012, "https://other.example.com") } });
  const own = await press(1012);
  is("Pay never leads to another WHMCS's invoice with the same number", [own.status, own.to !== theirs.json().checkout_url], [303, true]);
  await change((s) => void (s.config.SystemURL = `${whmcs.replace("http:", "https:")}/`));
  transfer(sudopayId(own.to), 4000);
  await deliver();
  is("WHMCS moved to https meanwhile: still its own payment", (await paidOf(1012)).map((t) => t.amount), ["40.00"]);
  await change((s) => void (s.config.SystemURL = `${whmcs}/`));

  // WHMCS can't say what the invoice is: nothing is recorded blindly, SudoPay calls again.
  await invoice(1013, 7);
  await change((s) => void (s.invoices[1013]!.userid = 99));
  const blind = JSON.stringify({ id: "evt_b", type: "invoice.paid", data: { invoice: { id: "inv_blind", status: "paid", amount: "7.00", price: null, metadata: { whmcs_invoice: 1013 }, success_url: returnTo(1013) } } });
  is("no currency from WHMCS: call again", [await post(blind, sign(secret, blind, now())), (await paidOf(1013)).length], [503, 0]);

  // SudoPay in test mode: the owner sees that it works, and nobody gets a service for free coins.
  const mode = (testnet: boolean) => app.inject({ method: "PUT", url: "/api/admin/networks", cookies: { [SESSION_COOKIE]: session }, payload: { testnet } });
  await mode(true);
  await invoice(1009, 12);
  await invoice(1010, 12);
  is("paid with test coins", transfer(sudopayId((await press(1009)).to), 1200), "paid");
  await deliver();
  is("test coins: logged, not paid", [(await paidOf(1009)).length, (await whmcsInvoice(1009)).status, (await lastLog()).status], [0, "Unpaid", "Test coins: the connection works, no payment recorded"]);
  const test = sudopayId((await press(1010)).to);
  await mode(false);
  await deliver();
  const real = sudopayId((await press(1010)).to);
  is("real money again: Pay makes a new invoice", [real !== test, getInvoiceRow(db, real)!.testnet], [true, 0]);

  is("SudoPay got 200 for every call", deliveries().every((d) => d.status === "delivered" && d.last_status === 200), true);

  // What the client sees when it doesn't work.
  await invoice(1007, 0.5);
  const small = await press(1007);
  is("too small: the client sees why", [small.status, small.text.includes("Minimum amount")], [503, true]);
  await change((s) => void (s.gateway.serverUrl = `http://${here}:1`));
  await invoice(1008, 15);
  const down = await press(1008);
  is("SudoPay is down: a plain message", [down.status, down.text.includes("not available right now"), (await lastLog()).status], [503, true, "No SudoPay invoice made"]);
  await change((s) => void (s.gateway.active = false));
  is("the module is off", (await press(1008)).text, "Module Not Activated");

  const server = spawnSync(DOCKER, ["logs", container], { encoding: "utf8" });
  is("PHP wrote no warnings or errors", `${server.stdout}${server.stderr}`.split("\n").filter((l) => /PHP (Warning|Notice|Deprecated|Fatal|Parse)/.test(l)), []);
} finally {
  execFileSync(DOCKER, ["stop", "-t", "0", container]);
  await app.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);

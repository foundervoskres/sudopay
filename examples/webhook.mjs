// SudoPay webhook receiver, Node 18+, no dependencies.
//   SUDOPAY_WEBHOOK_SECRET=whsec_... node webhook.mjs
import crypto from "node:crypto";
import http from "node:http";

const SECRET = process.env.SUDOPAY_WEBHOOK_SECRET;
if (!SECRET) throw new Error("Set SUDOPAY_WEBHOOK_SECRET: without it anyone could sign an event");
// Test coins are free for anyone: set SUDOPAY_ALLOW_TEST=1 only where you test, never on a live site.
const ALLOW_TEST = process.env.SUDOPAY_ALLOW_TEST === "1";
const TOLERANCE_SEC = 300;

/** `body` must be the raw request body: parsing and re-encoding it breaks the signature. */
export function verify(secret, body, header) {
  const { t, v1 } = Object.fromEntries((header ?? "").split(",").map((part) => part.split("=")));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SEC) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  const given = Buffer.from(v1);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const seen = new Set(); // in production: a unique column in your database

const server = http.createServer(async (req, res) => {
  let body = "";
  try {
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
  } catch {
    return; // the caller hung up: SudoPay will call again
  }
  if (!verify(SECRET, body, req.headers["sudopay-signature"])) return res.writeHead(400).end();

  const event = JSON.parse(body);
  if (!seen.has(event.id)) {
    seen.add(event.id);
    const { invoice, deposit } = event.data;
    if ((invoice ?? deposit)?.testnet && !ALLOW_TEST) console.log("test coins, nothing to do:", event.type);
    // Compare invoice.amount with your order's total: the order may have changed since the invoice was made.
    else if (event.type === "invoice.paid") console.log("ship order", invoice.order_id, "if it costs", invoice.amount);
    else if (event.type === "deposit") console.log("add", deposit.credited, "to", deposit.customer_id);
  }
  res.writeHead(200).end();
});

server.listen(process.env.PORT ?? 3000);

// SudoPay webhook receiver, Node 18+, no dependencies.
//   SUDOPAY_WEBHOOK_SECRET=whsec_... node webhook.mjs
import crypto from "node:crypto";
import http from "node:http";

const SECRET = process.env.SUDOPAY_WEBHOOK_SECRET;
const TOLERANCE_SEC = 300;

/** `body` must be the raw request body: parsing and re-encoding it breaks the signature. */
export function verify(secret, body, header) {
  const { t, v1 } = Object.fromEntries((header ?? "").split(",").map((part) => part.split("=")));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SEC) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return v1.length === expected.length && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
}

const seen = new Set(); // in production: a unique column in your database

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req.setEncoding("utf8")) body += chunk;
  if (!verify(SECRET, body, req.headers["sudopay-signature"])) return res.writeHead(400).end();

  const event = JSON.parse(body);
  if (!seen.has(event.id)) {
    seen.add(event.id);
    if (event.type === "invoice.paid") console.log("ship order", event.data.invoice.order_id);
    if (event.type === "deposit") console.log("add", event.data.deposit.credited, "to", event.data.deposit.customer_id);
  }
  res.writeHead(200).end();
});

server.listen(process.env.PORT ?? 3000);

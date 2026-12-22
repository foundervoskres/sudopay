import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { deliverDue, enqueueEvent } from "../src/webhooks/outbox.js";

/** A shop whose /hook is somewhere else now: every other address answers 200, like a login page. */
let db: DB;
let server: http.Server;
let base: string;
let answer: number;
let got: { method: string; url: string; body: string }[];

beforeEach(async () => {
  db = openDb(":memory:");
  migrate(db);
  got = [];
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      got.push({ method: req.method!, url: req.url!, body });
      if (req.url === "/hook") res.writeHead(answer, { location: "/moved" });
      res.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setSetting(db, "webhook_url", `${base}/hook`);
  enqueueEvent(db, { type: "invoice.paid", invoiceId: null, paymentId: "p", data: { n: 1 } });
});
afterEach(() => void server.close());

const event = () => db.prepare("SELECT status, last_status, last_error FROM webhook_events").get();

it.each([301, 302, 303])("%i loses the event on the way: not delivered, tried again, and the owner sees where it leads", async (code) => {
  answer = code;
  await deliverDue(db);
  expect(event()).toEqual({ status: "pending", last_status: code, last_error: `HTTP ${code}: redirects to ${base}/moved, set that address instead` });
  setSetting(db, "webhook_url", `${base}/moved`);
  await deliverDue(db, { now: () => Date.now() + 60_000 });
  expect(event()).toMatchObject({ status: "delivered" });
  expect(JSON.parse(got.at(-1)!.body)).toMatchObject({ type: "invoice.paid" });
});

it.each([307, 308])("%i carries the event along: delivered, as before", async (code) => {
  answer = code;
  await deliverDue(db);
  expect(event()).toEqual({ status: "delivered", last_status: 200, last_error: null });
  expect(got.map((r) => `${r.method} ${r.url}`)).toEqual(["POST /hook", "POST /moved"]);
  expect(got[1]!.body).toBe(got[0]!.body);
});

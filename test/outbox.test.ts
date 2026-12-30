import { expect, it } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { visitorOf } from "../src/http/checkout.js";
import { createInvoice } from "../src/invoices/service.js";
import { deliverDue, enqueueEvent } from "../src/webhooks/outbox.js";

const T0 = Date.parse("2026-12-28T08:00:00Z");

it("a crowd of abandoned invoices doesn't hold up a paid one, and an invoice's own events keep their order", async () => {
  const db = openDb(":memory:");
  migrate(db);
  setSetting(db, "webhook_url", "https://shop.example/hook");
  const add = (type: string, id = createInvoice(db, { amountCents: 1000 }, T0).id) => (enqueueEvent(db, { type, invoiceId: id, data: { id } }, T0), id);
  for (let i = 0; i < 50; i++) add("invoice.expired");
  const paid = add("invoice.paid");
  const late = add("invoice.expired");
  add("invoice.paid", late);
  const sent: { type: string; data: { id: string } }[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body))), new Response())) as unknown as typeof fetch;
  await deliverDue(db, { now: () => T0, fetchImpl });
  expect(sent[0]).toMatchObject({ type: "invoice.paid", data: { id: paid } });
  while (await deliverDue(db, { now: () => T0, fetchImpl }));
  expect(sent).toHaveLength(53);
  expect(sent.filter((e) => e.data.id === late).map((e) => e.type)).toEqual(["invoice.expired", "invoice.paid"]);
});

it("the events of an invoice are found without reading all of them", () => {
  const db = openDb(":memory:");
  migrate(db);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM webhook_events WHERE invoice_id = ? AND type = ?").all("a", "b") as { detail: string }[];
  expect(plan[0]!.detail).toContain("webhook_events_invoice");
});

it("all addresses of one IPv6 /64 are one visitor", () => {
  expect(visitorOf("203.0.113.7")).toBe("203.0.113.7");
  expect(visitorOf("::ffff:203.0.113.7")).toBe("::ffff:203.0.113.7");
  const one = visitorOf("2001:db8:0:1::1");
  expect(visitorOf("2001:0db8:0:1:ffff:1:2:3")).toBe(one);
  expect(visitorOf("2001:db8:0:2::1")).not.toBe(one);
  expect(visitorOf("2001:db8::1")).toBe("2001:db8:0:0::/64");
});

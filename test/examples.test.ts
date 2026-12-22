import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { sign } from "../src/webhooks/outbox.js";

/** examples/webhook.mjs is copied into shops as it is, so its mistakes would be theirs. */

const FILE = path.resolve(import.meta.dirname, "../examples/webhook.mjs");
const SECRET = "whsec_test";
let child: ChildProcess | undefined;
afterEach(() => void child?.kill());

async function start(env: Record<string, string>) {
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
  const c = (child = spawn(process.execPath, [FILE], { env: { ...process.env, PORT: String(port), ...env } }));
  const out: string[] = [];
  for (const s of [c.stdout!, c.stderr!]) s.on("data", (b: Buffer) => out.push(String(b)));
  const exited = new Promise<number | null>((resolve) => c.on("exit", resolve));
  const send = async (event: object, signature?: string): Promise<number> => {
    const body = JSON.stringify(event);
    for (let i = 0; ; i++) {
      try {
        return (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body, headers: { "SudoPay-Signature": signature ?? sign(SECRET, body, Math.floor(Date.now() / 1000)) } })).status;
      } catch (err) {
        if (i > 50 || c.exitCode !== null) throw err;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  };
  return { port, send, exited, said: () => out.join("") };
}
const paid = (id: string, testnet?: boolean) => ({ id, type: "invoice.paid", data: { invoice: { order_id: id, amount: "5.00", testnet } } });
const topUp = (id: string, testnet: boolean) => ({ id, type: "deposit", data: { deposit: { customer_id: id, credited: "5.00", testnet } } });

it("ships and credits for real money, not for test coins", async () => {
  const s = await start({ SUDOPAY_WEBHOOK_SECRET: SECRET, SUDOPAY_ALLOW_TEST: "" });
  for (const e of [paid("real", false), paid("older-server"), paid("free", true), topUp("bob", false), topUp("eve", true)]) expect(await s.send(e)).toBe(200);
  expect(s.said()).toMatch(/ship order real[^]*ship order older-server[^]*to bob/);
  expect(s.said()).not.toMatch(/free|eve/);
});

it("test coins count where the owner allowed them", async () => {
  const s = await start({ SUDOPAY_WEBHOOK_SECRET: SECRET, SUDOPAY_ALLOW_TEST: "1" });
  await s.send(paid("free", true));
  expect(s.said()).toContain("ship order free");
});

it("survives a strange signature and a caller that hangs up", async () => {
  const s = await start({ SUDOPAY_WEBHOOK_SECRET: SECRET });
  expect(await s.send({}, `t=${Math.floor(Date.now() / 1000)},v1=${"\u00e9".repeat(64)}`)).toBe(400);
  await new Promise<void>((resolve) => {
    const c = net.connect(s.port, "127.0.0.1", () => c.write("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nabc", () => setTimeout(() => (c.destroy(), resolve()), 50)));
  });
  expect(await s.send(paid("next", false))).toBe(200);
});

it("an event it doesn't know is left alone", async () => {
  const s = await start({ SUDOPAY_WEBHOOK_SECRET: SECRET });
  expect(await s.send({ id: "new", type: "something.new", data: {} })).toBe(200);
  expect(await s.send(paid("next", false))).toBe(200);
});

it("doesn't start with an empty secret", async () => {
  const s = await start({ SUDOPAY_WEBHOOK_SECRET: "" });
  expect(await s.exited).toBe(1);
});

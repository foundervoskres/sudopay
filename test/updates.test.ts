import { beforeEach, expect, it } from "vitest";
import { migrate, openDb, type DB } from "../src/db/index.js";
import { setSetting } from "../src/db/settings.js";
import { telegramTick } from "../src/notify/telegram.js";
import { checkUpdate, getUpdate } from "../src/notify/updates.js";

const DAY = 24 * 3_600_000;
const T0 = Date.parse("2026-12-20T06:00:00Z");
let db: DB;
let asked: number;

/** GitHub with `tag` as the latest release. */
const github = (tag: string) =>
  (async () => {
    asked++;
    const res = new Response(null);
    Object.defineProperty(res, "url", { value: `https://github.com/foundervoskres/sudopay/releases/${tag}` });
    return res;
  }) as unknown as typeof fetch;

async function sent(): Promise<string[]> {
  const out: string[] = [];
  await telegramTick(db, "https://pay.example.com", (async (_url: string, init: RequestInit) => {
    out.push(JSON.parse(String(init.body)).text);
    return new Response(JSON.stringify({ ok: true }));
  }) as typeof fetch);
  return out;
}

beforeEach(() => {
  asked = 0;
  db = openDb(":memory:");
  migrate(db);
  setSetting(db, "telegram", { botToken: "1:x", botUsername: "b", chatId: 1, linkCode: null, user: { name: "", username: null } });
});

it("tells about a newer release once, and about the next one again", async () => {
  await checkUpdate(db, "1.2.1", github("tag/v1.10.0"), T0);
  expect(getUpdate(db, "1.2.1")).toEqual({ version: "1.10.0", url: "https://github.com/foundervoskres/sudopay/releases/tag/v1.10.0" });
  expect(await sent()).toEqual([expect.stringContaining("SudoPay 1.10.0 is out")]);

  // Looks once a day, and does not repeat itself.
  await checkUpdate(db, "1.2.1", github("tag/v1.10.0"), T0 + DAY / 2);
  expect(asked).toBe(1);
  await checkUpdate(db, "1.2.1", github("tag/v1.10.0"), T0 + DAY);
  expect(asked).toBe(2);
  expect(await sent()).toEqual([]);

  // Updated: nothing to say right away, without asking GitHub.
  expect(getUpdate(db, "1.10.0")).toBeNull();
  await checkUpdate(db, "1.10.0", github("tag/v1.10.1"), T0 + 2 * DAY);
  expect(await sent()).toEqual([expect.stringContaining("SudoPay 1.10.1 is out")]);
});

it("keeps quiet on the latest version, a newer one, and any other answer", async () => {
  await checkUpdate(db, "1.2.1", github("tag/v1.2.1"), T0);
  await checkUpdate(db, "1.3.0", github("tag/v1.2.9"), T0 + DAY);
  expect(getUpdate(db, "1.3.0")).toBeNull();
  await checkUpdate(db, "1.2.1", github("tag/v9.9.9-<b>beta"), T0 + 2 * DAY);
  await checkUpdate(db, "1.2.1", github(""), T0 + 2 * DAY);
  await checkUpdate(db, "1.2.1", (async () => Promise.reject(new Error("offline"))) as typeof fetch, T0 + 2 * DAY);
  expect(await sent()).toEqual([]);
  // A failed look is repeated on the next call, not a day later.
  await checkUpdate(db, "1.2.1", github("tag/v1.3.0"), T0 + 2 * DAY + 1);
  expect(getUpdate(db, "1.2.1")?.version).toBe("1.3.0");
});

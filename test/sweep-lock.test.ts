import { afterEach, expect, it, vi } from "vitest";
import { migrate, openDb } from "../src/db/index.js";
import { tryLock, withSweepLock } from "../src/sweep/lock.js";

afterEach(() => void vi.useRealTimers());

it("a long pass keeps the lock until its end, and only until then", async () => {
  vi.useFakeTimers();
  const db = openDb(":memory:");
  migrate(db);
  let finish = () => {};
  const pass = withSweepLock(db, "server", () => new Promise<void>((done) => (finish = done)));
  await vi.advanceTimersByTimeAsync(15 * 60_000); // hundreds of balances, two a second
  expect(tryLock(db, "rescue-1")).toBe(false);
  finish();
  expect(await pass).toBe(true);
  expect(tryLock(db, "rescue-1")).toBe(true);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(tryLock(db, "rescue-2")).toBe(true);
});

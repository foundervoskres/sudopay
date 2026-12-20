import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import { newVersion } from "./messages.js";
import { notify } from "./telegram.js";

/**
 * Tells the owner that a newer SudoPay is out. It only looks: nothing is downloaded or installed,
 * and nothing about this server is sent. The owner updates with the install command.
 */

const REPO = "https://github.com/foundervoskres/sudopay";
const DAY_MS = 24 * 3_600_000;

interface Seen {
  latest: string;
  checkedAt: number;
  /** The version Telegram has already been told about. */
  told: string | null;
}

export interface Update {
  version: string;
  /** What's new in it. */
  url: string;
}

/** "1.10.0" is newer than "1.9.3". */
function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** The release to update to, or null when this server has the latest one. */
export function getUpdate(db: DB, current: string): Update | null {
  const latest = getSetting<Seen>(db, "update")?.latest;
  return latest && newer(latest, current) ? { version: latest, url: `${REPO}/releases/tag/v${latest}` } : null;
}

/** Looks at the latest release once a day. GitHub out of reach: tries again on the next call. */
export async function checkUpdate(db: DB, current: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<void> {
  const seen = getSetting<Seen>(db, "update");
  if (seen && now - seen.checkedAt < DAY_MS) return;
  // The same address install.sh uses: it redirects to the page of the latest release, which ends with its tag.
  const res = await fetchImpl(`${REPO}/releases/latest`, { method: "HEAD", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const latest = res?.ok && /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(res.url)?.[1];
  if (!latest) return;
  const tell = newer(latest, current) && seen?.told !== latest;
  setSetting(db, "update", { latest, checkedAt: now, told: tell ? latest : (seen?.told ?? null) } satisfies Seen);
  if (tell) notify(db, newVersion, { ...getUpdate(db, current)!, current });
}

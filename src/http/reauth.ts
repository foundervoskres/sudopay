import { z } from "zod";
import { checkReauth, getOwner, LoginLimiter, verifyPassword } from "../auth/owner.js";
import type { DB } from "../db/index.js";
import { ApiError } from "./errors.js";

/** One owner, one counter: changing the IP gives no new attempts. */
export const OWNER = "owner";

export const Reauth = z.object({ password: z.string().max(256).optional(), code: z.string().max(10).optional() });

/**
 * "Confirm it's you" for dangerous actions. An open session alone must not be enough to guess the
 * 2FA code or the password, so failures are counted like failed logins.
 */
export function reauthGuard(db: DB) {
  const limiter = new LoginLimiter();
  const confirm = async (check: () => Promise<boolean>, message: () => string) => {
    if (limiter.blocked(OWNER)) throw new ApiError(429, "too_many_attempts", "Too many attempts, try again later");
    limiter.fail(OWNER); // before the slow check, so that a burst can't slip past
    if (!(await check())) throw new ApiError(403, "reauth_failed", message());
    limiter.succeed(OWNER);
  };
  return {
    /** The 2FA code when 2FA is on, else the password. */
    reauth: (body: unknown) => {
      const input = Reauth.parse(body ?? {});
      return confirm(
        () => checkReauth(db, input),
        () => (getOwner(db)?.totpSecret ? "Wrong 2FA code" : "Wrong password"),
      );
    },
    /** The password itself, with or without 2FA. */
    password: (password: string) => confirm(() => verifyPassword(db, password), () => "Wrong password"),
  };
}

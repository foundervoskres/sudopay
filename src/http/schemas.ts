import { z } from "zod";
import { parseUsdCents } from "../money/decimal.js";

/** Request pieces shared by the merchant API and the admin. */

export const Url = z.url({ protocol: /^https?$/ }).max(2048);
export const CustomerId = z.string().trim().min(1).max(128);

/** "149.00" -> 14900 */
export const UsdAmount = z.string().transform((s, ctx) => {
  try {
    return parseUsdCents(s);
  } catch (err) {
    ctx.addIssue({ code: "custom", message: (err as Error).message });
    return z.NEVER;
  }
});

export const LinkBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    /** Absent: the customer types the amount. */
    amount: UsdAmount.optional(),
    slug: z.string().regex(/^[a-z0-9-]{3,40}$/, "3-40 characters: a-z, 0-9 and -").optional(),
    success_url: Url.optional(),
  })
  .strict()
  .transform((b) => ({ title: b.title, amountCents: b.amount, slug: b.slug, successUrl: b.success_url }));

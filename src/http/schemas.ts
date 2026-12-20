import { z } from "zod";

/** Request pieces shared by the merchant API and the admin. */

export const Url = z.url({ protocol: /^https?$/ }).max(2048);
export const CustomerId = z.string().trim().min(1).max(128);

/** An amount goes with it as a string; priceToCents() checks and converts both. */
export const Currency = z.string().regex(/^[A-Z]{3}$/, "a currency code like EUR");

export const LinkBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    /** Absent: the customer types the amount. */
    amount: z.string().optional(),
    currency: Currency.optional(),
    slug: z.string().regex(/^[a-z0-9-]{3,40}$/, "3-40 characters: a-z, 0-9 and -").optional(),
    success_url: Url.optional(),
  })
  .strict()
  .transform((b) => ({ title: b.title, amount: b.amount, currency: b.currency, slug: b.slug, successUrl: b.success_url }));

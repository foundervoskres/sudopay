export type Lang = "en" | "ru";

/** The first of our languages in the browser's own order: "uk,ru;q=0.9,en;q=0.8" is Russian. Neither there: English. */
export const langFromHeader = (accept: string | undefined): Lang => (/(?:^|,)\s*(ru|en)\b/i.exec(accept ?? "")?.[1]?.toLowerCase() ?? "en") as Lang;

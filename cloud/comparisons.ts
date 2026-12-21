import type { Lang } from "./texts.js";
import { en, type CompareSet } from "./compare.js";
import { ru } from "./compare-ru.js";
import { uk } from "./compare-uk.js";

/** The comparison pages in every language. */
export const COMPARE: Record<Lang, CompareSet> = { en, ru, uk };

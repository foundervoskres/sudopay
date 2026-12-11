import type { DB } from "../db/index.js";
import { getSetting, setSetting } from "../db/settings.js";
import type { NetworkId } from "../money/networks.js";

/** Payment rules. Every value is editable in the admin; these are the defaults. */
export interface Rules {
  enabledNetworks: NetworkId[];
  timerMinutes: number;
  lateWindowHours: number;
  /** Underpayment tolerance: percent of the total, capped at maxCents. */
  underpayTolerance: { percent: number; maxCents: number };
  minAmountCents: Record<NetworkId, number>;
  /** Add a fixed per-network fee to the customer's total. Off by default. */
  clientPaysNetworkFee: boolean;
  /** That fee in USD cents; prefilled with a rough sweep cost, editable in the admin. */
  networkFeeCents: Record<NetworkId, number>;
}

export const DEFAULT_RULES: Rules = {
  enabledNetworks: ["usdt_trc20", "usdt_bep20"], // BTC and LTC ship in the second release
  timerMinutes: 30,
  lateWindowHours: 24,
  underpayTolerance: { percent: 1, maxCents: 100 },
  minAmountCents: { usdt_trc20: 500, usdt_bep20: 100, btc: 100, ltc: 100 },
  clientPaysNetworkFee: false,
  networkFeeCents: { usdt_trc20: 200, usdt_bep20: 10, btc: 100, ltc: 5 },
};

export function getRules(db: DB): Rules {
  const saved = getSetting<Partial<Rules>>(db, "rules") ?? {};
  return {
    ...DEFAULT_RULES,
    ...saved,
    underpayTolerance: { ...DEFAULT_RULES.underpayTolerance, ...saved.underpayTolerance },
    minAmountCents: { ...DEFAULT_RULES.minAmountCents, ...saved.minAmountCents },
    networkFeeCents: { ...DEFAULT_RULES.networkFeeCents, ...saved.networkFeeCents },
  };
}

export function saveRules(db: DB, patch: Partial<Rules>): Rules {
  const next = { ...getRules(db), ...patch };
  setSetting(db, "rules", next);
  return next;
}

export function toleranceCents(totalCents: number, rules: Pick<Rules, "underpayTolerance">): number {
  const pct = Math.floor((totalCents * rules.underpayTolerance.percent) / 100);
  return Math.min(pct, rules.underpayTolerance.maxCents);
}

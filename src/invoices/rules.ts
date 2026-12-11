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
  /** Add the network fee (cost of collecting the payment) to the customer's total. Off by default. */
  clientPaysNetworkFee: boolean;
  /**
   * Merchant's own sweep cost per network, in the gas coin ("10" = 10 TRX). Overrides the
   * automatic value (average of recent sweeps). Kept in coin, not USD, so the rate still applies.
   */
  networkFeeOverride: Partial<Record<NetworkId, string>>;
  /** Spam protection: an address is swept only with at least this much on it. Default: the network minimum. */
  sweepMinCents: Partial<Record<NetworkId, number>>;
  /** Blocks before a BTC/LTC payment counts. USDT networks wait for finality instead. */
  confirmations: Partial<Record<NetworkId, number>>;
}

export const DEFAULT_RULES: Rules = {
  enabledNetworks: ["usdt_trc20", "usdt_bep20"], // BTC and LTC ship in the second release
  timerMinutes: 30,
  lateWindowHours: 24,
  underpayTolerance: { percent: 1, maxCents: 100 },
  minAmountCents: { usdt_trc20: 500, usdt_bep20: 100, btc: 100, ltc: 100 },
  clientPaysNetworkFee: false,
  networkFeeOverride: {},
  sweepMinCents: {},
  confirmations: { btc: 2, ltc: 6 },
};

export function getRules(db: DB): Rules {
  const saved = getSetting<Partial<Rules>>(db, "rules") ?? {};
  return {
    ...DEFAULT_RULES,
    ...saved,
    underpayTolerance: { ...DEFAULT_RULES.underpayTolerance, ...saved.underpayTolerance },
    minAmountCents: { ...DEFAULT_RULES.minAmountCents, ...saved.minAmountCents },
    networkFeeOverride: { ...saved.networkFeeOverride },
    sweepMinCents: { ...saved.sweepMinCents },
    confirmations: { ...DEFAULT_RULES.confirmations, ...saved.confirmations },
  };
}

export function saveRules(db: DB, patch: Partial<Rules>): Rules {
  const next = { ...getRules(db), ...patch };
  setSetting(db, "rules", next);
  return next;
}

export function sweepThresholdCents(rules: Rules, network: NetworkId): number {
  return rules.sweepMinCents[network] ?? rules.minAmountCents[network];
}

export function toleranceCents(totalCents: number, rules: Pick<Rules, "underpayTolerance">): number {
  const pct = Math.floor((totalCents * rules.underpayTolerance.percent) / 100);
  return Math.min(pct, rules.underpayTolerance.maxCents);
}

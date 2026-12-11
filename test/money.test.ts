import { describe, expect, it } from "vitest";
import { centsToUnits, formatCents, fromUnits, median, parseUsdCents, toUnits, unitsToCents } from "../src/money/decimal.js";

describe("money", () => {
  it("parses USD strings to cents", () => {
    expect(parseUsdCents("149.00")).toBe(14900);
    expect(parseUsdCents("0.5")).toBe(50);
    expect(parseUsdCents("10")).toBe(1000);
    for (const bad of ["0", "-1", "1.001", "1e3", "abc", "", "100000000.00"]) {
      expect(() => parseUsdCents(bad), bad).toThrow();
    }
  });

  it("formats cents", () => {
    expect(formatCents(14900)).toBe("149.00");
    expect(formatCents(5)).toBe("0.05");
    expect(formatCents(-120)).toBe("-1.20");
  });

  it("converts coin units both ways", () => {
    expect(toUnits("1.5", 6)).toBe(1_500_000n);
    expect(toUnits("12", 18)).toBe(12n * 10n ** 18n);
    expect(() => toUnits("0.0000001", 6)).toThrow();
    expect(fromUnits(1_500_000n, 6)).toBe("1.50");
    expect(fromUnits(123_456_789n, 8)).toBe("1.23456789");
    expect(fromUnits(0n, 8)).toBe("0.00");
  });

  it("rounds coin amounts up so the merchant never gets less", () => {
    // $100 at $97,000.123 per BTC
    const sats = centsToUnits(10000, "97000.123", 8);
    expect(sats).toBe(103_093n);
    expect(unitsToCents(sats, "97000.123", 8)).toBeGreaterThanOrEqual(10000);
    // exchange rates with more than 8 decimals are accepted
    expect(centsToUnits(100, "0.2512345678901", 6)).toBeGreaterThan(0n);
  });

  it("takes a median", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

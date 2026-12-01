import { describe, expect, it } from "vitest";

import {
  adverseQuoteLots,
  decimalToBps,
  limitPriceTicks,
  quoteLotsAfterFee,
  ratioBps,
  ratioWithinTolerance,
  sizeLegB,
  slippageBps,
  slippageWithinBudget,
} from "../src/math.ts";

describe("ratio", () => {
  it("is exact at the tolerance boundary", () => {
    expect(ratioWithinTolerance(2_000n, 3_000n, 15_000n, 0n)).toBe(true);
    expect(ratioWithinTolerance(20_000n, 30_010n, 15_000n, 5n)).toBe(true);
    expect(ratioWithinTolerance(20_000n, 30_010n, 15_000n, 4n)).toBe(false);
    expect(ratioWithinTolerance(20_000n, 29_990n, 15_000n, 5n)).toBe(true);
    expect(ratioWithinTolerance(20_000n, 29_990n, 15_000n, 4n)).toBe(false);
  });

  it("rounds the reported ratio down", () => {
    expect(ratioBps(3n, 2n)).toBe(6_666n);
    expect(() => ratioBps(0n, 1n)).toThrow();
  });
});

describe("slippage", () => {
  it("signs adverse cost by side", () => {
    expect(adverseQuoteLots("bid", 1_010n, 1_000n)).toBe(10n);
    expect(adverseQuoteLots("bid", 990n, 1_000n)).toBe(-10n);
    expect(adverseQuoteLots("ask", 990n, 1_000n)).toBe(10n);
    expect(adverseQuoteLots("ask", 1_010n, 1_000n)).toBe(-10n);
  });

  it("never fails a favourable fill and truncates toward zero", () => {
    expect(slippageWithinBudget(-500n, 10_000n, 0n)).toBe(true);
    expect(slippageWithinBudget(10n, 10_000n, 10n)).toBe(true);
    expect(slippageWithinBudget(11n, 10_000n, 10n)).toBe(false);
    expect(slippageBps(-25n, 10_000n)).toBe(-25n);
    expect(slippageBps(-15n, 100_000n)).toBe(-1n);
  });
});

describe("sizing", () => {
  it("sizes leg B to the target notional ratio", () => {
    // 10 SOL at 150 USD (tick 10, 2 lot decimals) vs BTC at 100,000 (tick 100, 4 decimals).
    const notionalA = 1_000n * 150_000n * 10n;
    expect(sizeLegB({ notionalA, targetRatioBps: 10_000n, refPriceBTicks: 100_000n, tickSizeB: 100n })).toBe(150n);
    expect(sizeLegB({ notionalA, targetRatioBps: 5_000n, refPriceBTicks: 100_000n, tickSizeB: 100n })).toBe(75n);
  });

  it("rounds leg B to the nearest lot", () => {
    expect(sizeLegB({ notionalA: 149n, targetRatioBps: 10_000n, refPriceBTicks: 1n, tickSizeB: 100n })).toBe(1n);
    expect(sizeLegB({ notionalA: 149n, targetRatioBps: 10_000n, refPriceBTicks: 1n, tickSizeB: 300n })).toBe(0n);
  });

  it("puts the limit on the worse side of the reference", () => {
    expect(limitPriceTicks("bid", 100_000n, 30n)).toBe(100_300n);
    expect(limitPriceTicks("ask", 100_000n, 30n)).toBe(99_700n);
    expect(limitPriceTicks("bid", 3n, 1n)).toBe(4n);
    expect(limitPriceTicks("ask", 3n, 20_000n)).toBe(1n);
  });

  it("applies the taker fee in the trader's disfavour", () => {
    expect(quoteLotsAfterFee("bid", 1_505_000_000n, 350n)).toBe(1_505_526_750n);
    expect(quoteLotsAfterFee("ask", 1_492_500_000n, 350n)).toBe(1_491_977_625n);
  });

  it("parses decimal ratios into bps", () => {
    expect(decimalToBps("1")).toBe(10_000n);
    expect(decimalToBps("1.25")).toBe(12_500n);
    expect(decimalToBps("0.0001")).toBe(1n);
    expect(() => decimalToBps("1.00001")).toThrow();
    expect(() => decimalToBps("-1")).toThrow();
  });
});

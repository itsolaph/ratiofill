import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { encodeExecutePairFill, type ExecutePairFillParams, type LegParams } from "../src/encoding.ts";

interface GoldenLeg {
  side: "bid" | "ask";
  numBaseLots: string;
  limitPriceInTicks: string;
  minBaseLotsToFill: string;
}

const golden = JSON.parse(
  readFileSync(new URL("../../fixtures/execute_pair_fill.golden.json", import.meta.url), "utf8")
);

const leg = (value: GoldenLeg): LegParams => ({
  side: value.side,
  numBaseLots: BigInt(value.numBaseLots),
  limitPriceInTicks: BigInt(value.limitPriceInTicks),
  minBaseLotsToFill: BigInt(value.minBaseLotsToFill),
});

const goldenParams = (): ExecutePairFillParams => {
  const p = golden.params;
  return {
    legA: leg(p.legA),
    legB: leg(p.legB),
    refPriceATicks: BigInt(p.refPriceATicks),
    refPriceBTicks: BigInt(p.refPriceBTicks),
    targetRatioBps: BigInt(p.targetRatioBps),
    ratioToleranceBps: BigInt(p.ratioToleranceBps),
    maxCombinedSlippageBps: BigInt(p.maxCombinedSlippageBps),
    clientOrderId: BigInt(p.clientOrderId),
    lastValidSlot: BigInt(p.lastValidSlot),
    globalTraderIndexCount: p.globalTraderIndexCount,
    activeTraderBufferCount: p.activeTraderBufferCount,
  };
};

describe("execute_pair_fill encoding", () => {
  it("matches the golden vector shared with the program tests", () => {
    const bytes = encodeExecutePairFill(goldenParams());
    expect(Buffer.from(bytes).toString("hex")).toBe(golden.dataHex);
  });

  it("encodes u128 client order ids little-endian across both halves", () => {
    const params = { ...goldenParams(), clientOrderId: (1n << 64n) + 2n };
    const bytes = encodeExecutePairFill(params);
    const offset = 8 + 2 * 25 + 5 * 8;
    expect([...bytes.slice(offset, offset + 16)]).toEqual([2, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("rejects values that do not fit their wire type", () => {
    expect(() => encodeExecutePairFill({ ...goldenParams(), lastValidSlot: 1n << 64n })).toThrow(RangeError);
    expect(() => encodeExecutePairFill({ ...goldenParams(), globalTraderIndexCount: 256 })).toThrow(RangeError);
  });
});

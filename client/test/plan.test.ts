import { describe, expect, it } from "vitest";

import type { L2Book, MarketInfo } from "../src/market.ts";
import { quotePairFill, toInstructionParams, type PairFillRequest } from "../src/plan.ts";

// The same markets and maker levels as the Phoenix LiteSVM fixture used by the
// program tests, so these expectations can be compared with on-chain results.
const SOL: MarketInfo = {
  symbol: "SOL",
  assetId: 2,
  orderbook: "So1Orderbook1111111111111111111111111111111",
  splineCollection: "So1Sp1ine11111111111111111111111111111111111",
  tickSize: 10n,
  baseLotsDecimals: 2,
  takerFeeMicro: 350n,
};
const BTC: MarketInfo = {
  symbol: "BTC",
  assetId: 0,
  orderbook: "BtcOrderbook1111111111111111111111111111111",
  splineCollection: "BtcSp1ine11111111111111111111111111111111111",
  tickSize: 100n,
  baseLotsDecimals: 4,
  takerFeeMicro: 350n,
};
const SOL_BOOK: L2Book = {
  bids: [[149.5, 40], [149, 50]],
  asks: [[150.5, 40], [151, 50]],
};
const BTC_BOOK: L2Book = {
  bids: [[99_500, 0.04], [99_000, 0.05]],
  asks: [[100_500, 0.04], [101_000, 0.05]],
};

const hedge = (overrides: Partial<PairFillRequest> = {}): PairFillRequest => ({
  legA: { symbol: "SOL", side: "bid", baseUnits: "10" },
  legB: { symbol: "BTC", side: "ask" },
  targetRatioBps: 10_000n,
  ratioToleranceBps: 100n,
  maxSlippageBps: 60n,
  ...overrides,
});

const books = {
  a: { market: SOL, book: SOL_BOOK },
  b: { market: BTC, book: BTC_BOOK },
};

describe("quotePairFill", () => {
  it("reproduces the on-chain fill of the LiteSVM happy path", () => {
    const quote = quotePairFill(hedge(), books);

    expect(quote.legA.baseLots).toBe(1_000n);
    expect(quote.legB.baseLots).toBe(150n);
    expect(quote.legA.refPriceTicks).toBe(150_000n);
    expect(quote.legB.refPriceTicks).toBe(100_000n);
    // Program log for the same fill: quote_in=1505526750, quote_out=1491977625,
    // ratio_bps=9910, and 45 bps combined slippage against these mids.
    expect(quote.legA.expectedQuoteLots).toBe(1_505_526_750n);
    expect(quote.legB.expectedQuoteLots).toBe(1_491_977_625n);
    expect(quote.expectedRatioBps).toBe(9_910n);
    expect(quote.expectedSlippageBps).toBe(45n);
    expect(quote.problems).toEqual([]);
  });

  it("flags a per-leg limit inside the best level", () => {
    // 30 bps around the mids caps the SOL bid at 150.45 (best ask 150.50) and
    // floors the BTC ask at 99,700 (best bid 99,500).
    const quote = quotePairFill(hedge({ maxSlippageBps: 30n }), books);
    expect(quote.problems).toEqual([
      "leg A (SOL): book fills 0 of 1000 base lots inside the limit",
      "leg B (BTC): book fills 0 of 150 base lots inside the limit",
    ]);
    expect(quote.expectedRatioBps).toBeUndefined();
    expect(quote.expectedSlippageBps).toBeUndefined();
  });

  it("flags taker fees pushing combined slippage over the budget", () => {
    // Both legs fill exactly at their 40 bps limits; the 3.5 bps fee is extra.
    const quote = quotePairFill(hedge({ maxSlippageBps: 40n }), {
      a: { market: SOL, book: { bids: [[149.4, 40]], asks: [[150.6, 40]] } },
      b: { market: BTC, book: { bids: [[99_600, 1]], asks: [[100_400, 1]] } },
    });
    expect(quote.expectedSlippageBps).toBe(43n);
    expect(quote.problems).toEqual(["expected combined slippage exceeds the budget"]);
  });

  it("flags a leg larger than visible depth", () => {
    const quote = quotePairFill(hedge({ legA: { symbol: "SOL", side: "bid", baseUnits: "100" }, maxSlippageBps: 200n }), books);
    expect(quote.problems).toEqual([
      "leg A (SOL): book fills 9000 of 10000 base lots inside the limit",
      "leg B (BTC): book fills 900 of 1500 base lots inside the limit",
    ]);
  });

  it("flags a ratio the fees push outside a tight tolerance", () => {
    const quote = quotePairFill(hedge({ ratioToleranceBps: 50n }), books);
    expect(quote.problems).toEqual(["expected executed ratio is outside the tolerance"]);
  });

  it("refuses a pair on one market", () => {
    expect(() =>
      quotePairFill(hedge(), { a: books.a, b: { market: SOL, book: SOL_BOOK } })
    ).toThrow("different markets");
  });

  it("builds fill-or-kill params from the quote", () => {
    const request = hedge();
    const params = toInstructionParams(quotePairFill(request, books), request, {
      clientOrderId: 7n,
      lastValidSlot: 1_000n,
      globalTraderIndexCount: 1,
      activeTraderBufferCount: 1,
    });
    expect(params.legA).toEqual({ side: "bid", numBaseLots: 1_000n, limitPriceInTicks: 150_900n, minBaseLotsToFill: 1_000n });
    expect(params.legB).toEqual({ side: "ask", numBaseLots: 150n, limitPriceInTicks: 99_400n, minBaseLotsToFill: 150n });
    expect(params.maxCombinedSlippageBps).toBe(60n);
  });
});

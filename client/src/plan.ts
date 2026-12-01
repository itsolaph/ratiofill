import type { ExecutePairFillParams } from "./encoding.ts";
import {
  adverseQuoteLots,
  limitPriceTicks,
  notionalQuoteLots,
  quoteLotsAfterFee,
  ratioBps,
  ratioWithinTolerance,
  sizeLegB,
  slippageBps,
  slippageWithinBudget,
  type Side,
} from "./math.ts";
import {
  midPriceTicks,
  unitsToLots,
  walkBook,
  type L2Book,
  type MarketInfo,
} from "./market.ts";

export interface PairFillRequest {
  legA: { symbol: string; side: Side; baseUnits: string };
  legB: { symbol: string; side: Side };
  targetRatioBps: bigint;
  ratioToleranceBps: bigint;
  maxSlippageBps: bigint;
}

export interface LegQuote {
  market: MarketInfo;
  side: Side;
  baseLots: bigint;
  refPriceTicks: bigint;
  limitPriceTicks: bigint;
  /** Base lots the current book can fill inside the limit. */
  expectedFilledLots: bigint;
  /** All-in cash quote lots, taker fee included, if the leg fills fully. */
  expectedQuoteLots: bigint;
}

export interface PairFillQuote {
  legA: LegQuote;
  legB: LegQuote;
  /** Only defined when the current book can fill both legs completely. */
  expectedRatioBps?: bigint;
  expectedSlippageBps?: bigint;
  /** Reasons the transaction would revert against the current book. */
  problems: string[];
}

/**
 * Size leg B from the target ratio and price both legs against the live L2
 * books. Reference prices are book mids, so the slippage figure is the full
 * cost of crossing the spread plus taker fees.
 */
export const quotePairFill = (
  request: PairFillRequest,
  books: { a: { market: MarketInfo; book: L2Book }; b: { market: MarketInfo; book: L2Book } }
): PairFillQuote => {
  const { a, b } = books;
  if (a.market.assetId === b.market.assetId) {
    throw new Error("leg A and leg B must trade different markets");
  }
  const lotsA = unitsToLots(a.market, request.legA.baseUnits);
  if (lotsA <= 0n) throw new Error(`leg A size is below one ${a.market.symbol} base lot`);
  const refA = midPriceTicks(a.market, a.book);
  const refB = midPriceTicks(b.market, b.book);
  const lotsB = sizeLegB({
    notionalA: notionalQuoteLots(lotsA, refA, a.market.tickSize),
    targetRatioBps: request.targetRatioBps,
    refPriceBTicks: refB,
    tickSizeB: b.market.tickSize,
  });
  if (lotsB <= 0n) throw new Error(`leg B rounds to zero ${b.market.symbol} base lots`);

  const legA = quoteLeg(a.market, a.book, request.legA.side, lotsA, refA, request.maxSlippageBps);
  const legB = quoteLeg(b.market, b.book, request.legB.side, lotsB, refB, request.maxSlippageBps);

  const adverse =
    adverseQuoteLots(legA.side, legA.expectedQuoteLots, notionalQuoteLots(lotsA, refA, a.market.tickSize)) +
    adverseQuoteLots(legB.side, legB.expectedQuoteLots, notionalQuoteLots(lotsB, refB, b.market.tickSize));
  const reference =
    notionalQuoteLots(lotsA, refA, a.market.tickSize) +
    notionalQuoteLots(lotsB, refB, b.market.tickSize);

  const problems: string[] = [];
  for (const [label, leg] of [["A", legA], ["B", legB]] as const) {
    if (leg.expectedFilledLots < leg.baseLots) {
      problems.push(
        `leg ${label} (${leg.market.symbol}): book fills ${leg.expectedFilledLots} of ${leg.baseLots} base lots inside the limit`
      );
    }
  }
  if (problems.length > 0) return { legA, legB, problems };

  if (
    !ratioWithinTolerance(
      legA.expectedQuoteLots,
      legB.expectedQuoteLots,
      request.targetRatioBps,
      request.ratioToleranceBps
    )
  ) {
    problems.push("expected executed ratio is outside the tolerance");
  }
  if (!slippageWithinBudget(adverse, reference, request.maxSlippageBps)) {
    problems.push("expected combined slippage exceeds the budget");
  }
  return {
    legA,
    legB,
    expectedRatioBps: ratioBps(legA.expectedQuoteLots, legB.expectedQuoteLots),
    expectedSlippageBps: slippageBps(adverse, reference),
    problems,
  };
};

const quoteLeg = (
  market: MarketInfo,
  book: L2Book,
  side: Side,
  baseLots: bigint,
  refPriceTicks: bigint,
  maxSlippageBps: bigint
): LegQuote => {
  const limit = limitPriceTicks(side, refPriceTicks, maxSlippageBps);
  const fill = walkBook(market, book, side, baseLots, limit);
  return {
    market,
    side,
    baseLots,
    refPriceTicks,
    limitPriceTicks: limit,
    expectedFilledLots: fill.filledLots,
    expectedQuoteLots: quoteLotsAfterFee(side, fill.grossQuoteLots, market.takerFeeMicro),
  };
};

/** Turn a quote into fill-or-kill instruction params. */
export const toInstructionParams = (
  quote: PairFillQuote,
  request: PairFillRequest,
  context: {
    clientOrderId: bigint;
    lastValidSlot: bigint;
    globalTraderIndexCount: number;
    activeTraderBufferCount: number;
  }
): ExecutePairFillParams => ({
  legA: {
    side: quote.legA.side,
    numBaseLots: quote.legA.baseLots,
    limitPriceInTicks: quote.legA.limitPriceTicks,
    minBaseLotsToFill: quote.legA.baseLots,
  },
  legB: {
    side: quote.legB.side,
    numBaseLots: quote.legB.baseLots,
    limitPriceInTicks: quote.legB.limitPriceTicks,
    minBaseLotsToFill: quote.legB.baseLots,
  },
  refPriceATicks: quote.legA.refPriceTicks,
  refPriceBTicks: quote.legB.refPriceTicks,
  targetRatioBps: request.targetRatioBps,
  ratioToleranceBps: request.ratioToleranceBps,
  maxCombinedSlippageBps: request.maxSlippageBps,
  ...context,
});

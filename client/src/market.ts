import {
  baseUnitsToBaseLotsWithMarketParams,
  priceUsdToTicksWithMarketParams,
  ticksToUsdWithMarketParams,
} from "@ellipsis-labs/rise";

import type { Side } from "./math.ts";

/** The subset of Phoenix market metadata RatioFill needs. */
export interface MarketInfo {
  symbol: string;
  assetId: number;
  orderbook: string;
  splineCollection: string;
  tickSize: bigint;
  baseLotsDecimals: number;
  takerFeeMicro: bigint;
}

/**
 * The fields RatioFill reads from one entry of Phoenix's exchange market
 * list (`GET /v1/view/exchange/markets`, also the Rise SDK's market view).
 */
export interface ApiMarket {
  symbol: string;
  assetId: number;
  marketStatus: string;
  marketPubkey: string;
  splinePubkey: string;
  tickSize: number | string;
  baseLotsDecimals: number;
  /** Fraction, e.g. 0.00035 for 3.5 bps. */
  takerFee: number;
}

export const marketInfoFromApi = (market: ApiMarket): MarketInfo => ({
  symbol: market.symbol,
  assetId: market.assetId,
  orderbook: market.marketPubkey,
  splineCollection: market.splinePubkey,
  tickSize: BigInt(market.tickSize),
  baseLotsDecimals: market.baseLotsDecimals,
  takerFeeMicro: BigInt(Math.round(market.takerFee * 1_000_000)),
});

/** One price level from the Phoenix L2 view: [price USD, size in base units]. */
export type L2Level = readonly [number, number];

export interface L2Book {
  bids: readonly L2Level[];
  asks: readonly L2Level[];
}

const params = (market: MarketInfo) => ({
  tickSize: market.tickSize,
  baseLotsDecimals: market.baseLotsDecimals,
});

export const usdToTicks = (market: MarketInfo, priceUsd: number | string): bigint =>
  priceUsdToTicksWithMarketParams(String(priceUsd), params(market), "nearest");

export const ticksToUsd = (market: MarketInfo, ticks: bigint): number =>
  ticksToUsdWithMarketParams(ticks, params(market));

export const unitsToLots = (market: MarketInfo, units: number | string): bigint =>
  baseUnitsToBaseLotsWithMarketParams(String(units), params(market));

/** Mid price in ticks from the best bid and ask. */
export const midPriceTicks = (market: MarketInfo, book: L2Book): bigint => {
  const bestBid = book.bids[0];
  const bestAsk = book.asks[0];
  if (!bestBid || !bestAsk) {
    throw new Error(`${market.symbol} book is one-sided; cannot derive a reference price`);
  }
  return (usdToTicks(market, bestBid[0]) + usdToTicks(market, bestAsk[0])) / 2n;
};

export interface BookFill {
  filledLots: bigint;
  grossQuoteLots: bigint;
}

/**
 * Simulate taking `baseLots` from the opposite side of `book`, stopping at
 * `limitTicks`. Returns what would fill and its pre-fee quote cost.
 */
export const walkBook = (
  market: MarketInfo,
  book: L2Book,
  side: Side,
  baseLots: bigint,
  limitTicks: bigint
): BookFill => {
  const levels = side === "bid" ? book.asks : book.bids;
  let remaining = baseLots;
  let grossQuoteLots = 0n;
  for (const [priceUsd, sizeUnits] of levels) {
    if (remaining === 0n) break;
    const priceTicks = usdToTicks(market, priceUsd);
    const beyondLimit = side === "bid" ? priceTicks > limitTicks : priceTicks < limitTicks;
    if (beyondLimit) break;
    const take = minBig(remaining, unitsToLots(market, sizeUnits));
    grossQuoteLots += take * priceTicks * market.tickSize;
    remaining -= take;
  }
  return { filledLots: baseLots - remaining, grossQuoteLots };
};

const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);

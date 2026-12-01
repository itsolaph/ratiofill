// The LiteSVM run's own fixture markets and books, rebuilt from
// scenarios.json so the ticket can be checked against what happened on chain.

import type { L2Book, MarketInfo } from "@client/market.ts";

import scenarios from "../public/proof/scenarios.json";
import type { ProofDocument } from "../src/proof/data.ts";

export const doc = scenarios as unknown as ProofDocument;

export const fixtureMarket = (symbol: string): MarketInfo => {
  const m = doc.markets[symbol];
  return {
    symbol,
    assetId: m.assetId,
    orderbook: `${symbol}-orderbook`,
    splineCollection: `${symbol}-spline`,
    tickSize: BigInt(m.tickSizeInQuoteLotsPerBaseLot),
    baseLotsDecimals: m.baseLotDecimals,
    takerFeeMicro: BigInt(m.takerFeeMicro),
  };
};

export const fixtureBook = (symbol: string): L2Book => {
  const m = doc.markets[symbol];
  const levels = (side: [string, string][]) => side.map(([price, size]) => [Number(price), Number(size)] as const);
  return { bids: levels(m.bids), asks: levels(m.asks) };
};

export const scenario = (id: string) => {
  const found = doc.scenarios.find((s) => s.id === id);
  if (!found) throw new Error(`scenario ${id} missing from scenarios.json`);
  return found;
};

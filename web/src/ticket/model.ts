// Ticket state -> what the slip shows. Pure: all sizing and quoting is the
// client's (`quotePairFill`), this module only validates input, turns the
// client's errors into directions, and converts lots and ticks for display.

import { ticksToUsd, unitsToLots, type L2Book, type MarketInfo } from "@client/market.ts";
import { decimalToBps, type Side } from "@client/math.ts";
import { quotePairFill, type LegQuote, type PairFillQuote, type PairFillRequest } from "@client/plan.ts";

import { lotsToUnits } from "../format.ts";

export interface TicketState {
  symbolA: string;
  sideA: Side;
  sizeA: string;
  symbolB: string;
  sideB: Side;
  /** Leg B notional per unit of leg A notional, e.g. "1" or "0.5". */
  ratio: string;
  toleranceBps: string;
  slippageBps: string;
}

export type TicketField = "sizeA" | "ratio" | "toleranceBps" | "slippageBps" | "symbolB";

export interface LegView {
  symbol: string;
  side: Side;
  baseLots: bigint;
  /** Size in base units, exact. */
  units: string;
  bestBidUsd?: number;
  bestAskUsd?: number;
  /** Reference price the client sizes against (book mid, in ticks). */
  midUsd: number;
  /** Average fill price the book implies, taker fee included. */
  estAvgUsd?: number;
  /** All-in cash notional of the full fill. */
  estNotionalUsd?: number;
  /** False when the book cannot fill the whole leg inside its limit. */
  fillsCompletely: boolean;
  filledUnits: string;
  limitUsd: number;
}

export type TicketView =
  | { kind: "waiting" }
  | { kind: "invalid"; field: TicketField; message: string }
  | {
      kind: "quote";
      request: PairFillRequest;
      quote: PairFillQuote;
      legA: LegView;
      legB: LegView;
      expectedRatioBps?: bigint;
      expectedSlippageBps?: bigint;
      /** Whether each estimate sits inside its limit; undefined without a full fill. */
      ratioWithin?: boolean;
      slippageWithin?: boolean;
      /** Directed reasons the transaction would revert against this book. */
      problems: string[];
    };

export interface MarketBook {
  market: MarketInfo;
  book: L2Book;
}

const MAX_BPS = 10_000n;

const parseBps = (value: string): bigint | undefined => {
  const text = value.trim();
  if (!/^\d{1,5}$/.test(text)) return undefined;
  const bps = BigInt(text);
  return bps <= MAX_BPS ? bps : undefined;
};

/** Validate the form. Returns the client request or a directed message. */
export const parseTicket = (
  state: TicketState,
  markets: { a: MarketInfo; b: MarketInfo }
): { request: PairFillRequest } | { field: TicketField; message: string } => {
  if (markets.a.assetId === markets.b.assetId) {
    return { field: "symbolB", message: "Pick a different market for leg B. Both legs must trade different markets." };
  }
  const size = state.sizeA.trim();
  if (!/^\d+(\.\d+)?$/.test(size) || Number(size) <= 0) {
    return { field: "sizeA", message: `Enter leg A's size in ${markets.a.symbol}, for example 10.` };
  }
  const minUnits = lotsToUnits(1n, markets.a.baseLotsDecimals);
  const decimals = size.split(".")[1]?.length ?? 0;
  if (decimals > markets.a.baseLotsDecimals) {
    return {
      field: "sizeA",
      message: `${markets.a.symbol} trades in steps of ${minUnits}. Use at most ${markets.a.baseLotsDecimals} decimals.`,
    };
  }
  if (unitsToLots(markets.a, size) <= 0n) {
    return { field: "sizeA", message: `Leg A must be at least ${minUnits} ${markets.a.symbol}.` };
  }
  let targetRatioBps: bigint;
  try {
    targetRatioBps = decimalToBps(state.ratio);
  } catch {
    return { field: "ratio", message: "Enter the hedge ratio as a decimal with up to 4 places, for example 1 or 0.75." };
  }
  if (targetRatioBps <= 0n) {
    return { field: "ratio", message: "The hedge ratio must be above zero." };
  }
  const ratioToleranceBps = parseBps(state.toleranceBps);
  if (ratioToleranceBps === undefined) {
    return { field: "toleranceBps", message: "Enter the ratio tolerance in whole bps, 0 to 10,000." };
  }
  const maxSlippageBps = parseBps(state.slippageBps);
  if (maxSlippageBps === undefined) {
    return { field: "slippageBps", message: "Enter the slippage budget in whole bps, 0 to 10,000." };
  }
  return {
    request: {
      legA: { symbol: markets.a.symbol, side: state.sideA, baseUnits: size },
      legB: { symbol: markets.b.symbol, side: state.sideB },
      targetRatioBps,
      ratioToleranceBps,
      maxSlippageBps,
    },
  };
};

/**
 * USD value of one quote lot. One tick is `tickSize` quote lots per base lot
 * and `ticksToUsd(1)` USD per base unit, with 10^baseLotsDecimals base lots
 * in a unit.
 */
const usdPerQuoteLot = (market: MarketInfo): number =>
  ticksToUsd(market, 1n) / (Number(market.tickSize) * 10 ** market.baseLotsDecimals);

const legView = (leg: LegQuote, book: L2Book): LegView => {
  const { market } = leg;
  const filled = leg.expectedFilledLots;
  const full = filled === leg.baseLots && filled > 0n;
  const quoteUsd = Number(leg.expectedQuoteLots) * usdPerQuoteLot(market);
  const unitsFilled = Number(lotsToUnits(filled, market.baseLotsDecimals).replaceAll(",", ""));
  return {
    symbol: market.symbol,
    side: leg.side,
    baseLots: leg.baseLots,
    units: lotsToUnits(leg.baseLots, market.baseLotsDecimals),
    bestBidUsd: book.bids[0]?.[0],
    bestAskUsd: book.asks[0]?.[0],
    midUsd: ticksToUsd(market, leg.refPriceTicks),
    estAvgUsd: filled > 0n ? quoteUsd / unitsFilled : undefined,
    estNotionalUsd: full ? quoteUsd : undefined,
    fillsCompletely: full,
    filledUnits: lotsToUnits(filled, market.baseLotsDecimals),
    limitUsd: ticksToUsd(market, leg.limitPriceTicks),
  };
};

const problemText = (quote: PairFillQuote, legA: LegView, legB: LegView): string[] => {
  const problems: string[] = [];
  for (const [label, view] of [["A", legA], ["B", legB]] as const) {
    if (!view.fillsCompletely) {
      problems.push(
        `Leg ${label}: the ${view.symbol} book fills ${view.filledUnits} of ${view.units} ${view.symbol} inside the slippage limit. Shrink the size or raise the limit.`
      );
    }
  }
  for (const problem of quote.problems) {
    if (problem.includes("ratio")) {
      problems.push("The hedge ratio would land outside your tolerance. Widen the tolerance or change the ratio.");
    } else if (problem.includes("slippage")) {
      problems.push("Slippage would go over your limit. Raise the limit or trade smaller.");
    }
  }
  return problems;
};

/** Everything the slip shows for one state of the form and the books. */
export const ticketView = (
  state: TicketState,
  books: { a?: MarketBook; b?: MarketBook }
): TicketView => {
  const { a, b } = books;
  if (!a || !b) return { kind: "waiting" };
  const parsed = parseTicket(state, { a: a.market, b: b.market });
  if ("field" in parsed) return { kind: "invalid", field: parsed.field, message: parsed.message };

  for (const { market, book } of [a, b]) {
    if (!book.bids[0] || !book.asks[0]) {
      return {
        kind: "invalid",
        field: market === a.market ? "sizeA" : "symbolB",
        message: `The ${market.symbol} book is one-sided right now, so there is no mid to size against. Pick another market.`,
      };
    }
  }
  let quote: PairFillQuote;
  try {
    quote = quotePairFill(parsed.request, books as { a: MarketBook; b: MarketBook });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (text.includes("rounds to zero")) {
      return {
        kind: "invalid",
        field: "sizeA",
        message: `Leg B rounds to zero ${b.market.symbol} lots. Increase leg A's size or the hedge ratio.`,
      };
    }
    return { kind: "invalid", field: "sizeA", message: `The quote failed: ${text}.` };
  }
  const legA = legView(quote.legA, a.book);
  const legB = legView(quote.legB, b.book);
  const full = quote.expectedRatioBps !== undefined;
  return {
    kind: "quote",
    request: parsed.request,
    quote,
    legA,
    legB,
    expectedRatioBps: quote.expectedRatioBps,
    expectedSlippageBps: quote.expectedSlippageBps,
    ratioWithin: full ? !quote.problems.some((p) => p.includes("ratio")) : undefined,
    slippageWithin: full ? !quote.problems.some((p) => p.includes("slippage")) : undefined,
    problems: problemText(quote, legA, legB),
  };
};

// ------------------------------------------------------------ the form

/** What the page's form holds. Leg B's side is never asked: it is A's opposite. */
export interface TicketForm {
  symbolA: string;
  sideA: Side;
  sizeA: string;
  symbolB: string;
  ratio: string;
  /** Percent strings as typed or picked, e.g. "0.5". */
  tolerancePct: string;
  slippagePct: string;
}

export const oppositeSide = (side: Side): Side => (side === "bid" ? "ask" : "bid");

/**
 * A percentage with at most two decimals as whole bps ("0.5" -> "50"), or
 * undefined. String math only: 0.29 * 100 is not 29 in floating point.
 */
export const percentToBps = (text: string): string | undefined => {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return undefined;
  const value = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  return value <= MAX_BPS ? value.toString() : undefined;
};

/** The form's view: percent limits become bps, leg B takes the opposite side. */
export const formView = (form: TicketForm, books: { a?: MarketBook; b?: MarketBook }): TicketView => {
  if (!books.a || !books.b) return { kind: "waiting" };
  const slippageBps = percentToBps(form.slippagePct);
  if (slippageBps === undefined) {
    return {
      kind: "invalid",
      field: "slippageBps",
      message: "Enter the slippage limit as a percentage from 0 to 100 with up to 2 decimals, for example 0.5.",
    };
  }
  const toleranceBps = percentToBps(form.tolerancePct);
  if (toleranceBps === undefined) {
    return {
      kind: "invalid",
      field: "toleranceBps",
      message: "Enter the ratio tolerance as a percentage from 0 to 100 with up to 2 decimals, for example 1.",
    };
  }
  return ticketView(
    {
      symbolA: form.symbolA,
      sideA: form.sideA,
      sizeA: form.sizeA,
      symbolB: form.symbolB,
      sideB: oppositeSide(form.sideA),
      ratio: form.ratio,
      toleranceBps,
      slippageBps,
    },
    books
  );
};

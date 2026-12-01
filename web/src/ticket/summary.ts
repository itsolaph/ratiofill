// The order summary in plain words, built from the same view the form
// shows. Pure, so the sentence a visitor reads is unit-tested.

import type { Side } from "@client/math.ts";

import { percent, ratioBand, ratioText } from "../format.ts";
import type { TicketView } from "./model.ts";

export const perpName = (symbol: string): string => `${symbol}-PERP`;

const verb = (side: Side): string => (side === "bid" ? "buy" : "sell");
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export interface OrderSummary {
  /** One or two sentences for the summary card. */
  sentence: string;
  /** One line for the mobile bar. */
  short: string;
}

export const orderSummary = (view: TicketView): OrderSummary => {
  if (view.kind === "waiting") {
    return { sentence: "Loading live prices from Phoenix.", short: "Loading live prices" };
  }
  if (view.kind === "invalid") {
    return { sentence: "Fix the highlighted field to see your order.", short: "Fix the highlighted field" };
  }
  const { legA, legB, request } = view;
  const first = `${verb(legA.side)} ${legA.units} ${perpName(legA.symbol)}`;
  const second = `${verb(legB.side)} ${legB.units} ${perpName(legB.symbol)}`;
  const sentence =
    `You ${first} and ${second} in one transaction. ` +
    `If either leg can't fill within ${percent(request.maxSlippageBps)} slippage, nothing happens. ` +
    `The same goes if the hedge ratio you get lands outside ${ratioBand(request.targetRatioBps, request.ratioToleranceBps)}.`;
  return {
    sentence,
    short: `${capital(verb(legA.side))} ${legA.units} ${legA.symbol}, ${verb(legB.side)} ${legB.units} ${legB.symbol}`,
  };
};

/**
 * Why leg B has the size it has: "0.0121 BTC ≈ same dollar value as 10 SOL",
 * or a share of it when the hedge ratio is not 1.
 */
export const legBReason = (view: TicketView): string => {
  if (view.kind !== "quote") return "";
  const { legA, legB, request } = view;
  const a = `${legA.units} ${legA.symbol}`;
  const b = `${legB.units} ${legB.symbol}`;
  if (request.targetRatioBps === 10_000n) return `${b} ≈ same dollar value as ${a} at mid prices`;
  return `${b} ≈ ${ratioText(request.targetRatioBps)} × the dollar value of ${a} at mid prices`;
};

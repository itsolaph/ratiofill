// "Why atomic": the legging-risk story told with the naive and the atomic
// revert scenarios from scenarios.json. Every figure is interpolated.

import { h } from "../dom.ts";
import { signedUnits, usd } from "../format.ts";
import { fillNotionalUsd, intendedLegs, markets, units, type ProofDocument } from "./data.ts";

const strong = (text: string) => h("strong", {}, text);

export const renderWhyAtomic = (doc: ProofDocument): HTMLElement[] => {
  const naive = doc.scenarios.find((s) => s.id === "naive_two_tx");
  const atomic = doc.scenarios.find((s) => s.id === "leg_b_unfillable");
  if (!naive || !atomic) return [];
  const [legA, legB] = intendedLegs(naive);
  const fillA = naive.transactions[0]?.phoenixFills[0];
  const failure = naive.transactions[1]?.error?.name;
  if (!legA || !legB || !fillA || !failure) return [];

  const decimalsA = doc.markets[legA.market].baseLotDecimals;
  const nakedLots = naive.positionsAfter[legA.market];
  const nakedUnits = Number(units(doc, legA.market, Math.abs(nakedLots)).replaceAll(",", ""));
  const after = (market: string) =>
    signedUnits(atomic.positionsAfter[market], doc.markets[market].baseLotDecimals, market);

  return [
    h(
      "p",
      {},
      "A pair is two orders. Send them as two transactions and the first can land while the second fails. In the naive run on the proof board, leg A went ",
      strong(`${legA.side === "bid" ? "long" : "short"} ${units(doc, fillA.market, fillA.baseLots)} ${fillA.market}`),
      ` for ${usd(fillNotionalUsd(doc, fillA))} and landed. Leg B, a ${legB.side === "bid" ? "long" : "short"} of ${units(doc, legB.market, legB.numBaseLots)} ${legB.market}, then failed with `,
      h("code", {}, failure),
      ". The trader ended the run at ",
      strong(signedUnits(nakedLots, decimalsA, legA.market)),
      ` with nothing against it, so every $1 move in ${legA.market} is ${usd(nakedUnits)} of unhedged profit or loss.`
    ),
    h(
      "p",
      {},
      "Through RatioFill the same pair ends differently. Phoenix filled leg A inside the instruction, leg B failed, and the revert took leg A with it. Positions afterwards: ",
      strong(markets(atomic).map(after).join(" and ")),
      ". The cost of the miss is a transaction fee, not an open position."
    ),
  ];
};

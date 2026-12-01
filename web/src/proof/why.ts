// The comparison strip under "How it works": the same pair sent as two
// separate orders versus through RatioFill. Every figure comes from the
// naive and the leg-B-unfillable runs in scenarios.json.

import { outcomeBadge } from "../badge.ts";
import { h } from "../dom.ts";
import { signedUnits, usd } from "../format.ts";
import { fillNotionalUsd, intendedLegs, markets, units, type ProofDocument } from "./data.ts";
import { errorWords, outcomeWords } from "./render.ts";

const verb = (side: "bid" | "ask") => (side === "bid" ? "Buy" : "Sell");

export const renderComparison = (doc: ProofDocument): HTMLElement[] => {
  const naive = doc.scenarios.find((s) => s.id === "naive_two_tx");
  const atomic = doc.scenarios.find((s) => s.id === "leg_b_unfillable");
  if (!naive || !atomic) return [];
  const [legA, legB] = intendedLegs(naive);
  const fillA = naive.transactions[0]?.phoenixFills[0];
  const error = naive.transactions[1]?.error;
  if (!legA || !legB || !fillA || !error) return [];

  const nakedLots = naive.positionsAfter[legA.market];
  const decimalsA = doc.markets[legA.market].baseLotDecimals;
  const nakedUnits = Number(units(doc, legA.market, Math.abs(nakedLots)).replaceAll(",", ""));
  const orderA = `${verb(legA.side)} ${units(doc, legA.market, legA.numBaseLots)} ${legA.market}`;
  const orderB = `${verb(legB.side)} ${units(doc, legB.market, legB.numBaseLots)} ${legB.market}`;
  const after = markets(atomic)
    .map((market) => signedUnits(atomic.positionsAfter[market], doc.markets[market].baseLotDecimals, market))
    .join(" and ");

  const naivePanel = h(
    "div",
    { class: "compare-side compare-naive" },
    h("h3", {}, "Two separate orders"),
    h(
      "ol",
      { class: "compare-steps" },
      h("li", {}, h("strong", {}, `Order 1: ${orderA}.`), ` Filled for ${usd(fillNotionalUsd(doc, fillA))}.`),
      h(
        "li",
        {},
        h("strong", {}, `Order 2: ${orderB}.`),
        ` Failed: ${errorWords(error)}. `,
        h("code", { class: "raw" }, error.name)
      )
    ),
    outcomeBadge("exposed", outcomeWords(naive)),
    h(
      "p",
      { class: "compare-result" },
      "You're left holding ",
      h("strong", { "data-naked": "" }, signedUnits(nakedLots, decimalsA, legA.market)),
      ` with nothing against it. Every $1 move in ${legA.market} is ${usd(nakedUnits)} of unhedged profit or loss.`
    )
  );

  const atomicPanel = h(
    "div",
    { class: "compare-side compare-atomic" },
    h("h3", {}, "RatioFill"),
    h(
      "ol",
      { class: "compare-steps" },
      h("li", {}, h("strong", {}, `One transaction: ${orderA} and ${orderB.charAt(0).toLowerCase()}${orderB.slice(1)}.`)),
      h("li", {}, `Leg B can't fill, so leg A is undone in the same transaction.`)
    ),
    outcomeBadge("cancelled"),
    h("p", { class: "compare-result" }, "Positions after: ", h("strong", {}, after), ". The miss costs a network fee, not an open position.")
  );

  return [
    naivePanel,
    atomicPanel,
    h("p", { class: "compare-note" }, "Figures from the recorded test runs further down the page."),
  ];
};

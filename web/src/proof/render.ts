// Proof board: one filled-in ticket stub per LiteSVM scenario. Successes are
// stamped Filled across both copies, reverts are stamped Void across both,
// and the naive two-transaction run is a torn slip whose white copy alone
// carries a stamp: the naked leg.

import { h } from "../dom.ts";
import { bpsAsRatio, integer, signedUnits, usd } from "../format.ts";
import { createStamp } from "../stamp.ts";
import {
  errorLogLine,
  fillAverageUsd,
  instructionUnits,
  intendedLegs,
  markets,
  stubKind,
  ticksUsd,
  units,
  type ProofDocument,
  type ProofFill,
  type ProofLegParams,
  type ProofScenario,
  type ProofTransaction,
} from "./data.ts";

const sideWord = (side: "bid" | "ask") => (side === "bid" ? "Long" : "Short");

const legLine = (doc: ProofDocument, leg: ProofLegParams) =>
  `${sideWord(leg.side)} ${units(doc, leg.market, leg.numBaseLots)} ${leg.market}`;

const limitLine = (doc: ProofDocument, leg: ProofLegParams) =>
  `${leg.side === "bid" ? "Pay at most" : "Sell no lower than"} ${usd(ticksUsd(doc, leg.market, leg.limitPriceInTicks))}`;

const copy = (doc: ProofDocument, leg: ProofLegParams, label: string, tone: "white" | "canary", note?: string) =>
  h(
    "div",
    { class: `stub-copy stub-${tone}` },
    h("span", { class: "stub-label" }, label),
    h("span", { class: "typed" }, legLine(doc, leg)),
    h("span", { class: "typed typed-quiet" }, limitLine(doc, leg)),
    note ? h("span", { class: "typed failed-note" }, note) : null
  );

const fillSentence = (doc: ProofDocument, fill: ProofFill): string =>
  `${units(doc, fill.market, fill.baseLots)} ${fill.market} at ${usd(fillAverageUsd(doc, fill))}`;

const resultText = (tx: ProofTransaction): string => {
  if (tx.success || !tx.error) return "Landed";
  const code = tx.error.codeHex ?? (tx.error.code !== undefined ? String(tx.error.code) : undefined);
  const from = tx.error.source === "phoenix" ? "Phoenix" : tx.error.source === "ratiofill" ? "RatioFill" : "the runtime";
  return `Reverted by ${from}: ${tx.error.name}${code ? ` (${code})` : ""}`;
};

const fillsText = (doc: ProofDocument, tx: ProofTransaction): string => {
  if (tx.phoenixFills.length === 0) return "Nothing filled.";
  const parts = tx.phoenixFills.map((fill) => `leg ${fill.leg} ${fillSentence(doc, fill)}`);
  const joined = parts.join(", then ");
  if (tx.success) {
    const ratio = tx.fillLog?.ratio_bps;
    const ratioText = typeof ratio === "number" ? `, executed ratio ${bpsAsRatio(ratio)}` : "";
    return `Filled ${joined}, fee included${ratioText}.`;
  }
  return `Inside the transaction Phoenix filled ${joined}. The revert undid ${parts.length > 1 ? "both" : "it"}.`;
};

const positionsTable = (doc: ProofDocument, scenario: ProofScenario) =>
  h(
    "table",
    { class: "positions" },
    h("caption", {}, "Trader positions, read back from the Phoenix trader account"),
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Market"), h("th", { scope: "col" }, "Before"), h("th", { scope: "col" }, "After"))),
    h(
      "tbody",
      {},
      ...markets(scenario).map((market) =>
        h(
          "tr",
          {},
          h("th", { scope: "row" }, market),
          h("td", {}, signedUnits(scenario.positionsBefore[market], doc.markets[market].baseLotDecimals, market)),
          h("td", {}, signedUnits(scenario.positionsAfter[market], doc.markets[market].baseLotDecimals, market))
        )
      )
    )
  );

const logDetails = (tx: ProofTransaction, label: string) =>
  h(
    "details",
    { class: "log" },
    h("summary", {}, `${label} program log, ${tx.logs.length} lines`),
    h("pre", {}, h("code", {}, tx.logs.join("\n")))
  );

const txFacts = (doc: ProofDocument, tx: ProofTransaction, heading?: string) => {
  const said = errorLogLine(tx);
  return h(
    "div",
    { class: "tx" },
    heading ? h("h4", {}, heading) : null,
    h(
      "dl",
      { class: "figures" },
      h("div", {}, h("dt", {}, "Result"), h("dd", { "data-result": "" }, resultText(tx))),
      h("div", {}, h("dt", {}, "Compute"), h("dd", { "data-cu": "" }, `${integer(instructionUnits(tx))} CU`)),
      h("div", {}, h("dt", {}, "Fills"), h("dd", {}, fillsText(doc, tx))),
      said ? h("div", {}, h("dt", {}, "Log says"), h("dd", { class: "said" }, said)) : null
    ),
    logDetails(tx, heading ? `${heading}:` : "Full")
  );
};

const slip = (doc: ProofDocument, scenario: ProofScenario) => {
  const kind = stubKind(scenario);
  const legs = intendedLegs(scenario);
  const [legA, legB] = legs;
  if (kind === "torn") {
    const failure = scenario.transactions[1]?.error?.name ?? "Failed";
    return h(
      "div",
      { class: "stub-slip is-torn" },
      h("div", { class: "stub-top" }, copy(doc, legA, "Leg A, sent alone", "white"), createStamp("Filled", "leg A landed in its own transaction")),
      h("div", { class: "stub-tornoff" }, copy(doc, legB, "Leg B, sent alone", "canary", `Not filled: ${failure}`))
    );
  }
  const word = kind === "filled" ? "Filled" : "Void";
  return h(
    "div",
    { class: `stub-slip is-${kind}` },
    copy(doc, legA, "Leg A", "white"),
    h("div", { class: "perf", "aria-hidden": "true" }),
    copy(doc, legB, "Leg B", "canary"),
    createStamp(word, kind === "filled" ? "both legs filled" : "both legs reverted")
  );
};

export const renderStub = (doc: ProofDocument, scenario: ProofScenario): HTMLElement => {
  const kind = stubKind(scenario);
  const txs =
    kind === "torn"
      ? scenario.transactions.map((tx, i) =>
          txFacts(doc, tx, i === 0 ? "Transaction 1, leg A" : `Transaction ${i + 1}, leg B`)
        )
      : scenario.transactions.map((tx) => txFacts(doc, tx));
  return h(
    "article",
    { class: `stub stub-${kind}`, id: `proof-${scenario.id}`, "data-kind": kind },
    slip(doc, scenario),
    h(
      "div",
      { class: "stub-facts" },
      h("h3", {}, scenario.name),
      h("p", { class: "stub-summary" }, scenario.summary),
      positionsTable(doc, scenario),
      ...txs
    )
  );
};

const short = (value: string, keep = 6) => `${value.slice(0, keep)}…${value.slice(-4)}`;

export const renderProvenance = (doc: ProofDocument): HTMLElement => {
  const p = doc.provenance;
  const runAt = p.runAt.replace("T", " ").replace("Z", " UTC");
  return h(
    "p",
    { class: "provenance" },
    `Generated ${runAt} by `,
    h("code", {}, "tests/export_proof.rs"),
    ` in LiteSVM, on the ${p.fixture}. Phoenix program `,
    h("code", { title: p.phoenixProgramId }, p.phoenixProgramId),
    p.phoenixBpfSource
      ? `, the BPF deployed on mainnet as fetched from ${p.phoenixBpfSource}${p.phoenixBpfFetchedAt ? ` on ${p.phoenixBpfFetchedAt.slice(0, 10)}` : ""}, sha256 `
      : ", BPF sha256 ",
    h("code", { class: "hash" }, p.phoenixBpfSha256),
    `. Rise SDK ${p.riseCrate.replace("phoenix-rise-litesvm-test ", "")}, rise-public rev `,
    h("code", { title: p.riseRev }, short(p.riseRev, 8)),
    ". RatioFill program ",
    h("code", { title: p.ratiofillProgramId }, short(p.ratiofillProgramId)),
    "."
  );
};

/** Fill `list` with stubs and `provenance` with the data line. */
export const renderProofBoard = (
  doc: ProofDocument,
  targets: { list: HTMLElement; provenance: HTMLElement }
): void => {
  targets.list.replaceChildren(...doc.scenarios.map((scenario) => renderStub(doc, scenario)));
  targets.provenance.replaceChildren(renderProvenance(doc));
};

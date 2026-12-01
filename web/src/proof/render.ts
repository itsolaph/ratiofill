// Test results: one row per recorded LiteSVM run. Each row says in plain
// words what was tried, what happened (an outcome badge), what positions it
// left and why. The row opens to the recorded detail: positions before and
// after, compute units, fills and the program log.

import { outcomeBadge, OUTCOME_WORDS, type Outcome } from "../badge.ts";
import { h } from "../dom.ts";
import { integer, percent, ratioBand, ratioText, signedUnits, usd } from "../format.ts";
import {
  errorLogLine,
  fillAverageUsd,
  instructionUnits,
  intendedLegs,
  keptLegs,
  markets,
  outcomeOf,
  positionsChanged,
  units,
  type ProofDocument,
  type ProofError,
  type ProofFill,
  type ProofScenario,
  type ProofTransaction,
} from "./data.ts";

/** Plain names for the recorded scenarios; the file's own name otherwise. */
const PLAIN_NAMES: Record<string, string> = {
  atomic_fill: "Both legs can fill",
  leg_b_unfillable: "Leg B can't fill",
  naive_two_tx: "Two separate orders",
  ratio_out_of_tolerance: "Ratio drifts too far",
  slippage_over_budget: "Price slips past the limit",
};

export const plainName = (scenario: ProofScenario): string => PLAIN_NAMES[scenario.id] ?? scenario.name;

/** Error names in plain words; the raw name is always shown next to it. */
const ERROR_WORDS: Record<string, string> = {
  OrderIocMinimumNotMet: "Phoenix couldn't fill the minimum size",
  RatioOutOfTolerance: "the hedge ratio landed outside the tolerance",
  SlippageExceeded: "slippage went over the limit",
};

export const errorWords = (error: ProofError): string => ERROR_WORDS[error.name] ?? error.name;

const failedTx = (scenario: ProofScenario) => scenario.transactions.find((tx) => !tx.success);

/** Legs the transaction asked for that Phoenix did not fill. */
const unfilledLegs = (scenario: ProofScenario, tx: ProofTransaction): string[] => {
  // A pair instruction asks for both legs; a lone Phoenix order is the leg
  // at its position among the scenario's intended legs.
  const letters = intendedLegs(scenario).map((_, i) => String.fromCharCode(65 + i));
  const asked = tx.instruction.params.legA ? ["A", "B"] : [letters[scenario.transactions.indexOf(tx)] ?? "?"];
  const filled = new Set<string>(tx.phoenixFills.map((fill) => fill.leg));
  return asked.filter((leg) => !filled.has(leg));
};

const messageNumber = (tx: ProofTransaction, pattern: RegExp): number | undefined => {
  const match = pattern.exec(tx.ratiofillMessages.join("\n"));
  return match ? Number(match[1]) : undefined;
};

/** One line, plain English, every number from the run. */
export const reasonOf = (scenario: ProofScenario): string => {
  const outcome = outcomeOf(scenario);
  const tx = failedTx(scenario);
  if (outcome === "filled" || !tx?.error) {
    const ratio = scenario.transactions[0]?.fillLog?.ratio_bps;
    const target = scenario.transactions[0]?.instruction.params.targetRatioBps;
    return typeof ratio === "number" && typeof target === "number"
      ? `Both legs filled inside the limits, at a hedge ratio of ${ratioText(ratio)} against a target of ${ratioText(target)}.`
      : "Both legs filled inside the limits.";
  }
  if (outcome === "exposed") {
    const kept = keptLegs(scenario);
    const failed = unfilledLegs(scenario, tx);
    return `Leg ${kept.join(" and ")} filled in its own transaction. Leg ${failed.join(" and ")} then failed because ${errorWords(tx.error)}, and nothing undid leg ${kept.join(" and ")}.`;
  }
  const params = tx.instruction.params;
  if (tx.error.name === "RatioOutOfTolerance") {
    const got = messageNumber(tx, /ratio (\d+) bps/);
    const target = params.targetRatioBps;
    const tolerance = params.ratioToleranceBps;
    if (got !== undefined && target !== undefined && tolerance !== undefined) {
      return `Both legs filled at a hedge ratio of ${ratioText(got)}, outside the ${ratioBand(target, tolerance)} asked for, so both were undone.`;
    }
  }
  if (tx.error.name === "SlippageExceeded") {
    const got = messageNumber(tx, /combined slippage (\d+) bps/);
    const limit = params.maxCombinedSlippageBps;
    if (got !== undefined && limit !== undefined) {
      return `Both legs filled, but slippage came to ${percent(got)}, over the ${percent(limit)} limit, so both were undone.`;
    }
  }
  if (tx.error.source === "phoenix") {
    const failed = unfilledLegs(scenario, tx);
    const filled = [...new Set(tx.phoenixFills.map((fill) => fill.leg))];
    const sentence = `${capital(errorWords(tx.error))} on leg ${failed.join(" and ") || "?"}`;
    return filled.length > 0
      ? `${sentence}, so leg ${filled.join(" and ")} was undone too.`
      : `${sentence}, so nothing changed.`;
  }
  return `${capital(errorWords(tx.error))}, so both legs were undone.`;
};

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "+10 SOL, −0.015 BTC", or "No change" when the run left positions as they were. */
export const positionsAfterText = (doc: ProofDocument, scenario: ProofScenario): string => {
  if (!positionsChanged(scenario)) return "No change";
  return markets(scenario)
    .map((market) =>
      signedUnits(
        (scenario.positionsAfter[market] ?? 0) - (scenario.positionsBefore[market] ?? 0),
        doc.markets[market].baseLotDecimals,
        market
      )
    )
    .join(", ");
};

export const outcomeWords = (scenario: ProofScenario): string => {
  const outcome = outcomeOf(scenario);
  if (outcome !== "exposed") return OUTCOME_WORDS[outcome];
  return `Only leg ${keptLegs(scenario).join(" and ")} filled, left exposed`;
};

// -------------------------------------------------------------- detail

const verbPast = (side: "bid" | "ask") => (side === "bid" ? "bought" : "sold");

const fillText = (doc: ProofDocument, fill: ProofFill): string =>
  `leg ${fill.leg} ${verbPast(fill.side)} ${units(doc, fill.market, fill.baseLots)} ${fill.market} at ${usd(fillAverageUsd(doc, fill))} on average, fee included`;

const fillsText = (doc: ProofDocument, tx: ProofTransaction): string => {
  if (tx.phoenixFills.length === 0) return "Nothing filled.";
  const parts = tx.phoenixFills.map((fill) => fillText(doc, fill));
  if (tx.success) return `${capital(parts.join("; "))}.`;
  return `Inside the transaction, ${parts.join("; then ")}. The failed transaction undid ${parts.length > 1 ? "both" : "it"}.`;
};

const positionsTable = (doc: ProofDocument, scenario: ProofScenario) =>
  h(
    "table",
    { class: "positions" },
    h("caption", {}, "Positions, read back from the Phoenix trader account"),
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

const txDetail = (doc: ProofDocument, tx: ProofTransaction, heading?: string) => {
  const said = errorLogLine(tx);
  return h(
    "div",
    { class: "tx" },
    heading ? h("h4", {}, heading) : null,
    h(
      "dl",
      { class: "facts" },
      h(
        "div",
        {},
        h("dt", {}, "Result"),
        h("dd", {}, tx.success ? "Landed" : `Failed: ${errorWords(tx.error!)} `, tx.error ? h("code", { class: "raw" }, tx.error.name) : null)
      ),
      h("div", {}, h("dt", {}, "Fills"), h("dd", {}, fillsText(doc, tx))),
      h("div", {}, h("dt", {}, "Compute used"), h("dd", { "data-cu": "" }, `${integer(instructionUnits(tx))} CU`)),
      said ? h("div", {}, h("dt", {}, "Program said"), h("dd", { class: "said" }, said)) : null
    ),
    h(
      "details",
      { class: "log" },
      h("summary", {}, `Program log, ${tx.logs.length} lines`),
      h("pre", {}, h("code", {}, tx.logs.join("\n")))
    )
  );
};

const cell = (name: string, label: string, ...content: (Node | string)[]) =>
  h("span", { class: `cell cell-${name}` }, h("span", { class: "cell-label" }, `${label}: `), ...content);

export const renderResult = (doc: ProofDocument, scenario: ProofScenario): HTMLElement => {
  const outcome: Outcome = outcomeOf(scenario);
  const tx = failedTx(scenario);
  const several = scenario.transactions.length > 1;
  return h(
    "details",
    { class: `result result-${outcome}`, id: `result-${scenario.id}`, "data-outcome": outcome },
    h(
      "summary",
      { class: "result-row" },
      cell("case", "Case", h("span", { class: "case-name" }, plainName(scenario))),
      cell("outcome", "Outcome", outcomeBadge(outcome, outcomeWords(scenario))),
      cell(
        "positions",
        "Positions after",
        h(
          "span",
          { "data-positions": "" },
          // One unbreakable span per market, so "−0.015 BTC" never splits.
          ...positionsAfterText(doc, scenario)
            .split(", ")
            .flatMap((part, i) => (i === 0 ? [h("span", { class: "position" }, part)] : [", ", h("span", { class: "position" }, part)]))
        )
      ),
      cell(
        "reason",
        "Why",
        h("span", { class: "reason" }, reasonOf(scenario)),
        ...(tx?.error ? [" ", h("code", { class: "raw" }, tx.error.name)] : [])
      )
    ),
    h(
      "div",
      { class: "result-detail" },
      positionsTable(doc, scenario),
      ...scenario.transactions.map((t, i) =>
        txDetail(doc, t, several ? `Transaction ${i + 1}: ${t.success ? "landed" : "failed"}` : undefined)
      ),
      h(
        "p",
        { class: "helper" },
        "CU (compute units) is Solana's measure of the work a transaction does. One transaction can use at most 1.4 million."
      )
    )
  );
};

const short = (value: string, keep = 6) => `${value.slice(0, keep)}…${value.slice(-4)}`;

export const renderProvenance = (doc: ProofDocument): HTMLElement => {
  const p = doc.provenance;
  const runAt = p.runAt.replace("T", " ").replace(/\.\d+Z$|Z$/, " UTC");
  return h(
    "p",
    { class: "provenance" },
    `Recorded ${runAt} by `,
    h("code", {}, "tests/export_proof.rs"),
    ` in LiteSVM, on the ${p.fixture}. Phoenix program `,
    h("code", { title: p.phoenixProgramId }, p.phoenixProgramId),
    p.phoenixBpfSource
      ? `, the build deployed on mainnet as fetched from ${p.phoenixBpfSource}${p.phoenixBpfFetchedAt ? ` on ${p.phoenixBpfFetchedAt.slice(0, 10)}` : ""}, BPF sha256 `
      : ", BPF sha256 ",
    h("code", { class: "hash" }, p.phoenixBpfSha256),
    `. Rise SDK ${p.riseCrate.replace("phoenix-rise-litesvm-test ", "")}, rise-public rev `,
    h("code", { title: p.riseRev }, short(p.riseRev, 8)),
    ". RatioFill program ",
    h("code", { title: p.ratiofillProgramId }, short(p.ratiofillProgramId)),
    "."
  );
};

/** Fill `list` with one row per run and `provenance` with the data line. */
export const renderResults = (doc: ProofDocument, targets: { list: HTMLElement; provenance: HTMLElement }): void => {
  const head = h(
    "div",
    { class: "results-head", "aria-hidden": "true" },
    h("span", {}, "Case"),
    h("span", {}, "Outcome"),
    h("span", {}, "Positions after"),
    h("span", {}, "Why")
  );
  targets.list.replaceChildren(head, ...doc.scenarios.map((scenario) => renderResult(doc, scenario)));
  targets.provenance.replaceChildren(renderProvenance(doc));
};

// Types for web/public/proof/scenarios.json (written by
// programs/ratiofill/tests/export_proof.rs) and the few derived figures the
// page shows. Derivations are unit conversions only; every input is a value
// the LiteSVM run recorded.

import { lotsToUnits } from "../format.ts";

export type Positions = Record<string, number>;

export interface ProofMarket {
  assetId: number;
  baseLotDecimals: number;
  tickSizeInQuoteLotsPerBaseLot: number;
  quoteDecimals: number;
  takerFeeMicro: number;
  bids: [string, string][];
  asks: [string, string][];
}

export interface ProofLegParams {
  market: string;
  side: "bid" | "ask";
  numBaseLots: number;
  limitPriceInTicks: number;
  minBaseLotsToFill: number;
}

export interface ProofInstruction {
  program: "ratiofill" | "phoenix";
  programId: string;
  name: string;
  accounts: number;
  dataHex: string;
  params: Record<string, unknown> & Partial<{
    legA: ProofLegParams;
    legB: ProofLegParams;
    targetRatioBps: number;
    ratioToleranceBps: number;
    maxCombinedSlippageBps: number;
  }> & Partial<ProofLegParams>;
}

export interface ProofError {
  source: "ratiofill" | "phoenix" | "runtime";
  name: string;
  code?: number;
  codeHex?: string;
  instructionIndex?: number;
}

export interface ProofFill {
  leg: "A" | "B";
  market: string;
  side: "bid" | "ask";
  baseLots: number;
  quoteLots: number;
  persisted: boolean;
}

export interface ProofTransaction {
  label: string;
  instruction: ProofInstruction;
  success: boolean;
  error: ProofError | null;
  computeUnits: { transaction: number; instruction: number | null };
  phoenixFills: ProofFill[];
  fillLog: null | Record<string, number | { baseLots: number; avgPriceTicks: number }>;
  ratiofillMessages: string[];
  logs: string[];
  positionsAfter: Positions;
}

export interface ProofScenario {
  id: string;
  name: string;
  summary: string;
  positionsBefore: Positions;
  positionsAfter: Positions;
  transactions: ProofTransaction[];
}

export interface ProofProvenance {
  fixture: string;
  phoenixProgramId: string;
  phoenixBpfSha256: string;
  phoenixBpfBytes: number;
  phoenixBpfSource: string | null;
  phoenixBpfFetchedAt: string | null;
  ratiofillProgramId: string;
  ratiofillSoSha256: string;
  riseCrate: string;
  riseRev: string;
  runAt: string;
}

export interface ProofDocument {
  provenance: ProofProvenance;
  markets: Record<string, ProofMarket>;
  scenarios: ProofScenario[];
}

/** How a scenario is drawn: one stamp across both copies, or a torn slip. */
export type StubKind = "filled" | "void" | "torn";

export const stubKind = (scenario: ProofScenario): StubKind => {
  if (scenario.transactions.length > 1) return "torn";
  return scenario.transactions[0]?.success ? "filled" : "void";
};

export const units = (doc: ProofDocument, market: string, lots: number): string =>
  lotsToUnits(BigInt(lots), doc.markets[market].baseLotDecimals);

/** Cash amount of a fill in USD (quote lots are 10^-quoteDecimals USD). */
export const fillNotionalUsd = (doc: ProofDocument, fill: ProofFill): number =>
  fill.quoteLots / 10 ** doc.markets[fill.market].quoteDecimals;

/** All-in average price per base unit of a fill, in USD. */
export const fillAverageUsd = (doc: ProofDocument, fill: ProofFill): number => {
  const unitsFilled = fill.baseLots / 10 ** doc.markets[fill.market].baseLotDecimals;
  return fillNotionalUsd(doc, fill) / unitsFilled;
};

/** A tick price in USD per base unit. */
export const ticksUsd = (doc: ProofDocument, market: string, ticks: number): number => {
  const m = doc.markets[market];
  return ticks * m.tickSizeInQuoteLotsPerBaseLot * 10 ** (m.baseLotDecimals - m.quoteDecimals);
};

/** Markets in leg order (A first), then any others the run recorded. */
export const markets = (scenario: ProofScenario): string[] => {
  const ordered = intendedLegs(scenario).map((leg) => leg.market);
  return [...new Set([...ordered, ...Object.keys(scenario.positionsBefore)])];
};

/** The scenario's top-level instruction CU (ours, or the last Phoenix one). */
export const instructionUnits = (tx: ProofTransaction): number =>
  tx.computeUnits.instruction ?? tx.computeUnits.transaction;

/** The log line Phoenix or our program wrote for the error, if any. */
export const errorLogLine = (tx: ProofTransaction): string | undefined => {
  if (!tx.error) return undefined;
  if (tx.error.source === "ratiofill") return tx.ratiofillMessages.at(-1);
  const prefix = `Program log: ${tx.error.name}: `;
  return tx.logs.find((line) => line.startsWith(prefix))?.slice("Program log: ".length);
};

/** The legs a scenario intended to trade, in order. */
export const intendedLegs = (scenario: ProofScenario): ProofLegParams[] => {
  const legs: ProofLegParams[] = [];
  for (const tx of scenario.transactions) {
    const p = tx.instruction.params;
    if (p.legA && p.legB) legs.push(p.legA, p.legB);
    else if (p.market && p.side) legs.push(p as unknown as ProofLegParams);
  }
  return legs;
};

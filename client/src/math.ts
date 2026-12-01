// Integer math shared by quoting and by the on-chain invariants. Each check
// here mirrors programs/ratiofill/src/math.rs exactly, so a quote that passes
// locally passes on-chain at the same fill prices.

export const BPS = 10_000n;

export type Side = "bid" | "ask";

/** Quote lots for `baseLots` at `priceTicks`. */
export const notionalQuoteLots = (
  baseLots: bigint,
  priceTicks: bigint,
  tickSize: bigint
): bigint => baseLots * priceTicks * tickSize;

/** Executed notional ratio `notionalB / notionalA` in bps, rounded down. */
export const ratioBps = (notionalA: bigint, notionalB: bigint): bigint => {
  if (notionalA <= 0n) throw new Error("leg A notional must be positive");
  return (notionalB * BPS) / notionalA;
};

/** `|notionalB / notionalA * 10_000 - target| <= tolerance`, exactly. */
export const ratioWithinTolerance = (
  notionalA: bigint,
  notionalB: bigint,
  targetRatioBps: bigint,
  ratioToleranceBps: bigint
): boolean =>
  abs(notionalB * BPS - notionalA * targetRatioBps) <= notionalA * ratioToleranceBps;

/** Cost versus the reference notional; positive means worse than reference. */
export const adverseQuoteLots = (
  side: Side,
  executedQuoteLots: bigint,
  referenceQuoteLots: bigint
): bigint =>
  side === "bid"
    ? executedQuoteLots - referenceQuoteLots
    : referenceQuoteLots - executedQuoteLots;

/** Combined slippage in bps, truncated toward zero like the program. */
export const slippageBps = (adverseTotal: bigint, referenceTotal: bigint): bigint => {
  if (referenceTotal <= 0n) throw new Error("reference notional must be positive");
  return (adverseTotal * BPS) / referenceTotal;
};

/** `adverseTotal / referenceTotal * 10_000 <= max`, exactly. */
export const slippageWithinBudget = (
  adverseTotal: bigint,
  referenceTotal: bigint,
  maxSlippageBps: bigint
): boolean => adverseTotal * BPS <= referenceTotal * maxSlippageBps;

/**
 * Base lots for leg B so that its reference notional is `targetRatioBps` of
 * leg A's, rounded to the nearest lot.
 */
export const sizeLegB = (args: {
  notionalA: bigint;
  targetRatioBps: bigint;
  refPriceBTicks: bigint;
  tickSizeB: bigint;
}): bigint => {
  const numerator = args.notionalA * args.targetRatioBps;
  const denominator = BPS * args.refPriceBTicks * args.tickSizeB;
  if (denominator <= 0n) throw new Error("leg B price and tick size must be positive");
  return (numerator + denominator / 2n) / denominator;
};

/**
 * Worst acceptable price for one leg if it alone used the whole slippage
 * budget: a ceiling for bids, a floor for asks. The on-chain combined check
 * is the binding constraint; this only stops the book walk early.
 */
export const limitPriceTicks = (
  side: Side,
  refPriceTicks: bigint,
  maxSlippageBps: bigint
): bigint => {
  if (side === "bid") {
    return ceilDiv(refPriceTicks * (BPS + maxSlippageBps), BPS);
  }
  const floor = (refPriceTicks * (BPS - min(maxSlippageBps, BPS))) / BPS;
  return floor > 0n ? floor : 1n;
};

/** Cash quote lots for a fill after the taker fee (paid on bids, deducted on asks). */
export const quoteLotsAfterFee = (
  side: Side,
  grossQuoteLots: bigint,
  takerFeeMicro: bigint
): bigint => {
  const fee = ceilDiv(grossQuoteLots * takerFeeMicro, 1_000_000n);
  return side === "bid" ? grossQuoteLots + fee : grossQuoteLots - fee;
};

/** Parse a non-negative decimal such as "1.25" into bps (12_500). */
export const decimalToBps = (value: string): bigint => {
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(value.trim());
  if (!match) throw new Error(`expected a decimal with at most 4 places, got "${value}"`);
  const [, whole, fraction = ""] = match;
  return BigInt(whole) * BPS + BigInt(fraction.padEnd(4, "0"));
};

const abs = (value: bigint): bigint => (value < 0n ? -value : value);
const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const ceilDiv = (numerator: bigint, denominator: bigint): bigint =>
  (numerator + denominator - 1n) / denominator;

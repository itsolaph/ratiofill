// Display formatting. Exact integers stay bigint until the last step.

/** `lots / 10^decimals` as a decimal string, sign kept, no float rounding. */
export const lotsToUnits = (lots: bigint | number, decimals: number): string => {
  const value = BigInt(lots);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  if (decimals <= 0) return `${negative ? "-" : ""}${abs * 10n ** BigInt(-decimals)}`;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const fraction = (abs % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  const grouped = whole.toLocaleString("en-US");
  return `${negative ? "-" : ""}${grouped}${fraction ? `.${fraction}` : ""}`;
};

/** Signed base units with an explicit plus for longs, e.g. "+10 SOL". */
export const signedUnits = (lots: bigint | number, decimals: number, symbol: string): string => {
  const value = BigInt(lots);
  if (value === 0n) return `0 ${symbol}`;
  const text = lotsToUnits(value, decimals);
  return `${value > 0n ? "+" : "−"}${text.replace(/^-/, "")} ${symbol}`;
};

const usdFormat = (fractionDigits: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });

/** Price with enough decimals for small-priced markets. */
export const usd = (value: number): string => {
  const digits = value >= 1 ? 2 : value >= 0.01 ? 4 : 6;
  return usdFormat(digits).format(value);
};

export const integer = (value: bigint | number): string =>
  BigInt(value).toLocaleString("en-US");

/** Basis points as a ratio, e.g. 9910 -> "0.9910". */
export const bpsAsRatio = (bps: bigint | number): string => {
  const value = BigInt(bps);
  const whole = value / 10_000n;
  const fraction = (value % 10_000n).toString().padStart(4, "0");
  return `${whole}.${fraction}`;
};

export const bps = (value: bigint | number): string => `${integer(value)} bps`;

/** Basis points as a percentage, trailing zeros dropped: 50 -> "0.5%", 100 -> "1%". */
export const percent = (bpsValue: bigint | number): string => {
  const value = BigInt(bpsValue);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const fraction = (abs % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return `${negative ? "−" : ""}${(abs / 100n).toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}%`;
};

/** Basis points as a plain ratio, trailing zeros dropped: 15000 -> "1.5", 9910 -> "0.991". */
export const ratioText = (bpsValue: bigint | number): string => bpsAsRatio(bpsValue).replace(/\.?0+$/, "");

/**
 * The hedge ratios a tolerance accepts. The program checks the ratio in
 * absolute bps (|executed − target| ≤ tolerance), so 1.5 with 100 bps is
 * "1.49 to 1.51", not 1.5 ± 1% of 1.5.
 */
export const ratioBand = (targetBps: bigint | number, toleranceBps: bigint | number): string => {
  const target = BigInt(targetBps);
  const tolerance = BigInt(toleranceBps);
  const low = target > tolerance ? target - tolerance : 0n;
  return `${ratioText(low)} to ${ratioText(target + tolerance)}`;
};

/** Whole dollars for values a person reads at a glance, cents below $1,000. */
export const usdShort = (value: number): string =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
    minimumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
  }).format(value);

/** Taker fees in micro-units (350 = 3.5 bps) as a bps range for the FAQ. */
export const feeSentence = (takerFeesMicro: readonly bigint[]): string => {
  const values = takerFeesMicro.map((fee) => Number(fee) / 100);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = low === high ? `${low} bps` : `${low} to ${high} bps`;
  return `Phoenix's taker fee on each leg, ${range} of notional across the ${values.length} active markets in Phoenix's market list right now, plus the Solana network fee. RatioFill takes nothing. One bps (basis point) is 0.01%, and notional is the dollar value of the leg.`;
};

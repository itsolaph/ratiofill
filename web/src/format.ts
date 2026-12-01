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

/** Taker fees in micro-units (350 = 3.5 bps) as a bps range for the FAQ. */
export const feeSentence = (takerFeesMicro: readonly bigint[]): string => {
  const values = takerFeesMicro.map((fee) => Number(fee) / 100);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = low === high ? `${low} bps` : `${low} to ${high} bps`;
  return `Phoenix's taker fee on each leg, ${range} of notional across the ${values.length} active markets in Phoenix's market list right now, plus the Solana network fee. RatioFill takes nothing.`;
};

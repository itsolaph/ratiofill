// Borsh encoding of `execute_pair_fill`, matching
// programs/ratiofill/src/params.rs field for field.

import type { Side } from "./math.ts";

/** sha256("global:execute_pair_fill")[..8] */
export const EXECUTE_PAIR_FILL_DISCRIMINATOR = new Uint8Array([
  0xbf, 0x4d, 0x76, 0x30, 0x40, 0xb3, 0xee, 0xe0,
]);

export interface LegParams {
  side: Side;
  numBaseLots: bigint;
  limitPriceInTicks: bigint;
  minBaseLotsToFill: bigint;
}

export interface ExecutePairFillParams {
  legA: LegParams;
  legB: LegParams;
  refPriceATicks: bigint;
  refPriceBTicks: bigint;
  targetRatioBps: bigint;
  ratioToleranceBps: bigint;
  maxCombinedSlippageBps: bigint;
  clientOrderId: bigint;
  lastValidSlot: bigint;
  globalTraderIndexCount: number;
  activeTraderBufferCount: number;
}

const LEG_LEN = 1 + 8 * 3;
const PARAMS_LEN = 2 * LEG_LEN + 8 * 5 + 16 + 8 + 2;
const U64_MAX = (1n << 64n) - 1n;

export const encodeExecutePairFill = (params: ExecutePairFillParams): Uint8Array => {
  const bytes = new Uint8Array(EXECUTE_PAIR_FILL_DISCRIMINATOR.length + PARAMS_LEN);
  bytes.set(EXECUTE_PAIR_FILL_DISCRIMINATOR, 0);
  const view = new DataView(bytes.buffer);
  let offset = EXECUTE_PAIR_FILL_DISCRIMINATOR.length;

  const u8 = (value: number) => {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new RangeError(`u8 out of range: ${value}`);
    }
    view.setUint8(offset, value);
    offset += 1;
  };
  const u64 = (value: bigint) => {
    if (value < 0n || value > U64_MAX) throw new RangeError(`u64 out of range: ${value}`);
    view.setBigUint64(offset, value, true);
    offset += 8;
  };
  const u128 = (value: bigint) => {
    if (value < 0n || value >> 128n !== 0n) throw new RangeError(`u128 out of range: ${value}`);
    u64(value & U64_MAX);
    u64(value >> 64n);
  };
  const leg = (value: LegParams) => {
    u8(value.side === "bid" ? 0 : 1);
    u64(value.numBaseLots);
    u64(value.limitPriceInTicks);
    u64(value.minBaseLotsToFill);
  };

  leg(params.legA);
  leg(params.legB);
  u64(params.refPriceATicks);
  u64(params.refPriceBTicks);
  u64(params.targetRatioBps);
  u64(params.ratioToleranceBps);
  u64(params.maxCombinedSlippageBps);
  u128(params.clientOrderId);
  u64(params.lastValidSlot);
  u8(params.globalTraderIndexCount);
  u8(params.activeTraderBufferCount);
  return bytes;
};

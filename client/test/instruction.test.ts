import { AccountRole, address } from "@solana/kit";
import { describe, expect, it } from "vitest";

import type { ExecutePairFillParams } from "../src/encoding.ts";
import { RATIOFILL_PROGRAM_ADDRESS, buildExecutePairFillInstruction } from "../src/instruction.ts";
import type { MarketInfo } from "../src/market.ts";

const key = (seed: number) => address(`${"1".repeat(31)}${"23456789ABCDEFGHJKLMNPQRSTUVWXYZ"[seed]}`);

const market = (base: number, assetId: number): MarketInfo => ({
  symbol: `M${assetId}`,
  assetId,
  orderbook: key(base),
  splineCollection: key(base + 1),
  tickSize: 10n,
  baseLotsDecimals: 2,
  takerFeeMicro: 350n,
});

const exchange = {
  programAddress: key(0),
  logAuthority: key(1),
  globalConfig: key(2),
  perpAssetMap: key(3),
  globalTraderIndex: [key(4)],
  activeTraderBuffer: [key(5), key(6)],
};

const params: ExecutePairFillParams = {
  legA: { side: "bid", numBaseLots: 1n, limitPriceInTicks: 1n, minBaseLotsToFill: 1n },
  legB: { side: "ask", numBaseLots: 1n, limitPriceInTicks: 1n, minBaseLotsToFill: 1n },
  refPriceATicks: 1n,
  refPriceBTicks: 1n,
  targetRatioBps: 10_000n,
  ratioToleranceBps: 0n,
  maxCombinedSlippageBps: 0n,
  clientOrderId: 0n,
  lastValidSlot: 0n,
  globalTraderIndexCount: 1,
  activeTraderBufferCount: 2,
};

describe("buildExecutePairFillInstruction", () => {
  it("lays out accounts in the program's order with the right roles", () => {
    const ix = buildExecutePairFillInstruction(
      { exchange, trader: key(7), traderAccount: key(8), marketA: market(9, 2), marketB: market(11, 0) },
      params
    );
    expect(ix.programAddress).toBe(RATIOFILL_PROGRAM_ADDRESS);
    expect(ix.accounts).toEqual([
      { address: key(0), role: AccountRole.READONLY },
      { address: key(1), role: AccountRole.READONLY },
      { address: key(2), role: AccountRole.WRITABLE },
      { address: key(7), role: AccountRole.READONLY_SIGNER },
      { address: key(8), role: AccountRole.WRITABLE },
      { address: key(3), role: AccountRole.WRITABLE },
      { address: key(9), role: AccountRole.WRITABLE },
      { address: key(10), role: AccountRole.WRITABLE },
      { address: key(11), role: AccountRole.WRITABLE },
      { address: key(12), role: AccountRole.WRITABLE },
      { address: key(4), role: AccountRole.WRITABLE },
      { address: key(5), role: AccountRole.WRITABLE },
      { address: key(6), role: AccountRole.WRITABLE },
    ]);
  });

  it("rejects tail counts that disagree with the accounts", () => {
    expect(() =>
      buildExecutePairFillInstruction(
        { exchange, trader: key(7), traderAccount: key(8), marketA: market(9, 2), marketB: market(11, 0) },
        { ...params, activeTraderBufferCount: 1 }
      )
    ).toThrow("tail counts");
  });
});

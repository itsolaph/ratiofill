import { AccountRole, address, type Address, type Instruction } from "@solana/kit";

import { encodeExecutePairFill, type ExecutePairFillParams } from "./encoding.ts";
import type { MarketInfo } from "./market.ts";

/** Program id of the RatioFill build in this repository. */
export const RATIOFILL_PROGRAM_ADDRESS = address("ExuzgAz5qBNB2i4vUKNiCMA3Am7QmreMcqnqnfWT9B5q");

export interface PhoenixExchangeAccounts {
  programAddress: Address;
  logAuthority: Address;
  globalConfig: Address;
  perpAssetMap: Address;
  globalTraderIndex: readonly Address[];
  activeTraderBuffer: readonly Address[];
}

export interface ExecutePairFillAccounts {
  exchange: PhoenixExchangeAccounts;
  trader: Address;
  traderAccount: Address;
  marketA: MarketInfo;
  marketB: MarketInfo;
}

/**
 * Account order is the program's ABI: ten fixed accounts, then the global
 * trader index and active trader buffer tails whose lengths travel in params.
 */
export const buildExecutePairFillInstruction = (
  accounts: ExecutePairFillAccounts,
  params: ExecutePairFillParams,
  programAddress: Address = RATIOFILL_PROGRAM_ADDRESS
): Instruction => {
  const { exchange } = accounts;
  if (
    params.globalTraderIndexCount !== exchange.globalTraderIndex.length ||
    params.activeTraderBufferCount !== exchange.activeTraderBuffer.length
  ) {
    throw new Error("params tail counts do not match the exchange accounts");
  }
  const writable = (value: string) => ({ address: address(value), role: AccountRole.WRITABLE });
  return {
    programAddress,
    accounts: [
      { address: exchange.programAddress, role: AccountRole.READONLY },
      { address: exchange.logAuthority, role: AccountRole.READONLY },
      { address: exchange.globalConfig, role: AccountRole.WRITABLE },
      { address: accounts.trader, role: AccountRole.READONLY_SIGNER },
      { address: accounts.traderAccount, role: AccountRole.WRITABLE },
      { address: exchange.perpAssetMap, role: AccountRole.WRITABLE },
      writable(accounts.marketA.orderbook),
      writable(accounts.marketA.splineCollection),
      writable(accounts.marketB.orderbook),
      writable(accounts.marketB.splineCollection),
      ...exchange.globalTraderIndex.map(writable),
      ...exchange.activeTraderBuffer.map(writable),
    ],
    data: encodeExecutePairFill(params),
  };
};

/** Compute budget requested for a pair fill; the happy path uses ~119k. */
export const PAIR_FILL_COMPUTE_UNIT_LIMIT = 800_000;

/** Slots a quote stays valid for after the current slot (~60 s). */
export const DEFAULT_VALID_SLOTS = 150n;

const COMPUTE_BUDGET_PROGRAM_ADDRESS = address("ComputeBudget111111111111111111111111111111");

/** ComputeBudget `SetComputeUnitLimit`. */
export const setComputeUnitLimitInstruction = (units: number): Instruction => {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: COMPUTE_BUDGET_PROGRAM_ADDRESS, data };
};

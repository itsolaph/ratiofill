// Read-only Phoenix data: exchange metadata and L2 books from the public
// Phoenix API, via the Rise SDK.

import {
  PHOENIX_LOG_AUTHORITY_ADDRESS,
  createPhoenixClient,
  getPhoenixTraderSubaccountAddress,
} from "@ellipsis-labs/rise";
import { address, type Address } from "@solana/kit";

import type { PhoenixExchangeAccounts } from "./instruction.ts";
import type { L2Book, MarketInfo } from "./market.ts";

export const DEFAULT_PHOENIX_API_URL = "https://perp-api.phoenix.trade";

export interface PhoenixData {
  exchange: PhoenixExchangeAccounts;
  market(symbol: string): MarketInfo;
  book(symbol: string): Promise<L2Book>;
  close(): void;
}

export const connectPhoenix = async (apiUrl = DEFAULT_PHOENIX_API_URL): Promise<PhoenixData> => {
  const client = createPhoenixClient({ apiUrl, ws: false });
  const snapshot = await client.exchange.ready().catch((error: unknown) => {
    client.dispose();
    throw error;
  });
  const { exchange } = snapshot;

  return {
    exchange: {
      programAddress: address(exchange.programId),
      logAuthority: PHOENIX_LOG_AUTHORITY_ADDRESS,
      globalConfig: address(exchange.globalConfig),
      perpAssetMap: address(exchange.perpAssetMap),
      globalTraderIndex: exchange.globalTraderIndex.map((key) => address(key)),
      activeTraderBuffer: exchange.activeTraderBuffer.map((key) => address(key)),
    },
    market(symbol) {
      const market = client.exchange.market(symbol.toUpperCase());
      if (!market) {
        const known = snapshot.markets.map((m) => m.symbol).join(", ");
        throw new Error(`unknown Phoenix market "${symbol}" (known: ${known})`);
      }
      if (market.marketStatus !== "active") {
        throw new Error(`Phoenix market ${market.symbol} is ${market.marketStatus}`);
      }
      return {
        symbol: market.symbol,
        assetId: market.assetId,
        orderbook: market.marketPubkey,
        splineCollection: market.splinePubkey,
        tickSize: BigInt(market.tickSize),
        baseLotsDecimals: market.baseLotsDecimals,
        takerFeeMicro: BigInt(Math.round(market.takerFee * 1_000_000)),
      };
    },
    async book(symbol) {
      const view = await client.api.orderbook().getOrderbook(symbol.toUpperCase());
      return { bids: view.bids, asks: view.asks };
    },
    close() {
      client.dispose();
    },
  };
};

/** The authority's cross-margin trader account (PDA index 0, subaccount 0). */
export const defaultTraderAccount = (authority: Address): Promise<Address> =>
  getPhoenixTraderSubaccountAddress({
    authority: authority as Parameters<typeof getPhoenixTraderSubaccountAddress>[0]["authority"],
    traderPdaIndex: 0,
    subaccountIndex: 0,
  });

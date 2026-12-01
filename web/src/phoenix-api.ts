// Read-only Phoenix REST views. CORS is open on all three.

import { marketInfoFromApi, type ApiMarket, type L2Book, type MarketInfo } from "@client/market.ts";

import { PHOENIX_API_URL } from "./config.ts";

export interface LiveMarket {
  info: MarketInfo;
  name: string;
}

export interface ExchangeKeys {
  globalConfig: string;
  perpAssetMap: string;
  globalTraderIndex: string[];
  activeTraderBuffer: string[];
}

export interface LiveBook extends L2Book {
  slot: number;
}

const getJson = async <T>(path: string, signal?: AbortSignal): Promise<T> => {
  const response = await fetch(`${PHOENIX_API_URL}${path}`, { signal });
  if (!response.ok) throw new Error(`Phoenix API ${path} answered ${response.status}`);
  return (await response.json()) as T;
};

/** Active markets, in the order Phoenix lists them. */
export const fetchMarkets = async (signal?: AbortSignal): Promise<LiveMarket[]> => {
  const markets = await getJson<(ApiMarket & { metadata?: { name?: string } })[]>(
    "/v1/view/exchange/markets",
    signal
  );
  return markets
    .filter((market) => market.marketStatus === "active")
    .map((market) => ({ info: marketInfoFromApi(market), name: market.metadata?.name ?? market.symbol }));
};

export const fetchExchangeKeys = (signal?: AbortSignal): Promise<ExchangeKeys> =>
  getJson<ExchangeKeys>("/v1/view/exchange/keys", signal);

export const fetchBook = async (symbol: string, signal?: AbortSignal): Promise<LiveBook> => {
  const view = await getJson<{ slot: number; bids: [number, number][]; asks: [number, number][] }>(
    `/v1/view/orderbook/${encodeURIComponent(symbol)}`,
    signal
  );
  return { slot: view.slot, bids: view.bids, asks: view.asks };
};

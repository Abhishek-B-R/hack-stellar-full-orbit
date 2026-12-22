import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { readContract } from "../../stellar/contract.js";
import type { NetworkConfig } from "../../stellar/network.js";

/** Reflector price feed contracts on Stellar testnet. Both quote in USD. */
export const REFLECTOR_TESTNET = {
  /** Centralized and decentralized exchange rates for crypto assets. */
  crypto: "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63",
  /** Foreign exchange rates. */
  fiat: "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W",
} as const;

export type ReflectorFeed = keyof typeof REFLECTOR_TESTNET;

interface RawPrice {
  price: bigint;
  timestamp: bigint;
}

export interface OraclePrice {
  readonly symbol: string;
  /** Price of one unit in USD. */
  readonly priceUsd: number;
  /** When the oracle recorded the price, as an ISO timestamp. */
  readonly observedAt: string;
  /** The Reflector contract the price was read from. */
  readonly oracle: string;
}

export class UnknownSymbolError extends Error {
  constructor(symbol: string, feed: ReflectorFeed) {
    super(`the Reflector ${feed} feed has no price for "${symbol}"`);
    this.name = "UnknownSymbolError";
  }
}

/** Reflector identifies off-chain assets as the enum variant `Other(symbol)`. */
const assetArg = (symbol: string) =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(symbol)]);

/** Reads live prices from Reflector oracle contracts through simulation. */
export class ReflectorClient {
  private readonly decimals = new Map<ReflectorFeed, Promise<number>>();

  constructor(private readonly network: NetworkConfig) {}

  /** Latest recorded price of `symbol`. */
  async lastPrice(feed: ReflectorFeed, symbol: string): Promise<OraclePrice> {
    const raw = await this.read<RawPrice | null>(feed, "lastprice", [assetArg(symbol)]);
    if (!raw) throw new UnknownSymbolError(symbol, feed);
    return this.toPrice(feed, symbol, raw);
  }

  /** The most recent `records` prices of `symbol`, newest first. */
  async history(feed: ReflectorFeed, symbol: string, records: number): Promise<OraclePrice[]> {
    const raw = await this.read<RawPrice[] | null>(feed, "prices", [
      assetArg(symbol),
      nativeToScVal(records, { type: "u32" }),
    ]);
    if (!raw || raw.length === 0) throw new UnknownSymbolError(symbol, feed);
    return Promise.all(raw.map((entry) => this.toPrice(feed, symbol, entry)));
  }

  /** Symbols the feed knows about. */
  async symbols(feed: ReflectorFeed): Promise<string[]> {
    const assets = await this.read<[string, string][]>(feed, "assets");
    return assets.map(([, symbol]) => symbol);
  }

  private async toPrice(feed: ReflectorFeed, symbol: string, raw: RawPrice): Promise<OraclePrice> {
    const decimals = await this.feedDecimals(feed);
    return {
      symbol,
      priceUsd: Number(raw.price) / 10 ** decimals,
      observedAt: new Date(Number(raw.timestamp) * 1000).toISOString(),
      oracle: REFLECTOR_TESTNET[feed],
    };
  }

  private feedDecimals(feed: ReflectorFeed): Promise<number> {
    let cached = this.decimals.get(feed);
    if (!cached) {
      cached = this.read<number>(feed, "decimals");
      // Do not cache a failed lookup.
      cached.catch(() => this.decimals.delete(feed));
      this.decimals.set(feed, cached);
    }
    return cached;
  }

  private read<T>(feed: ReflectorFeed, method: string, args: xdr.ScVal[] = []): Promise<T> {
    return readContract<T>(REFLECTOR_TESTNET[feed], method, args, this.network);
  }
}

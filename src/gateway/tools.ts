import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";
import type { NetworkConfig } from "../stellar/network.js";
import { accountProfile, assetReport } from "./sources/horizon.js";
import { storageCosts } from "./sources/network.js";
import { ReflectorClient, UnknownSymbolError } from "./sources/reflector.js";
import { HttpError } from "../util/http.js";

/** Who gets paid for a tool. The gateway hosts two sellers to show payee allowlists at work. */
export type Vendor = "orbit-data" | "ledger-lens";

/** A paid HTTP endpoint, described once and used for routing, pricing and discovery. */
export interface PaidTool<Input = unknown> {
  /** Stable identifier, also the MCP tool argument. */
  readonly name: string;
  readonly description: string;
  readonly vendor: Vendor;
  /** Express path, for example `/v1/oracle/price`. All tools are GET with query parameters. */
  readonly path: string;
  /** Price in the stablecoin, as a decimal string. */
  readonly price: string;
  readonly input: z.ZodType<Input>;
  /** Rejects input that would fail after payment, so nobody pays for a 404. Free to call. */
  check?(input: Input): Promise<void>;
  run(input: Input): Promise<unknown>;
}

const symbol = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,12}$/, "expected an asset symbol such as XLM");

const accountAddress = z
  .string()
  .trim()
  .refine(
    (value) => StrKey.isValidEd25519PublicKey(value),
    "expected a Stellar account address (G...)",
  );

function tool<Input>(definition: PaidTool<Input>): PaidTool {
  return definition as PaidTool;
}

async function orNotFound<T>(lookup: Promise<T>): Promise<T> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof UnknownSymbolError)
      throw new HttpError(404, error.message, "unknown_symbol");
    throw error;
  }
}

/** How long the oracle's list of known symbols is reused. */
const SYMBOLS_TTL_MS = 10 * 60_000;

const round = (value: number, digits: number) => Number(value.toFixed(digits));

/** Builds the catalog of paid tools served by the gateway. */
export function createTools(network: NetworkConfig): PaidTool[] {
  const reflector = new ReflectorClient(network);
  const known = new Map<string, { at: number; symbols: Promise<string[]> }>();

  /** Fails with the 404 a paid call would end in, before any money is asked for. */
  async function requireSymbols(feed: "crypto" | "fiat", wanted: string[]): Promise<void> {
    let entry = known.get(feed);
    if (!entry || Date.now() - entry.at > SYMBOLS_TTL_MS) {
      entry = { at: Date.now(), symbols: reflector.symbols(feed) };
      known.set(feed, entry);
    }
    let symbols: string[];
    try {
      symbols = await entry.symbols;
    } catch {
      // Cannot tell: let the paid call find out rather than refuse a valid one.
      known.delete(feed);
      return;
    }
    const missing = wanted.find((name) => !symbols.includes(name));
    if (missing) {
      throw new HttpError(404, new UnknownSymbolError(missing, feed).message, "unknown_symbol");
    }
  }

  return [
    tool({
      name: "oracle_price",
      description:
        "Latest USD price of a crypto asset (BTC, ETH, XLM, SOL, USDC and more) read live from the Reflector oracle contract on Stellar.",
      vendor: "orbit-data",
      path: "/v1/oracle/price",
      price: "0.002",
      input: z.object({ symbol }),
      check: ({ symbol }) => requireSymbols("crypto", [symbol]),
      run: ({ symbol }) => orNotFound(reflector.lastPrice("crypto", symbol)),
    }),
    tool({
      name: "fx_rate",
      description:
        "Latest USD value of one unit of a fiat currency (EUR, GBP, CHF, CAD, MXN, BRL and more) from the Reflector foreign exchange oracle on Stellar.",
      vendor: "orbit-data",
      path: "/v1/oracle/fx",
      price: "0.002",
      input: z.object({ currency: symbol }),
      check: ({ currency }) => requireSymbols("fiat", [currency]),
      run: ({ currency }) => orNotFound(reflector.lastPrice("fiat", currency)),
    }),
    tool({
      name: "account_profile",
      description:
        "Profile of a Stellar account before you pay it: whether it exists, what it holds, how many signers control it and any issuer flags worth knowing.",
      vendor: "orbit-data",
      path: "/v1/accounts/profile",
      price: "0.005",
      input: z.object({ address: accountAddress }),
      run: ({ address }) => accountProfile(address, network),
    }),
    tool({
      name: "storage_costs",
      description:
        "What storing data on Soroban costs right now: live state size against the network target, rent per kB and month, and advice for contract authors.",
      vendor: "orbit-data",
      path: "/v1/network/storage-costs",
      price: "0.001",
      input: z.object({}),
      run: () => storageCosts(network),
    }),
    tool({
      name: "market_brief",
      description:
        "Premium multi-asset brief: for each symbol the latest price, the average over the last hour, the high and low and the percentage move, computed from Reflector oracle history.",
      vendor: "orbit-data",
      path: "/v1/research/market-brief",
      price: "0.30",
      input: z.object({
        symbols: z
          .string()
          .transform((value) => value.split(","))
          .pipe(z.array(symbol).min(1).max(5)),
      }),
      check: ({ symbols }) => requireSymbols("crypto", symbols),
      run: async ({ symbols }) => {
        // Reflector records a price every five minutes; twelve records span an hour.
        const histories = await Promise.all(
          symbols.map((entry) => orNotFound(reflector.history("crypto", entry, 12))),
        );
        return {
          windowMinutes: 60,
          assets: histories.map((history) => {
            const prices = history.map((point) => point.priceUsd);
            const latest = prices[0] ?? 0;
            const oldest = prices[prices.length - 1] ?? latest;
            const average = prices.reduce((sum, price) => sum + price, 0) / prices.length;
            return {
              symbol: history[0]?.symbol,
              priceUsd: latest,
              averageUsd: round(average, 8),
              highUsd: Math.max(...prices),
              lowUsd: Math.min(...prices),
              changePercent: oldest === 0 ? 0 : round(((latest - oldest) / oldest) * 100, 3),
              observedAt: history[0]?.observedAt,
            };
          }),
        };
      },
    }),
    tool({
      name: "asset_report",
      description:
        "Distribution report for a classic Stellar asset: number of holders, circulating supply and how much sits in liquidity pools and contracts. Sold by a second vendor, Ledger Lens.",
      vendor: "ledger-lens",
      path: "/partners/ledger-lens/asset-report",
      price: "0.01",
      input: z.object({
        code: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9]{1,12}$/, "expected an asset code such as USDC"),
        issuer: accountAddress,
      }),
      run: ({ code, issuer }) => assetReport(code, issuer, network),
    }),
  ];
}

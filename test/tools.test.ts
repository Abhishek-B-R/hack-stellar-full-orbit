import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { createTools, type PaidTool } from "../src/gateway/tools.js";
import { TESTNET } from "../src/stellar/network.js";
import { toUnits } from "../src/stipend/units.js";

const tools = createTools(TESTNET);

function tool(name: string): PaidTool {
  const found = tools.find((entry) => entry.name === name);
  if (!found) throw new Error(`no tool named ${name}`);
  return found;
}

describe("paid tool catalog", () => {
  it("has unique names and paths and prices that fit the token's precision", () => {
    expect(new Set(tools.map((entry) => entry.name)).size).toBe(tools.length);
    expect(new Set(tools.map((entry) => entry.path)).size).toBe(tools.length);
    for (const entry of tools) {
      expect(toUnits(entry.price), entry.name).toBeGreaterThan(0n);
      expect(entry.path, entry.name).toMatch(/^\/[a-z0-9/-]+$/);
    }
  });

  it("sells for more than one vendor, so payee allowlists matter", () => {
    expect(new Set(tools.map((entry) => entry.vendor)).size).toBeGreaterThan(1);
  });
});

describe("paid tool input validation", () => {
  it("normalizes asset symbols", () => {
    expect(tool("oracle_price").input.parse({ symbol: " xlm " })).toEqual({ symbol: "XLM" });
  });

  it("rejects missing, malformed and injected symbols", () => {
    for (const input of [
      {},
      { symbol: "" },
      { symbol: "X" },
      { symbol: "XLM;DROP" },
      { symbol: ["A"] },
    ]) {
      expect(tool("oracle_price").input.safeParse(input).success, JSON.stringify(input)).toBe(
        false,
      );
    }
  });

  it("accepts only valid account addresses", () => {
    const address = Keypair.random().publicKey();
    expect(tool("account_profile").input.parse({ address })).toEqual({ address });
    for (const bad of ["", "GABC", address.slice(0, -1) + "0", Keypair.random().secret()]) {
      expect(tool("account_profile").input.safeParse({ address: bad }).success, bad).toBe(false);
    }
  });

  it("splits and bounds the symbol list of the market brief", () => {
    const brief = tool("market_brief").input;
    expect(brief.parse({ symbols: "btc,eth,xlm" })).toEqual({ symbols: ["BTC", "ETH", "XLM"] });
    expect(brief.safeParse({ symbols: "" }).success).toBe(false);
    expect(brief.safeParse({ symbols: "A1,B2,C3,D4,E5,F6" }).success).toBe(false);
    expect(brief.safeParse({ symbols: "BTC,,ETH" }).success).toBe(false);
  });
});

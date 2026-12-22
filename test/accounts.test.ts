import { Account, Asset, Keypair } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buyWithXlm } from "../src/stellar/accounts.js";

const buyer = Keypair.random();
const usdc = new Asset("USDC", Keypair.random().publicKey());

const node = {
  getAccount: async () => new Account(buyer.publicKey(), "1"),
  sendTransaction: vi.fn(),
  getTransaction: vi.fn(),
};
const horizon = { strictReceivePaths: vi.fn() };
vi.mock("../src/stellar/network.js", async (original) => ({
  ...(await original<object>()),
  rpcServer: () => node,
  horizonServer: () => horizon,
}));

const quote = (records: object[]) => ({ call: async () => ({ records }) });
const path = { source_amount: "10", path: [] };
const landed = async () => ({ status: "SUCCESS", resultXdr: { feeCharged: 100 } });

beforeEach(() => {
  vi.useFakeTimers();
  horizon.strictReceivePaths.mockReset().mockReturnValue(quote([path]));
  node.sendTransaction.mockReset().mockResolvedValue({ status: "PENDING" });
  node.getTransaction.mockReset().mockImplementation(landed);
});
afterEach(() => vi.useRealTimers());

/** Runs a purchase to its end without waiting for real. */
async function purchase() {
  const outcome = buyWithXlm(buyer, usdc, "2").then(
    () => "bought",
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(60_000);
  return outcome;
}

describe("buyWithXlm", () => {
  it("quotes again when the first trade is refused", async () => {
    node.sendTransaction
      .mockResolvedValueOnce({ status: "ERROR", errorResult: { result: { type: "x" } } })
      .mockResolvedValue({ status: "PENDING" });
    expect(await purchase()).toBe("bought");
    expect(horizon.strictReceivePaths).toHaveBeenCalledTimes(2);
  });

  it("recovers from a Horizon error", async () => {
    horizon.strictReceivePaths
      .mockReturnValueOnce({ call: () => Promise.reject(new Error("503")) })
      .mockReturnValue(quote([path]));
    expect(await purchase()).toBe("bought");
  });

  it("gives up after three attempts when there is no liquidity", async () => {
    horizon.strictReceivePaths.mockReturnValue(quote([]));
    expect(await purchase()).toMatchObject({ name: "NoLiquidityError" });
    expect(horizon.strictReceivePaths).toHaveBeenCalledTimes(3);
  });
});

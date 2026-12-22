import { Account, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TESTNET } from "../src/stellar/network.js";
import {
  OutcomeUnknownError,
  TransactionFailedError,
  lookUp,
  submitAndWait,
} from "../src/stellar/tx.js";

const node = { sendTransaction: vi.fn(), getTransaction: vi.fn() };
vi.mock("../src/stellar/network.js", async (original) => ({
  ...(await original<object>()),
  rpcServer: () => node,
}));

const source = Keypair.random();
const now = () => Math.floor(Date.now() / 1_000);
const transaction = () => {
  const tx = new TransactionBuilder(new Account(source.publicKey(), "1"), {
    fee: "100",
    networkPassphrase: TESTNET.passphrase,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: "5" }))
    .setTimeout(120)
    .build();
  tx.sign(source);
  return tx;
};
const down = () => Promise.reject(new Error("503"));
const missing = async () => ({
  status: "NOT_FOUND",
  latestLedgerCloseTime: String(now()),
  oldestLedgerCloseTime: "1",
});
const landed = async () => ({ status: "SUCCESS" });

beforeEach(() => {
  vi.useFakeTimers();
  node.sendTransaction.mockReset().mockResolvedValue({ status: "PENDING" });
  node.getTransaction.mockReset().mockImplementation(missing);
});
afterEach(() => vi.useRealTimers());

/** Runs a submission to its end without waiting for real. */
async function settle() {
  const outcome = submitAndWait(transaction()).then(
    (result) => result.status,
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(300_000);
  return outcome;
}

describe("submitAndWait", () => {
  it("does not take an RPC error while waiting for a failure", async () => {
    node.getTransaction.mockImplementationOnce(down).mockImplementation(landed);
    expect(await settle()).toBe("SUCCESS");
    expect(node.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it("finds a transaction whose submission got no answer", async () => {
    node.sendTransaction.mockImplementationOnce(down).mockResolvedValue({ status: "ERROR" });
    node.getTransaction.mockImplementationOnce(missing).mockImplementation(landed);
    expect(await settle()).toBe("SUCCESS");
  });

  it("waits for a transaction the network already knows", async () => {
    node.sendTransaction.mockResolvedValue({ status: "DUPLICATE" });
    node.getTransaction.mockImplementation(landed);
    expect(await settle()).toBe("SUCCESS");
  });

  it("sends again when the node is too busy", async () => {
    node.sendTransaction.mockResolvedValueOnce({ status: "TRY_AGAIN_LATER" });
    node.getTransaction.mockImplementationOnce(missing).mockImplementation(landed);
    expect(await settle()).toBe("SUCCESS");
    expect(node.sendTransaction).toHaveBeenCalledTimes(2);
  });

  it("reports a refusal and an expiry as certain failures", async () => {
    node.sendTransaction.mockResolvedValueOnce({ status: "ERROR" });
    expect(await settle()).toBeInstanceOf(TransactionFailedError);
    expect(await settle()).toMatchObject({
      name: "TransactionFailedError",
      message: expect.stringContaining("expired"),
    });
  });

  it("says so when it cannot tell what happened", async () => {
    node.getTransaction.mockImplementation(down);
    expect(await settle()).toBeInstanceOf(OutcomeUnknownError);
  });
});

describe("lookUp", () => {
  it("does not mistake a transaction RPC has forgotten for one that never landed", async () => {
    const submission = { hash: "ab".repeat(32), validUntil: 1_000 };
    const times = (oldestLedgerCloseTime: string, latestLedgerCloseTime: string) =>
      node.getTransaction.mockResolvedValueOnce({
        status: "NOT_FOUND",
        oldestLedgerCloseTime,
        latestLedgerCloseTime,
      });
    times("10", "1000");
    expect(await lookUp(submission)).toBe("pending");
    times("10", "1001");
    expect(await lookUp(submission)).toBe("expired");
    times("1001", "2000");
    expect(await lookUp(submission)).toBe("forgotten");
  });
});

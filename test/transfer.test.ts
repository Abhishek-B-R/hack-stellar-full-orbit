import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkTransfer, type Transfer } from "../src/stellar/assets.js";
import fixture from "./fixtures/agent-payment.json" with { type: "json" };

const node = { getTransaction: vi.fn() };
vi.mock("../src/stellar/network.js", async (original) => ({
  ...(await original<object>()),
  rpcServer: () => node,
}));

const meta = xdr.TransactionMeta.fromXdr(fixture.resultMetaXdr, "base64");
if (meta.type !== "v4") throw new Error("unexpected fixture");
const events = meta.value.operations.map((operation) => operation.events);
const topics = events[0]?.[0]?.body.v0.topics ?? [];
const contract = events[0]?.[0]?.contractId;
if (!contract || !topics[2]) throw new Error("the fixture has no transfer event");

/** The payment the recorded transaction really made. */
const payment: Transfer = {
  token: Address.contract(Buffer.from(contract.value)).toString(),
  from: fixture.accountId,
  to: String(scValToNative(topics[2])),
  amount: 20_000n,
  nonce: 377_477_964_120_707_601n,
};

beforeEach(() => {
  node.getTransaction.mockReset().mockResolvedValue({
    status: "SUCCESS",
    resultMetaXdr: meta,
    events: { contractEventsXdr: events },
  });
});

describe("checkTransfer", () => {
  it("recognizes a real payment", async () => {
    expect(await checkTransfer(fixture.txHash, payment)).toBe("confirmed");
  });

  it("does not take an equal payment under another signature for it", async () => {
    expect(await checkTransfer(fixture.txHash, { ...payment, nonce: 1n })).toBe("different");
  });

  it("rejects any other difference", async () => {
    for (const change of [{ amount: 20_001n }, { to: payment.from }, { token: payment.from }]) {
      expect(await checkTransfer(fixture.txHash, { ...payment, ...change })).toBe("different");
    }
    node.getTransaction.mockResolvedValue({ status: "FAILED" });
    expect(await checkTransfer(fixture.txHash, payment)).toBe("different");
  });

  it("says when the transaction is not there", async () => {
    node.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });
    expect(await checkTransfer(fixture.txHash, payment)).toBe("missing");
  });
});

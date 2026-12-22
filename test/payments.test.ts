import { Address, Keypair, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PaymentFeed, chargedRule, type PaymentFeedOptions } from "../src/console/payments.js";
import { TESTNET } from "../src/stellar/network.js";
import fixture from "./fixtures/agent-payment.json" with { type: "json" };

type Server = NonNullable<PaymentFeedOptions["server"]>;
type Event = rpc.Api.EventResponse;

const { accountId, policyId } = fixture;
const OTHER = "CB47XLZWDQ4UIXKBEHC4RC264JRQMV2YNQ53Y2LLVVI4YGPOFLV2Y6UD";
const meta = xdr.TransactionMeta.fromXdr(fixture.resultMetaXdr, "base64");
const payee = Keypair.random().publicKey();
/** How far one `getEvents` call scans. */
const SCAN = 10_000;

const cursorAt = (ledger: number, index = 4_294_967_295) =>
  `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-${index}`;

const event = (ledger: number, index: number, txHash = `${ledger}`): Event =>
  ({
    id: cursorAt(ledger, index),
    txHash,
    ledger,
    ledgerClosedAt: "2026-12-22T00:00:00Z",
    topic: [
      xdr.ScVal.scvSymbol("transfer"),
      Address.fromString(accountId).toScVal(),
      Address.fromString(payee).toScVal(),
    ],
    value: nativeToScVal(BigInt(index + 1), { type: "i128" }),
  }) as unknown as Event;

/** Serves events the way Stellar RPC does: a page at a time, over a limited stretch of ledgers. */
class FakeRpc {
  latest = 100;
  oldest = 1;
  events: Event[] = [];
  resultMeta: () => unknown = () => meta;
  failLookups = 0;
  unknown = false;

  readonly server = {
    getEvents: async (request: rpc.Server.GetEventsRequest) => {
      const limit = request.limit ?? 100;
      const from = request.cursor
        ? Number(BigInt(request.cursor.split("-")[0] ?? "0") >> 32n)
        : (request.startLedger ?? 0);
      if (from < this.oldest || from > this.latest) {
        throw {
          message: `startLedger must be within the ledger range: ${this.oldest} - ${this.latest}`,
        };
      }
      const end = Math.min(this.latest, from + SCAN - 1);
      const order = (id: string) =>
        id
          .split("-")
          .map((part) => part.padStart(19, "0"))
          .join("-");
      const matching = this.events.filter(
        ({ ledger, id }) =>
          ledger >= from && ledger <= end && (!request.cursor || order(id) > order(request.cursor)),
      );
      const events = matching.slice(0, limit);
      const last = events.at(-1);
      const cursor = matching.length > limit && last ? last.id : cursorAt(end);
      return { events, cursor, latestLedger: this.latest };
    },
    getTransaction: async () => {
      if (this.failLookups > 0) {
        this.failLookups -= 1;
        throw new Error("503");
      }
      if (this.unknown) return { status: "NOT_FOUND", oldestLedger: this.oldest };
      return { status: "SUCCESS", resultMetaXdr: this.resultMeta() };
    },
  } as unknown as Server;

  feed(startLedger = 1): PaymentFeed {
    return new PaymentFeed({
      accountId,
      policyId,
      tokenContractId: OTHER,
      startLedger,
      network: TESTNET,
      server: this.server,
    });
  }
}

describe("chargedRule", () => {
  it("reads the paying agent off the ledger changes of a real payment", () => {
    expect(chargedRule(meta, policyId, accountId)).toBe(fixture.ruleId);
  });

  it("takes a payment that charged no budget of the account for the lead's", () => {
    expect(chargedRule(meta, policyId, OTHER)).toBe(0);
    expect(chargedRule(meta, OTHER, accountId)).toBe(0);
  });
});

describe("PaymentFeed", () => {
  it("lists every transfer of a transaction, newest first, without repeats", async () => {
    const rpc = new FakeRpc();
    rpc.events = [event(10, 0, "aa"), event(10, 1, "aa")];
    const feed = rpc.feed();
    await feed.refresh();
    rpc.latest = 120;
    rpc.events.push(event(110, 0, "bb"));
    await feed.refresh();
    await feed.refresh();
    expect(feed.known().map(({ txHash, amount }) => [txHash, amount])).toEqual([
      ["bb", "1"],
      ["aa", "2"],
      ["aa", "1"],
    ]);
    expect(feed.known()[0]?.ruleId).toBe(fixture.ruleId);
  });

  it("reads on across stretches of ledgers without payments", async () => {
    const rpc = new FakeRpc();
    rpc.latest = 35_000;
    rpc.events = [event(5, 0), event(34_000, 0)];
    const feed = rpc.feed();
    await feed.refresh();
    expect(feed.known().map(({ ledger }) => ledger)).toEqual([34_000, 5]);
  });

  it("does not lose payments of a ledger that spans two pages", async () => {
    const rpc = new FakeRpc();
    rpc.events = Array.from({ length: 205 }, (_, index) => event(50, index));
    const feed = rpc.feed();
    await feed.refresh();
    expect(feed.known()).toHaveLength(205);
  });

  it("starts from the oldest ledger RPC still has, and waits for one it has not seen", async () => {
    const rpc = new FakeRpc();
    rpc.oldest = 40;
    rpc.events = [event(20, 0), event(60, 0)];
    const old = rpc.feed(1);
    await old.refresh();
    expect(old.known().map(({ ledger }) => ledger)).toEqual([60]);
    const early = rpc.feed(101);
    await early.refresh();
    rpc.latest = 105;
    rpc.events.push(event(102, 0));
    await early.refresh();
    expect(early.known().map(({ ledger }) => ledger)).toEqual([102]);
  });

  it("makes up for a lookup that failed", async () => {
    const rpc = new FakeRpc();
    rpc.events = [event(10, 0), event(11, 0)];
    rpc.failLookups = 1;
    const feed = rpc.feed();
    await expect(feed.refresh()).rejects.toThrow("503");
    await feed.refresh();
    expect(feed.known()).toHaveLength(2);
  });

  it("asks again when a lagging node does not know the transaction yet", async () => {
    const rpc = new FakeRpc();
    rpc.events = [event(10, 0)];
    rpc.unknown = true;
    const feed = rpc.feed();
    await expect(feed.refresh()).rejects.toThrow("yet");
    rpc.unknown = false;
    await feed.refresh();
    expect(feed.known()).toMatchObject([{ ruleId: fixture.ruleId }]);
  });

  it("lists a payment it cannot attribute instead of failing", async () => {
    const rpc = new FakeRpc();
    rpc.events = [event(10, 0)];
    rpc.resultMeta = () => ({ type: "v4", value: { operations: [{ changes: [null] }] } });
    const feed = rpc.feed();
    await feed.refresh();
    expect(feed.known()).toMatchObject([{ ruleId: undefined, amount: "1" }]);
  });
});

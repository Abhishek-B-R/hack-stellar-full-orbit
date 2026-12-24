import { Address, Keypair, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PaymentFeed, attribute, type PaymentFeedOptions } from "../src/console/payments.js";
import { TESTNET } from "../src/stellar/network.js";
import fixture from "./fixtures/agent-payment.json" with { type: "json" };
import approved from "./fixtures/approval-payment.json" with { type: "json" };

type Server = NonNullable<PaymentFeedOptions["server"]>;
type Event = rpc.Api.EventResponse;

const { accountId, policyId } = fixture;
const OTHER = "CB47XLZWDQ4UIXKBEHC4RC264JRQMV2YNQ53Y2LLVVI4YGPOFLV2Y6UD";
const meta = xdr.TransactionMeta.fromXdr(fixture.resultMetaXdr, "base64");
const approvedMeta = xdr.TransactionMeta.fromXdr(approved.resultMetaXdr, "base64");
const payee = Keypair.random().publicKey();
/** How far one `getEvents` call scans. */
const SCAN = 10_000;

const cursorAt = (ledger: number, index = 4_294_967_295) =>
  `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-${index}`;

const event = (
  ledger: number,
  index: number,
  txHash = `${ledger}`,
  amount = BigInt(index + 1),
): Event =>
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
    value: nativeToScVal(amount, { type: "i128" }),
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

/**
 * A copy of `source` in which the policy's budget entry after the payment has
 * `field` of its usage set to `value`, as if the policy had written that.
 */
function rewriteUsage(source: xdr.TransactionMeta, field: string, value: xdr.ScVal) {
  const copy = xdr.TransactionMeta.fromXdr(source.toXDR());
  if (copy.type !== "v4") throw new Error("expected v4 metadata");
  const entryOf = (map: xdr.ScVal, name: string) =>
    map.type === "scvMap" ? map.map?.find(({ key }) => scValToNative(key) === name) : undefined;
  for (const { changes } of copy.value.operations) {
    for (const change of changes) {
      if (change.type !== "ledgerEntryUpdated") continue;
      const { data } = change.value;
      if (data.type !== "contractData") continue;
      const usage = entryOf(data.contractData.val, "usage");
      const entry = usage && entryOf(usage.val, field);
      // Decoded XDR is read-only by type; this test edits its own copy on purpose.
      if (entry) (entry as { val: xdr.ScVal }).val = value;
    }
  }
  return copy;
}

describe("attribute", () => {
  it("reads the paying agent and the dollars charged off the ledger changes of a real payment", () => {
    expect(attribute(meta, policyId, accountId)).toEqual({
      ruleId: fixture.ruleId,
      charge: { route: "budget", usd: 19_997n },
    });
  });

  it("tells a real payment that used up the lead's one-time approval", () => {
    expect(attribute(approvedMeta, approved.policyId, approved.accountId)).toEqual({
      ruleId: approved.ruleId,
      charge: { route: "approval", amount: 3_000_000n },
    });
  });

  it("takes a payment that charged no budget of the account for the lead's", () => {
    const lead = { ruleId: 0, charge: undefined };
    expect(attribute(meta, policyId, OTHER)).toEqual(lead);
    expect(attribute(meta, OTHER, accountId)).toEqual(lead);
  });

  it("reads the state before the payment off an entry restored from the archive", () => {
    const copy = xdr.TransactionMeta.fromXdr(meta.toXDR());
    if (copy.type !== "v4") throw new Error("expected v4 metadata");
    for (const { changes } of copy.value.operations) {
      // Decoded XDR is read-only by type; this test edits its own copy on purpose.
      const list = changes as xdr.LedgerEntryChange[];
      list.forEach((change, index) => {
        if (change.type === "ledgerEntryState") {
          list[index] = xdr.LedgerEntryChange.ledgerEntryRestored(change.value);
        }
      });
    }
    const kinds = copy.value.operations.flatMap(({ changes }) => changes.map(({ type }) => type));
    expect(kinds).toContain("ledgerEntryRestored");
    expect(kinds).not.toContain("ledgerEntryState");
    expect(attribute(copy, policyId, accountId)).toEqual({
      ruleId: fixture.ruleId,
      charge: { route: "budget", usd: 19_997n },
    });
  });

  it("names the agent but leaves the route open when the counters do not add up", () => {
    const unexplained = { ruleId: fixture.ruleId, charge: undefined };
    // Two payments recorded at once: which transfer used which route is not known.
    const twice = rewriteUsage(meta, "payments", xdr.ScVal.scvU32(2));
    expect(attribute(twice, policyId, accountId)).toEqual(unexplained);
    // Both the budget and an approval moved.
    const both = rewriteUsage(meta, "approved_spent", nativeToScVal(5n, { type: "i128" }));
    expect(attribute(both, policyId, accountId)).toEqual(unexplained);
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

  it("credits an approval only to the transfer of exactly the approved amount", async () => {
    const rpc = new FakeRpc();
    rpc.resultMeta = () => approvedMeta;
    rpc.events = [event(10, 0, "exact", 3_000_000n), event(11, 0, "other", 2_000_000n)];
    const feed = new PaymentFeed({
      accountId: approved.accountId,
      policyId: approved.policyId,
      tokenContractId: OTHER,
      startLedger: 1,
      network: TESTNET,
      server: rpc.server,
    });
    await feed.refresh();
    expect(feed.known().map(({ txHash, ruleId, charge }) => [txHash, ruleId, charge])).toEqual([
      ["other", approved.ruleId, undefined],
      ["exact", approved.ruleId, { route: "approval", amount: 3_000_000n }],
    ]);
  });

  it("lists a payment it cannot attribute instead of failing", async () => {
    const rpc = new FakeRpc();
    rpc.events = [event(10, 0)];
    rpc.resultMeta = () => ({ type: "v4", value: { operations: [{ changes: [null] }] } });
    const feed = rpc.feed();
    await feed.refresh();
    expect(feed.known()).toMatchObject([{ ruleId: undefined, charge: undefined, amount: "1" }]);
  });
});

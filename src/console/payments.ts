import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { transferredAmount } from "../stellar/assets.js";
import { rpcServer, type NetworkConfig } from "../stellar/network.js";
import { LEAD_RULE_ID } from "../stipend/account.js";
import { errorMessage } from "../util/errors.js";

/** A stablecoin transfer out of the stipend account, as recorded by the token contract. */
export interface Payment {
  /** Id of the transfer event. One transaction can make several payments. */
  readonly id: string;
  readonly txHash: string;
  readonly ledger: number;
  readonly at: string;
  readonly payee: string;
  /** Token units as a decimal string. */
  readonly amount: string;
  /**
   * Context rule that was charged for the payment. Identifies the agent, or
   * the lead. Undefined when the transaction does not settle the question.
   */
  readonly ruleId: number | undefined;
}

/**
 * Finds out which rule of an account paid in a transaction, from the changes
 * the transaction made to the ledger.
 *
 * The policy updates an agent's budget entry in every payment the agent makes,
 * and only the policy can write there. That makes it proof, unlike the signed
 * envelope: whoever submits a transaction can attach authorization entries
 * that nothing ever checks and that name any rule they like.
 */
export function chargedRule(
  meta: xdr.TransactionMeta,
  policyId: string,
  accountId: string,
): number | undefined {
  if (meta.type !== "v3" && meta.type !== "v4") return undefined;
  const rules = new Set<number>();
  for (const { changes } of meta.value.operations) {
    for (const change of changes) {
      if (change.type !== "ledgerEntryUpdated") continue;
      const { data } = change.value;
      if (data.type !== "contractData") continue;
      const { contract, key } = data.contractData;
      if (Address.fromScAddress(contract).toString() !== policyId) continue;
      // DataKey::Budget(account, rule id)
      const [kind, account, ruleId] = scValToNative(key) as [unknown, unknown, unknown];
      if (kind === "Budget" && account === accountId && typeof ruleId === "number") {
        rules.add(ruleId);
      }
    }
  }
  const [only] = rules;
  // Agents cannot move money without the policy noticing, so this was a lead.
  if (only === undefined) return LEAD_RULE_ID;
  return rules.size === 1 ? only : undefined;
}

const PAGE_SIZE = 200;
const MAX_KEPT = 500;

/** The ledger an event cursor points into. Cursors are `<operation id>-<event index>`. */
const ledgerOf = (cursor: string): number => Number(BigInt(cursor.split("-")[0] ?? "0") >> 32n);

export interface PaymentFeedOptions {
  readonly accountId: string;
  readonly policyId: string;
  readonly tokenContractId: string;
  /** Ledger the account was created on; nothing earlier can concern it. */
  readonly startLedger: number;
  readonly network: NetworkConfig;
  /** Source of events and transactions. Defaults to Stellar RPC; tests supply their own. */
  readonly server?: Pick<ReturnType<typeof rpcServer>, "getEvents" | "getTransaction">;
}

/**
 * Follows the account's outgoing payments by reading the token contract's
 * `transfer` events from Stellar RPC. The chain is the only source: nothing
 * is recorded when a payment is made, so the feed cannot drift from reality.
 */
export class PaymentFeed {
  private readonly payments: Payment[] = [];
  private readonly server: NonNullable<PaymentFeedOptions["server"]>;
  /** Where to read on: a cursor once something has been read, a ledger before that. */
  private position: { cursor: string } | { startLedger: number };
  private refreshing: Promise<void> | undefined;

  constructor(private readonly options: PaymentFeedOptions) {
    this.server = options.server ?? rpcServer(options.network);
    this.position = { startLedger: options.startLedger };
  }

  /** Payments seen so far, newest first. */
  known(): Payment[] {
    return [...this.payments].reverse();
  }

  /** Reads everything that is new since the last time. */
  refresh(): Promise<void> {
    // Collapse concurrent refreshes into one so events are never read twice.
    this.refreshing ??= this.readOn().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async readOn(): Promise<void> {
    const filters = [
      {
        type: "contract" as const,
        contractIds: [this.options.tokenContractId],
        topics: [
          [
            xdr.ScVal.scvSymbol("transfer").toXdr("base64"),
            Address.fromString(this.options.accountId).toScVal().toXdr("base64"),
            "*",
            "*",
          ],
        ],
      },
    ];

    for (;;) {
      let page;
      try {
        page = await this.server.getEvents({ ...this.position, filters, limit: PAGE_SIZE });
      } catch (error) {
        const range = /ledger range: (\d+) - (\d+)/.exec(errorMessage(error));
        if (!range) throw error;
        const [oldest, newest] = [Number(range[1]), Number(range[2])];
        const wanted =
          "cursor" in this.position ? ledgerOf(this.position.cursor) : this.position.startLedger;
        // The account is newer than anything this RPC node has seen; nothing to read yet.
        if (wanted > newest) return;
        if (wanted >= oldest) throw error;
        // RPC only keeps a window of recent ledgers. Go on from its oldest one.
        this.position = { startLedger: oldest };
        continue;
      }
      // Oldest first. The position moves on only after a page is recorded, so
      // a failure in the middle is made up for next time.
      for (const event of page.events) await this.record(event);
      if (this.payments.length > MAX_KEPT) {
        this.payments.splice(0, this.payments.length - MAX_KEPT);
      }
      const stuck = "cursor" in this.position && this.position.cursor === page.cursor;
      this.position = { cursor: page.cursor };
      // One call scans a limited stretch of ledgers, so an empty page does not mean the end.
      if (stuck || ledgerOf(page.cursor) >= page.latestLedger) return;
    }
  }

  private async record(event: {
    id: string;
    txHash: string;
    ledger: number;
    ledgerClosedAt: string;
    topic: xdr.ScVal[];
    value: xdr.ScVal;
  }): Promise<void> {
    if (this.payments.some((payment) => payment.id === event.id)) return;
    const payee = event.topic[2];
    const amount = transferredAmount(event.value);
    if (!payee || amount === undefined) return;
    this.payments.push({
      id: event.id,
      txHash: event.txHash,
      ledger: event.ledger,
      at: event.ledgerClosedAt,
      payee: String(scValToNative(payee)),
      amount: amount.toString(),
      ruleId: await this.ruleOf(event.txHash, event.ledger),
    });
  }

  private async ruleOf(txHash: string, ledger: number): Promise<number | undefined> {
    const tx = await this.server.getTransaction(txHash);
    if (!("resultMetaXdr" in tx)) {
      // A node that lags behind the one that listed the event. Ask again next time.
      if (ledger >= tx.oldestLedger) throw new Error(`RPC does not know transaction ${txHash} yet`);
      return undefined;
    }
    const { policyId, accountId } = this.options;
    try {
      return chargedRule(tx.resultMetaXdr, policyId, accountId);
    } catch (error) {
      // One payment that cannot be attributed must not hide all the others.
      console.error(`[console] cannot tell who paid in ${txHash}:`, errorMessage(error));
      return undefined;
    }
  }
}

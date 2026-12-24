import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { transferredAmount } from "../stellar/assets.js";
import { rpcServer, type NetworkConfig } from "../stellar/network.js";
import { LEAD_RULE_ID } from "../stipend/account.js";
import type { RawBudget } from "../stipend/types.js";
import { errorMessage } from "../util/errors.js";

/**
 * How a payment got past the policy, read from the change it made to the
 * agent's budget entry.
 */
export type Charge =
  /** It fit the budget, which was charged `usd` US dollars with seven decimals. */
  | { readonly route: "budget"; readonly usd: bigint }
  /** It used up a one-time approval the lead signed for exactly this vendor and amount. */
  | { readonly route: "approval"; readonly amount: bigint };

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
  /** Undefined for the lead's own payments and when the ledger does not say. */
  readonly charge: Charge | undefined;
}

/** Who paid in a transaction, and through which route of the policy. */
export interface Attribution {
  readonly ruleId: number | undefined;
  readonly charge: Charge | undefined;
}

type RawUsage = RawBudget["usage"];

/**
 * Finds out which rule of an account paid in a transaction, and how, from the
 * changes the transaction made to the ledger.
 *
 * The policy updates an agent's budget entry in every payment the agent makes,
 * and only the policy can write there. That makes it proof, unlike the signed
 * envelope: whoever submits a transaction can attach authorization entries
 * that nothing ever checks and that name any rule they like. Comparing the
 * entry before and after tells whether the budget was charged, and how much,
 * or whether a one-time approval was used up.
 */
export function attribute(
  meta: xdr.TransactionMeta,
  policyId: string,
  accountId: string,
): Attribution {
  const unknown: Attribution = { ruleId: undefined, charge: undefined };
  if (meta.type !== "v3" && meta.type !== "v4") return unknown;
  const before = new Map<number, RawUsage | undefined>();
  const after = new Map<number, RawUsage | undefined>();
  for (const { changes } of meta.value.operations) {
    for (const change of changes) {
      const kind = change.type;
      // The value before the transaction comes as `State`, or as `Restored` when
      // the entry was brought back from the archive in this same transaction.
      if (
        kind !== "ledgerEntryState" &&
        kind !== "ledgerEntryRestored" &&
        kind !== "ledgerEntryUpdated"
      )
        continue;
      const { data } = change.value;
      if (data.type !== "contractData") continue;
      const { contract, key, val } = data.contractData;
      if (Address.fromScAddress(contract).toString() !== policyId) continue;
      // DataKey::Budget(account, rule id)
      const [name, account, ruleId] = scValToNative(key) as [unknown, unknown, unknown];
      if (name !== "Budget" || account !== accountId || typeof ruleId !== "number") continue;
      const usage = usageOf(scValToNative(val));
      if (kind === "ledgerEntryUpdated") after.set(ruleId, usage);
      else before.set(ruleId, usage);
    }
  }
  const [only] = after.keys();
  // Agents cannot move money without the policy noticing, so this was a lead.
  if (only === undefined) return { ruleId: LEAD_RULE_ID, charge: undefined };
  if (after.size !== 1) return unknown;
  const [old, now] = [before.get(only), after.get(only)];
  return { ruleId: only, charge: old && now ? chargeBetween(old, now) : undefined };
}

/** The usage counters of a decoded budget, or undefined when it does not have their shape. */
function usageOf(budget: unknown): RawUsage | undefined {
  const usage = (budget as Partial<RawBudget> | null)?.usage;
  if (
    typeof usage?.payments !== "number" ||
    typeof usage.total_spent_usd !== "bigint" ||
    typeof usage.approved_spent !== "bigint"
  ) {
    return undefined;
  }
  return usage;
}

/**
 * What one payment did to a budget. Anything other than exactly one payment,
 * through exactly one route, is left unexplained rather than guessed at.
 */
function chargeBetween(before: RawUsage, after: RawUsage): Charge | undefined {
  if (after.payments !== before.payments + 1) return undefined;
  const usd = after.total_spent_usd - before.total_spent_usd;
  const approved = after.approved_spent - before.approved_spent;
  if (usd > 0n && approved === 0n) return { route: "budget", usd };
  if (usd === 0n && approved > 0n) return { route: "approval", amount: approved };
  return undefined;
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
      ...(await this.attributionOf(event.txHash, event.ledger, amount)),
    });
  }

  private async attributionOf(
    txHash: string,
    ledger: number,
    amount: bigint,
  ): Promise<Attribution> {
    const unknown: Attribution = { ruleId: undefined, charge: undefined };
    const tx = await this.server.getTransaction(txHash);
    if (!("resultMetaXdr" in tx)) {
      // A node that lags behind the one that listed the event. Ask again next time.
      if (ledger >= tx.oldestLedger) throw new Error(`RPC does not know transaction ${txHash} yet`);
      return unknown;
    }
    const { policyId, accountId } = this.options;
    let found: Attribution;
    try {
      found = attribute(tx.resultMetaXdr, policyId, accountId);
    } catch (error) {
      // One payment that cannot be attributed must not hide all the others.
      console.error(`[console] cannot tell who paid in ${txHash}:`, errorMessage(error));
      return unknown;
    }
    // An approval covers one exact amount; anything else is not this transfer's doing.
    if (found.charge?.route === "approval" && found.charge.amount !== amount) {
      return { ruleId: found.ruleId, charge: undefined };
    }
    return found;
  }
}

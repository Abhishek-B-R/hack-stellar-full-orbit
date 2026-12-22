import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { rpcServer, type NetworkConfig } from "../stellar/network.js";
import { errorMessage } from "../util/errors.js";

/** A stablecoin transfer out of the stipend account, as recorded by the token contract. */
export interface Payment {
  readonly txHash: string;
  readonly ledger: number;
  readonly at: string;
  readonly payee: string;
  /** Token units as a decimal string. */
  readonly amount: string;
}

const PAGE_SIZE = 200;
const MAX_KEPT = 500;

/**
 * Follows the account's outgoing payments by reading the token contract's
 * `transfer` events from Stellar RPC. The chain is the only source: nothing
 * is recorded when a payment is made, so the feed cannot drift from reality.
 */
export class PaymentFeed {
  private readonly payments: Payment[] = [];
  private nextLedger: number;
  private refreshing: Promise<void> | undefined;

  constructor(
    private readonly accountId: string,
    private readonly tokenContractId: string,
    /** Ledger the account was created on; nothing earlier can concern it. */
    startLedger: number,
    private readonly network: NetworkConfig,
  ) {
    this.nextLedger = startLedger;
  }

  /** Payments seen so far, newest first, after fetching anything new. */
  async latest(): Promise<Payment[]> {
    // Collapse concurrent refreshes into one so events are never read twice.
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = undefined;
    });
    await this.refreshing;
    return [...this.payments].reverse();
  }

  private async refresh(): Promise<void> {
    const server = rpcServer(this.network);
    const filter = {
      type: "contract" as const,
      contractIds: [this.tokenContractId],
      topics: [
        [
          xdr.ScVal.scvSymbol("transfer").toXdr("base64"),
          Address.fromString(this.accountId).toScVal().toXdr("base64"),
          "*",
          "*",
        ],
      ],
    };

    const { sequence: latestLedger } = await server.getLatestLedger();
    // Nothing has closed since the last refresh; RPC rejects a start beyond its newest ledger.
    if (this.nextLedger > latestLedger) return;
    let startLedger = this.nextLedger;
    for (;;) {
      let page;
      try {
        page = await server.getEvents({ startLedger, filters: [filter], limit: PAGE_SIZE });
      } catch (error) {
        // RPC only keeps a window of recent ledgers. Resume from its oldest one.
        const oldest = /ledger range: (\d+) - \d+/.exec(errorMessage(error))?.[1];
        if (!oldest || Number(oldest) <= startLedger) throw error;
        startLedger = Number(oldest);
        continue;
      }
      for (const event of page.events) {
        this.record(event);
      }
      if (page.events.length < PAGE_SIZE) break;
      const last = page.events[page.events.length - 1];
      if (!last) break;
      startLedger = last.ledger + 1;
    }
    this.nextLedger = latestLedger + 1;
    if (this.payments.length > MAX_KEPT) this.payments.splice(0, this.payments.length - MAX_KEPT);
  }

  private record(event: {
    txHash: string;
    ledger: number;
    ledgerClosedAt: string;
    topic: xdr.ScVal[];
    value: xdr.ScVal;
  }): void {
    if (this.payments.some((payment) => payment.txHash === event.txHash)) return;
    const payee = event.topic[2];
    if (!payee) return;
    // The amount is a bare i128, or a map carrying it when the payee is a muxed account.
    const value: unknown = scValToNative(event.value);
    const amount =
      typeof value === "bigint"
        ? value
        : typeof value === "object" && value !== null && "amount" in value
          ? (value as { amount: bigint }).amount
          : undefined;
    if (amount === undefined) return;
    this.payments.push({
      txHash: event.txHash,
      ledger: event.ledger,
      at: event.ledgerClosedAt,
      payee: String(scValToNative(payee)),
      amount: amount.toString(),
    });
  }
}

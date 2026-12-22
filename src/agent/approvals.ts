import type { Keypair } from "@stellar/stellar-sdk";
import type { RequestView } from "../console/app.js";
import { signApprovalRequest } from "../stipend/approval-request.js";
import type { Invoice } from "./wallet.js";

/** The team console could not take or answer an approval request. */
export class ApprovalRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalRequestError";
  }
}

const CONSOLE_TIMEOUT_MS = 20_000;

/** Client for the approval endpoints of the team console, used by agents. */
export class ApprovalClient {
  constructor(
    private readonly consoleUrl: string,
    private readonly accountId: string,
    private readonly agent: Keypair,
  ) {}

  /** Asks the lead to approve one payment that the budget refused. */
  async request(invoice: Invoice, reason: string): Promise<RequestView> {
    const signed = signApprovalRequest(this.agent, {
      accountId: this.accountId,
      token: invoice.token,
      payee: invoice.payee,
      amount: invoice.amount.toString(),
      resource: invoice.resource,
      reason,
    });
    return this.call("/api/requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(signed),
    });
  }

  /** Current state of a request made earlier. */
  status(requestId: string): Promise<RequestView> {
    return this.call(`/api/requests/${encodeURIComponent(requestId)}`);
  }

  private async call(path: string, init?: RequestInit): Promise<RequestView> {
    let response: Response;
    try {
      // A console that accepts the connection and never answers must not hang the tool call.
      response = await fetch(new URL(path, this.consoleUrl), {
        ...init,
        signal: AbortSignal.timeout(CONSOLE_TIMEOUT_MS),
      });
    } catch {
      throw new ApprovalRequestError(`the team console at ${this.consoleUrl} is not reachable`);
    }
    const body = (await response.json().catch(() => undefined)) as
      (RequestView & { message?: string }) | undefined;
    if (!response.ok || !body) {
      throw new ApprovalRequestError(
        body?.message ?? `the team console answered ${response.status}`,
      );
    }
    return body;
  }
}

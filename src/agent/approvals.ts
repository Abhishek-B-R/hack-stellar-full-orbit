import type { Keypair } from "@stellar/stellar-sdk";
import type { RequestView } from "../console/app.js";
import { signApprovalRequest } from "../stipend/approval-request.js";
import type { Invoice } from "./wallet.js";

/** The owner console could not take or answer an approval request. */
export class ApprovalRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalRequestError";
  }
}

/** Client for the approval endpoints of the owner console, used by agents. */
export class ApprovalClient {
  constructor(
    private readonly consoleUrl: string,
    private readonly accountId: string,
    private readonly agent: Keypair,
  ) {}

  /** Asks the owner to approve one payment that the policy refused. */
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
      response = await fetch(new URL(path, this.consoleUrl), init);
    } catch {
      throw new ApprovalRequestError(`the owner console at ${this.consoleUrl} is not reachable`);
    }
    const body = (await response.json().catch(() => undefined)) as
      (RequestView & { message?: string }) | undefined;
    if (!response.ok || !body) {
      throw new ApprovalRequestError(
        body?.message ?? `the owner console answered ${response.status}`,
      );
    }
    return body;
  }
}

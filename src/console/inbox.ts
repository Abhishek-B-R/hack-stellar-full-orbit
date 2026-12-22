import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { StipendErrorName } from "../stipend/errors.js";

export type RequestStatus = "pending" | "approving" | "approved" | "denied";

/** An approval request as the console tracks it. */
export interface ApprovalRequest {
  readonly id: string;
  readonly agentKey: string;
  /** The agent's context rule on the team account. */
  readonly ruleId: number;
  readonly agentLabel: string;
  readonly token: string;
  readonly payee: string;
  /** Token units as a decimal string. */
  readonly amount: string;
  readonly resource: string;
  readonly reason: string;
  /** The policy rule that refused the payment. */
  readonly deniedBy: StipendErrorName;
  readonly createdAt: string;
  status: RequestStatus;
  decidedAt?: string;
  /** Transaction that recorded the approval on chain. */
  approvalTx?: string;
}

export type NewApprovalRequest = Omit<ApprovalRequest, "id" | "createdAt" | "status">;

/**
 * The lead's inbox of approval requests.
 *
 * Requests are an off-chain convenience: they tell the lead what an agent
 * wants. The approval itself is an on-chain transaction, so losing this file
 * loses pending questions but never an authorization.
 */
export class ApprovalInbox {
  private readonly requests = new Map<string, ApprovalRequest>();

  /** @param file Where to persist the inbox, or undefined to keep it in memory only. */
  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      const stored = JSON.parse(readFileSync(file, "utf8")) as ApprovalRequest[];
      for (const request of stored) {
        // A crash in the middle of an approval leaves the outcome unknown; ask again.
        if (request.status === "approving") request.status = "pending";
        this.requests.set(request.id, request);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  /** All requests, newest first. */
  list(): ApprovalRequest[] {
    return [...this.requests.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): ApprovalRequest | undefined {
    return this.requests.get(id);
  }

  pendingFor(agentKey: string): ApprovalRequest[] {
    return this.list().filter(
      (request) =>
        request.agentKey === agentKey &&
        request.status !== "approved" &&
        request.status !== "denied",
    );
  }

  /** Adds a request, or returns the open one that already asks for the same payment. */
  add(request: NewApprovalRequest): ApprovalRequest {
    const duplicate = this.pendingFor(request.agentKey).find(
      (open) =>
        open.payee === request.payee &&
        open.amount === request.amount &&
        open.token === request.token &&
        open.resource === request.resource,
    );
    if (duplicate) return duplicate;

    const created: ApprovalRequest = {
      ...request,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      status: "pending",
    };
    this.requests.set(created.id, created);
    this.save();
    return created;
  }

  update(
    id: string,
    change: Partial<Pick<ApprovalRequest, "status" | "decidedAt" | "approvalTx">>,
  ): ApprovalRequest {
    const request = this.requests.get(id);
    if (!request) throw new Error(`unknown approval request ${id}`);
    Object.assign(request, change);
    this.save();
    return request;
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    // Write to a temporary file first so a crash cannot leave a half-written inbox.
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.list(), null, 2));
    renameSync(temporary, this.file);
  }
}

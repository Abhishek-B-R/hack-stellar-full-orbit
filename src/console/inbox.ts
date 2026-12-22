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
  readonly status: RequestStatus;
  readonly decidedAt?: string;
  /** Transaction that records the approval on chain. Known from just before it is sent. */
  readonly approvalTx?: string | undefined;
  /** Unix seconds after which `approvalTx` can no longer reach a ledger. */
  readonly approvalTxValidUntil?: number | undefined;
}

/** Decided requests worth keeping for the record. Older ones are dropped. */
const MAX_DECIDED = 100;

const isOpen = (request: ApprovalRequest) =>
  request.status === "pending" || request.status === "approving";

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
      for (const entry of stored) {
        // Stopped in the middle of an approval. Without a transaction nothing was
        // sent; with one, the console looks up what became of it.
        const unsent = entry.status === "approving" && !entry.approvalTx;
        this.requests.set(entry.id, unsent ? { ...entry, status: "pending" } : entry);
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
    return this.list().filter((request) => request.agentKey === agentKey && isOpen(request));
  }

  /** Adds a request, or returns the open one that already asks for the same payment. */
  add(request: NewApprovalRequest): ApprovalRequest {
    const duplicate = this.pendingFor(request.agentKey).find(
      (open) =>
        open.ruleId === request.ruleId &&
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
    this.store(created);
    return created;
  }

  update(
    id: string,
    change: Partial<
      Pick<ApprovalRequest, "status" | "decidedAt" | "approvalTx" | "approvalTxValidUntil">
    >,
  ): ApprovalRequest {
    const request = this.requests.get(id);
    if (!request) throw new Error(`unknown approval request ${id}`);
    const updated = { ...request, ...change };
    this.store(updated);
    return updated;
  }

  /** Denies whatever is still pending for an agent rule, for example once it is removed. */
  closeRule(ruleId: number): void {
    for (const request of this.list()) {
      if (request.ruleId !== ruleId || request.status !== "pending") continue;
      this.update(request.id, { status: "denied", decidedAt: new Date().toISOString() });
    }
  }

  /** Saves a request. If it cannot be written to disk, nothing changes in memory either. */
  private store(request: ApprovalRequest): void {
    const before = new Map(this.requests);
    this.requests.set(request.id, request);
    const decided = this.list().filter((entry) => !isOpen(entry));
    for (const { id } of decided.slice(MAX_DECIDED)) this.requests.delete(id);
    try {
      this.save();
    } catch (error) {
      this.requests.clear();
      for (const [id, entry] of before) this.requests.set(id, entry);
      throw error;
    }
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

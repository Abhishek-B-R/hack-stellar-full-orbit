import { createHash } from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { agentKeyOf } from "./account.js";

/**
 * What an agent asks its owner to approve: one payment the policy refused.
 * Amounts are token units encoded as decimal strings so the request survives JSON.
 */
export interface ApprovalRequestBody {
  readonly accountId: string;
  readonly agentKey: string;
  readonly token: string;
  readonly payee: string;
  readonly amount: string;
  /** URL of the resource the agent wants to buy. */
  readonly resource: string;
  /** The agent's own explanation, shown to the owner. */
  readonly reason: string;
  /** Unix time in seconds at which the request was made. */
  readonly timestamp: number;
}

export interface SignedApprovalRequest extends ApprovalRequestBody {
  /** Hex ed25519 signature by the agent key over `approvalRequestDigest`. */
  readonly signature: string;
}

/**
 * Digest an agent signs to prove a request comes from it. The fields are
 * length-prefixed so that no two different requests share an encoding.
 */
export function approvalRequestDigest(body: ApprovalRequestBody): Buffer {
  const fields = [
    "stipend-approval-request-v1",
    body.accountId,
    body.agentKey,
    body.token,
    body.payee,
    body.amount,
    body.resource,
    body.reason,
    body.timestamp.toString(),
  ];
  const hash = createHash("sha256");
  for (const field of fields) {
    const bytes = Buffer.from(field, "utf8");
    hash.update(`${bytes.length}:`);
    hash.update(bytes);
  }
  return hash.digest();
}

export function signApprovalRequest(
  agent: Keypair,
  body: Omit<ApprovalRequestBody, "agentKey" | "timestamp">,
  /** Unix seconds to stamp the request with. Defaults to now. */
  timestamp: number = Math.floor(Date.now() / 1000),
): SignedApprovalRequest {
  const complete: ApprovalRequestBody = {
    ...body,
    agentKey: agentKeyOf(agent),
    timestamp,
  };
  return {
    ...complete,
    signature: Buffer.from(agent.sign(approvalRequestDigest(complete))).toString("hex"),
  };
}

/** Checks that `request` was signed by the agent key it names. */
export function verifyApprovalRequest(request: SignedApprovalRequest): boolean {
  try {
    const publicKey = StrKey.encodeEd25519PublicKey(Buffer.from(request.agentKey, "hex"));
    return Keypair.fromPublicKey(publicKey).verify(
      approvalRequestDigest(request),
      Buffer.from(request.signature, "hex"),
    );
  } catch {
    return false;
  }
}

import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** What an agent key may spend. Mirrors `Policy` in the contract. Amounts are token units. */
export interface Policy {
  readonly token: string;
  readonly payees: readonly string[];
  readonly perCallLimit: bigint;
  readonly periodLimit: bigint;
  readonly periodLedgers: number;
  readonly totalLimit: bigint;
  readonly validUntil: number;
}

export interface Usage {
  readonly periodStart: number;
  readonly periodSpent: bigint;
  /** Spent under the policy in total; counts against `totalLimit`. */
  readonly totalSpent: bigint;
  /** Spent through one-time approvals; counts against no budget. */
  readonly approvedSpent: bigint;
  readonly payments: number;
}

export interface Approval {
  readonly payee: string;
  readonly amount: bigint;
  readonly validUntil: number;
}

export interface AgentState {
  /** Hex encoded ed25519 public key of the agent. */
  readonly key: string;
  readonly label: string;
  readonly policy: Policy;
  readonly usage: Usage;
  readonly approvals: readonly Approval[];
  readonly frozen: boolean;
}

/** How the contract would authorize a payment. */
export type Route = "Policy" | "Approval";

const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const u32 = (value: number) => nativeToScVal(value, { type: "u32" });
const address = (value: string) => Address.fromString(value).toScVal();

/** Encodes a contract struct. Soroban requires map keys in sorted order. */
function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const entries = Object.keys(fields)
    .sort()
    .map((key) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: fields[key]! }));
  return xdr.ScVal.scvMap(entries);
}

export function policyToScVal(policy: Policy): xdr.ScVal {
  return struct({
    token: address(policy.token),
    payees: xdr.ScVal.scvVec(policy.payees.map(address)),
    per_call_limit: i128(policy.perCallLimit),
    period_limit: i128(policy.periodLimit),
    period_ledgers: u32(policy.periodLedgers),
    total_limit: i128(policy.totalLimit),
    valid_until: u32(policy.validUntil),
  });
}

/** Encodes the `Signature` struct the contract expects in an authorization entry. */
export function signatureToScVal(publicKey: Uint8Array, signature: Uint8Array): xdr.ScVal {
  return struct({
    public_key: xdr.ScVal.scvBytes(Buffer.from(publicKey)),
    signature: xdr.ScVal.scvBytes(Buffer.from(signature)),
  });
}

/** Shape of an `Agent` after `scValToNative`. */
export interface RawAgent {
  label: string;
  frozen: boolean;
  policy: {
    token: string;
    payees: string[];
    per_call_limit: bigint;
    period_limit: bigint;
    period_ledgers: number;
    total_limit: bigint;
    valid_until: number;
  };
  usage: {
    period_start: number;
    period_spent: bigint;
    total_spent: bigint;
    approved_spent: bigint;
    payments: number;
  };
  approvals: { payee: string; amount: bigint; valid_until: number }[];
}

export function agentFromRaw(key: string, raw: RawAgent): AgentState {
  return {
    key,
    label: raw.label,
    frozen: raw.frozen,
    policy: {
      token: raw.policy.token,
      payees: raw.policy.payees,
      perCallLimit: raw.policy.per_call_limit,
      periodLimit: raw.policy.period_limit,
      periodLedgers: raw.policy.period_ledgers,
      totalLimit: raw.policy.total_limit,
      validUntil: raw.policy.valid_until,
    },
    usage: {
      periodStart: raw.usage.period_start,
      periodSpent: raw.usage.period_spent,
      totalSpent: raw.usage.total_spent,
      approvedSpent: raw.usage.approved_spent,
      payments: raw.usage.payments,
    },
    approvals: raw.approvals.map((approval) => ({
      payee: approval.payee,
      amount: approval.amount,
      validUntil: approval.valid_until,
    })),
  };
}

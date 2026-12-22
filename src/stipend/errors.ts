/** Error codes of the stipend-account contract. Must match `Error` in `contracts/stipend-account/src/types.rs`. */
export const STIPEND_ERRORS = {
  1: { name: "UnknownAgent", message: "this key is not a registered agent of the account" },
  2: { name: "AgentFrozen", message: "the owner has frozen this agent" },
  3: { name: "AgentExpired", message: "the agent key has expired" },
  4: { name: "ContextNotAllowed", message: "agents may only authorize plain token transfers" },
  5: { name: "TokenNotAllowed", message: "the policy does not allow spending this token" },
  6: { name: "PayeeNotAllowed", message: "the payee is not on the agent's allowlist" },
  7: { name: "OverPerCallLimit", message: "the amount is above the agent's per-call limit" },
  8: { name: "OverPeriodLimit", message: "the payment would exceed the budget for this period" },
  9: { name: "OverTotalLimit", message: "the payment would exceed the agent's lifetime budget" },
  10: { name: "InvalidAmount", message: "amounts must be positive" },
  11: { name: "InvalidPolicy", message: "the policy or approval is malformed" },
  12: { name: "TooManyAgents", message: "the account already holds the maximum number of agents" },
  13: {
    name: "TooManyApprovals",
    message: "the agent already has the maximum number of pending approvals",
  },
  14: { name: "Overflow", message: "a running total would overflow" },
} as const;

export type StipendErrorCode = keyof typeof STIPEND_ERRORS;
export type StipendErrorName = (typeof STIPEND_ERRORS)[StipendErrorCode]["name"];

/** Refusals an owner can lift with a one-time approval. */
const APPROVABLE: ReadonlySet<StipendErrorName> = new Set([
  "PayeeNotAllowed",
  "OverPerCallLimit",
  "OverPeriodLimit",
  "OverTotalLimit",
]);

/** A refusal by the account contract, decoded into something a person or an agent can act on. */
export class PolicyDeniedError extends Error {
  readonly reason: StipendErrorName;

  constructor(readonly code: StipendErrorCode) {
    super(`payment refused by the account policy: ${STIPEND_ERRORS[code].message}`);
    this.name = "PolicyDeniedError";
    this.reason = STIPEND_ERRORS[code].name;
  }

  /** Whether asking the owner for a one-time approval can get this payment through. */
  get approvable(): boolean {
    return APPROVABLE.has(this.reason);
  }
}

/**
 * Finds a stipend-account error code in a Soroban diagnostic string such as
 * `HostError: Error(Contract, #6)`.
 */
export function parseContractError(detail: string): StipendErrorCode | undefined {
  const match = /Error\(Contract, #(\d+)\)/.exec(detail);
  if (!match) return undefined;
  const code = Number(match[1]);
  return code in STIPEND_ERRORS ? (code as StipendErrorCode) : undefined;
}

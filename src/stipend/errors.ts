/** Error codes of the stipend-policy contract. Must match `Error` in `contracts/stipend-policy/src/types.rs`. */
export const STIPEND_ERRORS = {
  1: { name: "NotInstalled", message: "this key has no budget on the team account" },
  2: { name: "Frozen", message: "the lead has frozen this agent" },
  3: { name: "Expired", message: "the agent's key has expired" },
  4: { name: "ContextNotAllowed", message: "agents may only authorize plain token transfers" },
  5: { name: "PayeeNotAllowed", message: "the vendor is not on the agent's allowlist" },
  6: { name: "OverPerCallLimit", message: "the payment is worth more than the per-call limit" },
  7: { name: "OverPeriodLimit", message: "the payment would exceed this month's budget" },
  8: { name: "InvalidAmount", message: "amounts must be positive" },
  9: { name: "InvalidParams", message: "the budget or approval is malformed" },
  10: {
    name: "TooManyApprovals",
    message: "the agent already has the maximum number of pending approvals",
  },
  11: { name: "Overflow", message: "a running total would overflow" },
  12: { name: "PriceUnavailable", message: "the price oracle has no USD price for the token" },
  13: { name: "StalePrice", message: "the price oracle's latest USD price is too old" },
  14: { name: "SignerMissing", message: "the agent's signature is missing" },
  15: { name: "AlreadyInstalled", message: "this rule already has a budget" },
  16: { name: "TooManyRules", message: "the account already has the maximum number of agents" },
} as const;

export type StipendErrorCode = keyof typeof STIPEND_ERRORS;
export type StipendErrorName = (typeof STIPEND_ERRORS)[StipendErrorCode]["name"];

/** Refusals the lead can lift with a one-time approval. */
const APPROVABLE: ReadonlySet<StipendErrorName> = new Set([
  "PayeeNotAllowed",
  "OverPerCallLimit",
  "OverPeriodLimit",
  "PriceUnavailable",
  "StalePrice",
]);

/** A refusal by the budget policy, decoded into something a person or an agent can act on. */
export class PolicyDeniedError extends Error {
  readonly reason: StipendErrorName;

  constructor(readonly code: StipendErrorCode) {
    super(`payment refused by the budget policy: ${STIPEND_ERRORS[code].message}`);
    this.name = "PolicyDeniedError";
    this.reason = STIPEND_ERRORS[code].name;
  }

  /** Whether asking the lead for a one-time approval can get this payment through. */
  get approvable(): boolean {
    return APPROVABLE.has(this.reason);
  }
}

/**
 * Finds a stipend-policy error code in a Soroban diagnostic string such as
 * `HostError: Error(Contract, #6)`.
 */
export function parseContractError(detail: string): StipendErrorCode | undefined {
  const match = /Error\(Contract, #(\d+)\)/.exec(detail);
  if (!match) return undefined;
  const code = Number(match[1]);
  return code in STIPEND_ERRORS ? (code as StipendErrorCode) : undefined;
}

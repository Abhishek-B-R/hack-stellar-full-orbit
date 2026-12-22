import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** Budgets are kept in US dollars with seven decimals, like Stellar assets. */
export const USD_DECIMALS = 7;

/** What the lead allows one agent to spend. Mirrors `BudgetParams` in the policy contract. */
export interface BudgetParams {
  /** Vendors the agent may pay without asking. */
  readonly payees: readonly string[];
  /** Largest single payment, in USD units (seven decimals). */
  readonly perCallUsd: bigint;
  /** Most the agent may spend per period, in USD units. */
  readonly periodUsd: bigint;
  /** Length of a budget period in ledgers. */
  readonly periodLedgers: number;
  /** Reflector price feed contract quoting in USD. */
  readonly oracle: string;
  /** Symbol under which the oracle lists the token. */
  readonly oracleAsset: string;
  /** Oldest oracle price that is still trusted, in seconds. */
  readonly maxPriceAge: number;
}

export interface Usage {
  readonly periodStart: number;
  /** USD spent under the budget in the current period. */
  readonly periodSpentUsd: bigint;
  /** USD spent under the budget since it was created. */
  readonly totalSpentUsd: bigint;
  /** Token units paid through one-time approvals, outside the budget. */
  readonly approvedSpent: bigint;
  readonly payments: number;
}

export interface Approval {
  readonly payee: string;
  /** Token units. */
  readonly amount: bigint;
  readonly validUntil: number;
}

/** One agent of a team account: its context rule on the account plus its budget in the policy. */
export interface AgentState {
  /** Id of the agent's context rule on the smart account. */
  readonly ruleId: number;
  /** Hex encoded ed25519 public key of the agent's session key. */
  readonly key: string;
  readonly label: string;
  /** Last ledger on which the key is valid; undefined when it never expires. */
  readonly validUntil: number | undefined;
  /** Token contract the agent may spend. */
  readonly token: string;
  readonly params: BudgetParams;
  readonly usage: Usage;
  readonly approvals: readonly Approval[];
  readonly frozen: boolean;
}

/** How the policy would authorize a payment. */
export type Route = "Budget" | "Approval";

export const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
export const u32 = (value: number) => nativeToScVal(value, { type: "u32" });
export const u64 = (value: number | bigint) => nativeToScVal(value, { type: "u64" });
export const address = (value: string) => Address.fromString(value).toScVal();
export const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
export const bytes = (value: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(value));

/** Encodes a contract struct. Soroban requires map keys in sorted order. */
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const entries = Object.keys(fields)
    .sort()
    .map((key) => new xdr.ScMapEntry({ key: symbol(key), val: fields[key]! }));
  return xdr.ScVal.scvMap(entries);
}

/** Encodes a variant of a contract enum that carries values. */
export function variant(name: string, ...values: xdr.ScVal[]): xdr.ScVal {
  return xdr.ScVal.scvVec([symbol(name), ...values]);
}

export function budgetParamsToScVal(params: BudgetParams): xdr.ScVal {
  return struct({
    payees: xdr.ScVal.scvVec(params.payees.map(address)),
    per_call_usd: i128(params.perCallUsd),
    period_usd: i128(params.periodUsd),
    period_ledgers: u32(params.periodLedgers),
    oracle: address(params.oracle),
    oracle_asset: symbol(params.oracleAsset),
    max_price_age: u64(params.maxPriceAge),
  });
}

/** Shape of a `Budget` after `scValToNative`. */
export interface RawBudget {
  token: string;
  token_decimals: number;
  oracle_decimals: number;
  frozen: boolean;
  params: {
    payees: string[];
    per_call_usd: bigint;
    period_usd: bigint;
    period_ledgers: number;
    oracle: string;
    oracle_asset: string;
    max_price_age: bigint;
  };
  usage: {
    period_start: number;
    period_spent_usd: bigint;
    total_spent_usd: bigint;
    approved_spent: bigint;
    payments: number;
  };
  approvals: { payee: string; amount: bigint; valid_until: number }[];
}

/** Shape of an OpenZeppelin `ContextRule` after `scValToNative`. */
export interface RawContextRule {
  id: number;
  name: string;
  /** `["Default"]`, `["CallContract", address]` and so on. */
  context_type: unknown[];
  /** `["External", verifier, keyData]` or `["Delegated", address]`. */
  signers: unknown[][];
  signer_ids: number[];
  policies: string[];
  policy_ids: number[];
  valid_until: number | null;
}

/** Hex key of the rule's ed25519 signer registered through `verifierId`, if it has exactly one. */
export function agentKeyOfRule(rule: RawContextRule, verifierId: string): string | undefined {
  if (rule.signers.length !== 1) return undefined;
  const [kind, verifier, keyData] = rule.signers[0] ?? [];
  if (kind !== "External" || verifier !== verifierId || !(keyData instanceof Uint8Array)) {
    return undefined;
  }
  return keyData.length === 32 ? Buffer.from(keyData).toString("hex") : undefined;
}

export function agentFromRaw(rule: RawContextRule, key: string, raw: RawBudget): AgentState {
  return {
    ruleId: rule.id,
    key,
    label: rule.name,
    validUntil: rule.valid_until ?? undefined,
    token: raw.token,
    frozen: raw.frozen,
    params: {
      payees: raw.params.payees,
      perCallUsd: raw.params.per_call_usd,
      periodUsd: raw.params.period_usd,
      periodLedgers: raw.params.period_ledgers,
      oracle: raw.params.oracle,
      oracleAsset: raw.params.oracle_asset,
      maxPriceAge: Number(raw.params.max_price_age),
    },
    usage: {
      periodStart: raw.usage.period_start,
      periodSpentUsd: raw.usage.period_spent_usd,
      totalSpentUsd: raw.usage.total_spent_usd,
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

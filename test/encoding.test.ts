import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  CONTRACTS,
  SHARED_CONTRACTS,
  readDeployment,
  readWasm,
  wasmHashOf,
} from "../src/deploy/deployment.js";
import {
  agentFromRaw,
  agentKeyOfRule,
  budgetParamsToScVal,
  type BudgetParams,
  type RawContextRule,
} from "../src/stipend/types.js";

const ORACLE = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const VERIFIER = "CB47XLZWDQ4UIXKBEHC4RC264JRQMV2YNQ53Y2LLVVI4YGPOFLV2Y6UD";

const params: BudgetParams = {
  payees: [Keypair.random().publicKey()],
  perCallUsd: 100_000n,
  periodUsd: 500_000n,
  periodLedgers: 518_400,
  oracle: ORACLE,
  oracleAsset: "USDC",
  maxPriceAge: 3_600,
};

function rule(overrides: Partial<RawContextRule> = {}): RawContextRule {
  return {
    id: 3,
    name: "bot",
    context_type: ["CallContract", ORACLE],
    signers: [["External", VERIFIER, new Uint8Array(32).fill(0xab)]],
    signer_ids: [1],
    policies: [ORACLE],
    policy_ids: [0],
    valid_until: 5,
    ...overrides,
  };
}

describe("contract value encoding", () => {
  it("encodes a budget as a map with sorted symbol keys, as Soroban requires", () => {
    const value = budgetParamsToScVal(params);
    const keys =
      value.type === "scvMap" ? (value.map ?? []).map((entry) => scValToNative(entry.key)) : [];
    expect(keys).toEqual([
      "max_price_age",
      "oracle",
      "oracle_asset",
      "payees",
      "per_call_usd",
      "period_ledgers",
      "period_usd",
    ]);
  });

  it("keeps 128-bit amounts and addresses intact", () => {
    const decoded = scValToNative(
      budgetParamsToScVal({ ...params, periodUsd: 2n ** 100n }),
    ) as Record<string, unknown>;
    expect(decoded.period_usd).toBe(2n ** 100n);
    expect(decoded.oracle).toBe(ORACLE);
    expect(decoded.payees).toEqual(params.payees);
    expect(decoded.max_price_age).toBe(3_600n);
  });

  it("maps a context rule and its budget to the client shape", () => {
    const agent = agentFromRaw(rule(), "ab".repeat(32), {
      token: ORACLE,
      token_decimals: 7,
      oracle_decimals: 14,
      frozen: true,
      params: {
        payees: [...params.payees],
        per_call_usd: 1n,
        period_usd: 2n,
        period_ledgers: 3,
        oracle: ORACLE,
        oracle_asset: "USDC",
        max_price_age: 4n,
      },
      usage: {
        period_start: 6,
        period_spent_usd: 7n,
        total_spent_usd: 8n,
        approved_spent: 9n,
        payments: 10,
      },
      approvals: [{ payee: params.payees[0]!, amount: 11n, valid_until: 12 }],
    });
    expect(agent).toMatchObject({
      ruleId: 3,
      label: "bot",
      validUntil: 5,
      frozen: true,
      params: { perCallUsd: 1n, periodUsd: 2n, periodLedgers: 3, maxPriceAge: 4 },
      usage: { periodStart: 6, periodSpentUsd: 7n, totalSpentUsd: 8n, approvedSpent: 9n },
      approvals: [{ amount: 11n, validUntil: 12 }],
    });
  });

  it("recognizes an agent rule only by a single ed25519 key of the expected verifier", () => {
    expect(agentKeyOfRule(rule(), VERIFIER)).toBe("ab".repeat(32));
    expect(agentKeyOfRule(rule(), ORACLE)).toBeUndefined();
    expect(agentKeyOfRule(rule({ signers: [] }), VERIFIER)).toBeUndefined();
    expect(agentKeyOfRule(rule({ signers: [["Delegated", ORACLE]] }), VERIFIER)).toBeUndefined();
    const passkey = [["External", VERIFIER, new Uint8Array(65)]];
    expect(agentKeyOfRule(rule({ signers: passkey }), VERIFIER)).toBeUndefined();
  });
});

describe("committed deployment", () => {
  const deployment = readDeployment();

  it.each(CONTRACTS)("records the hash of the committed %s build", (name) => {
    expect(deployment?.code[name].wasmHash).toBe(wasmHashOf(readWasm(name)));
  });

  it.each(SHARED_CONTRACTS)("records where the shared %s runs", (name) => {
    expect(deployment?.shared[name].contractId).toMatch(/^C[A-Z2-7]{55}$/);
    expect(deployment?.shared[name].deployTx).toMatch(/^[0-9a-f]{64}$/);
  });
});

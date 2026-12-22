import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { TESTNET_USDC, tokenInfo } from "../src/stellar/assets.js";
import { readCodeDeployment, readWasm, wasmHashOf } from "../src/deploy/code.js";
import {
  agentFromRaw,
  policyToScVal,
  signatureToScVal,
  type Policy,
} from "../src/stipend/types.js";

/** Contract address of Circle's testnet USDC: public, not a credential. */
const USDC_CONTRACT = tokenInfo(TESTNET_USDC).contractId;

const policy: Policy = {
  token: USDC_CONTRACT,
  payees: [Keypair.random().publicKey()],
  perCallLimit: 100_000n,
  periodLimit: 500_000n,
  periodLedgers: 17_280,
  totalLimit: 2_500_000n,
  validUntil: 6_400_000,
};

describe("contract value encoding", () => {
  it("encodes a policy as a map with sorted symbol keys, as Soroban requires", () => {
    const value = policyToScVal(policy);
    expect(value.type).toBe("scvMap");
    const keys =
      value.type === "scvMap" ? (value.map ?? []).map((entry) => scValToNative(entry.key)) : [];
    expect(keys).toEqual([...keys].sort());
    expect(keys).toEqual([
      "payees",
      "per_call_limit",
      "period_ledgers",
      "period_limit",
      "token",
      "total_limit",
      "valid_until",
    ]);
  });

  it("keeps 128-bit amounts and addresses intact", () => {
    const decoded = scValToNative(policyToScVal({ ...policy, totalLimit: 2n ** 100n })) as Record<
      string,
      unknown
    >;
    expect(decoded.total_limit).toBe(2n ** 100n);
    expect(decoded.token).toBe(policy.token);
    expect(decoded.payees).toEqual(policy.payees);
    expect(decoded.valid_until).toBe(policy.validUntil);
  });

  it("encodes a signature as { public_key, signature } bytes", () => {
    const agent = Keypair.random();
    const signature = agent.sign(Buffer.alloc(32, 1));
    const decoded = scValToNative(signatureToScVal(agent.rawPublicKey(), signature)) as Record<
      string,
      Uint8Array
    >;
    expect(Object.keys(decoded)).toEqual(["public_key", "signature"]);
    expect(Buffer.from(decoded.public_key!).equals(Buffer.from(agent.rawPublicKey()))).toBe(true);
    expect(decoded.signature).toHaveLength(64);
  });

  it("maps a decoded agent to the client shape", () => {
    const agent = agentFromRaw("ab".repeat(32), {
      label: "bot",
      frozen: true,
      policy: {
        token: policy.token,
        payees: [...policy.payees],
        per_call_limit: 1n,
        period_limit: 2n,
        period_ledgers: 3,
        total_limit: 4n,
        valid_until: 5,
      },
      usage: {
        period_start: 6,
        period_spent: 7n,
        total_spent: 8n,
        approved_spent: 9n,
        payments: 10,
      },
      approvals: [{ payee: policy.payees[0]!, amount: 11n, valid_until: 12 }],
    });
    expect(agent).toMatchObject({
      label: "bot",
      frozen: true,
      policy: {
        perCallLimit: 1n,
        periodLimit: 2n,
        periodLedgers: 3,
        totalLimit: 4n,
        validUntil: 5,
      },
      usage: { periodStart: 6, periodSpent: 7n, totalSpent: 8n, approvedSpent: 9n, payments: 10 },
      approvals: [{ amount: 11n, validUntil: 12 }],
    });
  });
});

describe("committed deployment", () => {
  it("records the hash of the committed contract build", () => {
    const deployment = readCodeDeployment();
    expect(deployment?.network).toBe("testnet");
    expect(deployment?.wasmHash).toBe(wasmHashOf(readWasm()));
    expect(deployment?.uploadTx).toMatch(/^[0-9a-f]{64}$/);
  });
});

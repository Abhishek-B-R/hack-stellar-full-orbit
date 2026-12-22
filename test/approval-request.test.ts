import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { agentKeyOf } from "../src/stipend/account.js";
import {
  approvalRequestDigest,
  signApprovalRequest,
  verifyApprovalRequest,
} from "../src/stipend/approval-request.js";
import { TESTNET_USDC, tokenInfo } from "../src/stellar/assets.js";

/** Contract address of Circle's testnet USDC: public, not a credential. */
const USDC_CONTRACT = tokenInfo(TESTNET_USDC).contractId;

const agent = Keypair.random();
const body = {
  accountId: "CD5FFQNJ25QRGN5PMUUJP6H3MK6P5HZZPR5UKYPRBTIDAZMEBUCQJWOD",
  token: USDC_CONTRACT,
  payee: Keypair.random().publicKey(),
  amount: "7500000",
  resource: "http://127.0.0.1:4021/v1/research/market-brief?symbols=XLM",
  reason: "needed for the report",
};

describe("approval request signatures", () => {
  it("verifies a request signed by the agent it names", () => {
    const signed = signApprovalRequest(agent, body);
    expect(signed.agentKey).toBe(agentKeyOf(agent));
    expect(verifyApprovalRequest(signed)).toBe(true);
  });

  it("rejects a request whose fields were changed after signing", () => {
    const signed = signApprovalRequest(agent, body);
    expect(verifyApprovalRequest({ ...signed, amount: "75000000" })).toBe(false);
    expect(verifyApprovalRequest({ ...signed, payee: Keypair.random().publicKey() })).toBe(false);
    expect(verifyApprovalRequest({ ...signed, reason: "something else" })).toBe(false);
    expect(verifyApprovalRequest({ ...signed, timestamp: signed.timestamp + 1 })).toBe(false);
  });

  it("rejects a request that claims another agent's key", () => {
    const signed = signApprovalRequest(agent, body);
    expect(verifyApprovalRequest({ ...signed, agentKey: agentKeyOf(Keypair.random()) })).toBe(
      false,
    );
  });

  it("rejects malformed keys and signatures without throwing", () => {
    const signed = signApprovalRequest(agent, body);
    expect(verifyApprovalRequest({ ...signed, agentKey: "zz" })).toBe(false);
    expect(verifyApprovalRequest({ ...signed, signature: "00" })).toBe(false);
  });

  it("gives different digests to requests that differ only in field boundaries", () => {
    const base = { ...body, agentKey: agentKeyOf(agent), timestamp: 1 };
    const a = approvalRequestDigest({ ...base, resource: "ab", reason: "c" });
    const b = approvalRequestDigest({ ...base, resource: "a", reason: "bc" });
    expect(a.equals(b)).toBe(false);
  });
});

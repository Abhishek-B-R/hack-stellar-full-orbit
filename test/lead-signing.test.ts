import { Account, Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { LeadSigning } from "../src/console/lead.js";
import { authorizingRule } from "../src/console/payments.js";
import { invocation } from "../src/stellar/contract.js";
import { TESTNET } from "../src/stellar/network.js";
import type { InvokeOptions, SubmittedTx } from "../src/stellar/tx.js";
import { SoftwarePasskey } from "../src/stipend/passkey.js";
import { address } from "../src/stipend/types.js";

const ACCOUNT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const OTHER = "CB47XLZWDQ4UIXKBEHC4RC264JRQMV2YNQ53Y2LLVVI4YGPOFLV2Y6UD";
const VERIFIER = "CDOTEOOGEVGPDJ464GQCTAMVULIESOLUWA73O5K3ONSXTPGFWCO6SZLS";
const RESULT: SubmittedTx = { hash: "ab".repeat(32), feeCharged: 0n, returnValue: undefined };

const passkey = SoftwarePasskey.generate();
const feePayer = Keypair.random();
const call = invocation(OTHER, "set_frozen", [address(ACCOUNT)]);

/** The authorization a recording simulation would ask `account` to sign for `call`. */
function authEntry(account: string): xdr.SorobanAuthorizationEntry {
  if (call.type !== "hostFunctionTypeInvokeContract") throw new Error("unexpected call");
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: xdr.ScAddress.fromXdr(scAddress(account)),
        nonce: 7n,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        call.invokeContract,
      ),
      subInvocations: [],
    }),
  });
}

function scAddress(contractId: string): Uint8Array {
  const value = address(contractId);
  if (value.type !== "scvAddress") throw new Error("expected an address");
  return value.address.toXdr();
}

/** A signing service whose transactions stay in this process. */
function signingWith(entries: xdr.SorobanAuthorizationEntry[], timeoutMs = 5_000) {
  const signed: xdr.SorobanAuthorizationEntry[] = [];
  const signing = new LeadSigning({
    accountId: ACCOUNT,
    webauthnVerifierId: VERIFIER,
    feePayer,
    network: TESTNET,
    timeoutMs,
    invoke: async (_func: xdr.HostFunction, options: InvokeOptions) => {
      signed.push(...((await options.signAuth?.(entries, 1_000)) ?? []));
      return RESULT;
    },
  });
  signing.register({
    credentialId: passkey.credentialId,
    publicKey: passkey.publicKey,
    ruleId: 5,
  });
  return { signing, signed };
}

const answer = (challenge: string) => passkey.assert(Buffer.from(challenge, "base64url"));

describe("LeadSigning", () => {
  it("submits once the passkey has signed the challenge, under the passkey's rule", async () => {
    const { signing, signed } = signingWith([authEntry(ACCOUNT)]);
    const { sessionId, challenge } = await signing.begin(call, passkey.credentialId);
    expect(signed).toHaveLength(0);
    await expect(signing.finish(sessionId, answer(challenge))).resolves.toEqual(RESULT);
    expect(signed).toHaveLength(1);

    const tx = new TransactionBuilder(new Account(feePayer.publicKey(), "1"), {
      fee: "100",
      networkPassphrase: TESTNET.passphrase,
    })
      .addOperation(Operation.invokeHostFunction({ func: call, auth: signed }))
      .setTimeout(30)
      .build();
    expect(authorizingRule(tx.toEnvelope(), ACCOUNT)).toBe(5);
    expect(authorizingRule(tx.toEnvelope(), OTHER)).toBeUndefined();
  });

  it("accepts one answer per session", async () => {
    const { signing } = signingWith([authEntry(ACCOUNT)]);
    const { sessionId, challenge } = await signing.begin(call, passkey.credentialId);
    await signing.finish(sessionId, answer(challenge));
    await expect(signing.finish(sessionId, answer(challenge))).rejects.toMatchObject({
      status: 404,
    });
  });

  it("turns away passkeys that are not leads", async () => {
    const { signing } = signingWith([authEntry(ACCOUNT)]);
    await expect(signing.begin(call, "someone-else")).rejects.toMatchObject({ status: 403 });
  });

  it("never asks the lead to sign for another account or for several at once", async () => {
    for (const entries of [[], [authEntry(OTHER)], [authEntry(ACCOUNT), authEntry(ACCOUNT)]]) {
      const { signing, signed } = signingWith(entries);
      await expect(signing.begin(call, passkey.credentialId)).rejects.toThrow("exactly one");
      expect(signed).toHaveLength(0);
    }
  });

  it("forgets sessions that are cancelled or time out", async () => {
    const { signing, signed } = signingWith([authEntry(ACCOUNT)], 30);
    const cancelled = await signing.begin(call, passkey.credentialId);
    signing.cancel(cancelled.sessionId);
    const late = await signing.begin(call, passkey.credentialId);
    await new Promise((resolve) => setTimeout(resolve, 80));
    for (const { sessionId, challenge } of [cancelled, late]) {
      await expect(signing.finish(sessionId, answer(challenge))).rejects.toMatchObject({
        status: 404,
      });
    }
    expect(signed).toHaveLength(0);
  });

  it("caps unfinished sessions, also when they start at the same time", async () => {
    const { signing } = signingWith([authEntry(ACCOUNT)], 200);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => signing.begin(call, passkey.credentialId)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(16);
  });
});

describe("authorizingRule", () => {
  it("ignores transactions without a smart account signature", () => {
    const tx = new TransactionBuilder(new Account(feePayer.publicKey(), "1"), {
      fee: "100",
      networkPassphrase: TESTNET.passphrase,
    })
      .addOperation(Operation.invokeHostFunction({ func: call, auth: [authEntry(ACCOUNT)] }))
      .addOperation(Operation.bumpSequence({ bumpTo: "5" }))
      .setTimeout(30)
      .build();
    expect(authorizingRule(tx.toEnvelope(), ACCOUNT)).toBeUndefined();
  });
});

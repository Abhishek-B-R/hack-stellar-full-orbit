import { createHash } from "node:crypto";
import { Address, Keypair, authorizeEntry, xdr } from "@stellar/stellar-sdk";
import { address, bytes, struct, u32, variant } from "./types.js";

/**
 * Something that can sign as one signer of an OpenZeppelin smart account:
 * an agent session key, a passkey, or anything else a verifier contract
 * understands.
 */
export interface AccountSigner {
  /** The `Signer` value registered on the account's context rule. */
  readonly signer: xdr.ScVal;
  /** Signs the account's 32-byte auth digest; returns the bytes the signer's verifier expects. */
  sign(digest: Buffer): Promise<Uint8Array>;
}

/** `Signer::External(verifier, key_data)`: a key checked by a verifier contract. */
export function externalSigner(verifierId: string, keyData: Uint8Array): xdr.ScVal {
  return variant("External", address(verifierId), bytes(keyData));
}

/** An agent's ed25519 session key as an account signer. */
export function agentSigner(ed25519VerifierId: string, agent: Keypair): AccountSigner {
  return {
    signer: externalSigner(ed25519VerifierId, agent.rawPublicKey()),
    sign: async (digest) => agent.sign(digest),
  };
}

/**
 * What the signers of a smart account actually sign: the hash of the host's
 * signature payload bound to the account and to the context rules the
 * signature is presented under. Mirrors `AuthDigestPreimage::digest`.
 */
export function authDigest(accountId: string, payload: Uint8Array, ruleIds: number[]): Buffer {
  const preimage = struct({
    account: address(accountId),
    context_rule_ids: xdr.ScVal.scvVec(ruleIds.map(u32)),
    signature_payload: bytes(payload),
  });
  return createHash("sha256").update(preimage.toXdr()).digest();
}

/** The `AuthPayload` a smart account expects as the signature of an authorization entry. */
export function authPayload(
  signer: xdr.ScVal,
  signature: Uint8Array,
  ruleIds: number[],
): xdr.ScVal {
  return struct({
    context_rule_ids: xdr.ScVal.scvVec(ruleIds.map(u32)),
    signers: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signer, val: bytes(signature) })]),
  });
}

/** Number of authorization contexts an invocation tree produces: one per call in it. */
export function countContexts(invocation: xdr.SorobanAuthorizedInvocation): number {
  return invocation.subInvocations.reduce((sum, sub) => sum + countContexts(sub), 1);
}

/**
 * Signs a Soroban authorization entry on behalf of a smart account, as one
 * signer acting under one context rule.
 *
 * The SDK computes the host payload for whichever credential type the
 * network handed out; the signer signs the account's digest of it and the
 * result is wrapped in the `AuthPayload` the account's `__check_auth` reads.
 */
export function signAccountEntry(
  entry: xdr.SorobanAuthorizationEntry,
  options: {
    readonly accountId: string;
    /** Context rule the signer acts under, applied to every context of the entry. */
    readonly ruleId: number;
    readonly signer: AccountSigner;
    readonly validUntilLedger: number;
    readonly networkPassphrase: string;
  },
): Promise<xdr.SorobanAuthorizationEntry> {
  const ruleIds = new Array<number>(countContexts(entry.rootInvocation)).fill(options.ruleId);
  return authorizeEntry(
    entry,
    async (_preimage, payload) => {
      const digest = authDigest(options.accountId, payload, ruleIds);
      const signature = await options.signer.sign(digest);
      return { signatureScVal: authPayload(options.signer.signer, signature, ruleIds) };
    },
    options.validUntilLedger,
    options.networkPassphrase,
  );
}

/**
 * The nonce of the authorization `accountId` signed in a transaction. The
 * network takes each nonce once, so it tells one payment from any other, also
 * from an equal one.
 */
export function signedNonce(transactionXdr: string, accountId: string): bigint {
  const envelope = xdr.TransactionEnvelope.fromXdr(transactionXdr, "base64");
  const operations = envelope.type === "envelopeTypeTx" ? envelope.value.tx.operations : [];
  for (const { body } of operations) {
    if (body.type !== "invokeHostFunction") continue;
    for (const { credentials } of body.invokeHostFunctionOp.auth) {
      const signed =
        credentials.type === "sorobanCredentialsAddress"
          ? credentials.address
          : credentials.type === "sorobanCredentialsAddressV2"
            ? credentials.addressV2
            : undefined;
      if (signed && Address.fromScAddress(signed.address).toString() === accountId) {
        return signed.nonce;
      }
    }
  }
  throw new Error("the transaction carries no authorization by the account");
}

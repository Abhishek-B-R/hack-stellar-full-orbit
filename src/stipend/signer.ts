import { Keypair, authorizeEntry, type xdr } from "@stellar/stellar-sdk";
import type { ClientStellarSigner } from "@x402/stellar";
import { signatureToScVal } from "./types.js";

/**
 * Signs a Soroban authorization entry on behalf of a stipend account with an
 * agent session key.
 *
 * The SDK computes the payload for whichever credential type the network
 * handed out; the agent signs that payload and the signature is wrapped in
 * the `Signature` struct the account's `__check_auth` expects.
 */
export function signAsAgent(
  entry: xdr.SorobanAuthorizationEntry,
  agent: Keypair,
  validUntilLedger: number,
  networkPassphrase: string,
): Promise<xdr.SorobanAuthorizationEntry> {
  return authorizeEntry(
    entry,
    async (_preimage, payload) => ({
      signatureScVal: signatureToScVal(agent.rawPublicKey(), agent.sign(Buffer.from(payload))),
    }),
    validUntilLedger,
    networkPassphrase,
  );
}

/**
 * Builds a signer for the official x402 Stellar client (`ExactStellarScheme`
 * from `@x402/stellar/exact/client`) that pays from a stipend account.
 *
 * The x402 client treats `address` as the payer. Here that is the account
 * contract, not the agent's own key, so the agent needs no balance and no
 * trustline: it only holds a key the account recognizes.
 */
export function createStipendSigner(accountId: string, agent: Keypair): ClientStellarSigner {
  return {
    address: accountId,
    // The x402 client requires this field, but with `authorizeEntry` set the
    // SDK never calls it: the entry is signed in the override below.
    signAuthEntry: async () => ({
      signedAuthEntry: "",
      error: { code: -1, message: "stipend accounts sign through authorizeEntry" },
    }),
    authorizeEntry: (entry, _signer, validUntilLedger, networkPassphrase) => {
      if (networkPassphrase === undefined) {
        throw new Error("network passphrase is required to sign an authorization entry");
      }
      return signAsAgent(entry, agent, validUntilLedger, networkPassphrase);
    },
  };
}

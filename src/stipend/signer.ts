import type { Keypair } from "@stellar/stellar-sdk";
import type { ClientStellarSigner } from "@x402/stellar";
import { agentSigner, signAccountEntry } from "./auth.js";

/**
 * Builds a signer for the official x402 Stellar client (`ExactStellarScheme`
 * from `@x402/stellar/exact/client`) that pays from a team smart account.
 *
 * The x402 client treats `address` as the payer. Here that is the account
 * contract, not the agent's own key, so the agent needs no balance and no
 * trustline: it only holds a key that one context rule of the account names.
 */
export function createStipendSigner(options: {
  readonly accountId: string;
  /** Context rule of the agent on the account. */
  readonly ruleId: number;
  readonly agent: Keypair;
  readonly ed25519VerifierId: string;
}): ClientStellarSigner {
  const signer = agentSigner(options.ed25519VerifierId, options.agent);
  return {
    address: options.accountId,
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
      return signAccountEntry(entry, {
        accountId: options.accountId,
        ruleId: options.ruleId,
        signer,
        validUntilLedger,
        networkPassphrase,
      });
    },
  };
}

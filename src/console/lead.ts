import { randomBytes, timingSafeEqual } from "node:crypto";
import { Address, type Keypair, type xdr } from "@stellar/stellar-sdk";
import type { NetworkConfig } from "../stellar/network.js";
import { invokeHostFunction, type Submission, type SubmittedTx } from "../stellar/tx.js";
import { LEAD_SIGNATURE_LEDGERS } from "../stipend/account.js";
import { signAccountEntry } from "../stipend/auth.js";
import { encodeAssertion, passkeySignerScVal, type PasskeyAssertion } from "../stipend/passkey.js";
import { HttpError } from "../util/http.js";

/** A passkey that is registered as a lead of the team account. */
export interface LeadPasskey {
  /** WebAuthn credential id, base64url. */
  readonly credentialId: string;
  /** Uncompressed P-256 public key. */
  readonly publicKey: Uint8Array;
  /** Context rule on the account that this passkey signs under. */
  readonly ruleId: number;
}

/** What a browser needs to ask for the lead's signature. */
export interface SigningChallenge {
  readonly sessionId: string;
  /** Digest the passkey must sign as its WebAuthn challenge, base64url. */
  readonly challenge: string;
  readonly credentialId: string;
}

interface Session {
  readonly answer: (assertion: PasskeyAssertion) => void;
  readonly abandon: (reason: Error) => void;
  readonly done: Promise<SubmittedTx>;
  onSubmit?: (submission: Submission) => void;
}

/** How long the lead has to touch the authenticator. */
const SESSION_TIMEOUT_MS = 2 * 60_000;
/** Bounds the work an open browser tab can leave lying around. */
const MAX_OPEN_SESSIONS = 16;

/**
 * Turns lead calls into passkey prompts.
 *
 * The console never holds a key that controls the account. It prepares a
 * transaction, hands the browser the digest the account will check, and
 * submits the transaction once the passkey has signed exactly that digest.
 * The fee payer it does hold can pay network fees and nothing else.
 */
export class LeadSigning {
  private readonly sessions = new Map<string, Session>();
  private readonly passkeys = new Map<string, LeadPasskey>();

  constructor(
    private readonly options: {
      readonly accountId: string;
      readonly webauthnVerifierId: string;
      readonly feePayer: Keypair;
      readonly network: NetworkConfig;
      readonly timeoutMs?: number;
      /** Submits the transaction. Tests supply their own. */
      readonly invoke?: typeof invokeHostFunction;
    },
  ) {}

  register(passkey: LeadPasskey): void {
    this.passkeys.set(passkey.credentialId, passkey);
  }

  knows(credentialId: string): boolean {
    return this.passkeys.has(credentialId);
  }

  /** Prepares `call` and returns the challenge for the passkey to sign. */
  async begin(call: xdr.HostFunction, credentialId: string): Promise<SigningChallenge> {
    const passkey = this.passkeys.get(credentialId);
    if (!passkey) {
      throw new HttpError(403, "this passkey is not a lead of the account", "unknown_passkey");
    }
    if (this.sessions.size >= MAX_OPEN_SESSIONS) {
      throw new HttpError(429, "too many unfinished passkey prompts", "too_many_sessions");
    }

    const { accountId, webauthnVerifierId, feePayer, network } = this.options;
    const sessionId = randomBytes(18).toString("base64url");
    const challenge = Promise.withResolvers<Buffer>();
    const assertion = Promise.withResolvers<PasskeyAssertion>();
    // Reserve the slot before any awaiting so the cap holds under concurrency.
    const done = (this.options.invoke ?? invokeHostFunction)(call, {
      source: feePayer,
      network,
      onSubmit: (submission) => session.onSubmit?.(submission),
      signAuth: (entries, latestLedger) => {
        const [entry] = entries;
        if (!entry || entries.length !== 1 || signerOf(entry) !== accountId) {
          throw new Error("a lead call needs exactly one authorization, by the account");
        }
        return Promise.all([
          signAccountEntry(entry, {
            accountId,
            ruleId: passkey.ruleId,
            signer: {
              signer: passkeySignerScVal(webauthnVerifierId, passkey.publicKey),
              sign: async (digest) => {
                challenge.resolve(digest);
                return encodeAssertion(await assertion.promise);
              },
            },
            validUntilLedger: latestLedger + LEAD_SIGNATURE_LEDGERS,
            networkPassphrase: network.passphrase,
          }),
        ]);
      },
    });
    const timer = setTimeout(
      () => assertion.reject(new HttpError(408, "the passkey prompt timed out", "timeout")),
      this.options.timeoutMs ?? SESSION_TIMEOUT_MS,
    );
    timer.unref();
    const session: Session = { answer: assertion.resolve, abandon: assertion.reject, done };
    this.sessions.set(sessionId, session);
    const forget = () => {
      clearTimeout(timer);
      this.sessions.delete(sessionId);
    };
    // Also marks a failure as handled when nobody ever finishes the session.
    done.then(forget, forget);
    // Nothing awaits this one once the call failed before asking for a signature.
    assertion.promise.catch(() => undefined);

    const digest = await Promise.race([
      challenge.promise,
      done.then(() => {
        throw new Error("the transaction completed without asking for a signature");
      }),
    ]);
    return { sessionId, challenge: digest.toString("base64url"), credentialId };
  }

  /**
   * Completes a session with the passkey's answer and waits for the transaction.
   *
   * @param onSubmit learns the transaction right before it is sent.
   */
  async finish(
    sessionId: string,
    assertion: PasskeyAssertion,
    onSubmit?: (submission: Submission) => void,
  ): Promise<SubmittedTx> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new HttpError(404, "this passkey prompt has expired; start again", "no_session");
    }
    this.sessions.delete(sessionId);
    if (onSubmit) session.onSubmit = onSubmit;
    session.answer(assertion);
    return session.done;
  }

  /** Drops a session, for example because the person dismissed the prompt. */
  cancel(sessionId: string): void {
    this.sessions
      .get(sessionId)
      ?.abandon(new HttpError(409, "the passkey prompt was dismissed", "cancelled"));
    this.sessions.delete(sessionId);
  }
}

function signerOf(entry: xdr.SorobanAuthorizationEntry): string | undefined {
  const { credentials } = entry;
  if (credentials.type === "sorobanCredentialsAddress") {
    return Address.fromScAddress(credentials.address.address).toString();
  }
  if (credentials.type === "sorobanCredentialsAddressV2") {
    return Address.fromScAddress(credentials.addressV2.address).toString();
  }
  return undefined;
}

/** Compares secrets without leaking where they differ. */
export function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

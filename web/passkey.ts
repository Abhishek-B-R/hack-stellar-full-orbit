import type { LeadAction } from "../src/console/app.js";
import type { SigningChallenge } from "../src/console/lead.js";
import { derToRawSignature } from "../src/stipend/ecdsa.js";
import { api } from "./api.js";

/** COSE identifier of ECDSA on P-256 with SHA-256, the only kind the account can verify. */
const ES256 = -7;
/** Length of an uncompressed P-256 point, which ends the key's SPKI encoding. */
const POINT_BYTES = 65;

function toBase64Url(data: ArrayBuffer | Uint8Array): string {
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  const binary = Array.from(view, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const storageKey = (accountId: string) => `stipend:passkey:${accountId}`;

/** Credential id of this browser's passkey for a team account, if it still is a lead. */
export async function knownPasskey(accountId: string): Promise<string | undefined> {
  const credentialId = localStorage.getItem(storageKey(accountId));
  if (!credentialId) return undefined;
  const { registered } = await api<{ registered: boolean }>(`/api/lead/passkeys/${credentialId}`);
  return registered ? credentialId : undefined;
}

/** Code from the setup link, if the page was opened through it. */
export const setupCode = (): string | undefined =>
  new URLSearchParams(location.hash.slice(1)).get("setup") ?? undefined;

/** Asks the device for a new P-256 passkey, with errors a lead can act on. */
async function createCredential(accountId: string): Promise<Credential | null> {
  try {
    return await navigator.credentials.create({
      publicKey: {
        rp: { name: "Stipend" },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: `lead of ${accountId.slice(0, 6)}...${accountId.slice(-4)}`,
          displayName: "Team lead",
        },
        // The new key proves itself by signing later; this challenge is not checked.
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        // The account's verifier checks P-256 only, so no other algorithm is offered.
        pubKeyCredParams: [{ type: "public-key", alg: ES256 }],
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      },
    });
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    if (error.name === "NotAllowedError") {
      throw new Error("The passkey prompt was dismissed or timed out. Nothing was set up.");
    }
    if (error.name === "NotSupportedError") {
      throw new Error(
        "This device cannot create a P-256 (ES256) passkey. Try a phone or a security key.",
      );
    }
    throw error;
  }
}

/** Creates a passkey on this device and has it added as a lead of the account. */
export async function enrollPasskey(accountId: string, code: string): Promise<string> {
  const created = await createCredential(accountId);
  if (!(created instanceof PublicKeyCredential)) throw new Error("no passkey was created");
  const response = created.response as AuthenticatorAttestationResponse;
  const spki = response.getPublicKey();
  if (!spki || response.getPublicKeyAlgorithm() !== ES256) {
    throw new Error("this authenticator cannot create a P-256 passkey");
  }
  const credentialId = toBase64Url(created.rawId);
  // Remembered before it is sent: should this page be closed while the server
  // is still at it, the next one finds the passkey and asks whether it counts.
  localStorage.setItem(storageKey(accountId), credentialId);
  await api("/api/lead/passkeys", {
    body: {
      setupCode: code,
      credentialId,
      publicKey: toBase64Url(new Uint8Array(spki).slice(-POINT_BYTES)),
    },
  });
  // The code works once. Keep it out of the browser history.
  history.replaceState(null, "", location.pathname);
  return credentialId;
}

export interface ActionResult {
  readonly txHash: string;
  readonly warning?: string;
}

/** Has the passkey sign one lead action and submits it. */
export async function performAction(
  credentialId: string,
  action: LeadAction,
): Promise<ActionResult> {
  const { sessionId, challenge } = await api<SigningChallenge>("/api/lead/actions", {
    body: { credentialId, action },
  });
  const path = `/api/lead/actions/${sessionId}`;
  let response: AuthenticatorAssertionResponse;
  try {
    const credential = await navigator.credentials.get({
      publicKey: {
        challenge: fromBase64Url(challenge),
        allowCredentials: [{ type: "public-key", id: fromBase64Url(credentialId) }],
        userVerification: "required",
      },
    });
    if (!(credential instanceof PublicKeyCredential)) throw new Error("the passkey did not sign");
    response = credential.response as AuthenticatorAssertionResponse;
  } catch (error) {
    // Best effort: the server drops unanswered prompts by itself after a while.
    await api(path, { method: "DELETE" }).catch(() => undefined);
    throw error instanceof DOMException && error.name === "NotAllowedError"
      ? new Error("The passkey prompt was dismissed or timed out. Nothing was changed.")
      : error;
  }
  return api<ActionResult>(path, {
    body: {
      authenticatorData: toBase64Url(response.authenticatorData),
      clientDataJson: toBase64Url(response.clientDataJSON),
      signature: toBase64Url(derToRawSignature(new Uint8Array(response.signature))),
    },
  });
}

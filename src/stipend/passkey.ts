import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { xdr } from "@stellar/stellar-sdk";
import { externalSigner, type AccountSigner } from "./auth.js";
import { bytes, struct } from "./types.js";

/** Order of the P-256 group. Soroban only accepts signatures whose `s` is in the lower half. */
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** Authenticator data flags: user present and user verified. */
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

/** The parts of a WebAuthn assertion the on-chain verifier needs. */
export interface PasskeyAssertion {
  readonly authenticatorData: Uint8Array;
  readonly clientDataJson: Uint8Array;
  /** ECDSA signature as raw `r || s`, 64 bytes. Browsers return DER; see `ecdsa.ts`. */
  readonly signature: Uint8Array;
}

/** Rewrites a raw signature so that `s` is in the lower half of the group order. */
export function lowS(signature: Uint8Array): Buffer {
  const raw = Buffer.from(signature);
  if (raw.length !== 64) throw new Error("expected a 64-byte ECDSA signature");
  const s = BigInt(`0x${raw.subarray(32).toString("hex")}`);
  if (s <= P256_ORDER / 2n) return raw;
  const flipped = (P256_ORDER - s).toString(16).padStart(64, "0");
  return Buffer.concat([raw.subarray(0, 32), Buffer.from(flipped, "hex")]);
}

/**
 * Encodes an assertion as the signature bytes the WebAuthn verifier contract
 * expects: the XDR of `WebAuthnSigData`.
 */
export function encodeAssertion(assertion: PasskeyAssertion): Buffer {
  const encoded = struct({
    authenticator_data: bytes(assertion.authenticatorData),
    client_data: bytes(assertion.clientDataJson),
    signature: bytes(lowS(assertion.signature)),
  }).toXdr();
  return Buffer.from(encoded);
}

/** `Signer::External(webauthn_verifier, public_key || credential_id)` for a passkey. */
export function passkeySignerScVal(
  webauthnVerifierId: string,
  publicKey: Uint8Array,
  credentialId: Uint8Array = new Uint8Array(),
): xdr.ScVal {
  if (publicKey.length !== 65 || publicKey[0] !== 0x04) {
    throw new Error("a passkey public key is a 65-byte uncompressed P-256 point");
  }
  return externalSigner(webauthnVerifierId, Buffer.concat([publicKey, credentialId]));
}

/**
 * A passkey held in software: a P-256 key that produces genuine WebAuthn
 * assertions without a browser or an authenticator device.
 *
 * It exists so that the scripted demo and the tests can act as the team lead
 * unattended. The contract cannot tell it from a platform authenticator, and
 * that is the point of showing it: whatever holds the key holds the account.
 * A real lead keeps the key in a device and signs in the browser instead.
 */
export class SoftwarePasskey {
  private constructor(
    private readonly privateKey: KeyObject,
    /** Uncompressed P-256 public key, 65 bytes. */
    readonly publicKey: Buffer,
    /** Origin reported in the client data, as a browser would. */
    private readonly origin: string,
  ) {}

  static generate(origin = "http://localhost"): SoftwarePasskey {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return SoftwarePasskey.fromKey(privateKey, origin);
  }

  /** Restores a passkey from the PKCS#8 PEM produced by `export()`. */
  static import(pem: string, origin = "http://localhost"): SoftwarePasskey {
    return SoftwarePasskey.fromKey(createPrivateKey(pem), origin);
  }

  private static fromKey(privateKey: KeyObject, origin: string): SoftwarePasskey {
    const jwk = createPublicKey(privateKey).export({ format: "jwk" });
    if (jwk.crv !== "P-256" || !jwk.x || !jwk.y) throw new Error("expected a P-256 key");
    const publicKey = Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(jwk.x, "base64url"),
      Buffer.from(jwk.y, "base64url"),
    ]);
    return new SoftwarePasskey(privateKey, publicKey, origin);
  }

  export(): string {
    return this.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  }

  /** Produces a WebAuthn assertion whose challenge is `challenge`. */
  assert(challenge: Uint8Array): PasskeyAssertion {
    const clientDataJson = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: Buffer.from(challenge).toString("base64url"),
        origin: this.origin,
        crossOrigin: false,
      }),
    );
    const rpIdHash = createHash("sha256").update(new URL(this.origin).hostname).digest();
    const authenticatorData = Buffer.concat([
      rpIdHash,
      Buffer.from([FLAG_USER_PRESENT | FLAG_USER_VERIFIED]),
      Buffer.alloc(4), // signature counter; zero means the authenticator keeps none
    ]);
    const signed = Buffer.concat([
      authenticatorData,
      createHash("sha256").update(clientDataJson).digest(),
    ]);
    const signature = sign("sha256", signed, { key: this.privateKey, dsaEncoding: "ieee-p1363" });
    return { authenticatorData, clientDataJson, signature };
  }

  /** Id under which the console knows this passkey; derived from the key. */
  get credentialId(): string {
    return createHash("sha256").update(this.publicKey).digest("base64url");
  }

  /** This passkey as a signer of a smart account. */
  accountSigner(webauthnVerifierId: string): AccountSigner {
    return {
      signer: passkeySignerScVal(webauthnVerifierId, this.publicKey),
      sign: async (digest) => encodeAssertion(this.assert(digest)),
    };
  }
}

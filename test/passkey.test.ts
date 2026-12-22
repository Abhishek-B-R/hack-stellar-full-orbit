import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { agentSigner, authDigest, authPayload, countContexts } from "../src/stipend/auth.js";
import { derToRawSignature } from "../src/stipend/ecdsa.js";
import { SoftwarePasskey, encodeAssertion, lowS } from "../src/stipend/passkey.js";

const ACCOUNT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const VERIFIER = "CDOTEOOGEVGPDJ464GQCTAMVULIESOLUWA73O5K3ONSXTPGFWCO6SZLS";
const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest();
const integer = (data: Uint8Array) => BigInt(`0x${Buffer.from(data).toString("hex")}`);

function publicKeyOf(passkey: SoftwarePasskey) {
  const encode = (from: number) =>
    passkey.publicKey.subarray(from, from + 32).toString("base64url");
  return createPublicKey({
    key: { kty: "EC", crv: "P-256", x: encode(1), y: encode(33) },
    format: "jwk",
  });
}

describe("derToRawSignature", () => {
  it("agrees with the raw form for signatures of every length", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const lengths = new Set<number>();
    for (let i = 0; i < 600; i += 1) {
      const message = Buffer.from(`message ${i}`);
      const der = sign("sha256", message, privateKey);
      lengths.add(der.length);
      const raw = derToRawSignature(der);
      expect(raw).toHaveLength(64);
      expect(verify("sha256", message, { key: publicKey, dsaEncoding: "ieee-p1363" }, raw)).toBe(
        true,
      );
    }
    // Padded and shortened integers both occurred.
    expect(lengths.size).toBeGreaterThan(2);
  });

  it("rejects truncated, padded and foreign input", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const der = sign("sha256", Buffer.from("x"), privateKey);
    const bad = [
      new Uint8Array(),
      der.subarray(0, -1),
      Buffer.concat([der, Buffer.from([0])]),
      new Uint8Array(64).fill(0x30),
      Buffer.from([0x30, 0x04, 0x02, 0x00, 0x02, 0x00]),
    ];
    for (const input of bad) expect(() => derToRawSignature(input)).toThrow("malformed");
  });
});

describe("lowS", () => {
  it("flips only signatures in the upper half", () => {
    const r = Buffer.alloc(32, 7);
    const encode = (s: bigint) =>
      Buffer.concat([r, Buffer.from(s.toString(16).padStart(64, "0"), "hex")]);
    expect(integer(lowS(encode(5n)).subarray(32))).toBe(5n);
    expect(integer(lowS(encode(ORDER / 2n)).subarray(32))).toBe(ORDER / 2n);
    expect(integer(lowS(encode(ORDER - 5n)).subarray(32))).toBe(5n);
    expect(() => lowS(r)).toThrow("64-byte");
  });
});

describe("SoftwarePasskey", () => {
  const passkey = SoftwarePasskey.generate("http://localhost:4020");
  const challenge = Buffer.alloc(32, 9);

  it("produces an assertion a WebAuthn verifier accepts", () => {
    const { authenticatorData, clientDataJson, signature } = passkey.assert(challenge);
    expect(JSON.parse(Buffer.from(clientDataJson).toString())).toMatchObject({
      type: "webauthn.get",
      challenge: challenge.toString("base64url"),
      origin: "http://localhost:4020",
    });
    expect(Buffer.from(authenticatorData.subarray(0, 32))).toEqual(
      sha256(Buffer.from("localhost")),
    );
    expect(authenticatorData[32]).toBe(0x05); // user present and verified
    const signed = Buffer.concat([authenticatorData, sha256(clientDataJson)]);
    const key = { key: publicKeyOf(passkey), dsaEncoding: "ieee-p1363" as const };
    expect(verify("sha256", signed, key, signature)).toBe(true);
    expect(verify("sha256", signed, key, lowS(signature))).toBe(true);
  });

  it("encodes the assertion as the struct the verifier contract decodes", () => {
    const encoded = encodeAssertion(passkey.assert(challenge));
    const decoded = scValToNative(xdr.ScVal.fromXdr(encoded)) as Record<string, Uint8Array>;
    expect(Object.keys(decoded)).toEqual(["authenticator_data", "client_data", "signature"]);
    expect(integer(decoded.signature!.subarray(32))).toBeLessThanOrEqual(ORDER / 2n);
  });

  it("survives export and import", () => {
    const restored = SoftwarePasskey.import(passkey.export());
    expect(restored.publicKey).toEqual(passkey.publicKey);
    expect(restored.credentialId).toBe(passkey.credentialId);
  });
});

describe("smart account authorization", () => {
  const payload = Buffer.alloc(32, 1);

  it("binds the digest to account, payload and rules", () => {
    const digests = [
      authDigest(ACCOUNT, payload, [1]),
      authDigest(ACCOUNT, payload, [2]),
      authDigest(ACCOUNT, payload, [1, 1]),
      authDigest(VERIFIER, payload, [1]),
      authDigest(ACCOUNT, Buffer.alloc(32, 2), [1]),
    ].map((digest) => digest.toString("hex"));
    expect(new Set(digests).size).toBe(digests.length);
  });

  it("wraps a signature with its signer and rule", async () => {
    const agent = Keypair.random();
    const signer = agentSigner(VERIFIER, agent);
    const signature = await signer.sign(payload);
    expect(agent.verify(payload, Buffer.from(signature))).toBe(true);
    const value = authPayload(signer.signer, signature, [4]);
    if (value.type !== "scvMap") throw new Error("expected a map");
    const [rules, signers] = value.map ?? [];
    expect(scValToNative(rules!.val)).toEqual([4]);
    if (signers!.val.type !== "scvMap") throw new Error("expected a map of signers");
    const [entry] = signers!.val.map ?? [];
    expect(scValToNative(entry!.key)[0]).toBe("External");
    expect(Buffer.from(scValToNative(entry!.val) as Uint8Array)).toEqual(Buffer.from(signature));
  });

  it("counts one context per call in an invocation tree", () => {
    const leaf = { subInvocations: [] };
    const tree = { subInvocations: [leaf, { subInvocations: [leaf] }] };
    expect(countContexts(tree as unknown as xdr.SorobanAuthorizedInvocation)).toBe(4);
  });
});

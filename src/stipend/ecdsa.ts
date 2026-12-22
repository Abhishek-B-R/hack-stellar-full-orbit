/**
 * Converts a DER encoded P-256 signature, as browsers return it from WebAuthn,
 * to the raw 64-byte `r || s` form. Free of Node APIs so the web UI can use it.
 */
export function derToRawSignature(der: Uint8Array): Uint8Array {
  const malformed = () => new Error("malformed ECDSA signature");
  let offset = 0;
  // P-256 signatures are short, so every length fits the one-byte form.
  const readHeader = (tag: number): number => {
    const length = der[offset + 1];
    if (der[offset] !== tag || length === undefined || length > 0x7f) throw malformed();
    offset += 2;
    return length;
  };
  const readInteger = (target: Uint8Array): void => {
    const length = readHeader(0x02);
    const value = der.subarray(offset, offset + length);
    if (length === 0 || value.length !== length) throw malformed();
    offset += length;
    // A leading zero only marks the number as positive.
    const digits = value[0] === 0 ? value.subarray(1) : value;
    if (digits.length > 32) throw malformed();
    target.set(digits, 32 - digits.length);
  };

  if (readHeader(0x30) !== der.length - 2) throw malformed();
  const raw = new Uint8Array(64);
  readInteger(raw.subarray(0, 32));
  readInteger(raw.subarray(32));
  if (offset !== der.length) throw malformed();
  return raw;
}

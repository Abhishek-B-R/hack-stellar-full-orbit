/** Stellar assets, USDC included, use seven decimal places. */
export const TOKEN_DECIMALS = 7;
const SCALE = 10n ** BigInt(TOKEN_DECIMALS);

/** Converts a decimal string such as `"0.25"` to token units. Rejects anything it cannot represent exactly. */
export function toUnits(amount: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount.trim());
  if (!match)
    throw new Error(`"${amount}" is not a valid amount with up to ${TOKEN_DECIMALS} decimals`);
  const whole = BigInt(match[1] ?? "0");
  const fraction = BigInt((match[2] ?? "").padEnd(TOKEN_DECIMALS, "0"));
  return whole * SCALE + fraction;
}

/** Formats token units as a decimal string without trailing zeros, for example `2500000n` to `"0.25"`. */
export function fromUnits(units: bigint): string {
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const whole = absolute / SCALE;
  const fraction = (absolute % SCALE).toString().padStart(TOKEN_DECIMALS, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

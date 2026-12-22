import { describe, expect, it } from "vitest";
import { fromUnits, toUnits } from "../src/stipend/units.js";

describe("toUnits", () => {
  it("converts decimals to seven-decimal token units", () => {
    expect(toUnits("1")).toBe(10_000_000n);
    expect(toUnits("0.002")).toBe(20_000n);
    expect(toUnits("0.0000001")).toBe(1n);
    expect(toUnits("123.4567891")).toBe(1_234_567_891n);
    expect(toUnits(" 2.5 ")).toBe(25_000_000n);
  });

  it("rejects what it cannot represent exactly", () => {
    for (const bad of ["", "abc", "-1", "1.", ".5", "1e3", "0.00000001", "1,5", "1.2.3"]) {
      expect(() => toUnits(bad), bad).toThrow();
    }
  });

  it("does not lose precision on large amounts", () => {
    expect(toUnits("90071992547409931.1234567")).toBe(900_719_925_474_099_311_234_567n);
  });
});

describe("fromUnits", () => {
  it("formats without trailing zeros", () => {
    expect(fromUnits(0n)).toBe("0");
    expect(fromUnits(10_000_000n)).toBe("1");
    expect(fromUnits(7_500_000n)).toBe("0.75");
    expect(fromUnits(1n)).toBe("0.0000001");
    expect(fromUnits(-25_000_000n)).toBe("-2.5");
  });

  it("round-trips with toUnits", () => {
    for (const amount of ["0.002", "0.75", "3", "12345.6789012"]) {
      expect(fromUnits(toUnits(amount))).toBe(amount);
    }
  });
});

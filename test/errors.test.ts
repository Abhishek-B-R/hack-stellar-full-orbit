import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PolicyDeniedError, STIPEND_ERRORS, parseContractError } from "../src/stipend/errors.js";

describe("contract error table", () => {
  it("matches the Error enum in the contract source", () => {
    const source = readFileSync(
      new URL("../contracts/stipend-policy/src/types.rs", import.meta.url),
      "utf8",
    );
    const enumBody = /pub enum Error \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    const variants = [...enumBody.matchAll(/^\s*(\w+) = (\d+),/gm)].map((match) => [
      Number(match[2]),
      match[1],
    ]);
    expect(variants.length).toBeGreaterThan(0);
    expect(variants).toEqual(
      Object.entries(STIPEND_ERRORS).map(([code, { name }]) => [Number(code), name]),
    );
  });
});

describe("parseContractError", () => {
  it("finds the code in a host diagnostic", () => {
    expect(parseContractError("HostError: Error(Contract, #6)\n\nEvent log ...")).toBe(6);
  });

  it("ignores other errors and unknown codes", () => {
    expect(parseContractError("HostError: Error(Auth, InvalidAction)")).toBeUndefined();
    expect(parseContractError("HostError: Error(Contract, #999)")).toBeUndefined();
  });
});

describe("PolicyDeniedError", () => {
  it("marks limit, allowlist and price refusals as approvable", () => {
    for (const code of [5, 6, 7, 12, 13] as const) {
      expect(new PolicyDeniedError(code).approvable, STIPEND_ERRORS[code].name).toBe(true);
    }
  });

  it("marks freezes, expiry, unknown keys and malformed calls as not approvable", () => {
    for (const code of [1, 2, 3, 4, 8, 9, 14] as const) {
      expect(new PolicyDeniedError(code).approvable, STIPEND_ERRORS[code].name).toBe(false);
    }
  });

  it("carries a readable reason", () => {
    const error = new PolicyDeniedError(7);
    expect(error.reason).toBe("OverPeriodLimit");
    expect(error.message).toContain("this month's budget");
  });
});

import { describe, expect, it } from "vitest";
import { errorMessage } from "../src/util/errors.js";

describe("errorMessage", () => {
  it("reads Error instances and strings", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("plain")).toBe("plain");
  });

  it("reads the message of plain objects, as Stellar RPC rejects with", () => {
    expect(errorMessage({ code: -32600, message: "startLedger must be within range" })).toBe(
      "startLedger must be within range",
    );
  });

  it("serializes objects without a message and survives ones it cannot serialize", () => {
    expect(errorMessage({ code: 7 })).toBe('{"code":7}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(errorMessage(circular)).toBe("[object Object]");
    expect(errorMessage(undefined)).toBe("undefined");
    expect(errorMessage(42)).toBe("42");
  });
});

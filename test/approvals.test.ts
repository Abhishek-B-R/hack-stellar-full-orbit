import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalClient, ApprovalRequestError } from "../src/agent/approvals.js";

const client = new ApprovalClient("http://127.0.0.1:4020", "C".padEnd(56, "A"), Keypair.random());

afterEach(() => vi.unstubAllGlobals());

describe("ApprovalClient", () => {
  it("does not wait forever for a console that never answers", async () => {
    const fetch = vi.fn(async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    vi.stubGlobal("fetch", fetch);
    await expect(client.status("abc")).rejects.toThrow(ApprovalRequestError);
    const init = (fetch.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

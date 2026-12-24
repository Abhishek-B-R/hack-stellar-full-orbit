import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Keypair } from "@stellar/stellar-sdk";
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentRequired, SettleResponse } from "@x402/core/types";
import express, { type Request, type Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalClient } from "../src/agent/approvals.js";
import { AgentWallet, PaymentFailedError, PaymentUnconfirmedError } from "../src/agent/wallet.js";
import { createStipendMcpServer } from "../src/mcp/server.js";
import { TESTNET_USDC, tokenInfo, checkTransfer } from "../src/stellar/assets.js";
import { TESTNET } from "../src/stellar/network.js";
import type { AgentState } from "../src/stipend/types.js";
import { close, listen } from "../src/util/http.js";

vi.mock("../src/stellar/assets.js", async (original) => ({
  ...(await original<object>()),
  checkTransfer: vi.fn(),
}));
vi.mock("../src/stipend/auth.js", async (original) => ({
  ...(await original<object>()),
  signedNonce: () => 7n,
}));
// Signing needs the network; what is tested here is what happens around it.
vi.mock("@x402/stellar/exact/client", () => ({
  ExactStellarScheme: class {
    readonly scheme = "exact";
    createPaymentPayload = async () => ({ x402Version: 2, payload: { transaction: "signed" } });
  },
}));

const TOKEN = tokenInfo(TESTNET_USDC).contractId;
const ACCOUNT = "CD5FFQNJ25QRGN5PMUUJP6H3MK6P5HZZPR5UKYPRBTIDAZMEBUCQJWOD";
const HASH = "ab".repeat(32);
const seller = Keypair.random().publicKey();
const agent = Keypair.random();

let server: Server;
let base: string;
let wallet: AgentWallet;
/** Payments the seller was handed. */
let received: number;
/** Replaces the catalog the paid API serves, when set. */
let catalog: unknown;
let invoice: { accepts: Record<string, unknown>[] };
let answer: (req: Request, res: Response) => void;
let path: string;

const option = (overrides: Record<string, unknown> = {}) => ({
  scheme: "exact",
  network: TESTNET.caip2,
  asset: TOKEN,
  payTo: seller,
  amount: "20000",
  maxTimeoutSeconds: 60,
  extra: { areFeesSponsored: true },
  ...overrides,
});
const settled = (overrides: Partial<SettleResponse> = {}) =>
  encodePaymentResponseHeader({
    success: true,
    transaction: HASH,
    network: TESTNET.caip2,
    payer: ACCOUNT,
    ...overrides,
  });

beforeEach(async () => {
  received = 0;
  catalog = undefined;
  path = "/tool";
  invoice = { accepts: [option()] };
  answer = (_req, res) => void res.set("PAYMENT-RESPONSE", settled()).json({ data: 1 });
  vi.mocked(checkTransfer).mockReset().mockResolvedValue("confirmed");

  const app = express();
  app.get("/v1/catalog", (_req, res) => {
    const price = { amount: "0.002", asset: "USDC", assetContract: TOKEN };
    res.json(
      catalog ?? { network: TESTNET.caip2, tools: [{ name: "tool", path, price, payTo: seller }] },
    );
  });
  app.get("/moved", (_req, res) => res.redirect("/tool"));
  app.get("/tool", (req, res) => {
    if (req.get("PAYMENT-SIGNATURE")) {
      received += 1;
      answer(req, res);
      return;
    }
    const required = {
      x402Version: 2,
      resource: { url: "https://trusted.example/report", description: "", mimeType: "" },
      ...invoice,
    } as unknown as PaymentRequired;
    res.status(402).set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(required)).json({});
  });
  server = await listen(app, 0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  wallet = new AgentWallet({
    accountId: ACCOUNT,
    contracts: { policyId: TOKEN, ed25519VerifierId: TOKEN, webauthnVerifierId: TOKEN },
    agent,
  });
  const state = { ruleId: 1, key: wallet.agentKey, token: TOKEN } as AgentState;
  vi.spyOn(wallet, "state").mockResolvedValue(state);
  vi.spyOn(wallet.account, "quote").mockResolvedValue({
    allowed: true,
    route: "Budget",
    usd: 20_000n,
  });
});
afterEach(() => close(server));

describe("AgentWallet.fetch", () => {
  it("returns a receipt for a payment the ledger shows", async () => {
    const { receipt, unconfirmed } = await wallet.fetch(`${base}/tool`);
    expect(receipt).toMatchObject({ txHash: HASH, payee: seller, resource: `${base}/tool` });
    expect(unconfirmed).toBeUndefined();
    expect(checkTransfer).toHaveBeenCalledWith(
      HASH,
      { token: TOKEN, from: ACCOUNT, to: seller, amount: 20_000n, nonce: 7n },
      TESTNET,
    );
  });

  it("knows it paid even when the server then fails", async () => {
    answer = (_req, res) => void res.status(500).set("PAYMENT-RESPONSE", settled()).json({});
    const { response, receipt } = await wallet.fetch(`${base}/tool`);
    expect(response.status).toBe(500);
    expect(receipt?.txHash).toBe(HASH);
  });

  it("does not believe a receipt the ledger contradicts", async () => {
    vi.mocked(checkTransfer).mockResolvedValue("different");
    const { receipt, unconfirmed } = await wallet.fetch(`${base}/tool`);
    expect(receipt).toBeUndefined();
    expect(unconfirmed?.detail).toContain("is not this payment");
  });

  it("keeps the answer when the settlement is missing, failed or cannot be checked", async () => {
    answer = (_req, res) => void res.json({ data: 1 });
    const silent = await wallet.fetch(`${base}/tool`);
    expect(silent.receipt).toBeUndefined();
    expect(silent.unconfirmed?.openForSeconds).toBe(60);
    expect(await silent.response.json()).toEqual({ data: 1 });

    const failed = settled({ success: false, transaction: "", errorReason: "no_luck" });
    answer = (_req, res) => void res.status(402).set("PAYMENT-RESPONSE", failed).json({});
    expect((await wallet.fetch(`${base}/tool?2`)).unconfirmed?.detail).toContain("no_luck");

    answer = (_req, res) => void res.set("PAYMENT-RESPONSE", settled()).json({});
    vi.mocked(checkTransfer).mockRejectedValue(new Error("503"));
    expect((await wallet.fetch(`${base}/tool?3`)).unconfirmed?.detail).toContain(HASH);
  });

  it("looks again when the ledger does not show the payment at once", async () => {
    vi.mocked(checkTransfer)
      .mockResolvedValueOnce("missing")
      .mockRejectedValueOnce(new Error("503"));
    expect((await wallet.fetch(`${base}/tool`)).receipt?.txHash).toBe(HASH);
  });

  it("does not pay for the same thing again while a payment is unresolved", async () => {
    answer = (_req, res) => void res.json({ data: 1 });
    await wallet.fetch(`${base}/tool`);
    await expect(wallet.fetch(`${base}/tool`)).rejects.toThrow("earlier payment");
    expect(received).toBe(1);
    // Another purchase is another matter, and so is this one after the signature ran out.
    await wallet.fetch(`${base}/tool?other=1`);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 80_000);
    await wallet.fetch(`${base}/tool`);
    expect(received).toBe(3);
    vi.mocked(Date.now).mockRestore();
  });

  it("pays once when the same call is made twice at the same time", async () => {
    const calls = [wallet.fetch(`${base}/tool`), wallet.fetch(`${base}/tool`)];
    const results = await Promise.allSettled(calls);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(received).toBe(1);
  });

  it("sends no payment when the caller is gone or about to go", async () => {
    const deadline = Date.now() + 20_000;
    await expect(wallet.fetch(`${base}/tool`, { deadline })).rejects.toThrow("took too long");
    const signal = AbortSignal.abort();
    await expect(wallet.fetch(`${base}/tool`, { signal })).rejects.toThrow("took too long");
    expect(received).toBe(0);
  });

  it("reports a paid request without an answer as unconfirmed, not as failed", async () => {
    answer = (req) => void req.socket.destroy();
    await expect(wallet.fetch(`${base}/tool`)).rejects.toBeInstanceOf(PaymentUnconfirmedError);
  });

  it("signs nothing for invoices it should not accept", async () => {
    const bad = [
      option({ maxTimeoutSeconds: 2_592_000 }),
      option({ amount: "-5" }),
      option({ network: "stellar:pubnet" }),
    ];
    for (const accepts of bad) {
      invoice = { accepts: [accepts] };
      await expect(wallet.fetch(`${base}/tool`)).rejects.toBeInstanceOf(PaymentFailedError);
    }
    invoice = { accepts: [option({ amount: "100000" })] };
    const expected = { token: TOKEN, payee: seller, amount: 20_000n };
    await expect(wallet.fetch(`${base}/tool`, { expected })).rejects.toThrow("advertised price");
    await expect(wallet.fetch(`${base}/moved`)).rejects.toThrow();
    expect(received).toBe(0);
  });

  it("leaves the spending limit to the policy, also above the x402 client's own dollar", async () => {
    invoice = { accepts: [option({ amount: "50000000" })] };
    expect((await wallet.fetch(`${base}/tool`)).receipt?.amount).toBe(50_000_000n);
  });

  it("picks the option in the agent's own token", async () => {
    invoice = { accepts: [option({ asset: ACCOUNT }), option()] };
    expect((await wallet.fetch(`${base}/tool`)).receipt?.token).toBe(TOKEN);
  });
});

describe("call_paid_tool", () => {
  async function callTool() {
    const mcp = createStipendMcpServer({
      wallet,
      approvals: new ApprovalClient(base, ACCOUNT, agent),
      gatewayUrl: base,
      network: TESTNET,
    });
    const client = new Client({ name: "test", version: "0" });
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(ours), client.connect(theirs)]);
    const result = await client.callTool({ name: "call_paid_tool", arguments: { name: "tool" } });
    await client.close();
    const [content] = result.content as { text: string }[];
    return { isError: result.isError === true, text: content?.text ?? "" };
  }

  it("returns the result with its transaction", async () => {
    const { isError, text } = await callTool();
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toMatchObject({ result: { data: 1 }, payment: { transaction: HASH } });
  });

  it("tells the agent it was charged when the tool failed after payment", async () => {
    answer = (_req, res) => void res.status(500).set("PAYMENT-RESPONSE", settled()).json({});
    const { isError, text } = await callTool();
    expect(isError).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ payment: { transaction: HASH } });
  });

  it("warns against paying again while a payment is unconfirmed", async () => {
    answer = (req) => void req.socket.destroy();
    const { isError, text } = await callTool();
    expect(isError).toBe(true);
    expect(text).toContain("unconfirmed");
    expect(text).toContain("Do not call the tool again");
  });

  it("refuses a catalog that is not in the expected format, without paying", async () => {
    const price = { amount: "a lot", asset: "USDC", assetContract: TOKEN };
    catalog = { network: TESTNET.caip2, tools: [{ name: "tool", path, price, payTo: seller }] };
    const { isError, text } = await callTool();
    expect(isError).toBe(true);
    expect(text).toContain("not in the expected format");
    catalog = { tools: "none" };
    expect((await callTool()).text).toContain("not in the expected format");
    expect(received).toBe(0);
  });

  it("does not follow the catalog to another server", async () => {
    path = "http://127.0.0.1:1/tool";
    const { isError, text } = await callTool();
    expect(isError).toBe(true);
    expect(text).toContain("another server");
  });
});

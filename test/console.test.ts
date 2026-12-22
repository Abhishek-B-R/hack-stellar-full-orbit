import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConsole, type ConsoleAccount } from "../src/console/app.js";
import { agentKeyOf, type Quote } from "../src/stipend/account.js";
import { signApprovalRequest } from "../src/stipend/approval-request.js";
import { PolicyDeniedError } from "../src/stipend/errors.js";
import type { AgentState } from "../src/stipend/types.js";
import { close, listen } from "../src/util/http.js";
import { TESTNET_USDC, tokenInfo } from "../src/stellar/assets.js";

/** Contract address of Circle's testnet USDC: public, not a credential. */
const USDC_CONTRACT = tokenInfo(TESTNET_USDC).contractId;

const ACCOUNT_ID = "CD5FFQNJ25QRGN5PMUUJP6H3MK6P5HZZPR5UKYPRBTIDAZMEBUCQJWOD";
const TOKEN_ID = USDC_CONTRACT;
const LEDGER = 1_000;
const TX_HASH = "ab".repeat(32);

const owner = Keypair.random();
const agentKeypair = Keypair.random();
const payee = Keypair.random().publicKey();

function agentState(): AgentState {
  return {
    key: agentKeyOf(agentKeypair),
    label: "research-agent",
    frozen: false,
    policy: {
      token: TOKEN_ID,
      payees: [payee],
      perCallLimit: 100_000n,
      periodLimit: 500_000n,
      periodLedgers: 720,
      totalLimit: 2_500_000n,
      validUntil: 50_000,
    },
    usage: { periodStart: 0, periodSpent: 0n, totalSpent: 0n, approvedSpent: 0n, payments: 0 },
    approvals: [],
  };
}

/** An in-memory account that records owner actions instead of sending transactions. */
class FakeAccount implements ConsoleAccount {
  readonly contractId = ACCOUNT_ID;
  quoteResult: Quote = { allowed: false, denial: new PolicyDeniedError(7) };
  failApprove = false;
  readonly approved: { agentKey: string; payee: string; amount: bigint; validUntil: number }[] = [];
  readonly frozen: { agentKey: string; frozen: boolean }[] = [];
  private readonly state = agentState();

  async agents() {
    return [this.state];
  }
  async agent(agentKey: string) {
    return agentKey === this.state.key ? this.state : undefined;
  }
  async quote() {
    return this.quoteResult;
  }
  async setFrozen(_owner: Keypair, agentKey: string, frozen: boolean) {
    this.frozen.push({ agentKey, frozen });
    return { hash: TX_HASH, feeCharged: 0n, returnValue: undefined };
  }
  async approve(
    _owner: Keypair,
    agentKey: string,
    approvedPayee: string,
    amount: bigint,
    validUntil: number,
  ) {
    if (this.failApprove) throw new Error("network down");
    this.approved.push({ agentKey, payee: approvedPayee, amount, validUntil });
    return { hash: TX_HASH, feeCharged: 0n, returnValue: undefined };
  }
}

let account: FakeAccount;
let server: Server;
let base: string;
let ownerToken: string;

beforeEach(async () => {
  account = new FakeAccount();
  const created = createConsole({
    account,
    owner,
    token: { code: "USDC", issuer: owner.publicKey(), contractId: TOKEN_ID, isCircleUsdc: true },
    startLedger: LEDGER,
    script: "/* ui */",
    latestLedger: async () => LEDGER,
  });
  ownerToken = created.ownerToken;
  server = await listen(created.app, 0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => close(server));

function post(path: string, body: unknown, token?: string): Promise<Response> {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-console-token": token } : {}) },
    body: JSON.stringify(body),
  });
}

function signedRequest(overrides: Partial<Parameters<typeof signApprovalRequest>[1]> = {}) {
  return signApprovalRequest(agentKeypair, {
    accountId: ACCOUNT_ID,
    token: TOKEN_ID,
    payee,
    amount: "7500000",
    resource: "http://127.0.0.1:4021/v1/research/market-brief",
    reason: "the report needs it",
    ...overrides,
  });
}

async function fileRequest(): Promise<string> {
  const response = await post("/api/requests", signedRequest());
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

describe("approval requests from agents", () => {
  it("accepts a signed request for a payment the policy refuses", async () => {
    const response = await post("/api/requests", signedRequest());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      status: "pending",
      amount: "0.75",
      agentLabel: "research-agent",
      deniedBy: "OverPerCallLimit",
    });
  });

  it("rejects a request whose body was altered after signing", async () => {
    const response = await post("/api/requests", { ...signedRequest(), amount: "75000000" });
    expect(response.status).toBe(401);
  });

  it("rejects a request signed by a key that is not an agent of the account", async () => {
    const response = await post(
      "/api/requests",
      signApprovalRequest(Keypair.random(), {
        accountId: ACCOUNT_ID,
        token: TOKEN_ID,
        payee,
        amount: "7500000",
        resource: "http://example.test/",
        reason: "let me in",
      }),
    );
    expect(response.status).toBe(403);
  });

  it("rejects stale requests, other accounts and malformed bodies", async () => {
    const stale = signedRequest();
    const old = signApprovalRequest(
      agentKeypair,
      {
        accountId: stale.accountId,
        token: stale.token,
        payee: stale.payee,
        amount: stale.amount,
        resource: stale.resource,
        reason: stale.reason,
      },
      Math.floor(Date.now() / 1000) - 3600,
    );
    expect((await post("/api/requests", old)).status).toBe(400);
    const other = signedRequest({ accountId: TOKEN_ID });
    expect((await post("/api/requests", other)).status).toBe(400);
    expect((await post("/api/requests", { amount: "-1" })).status).toBe(400);
    expect((await post("/api/requests", { ...signedRequest(), amount: "0" })).status).toBe(400);
  });

  it("refuses requests an approval cannot help with", async () => {
    account.quoteResult = { allowed: true, route: "Policy" };
    expect((await post("/api/requests", signedRequest())).status).toBe(409);
    account.quoteResult = { allowed: false, denial: new PolicyDeniedError(2) };
    const frozen = await post("/api/requests", signedRequest());
    expect(frozen.status).toBe(409);
    expect(await frozen.json()).toMatchObject({ error: "not_approvable" });
  });

  it("caps the number of open requests per agent", async () => {
    for (let i = 1; i <= 8; i += 1) {
      const response = await post(
        "/api/requests",
        signedRequest({ amount: String(7_500_000 + i) }),
      );
      expect(response.status).toBe(201);
    }
    expect((await post("/api/requests", signedRequest({ amount: "9999999" }))).status).toBe(429);
  });
});

describe("owner actions", () => {
  it("require the console token", async () => {
    const id = await fileRequest();
    const key = agentKeyOf(agentKeypair);
    for (const token of [undefined, "wrong", "0".repeat(ownerToken.length)]) {
      expect((await post(`/api/requests/${id}/approve`, {}, token)).status).toBe(403);
      expect((await post(`/api/requests/${id}/deny`, {}, token)).status).toBe(403);
      expect((await post(`/api/agents/${key}/freeze`, { frozen: true }, token)).status).toBe(403);
    }
    expect(account.approved).toHaveLength(0);
    expect(account.frozen).toHaveLength(0);
  });

  it("approve exactly what the agent asked for, once", async () => {
    const id = await fileRequest();
    const response = await post(`/api/requests/${id}/approve`, {}, ownerToken);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "approved", approvalTx: TX_HASH });
    expect(account.approved).toEqual([
      { agentKey: agentKeyOf(agentKeypair), payee, amount: 7_500_000n, validUntil: LEDGER + 720 },
    ]);
    expect((await post(`/api/requests/${id}/approve`, {}, ownerToken)).status).toBe(409);
    expect((await post(`/api/requests/${id}/deny`, {}, ownerToken)).status).toBe(409);
    expect(account.approved).toHaveLength(1);
  });

  it("leave the request pending when the approval transaction fails", async () => {
    const id = await fileRequest();
    account.failApprove = true;
    const failed = await post(`/api/requests/${id}/approve`, {}, ownerToken);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({
      error: "internal_error",
      message: "internal server error",
    });
    const status = (await (await fetch(`${base}/api/requests/${id}`)).json()) as { status: string };
    expect(status.status).toBe("pending");
    account.failApprove = false;
    expect((await post(`/api/requests/${id}/approve`, {}, ownerToken)).status).toBe(200);
  });

  it("deny without touching the chain", async () => {
    const id = await fileRequest();
    const response = await post(`/api/requests/${id}/deny`, {}, ownerToken);
    expect(await response.json()).toMatchObject({ status: "denied" });
    expect(account.approved).toHaveLength(0);
  });

  it("freeze known agents and reject unknown or malformed keys", async () => {
    const key = agentKeyOf(agentKeypair);
    expect((await post(`/api/agents/${key}/freeze`, { frozen: true }, ownerToken)).status).toBe(
      200,
    );
    expect(account.frozen).toEqual([{ agentKey: key, frozen: true }]);
    expect(
      (await post(`/api/agents/${"0".repeat(64)}/freeze`, { frozen: true }, ownerToken)).status,
    ).toBe(404);
    expect((await post(`/api/agents/nope/freeze`, { frozen: true }, ownerToken)).status).toBe(400);
    expect((await post(`/api/agents/${key}/freeze`, { frozen: "yes" }, ownerToken)).status).toBe(
      400,
    );
  });
});

describe("console pages", () => {
  it("refuses requests addressed to any host but localhost", async () => {
    const { port } = server.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      request(
        { host: "127.0.0.1", port, path: "/", headers: { host: `evil.example:${port}` } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      )
        .on("error", reject)
        .end();
    });
    expect(status).toBe(403);
  });

  it("serves the page with the owner token and returns 404 for unknown requests", async () => {
    const html = await (await fetch(base + "/")).text();
    expect(html).toContain(`content="${ownerToken}"`);
    expect((await fetch(`${base}/api/requests/missing`)).status).toBe(404);
  });
});

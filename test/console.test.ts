import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConsole, type ConsoleAccount, type Overview } from "../src/console/app.js";
import type { LeadPasskey } from "../src/console/lead.js";
import type { Payment } from "../src/console/payments.js";
import { invocation } from "../src/stellar/contract.js";
import { agentKeyOf, type LeadCall, type Quote } from "../src/stipend/account.js";
import { signApprovalRequest } from "../src/stipend/approval-request.js";
import { PolicyDeniedError } from "../src/stipend/errors.js";
import type { AgentState } from "../src/stipend/types.js";
import { HttpError, close, listen } from "../src/util/http.js";
import { TESTNET_USDC, tokenInfo } from "../src/stellar/assets.js";
import {
  OutcomeUnknownError,
  SimulationFailedError,
  TransactionFailedError,
  type lookUp,
} from "../src/stellar/tx.js";

/** Contract address of Circle's testnet USDC: public, not a credential. */
const USDC_CONTRACT = tokenInfo(TESTNET_USDC).contractId;

const ACCOUNT_ID = "CD5FFQNJ25QRGN5PMUUJP6H3MK6P5HZZPR5UKYPRBTIDAZMEBUCQJWOD";
const TOKEN_ID = USDC_CONTRACT;
const LEDGER = 1_000;
const RESULT = { hash: "ab".repeat(32), feeCharged: 0n, returnValue: undefined };

const VERIFIER_ID = "CDOTEOOGEVGPDJ464GQCTAMVULIESOLUWA73O5K3ONSXTPGFWCO6SZLS";
const ORACLE_ID = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const LEAD = "lead-passkey";
const DAY = 17_280;

const agentKeypair = Keypair.random();
const payee = Keypair.random().publicKey();

function agentState(): AgentState {
  return {
    ruleId: 1,
    key: agentKeyOf(agentKeypair),
    label: "research-agent",
    validUntil: 50_000,
    token: TOKEN_ID,
    frozen: false,
    params: {
      payees: [payee],
      perCallUsd: 1_000_000n,
      periodUsd: 5_000_000n,
      periodLedgers: 30 * DAY,
      oracle: ORACLE_ID,
      oracleAsset: "USDC",
      maxPriceAge: 3_600,
    },
    usage: {
      periodStart: 0,
      periodSpentUsd: 0n,
      totalSpentUsd: 0n,
      approvedSpent: 0n,
      payments: 0,
    },
    approvals: [],
  };
}

/** An in-memory account that records which calls the lead was asked to sign. */
class FakeAccount implements ConsoleAccount {
  readonly contractId = ACCOUNT_ID;
  readonly contracts = {
    policyId: ORACLE_ID,
    ed25519VerifierId: VERIFIER_ID,
    webauthnVerifierId: VERIFIER_ID,
  };
  quoteResult: Quote = { allowed: false, denial: new PolicyDeniedError(6) };
  failPrepay = false;
  readonly calls: unknown[][] = [];
  readonly prepaid: { ruleId: number; ledgers: number }[] = [];
  readonly state: AgentState[] = [agentState()];

  private call(...args: unknown[]): LeadCall {
    this.calls.push(args);
    return invocation(ACCOUNT_ID, String(args[0]), []);
  }
  async agents() {
    return this.state;
  }
  async quote() {
    return this.quoteResult;
  }
  addAgentCall(agent: Parameters<ConsoleAccount["addAgentCall"]>[0]) {
    return this.call("add", agent);
  }
  removeRuleCall(ruleId: number) {
    return this.call("remove", ruleId);
  }
  setFrozenCall(ruleId: number, frozen: boolean) {
    return this.call("freeze", ruleId, frozen);
  }
  setParamsCall(ruleId: number, params: Parameters<ConsoleAccount["setParamsCall"]>[1]) {
    return this.call("set-params", ruleId, params);
  }
  approveCall(ruleId: number, to: string, amount: bigint, validUntil: number) {
    return this.call("approve", ruleId, to, amount, validUntil);
  }
  async prepayAgentStorage(ruleId: number, ledgers: number) {
    if (this.failPrepay) throw new Error("out of XLM");
    this.prepaid.push({ ruleId, ledgers });
    return RESULT;
  }
}

/** Stands in for the passkey prompt and the transaction behind it. */
class FakeSigning {
  readonly leads = new Set<string>();
  readonly open = new Set<string>();
  submitted = 0;
  /** What submitting does; tests replace it to fail or to wait. */
  submit: () => Promise<void> = async () => undefined;

  register(passkey: LeadPasskey) {
    this.leads.add(passkey.credentialId);
  }
  knows(credentialId: string) {
    return this.leads.has(credentialId);
  }
  async begin(_call: unknown, credentialId: string) {
    if (!this.knows(credentialId)) throw new HttpError(403, "not a lead", "unknown_passkey");
    const sessionId = `session-${this.open.size + this.submitted + 1}`;
    this.open.add(sessionId);
    return { sessionId, challenge: "AAAA", credentialId };
  }
  async finish(
    sessionId: string,
    _assertion: unknown,
    onSubmit?: (submission: { hash: string; validUntil: number }) => void,
  ) {
    this.open.delete(sessionId);
    onSubmit?.({ hash: RESULT.hash, validUntil: 1 });
    await this.submit();
    this.submitted += 1;
    return RESULT;
  }
  cancel(sessionId: string) {
    this.open.delete(sessionId);
  }
}

let account: FakeAccount;
let signing: FakeSigning;
let enrolled: string[];
let enroll: () => Promise<number>;
let server: Server;
let base: string;
let consoleToken: string;
let setupCode: string;
let outcome: Awaited<ReturnType<typeof lookUp>>;
let refreshPayments: () => Promise<void>;
let knownPayments: Payment[];

beforeEach(async () => {
  account = new FakeAccount();
  signing = new FakeSigning();
  enrolled = [];
  enroll = async () => 9;
  outcome = "pending";
  refreshPayments = async () => undefined;
  knownPayments = [];
  const created = createConsole({
    account,
    feePayer: Keypair.random(),
    leads: [{ credentialId: LEAD, publicKey: new Uint8Array(65), ruleId: 0 }],
    enrollLead: async ({ credentialId }) => {
      enrolled.push(credentialId);
      return enroll();
    },
    token: tokenInfo(TESTNET_USDC),
    pricing: { oracle: ORACLE_ID, oracleAsset: "USDC", maxPriceAge: 3_600 },
    startLedger: LEDGER,
    script: "/* ui */",
    latestLedger: async () => LEDGER,
    signing,
    lookUp: async () => outcome,
    balance: async () => 15_000_000n,
    payments: { known: () => knownPayments, refresh: () => refreshPayments() },
  });
  ({ consoleToken, setupCode } = created);
  server = await listen(created.app, 0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => close(server));

const ASSERTION = {
  authenticatorData: "AAAA",
  clientDataJson: "AAAA",
  signature: "A".repeat(86),
};

/** Asks for a passkey prompt; returns the raw response. */
const begin = (action: unknown, credentialId = LEAD, token: string | undefined = consoleToken) =>
  post("/api/lead/actions", { credentialId, action }, token);
const finish = (sessionId: string, token: string | undefined = consoleToken) =>
  post(`/api/lead/actions/${sessionId}`, ASSERTION, token);

/** Runs an action through both steps, as the UI does. */
async function perform(action: unknown): Promise<Response> {
  const begun = await begin(action);
  if (!begun.ok) return begun;
  return finish(((await begun.json()) as { sessionId: string }).sessionId);
}

async function statusOf(requestId: string): Promise<string> {
  const response = await fetch(`${base}/api/requests/${requestId}`);
  return ((await response.json()) as { status: string }).status;
}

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
  it("accepts a signed request for a payment the budget refuses", async () => {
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
    account.quoteResult = { allowed: true, route: "Budget", usd: 1n };
    expect((await post("/api/requests", signedRequest())).status).toBe(409);
    account.quoteResult = { allowed: false, denial: new PolicyDeniedError(2) };
    const frozen = await post("/api/requests", signedRequest());
    expect(frozen.status).toBe(409);
    expect(await frozen.json()).toMatchObject({ error: "not_approvable" });
  });

  it("refuses requests for a token the agent has no budget in", async () => {
    expect((await post("/api/requests", signedRequest({ token: VERIFIER_ID }))).status).toBe(409);
  });

  it("rejects payees that are not Stellar addresses", async () => {
    expect((await post("/api/requests", signedRequest({ payee: "nobody" }))).status).toBe(400);
  });

  it("takes a signed request only once, also after it was denied", async () => {
    const signed = signedRequest();
    const { id } = (await (await post("/api/requests", signed)).json()) as { id: string };
    expect((await post(`/api/requests/${id}/deny`, {}, consoleToken)).status).toBe(200);
    expect((await post("/api/requests", signed)).status).toBe(409);
  });

  it("files the same signed request once when it arrives twice at the same time", async () => {
    const signed = signedRequest();
    // Both arrive while the first is still being checked against the ledger.
    const quote = account.quote.bind(account);
    account.quote = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return quote();
    };
    const answers = await Promise.all([
      post("/api/requests", signed),
      post("/api/requests", signed),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    const overview = (await (await fetch(`${base}/api/overview`)).json()) as Overview;
    expect(overview.requests).toHaveLength(1);
  });

  it("takes a signed request again when it was turned away before being filed", async () => {
    const signed = signedRequest();
    account.quoteResult = { allowed: true, route: "Budget", usd: 1n };
    expect((await post("/api/requests", signed)).status).toBe(409);
    account.quoteResult = { allowed: false, denial: new PolicyDeniedError(6) };
    expect((await post("/api/requests", signed)).status).toBe(201);
  });

  it("closes open requests when their agent is removed", async () => {
    const id = await fileRequest();
    expect((await perform({ type: "remove-agent", ruleId: 1 })).status).toBe(200);
    expect(await statusOf(id)).toBe("denied");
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

describe("lead actions", () => {
  const freeze = { type: "freeze", ruleId: 1, frozen: true };

  it("require the console token at every step", async () => {
    const id = await fileRequest();
    for (const token of ["", "wrong", "0".repeat(consoleToken.length)]) {
      expect((await begin(freeze, LEAD, token)).status).toBe(403);
      expect((await finish("session-1", token)).status).toBe(403);
      expect((await post(`/api/requests/${id}/deny`, {}, token)).status).toBe(403);
      const enrollment = { setupCode, credentialId: "x", publicKey: "BA".padEnd(87, "A") };
      expect((await post("/api/lead/passkeys", enrollment, token)).status).toBe(403);
    }
    expect(account.calls).toHaveLength(0);
    expect(enrolled).toHaveLength(0);
  });

  it("require a passkey that is a lead", async () => {
    expect((await begin(freeze, "stranger")).status).toBe(403);
  });

  it("change nothing until the passkey has answered", async () => {
    const id = await fileRequest();
    const begun = await begin({ type: "approve", requestId: id });
    expect(begun.status).toBe(201);
    expect(signing.submitted).toBe(0);
    expect(await statusOf(id)).toBe("pending");
  });

  it("approve exactly what the agent asked for, once", async () => {
    const id = await fileRequest();
    const response = await perform({ type: "approve", requestId: id });
    expect(await response.json()).toEqual({ txHash: RESULT.hash });
    expect(account.calls).toEqual([["approve", 1, payee, 7_500_000n, LEDGER + 720]]);
    expect(await statusOf(id)).toBe("approved");
    expect((await perform({ type: "approve", requestId: id })).status).toBe(409);
    expect((await post(`/api/requests/${id}/deny`, {}, consoleToken)).status).toBe(409);
    expect(signing.submitted).toBe(1);
  });

  it("submit one approval when two prompts for a request are answered at once", async () => {
    const id = await fileRequest();
    const action = { type: "approve", requestId: id };
    const sessions = await Promise.all([begin(action), begin(action)]);
    const ids = await Promise.all(
      sessions.map(async (r) => ((await r.json()) as { sessionId: string }).sessionId),
    );
    signing.submit = () => new Promise((resolve) => setTimeout(resolve, 30));
    const answers = await Promise.all(ids.map((session) => finish(session)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(signing.submitted).toBe(1);
  });

  it("leave the request open when the transaction fails, without leaking details", async () => {
    const id = await fileRequest();
    signing.submit = () => Promise.reject(new Error("secret internals"));
    const failed = await perform({ type: "approve", requestId: id });
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain("secret");
    expect(await statusOf(id)).toBe("pending");
    signing.submit = () => Promise.reject(new SimulationFailedError("Error(Auth, Invalid)"));
    expect((await perform({ type: "approve", requestId: id })).status).toBe(422);
    signing.submit = async () => undefined;
    expect((await perform({ type: "approve", requestId: id })).status).toBe(200);
  });

  it("refuse to approve a request that was denied while the prompt was open", async () => {
    const id = await fileRequest();
    const begun = await begin({ type: "approve", requestId: id });
    const { sessionId } = (await begun.json()) as { sessionId: string };
    expect((await post(`/api/requests/${id}/deny`, {}, consoleToken)).status).toBe(200);
    expect((await finish(sessionId)).status).toBe(409);
    expect(signing.submitted).toBe(0);
    expect(await statusOf(id)).toBe("denied");
  });

  it("freeze and remove known agents only, never the lead's own rule", async () => {
    expect((await perform(freeze)).status).toBe(200);
    expect((await perform({ type: "remove-agent", ruleId: 1 })).status).toBe(200);
    expect(account.calls).toEqual([
      ["freeze", 1, true],
      ["remove", 1],
    ]);
    expect((await perform({ type: "remove-agent", ruleId: 7 })).status).toBe(404);
    expect((await perform({ type: "remove-agent", ruleId: 0 })).status).toBe(400);
    expect((await perform({ type: "drain" })).status).toBe(400);
  });

  it("change an agent's limits and vendors, keeping how it is priced", async () => {
    const other = Keypair.random().publicKey();
    const edit = {
      type: "edit-budget",
      ruleId: 1,
      perCallUsd: "0.75",
      monthlyUsd: "12",
      payees: [payee, other, payee],
    };
    expect((await perform(edit)).status).toBe(200);
    expect(account.calls).toEqual([
      [
        "set-params",
        1,
        {
          ...agentState().params,
          perCallUsd: 7_500_000n,
          periodUsd: 120_000_000n,
          payees: [payee, other],
        },
      ],
    ]);
  });

  it("refuse budget edits that the policy would refuse or that name no agent", async () => {
    const edit = { type: "edit-budget", ruleId: 1, perCallUsd: "1", monthlyUsd: "5", payees: [] };
    expect((await begin({ ...edit, perCallUsd: "6" })).status).toBe(400);
    expect((await begin({ ...edit, perCallUsd: "0" })).status).toBe(400);
    expect((await begin({ ...edit, monthlyUsd: "-1" })).status).toBe(400);
    expect((await begin({ ...edit, payees: ["not an address"] })).status).toBe(400);
    expect((await begin({ ...edit, ruleId: 0 })).status).toBe(400);
    expect((await begin({ ...edit, ruleId: 7 })).status).toBe(404);
    expect(account.calls).toEqual([]);
  });

  it("drop a prompt the lead dismissed", async () => {
    const { sessionId } = (await (await begin(freeze)).json()) as { sessionId: string };
    const response = await fetch(`${base}/api/lead/actions/${sessionId}`, {
      method: "DELETE",
      headers: { "x-console-token": consoleToken },
    });
    expect(response.status).toBe(204);
    expect((await finish(sessionId)).status).toBe(404);
  });
});

describe("an approval whose outcome is not known", () => {
  const lost = async () => {
    const id = await fileRequest();
    signing.submit = () => Promise.reject(new OutcomeUnknownError(RESULT.hash));
    const response = await perform({ type: "approve", requestId: id });
    expect(response.status).toBe(502);
    expect(await response.text()).toContain(RESULT.hash);
    signing.submit = async () => undefined;
    return id;
  };

  it("cannot be granted a second time while it may be on chain", async () => {
    const id = await lost();
    expect(await statusOf(id)).toBe("approving");
    expect((await perform({ type: "approve", requestId: id })).status).toBe(409);
  });

  it("counts once it turns out to have gone through", async () => {
    const id = await lost();
    outcome = { status: "SUCCESS" } as typeof outcome;
    expect(await statusOf(id)).toBe("approved");
  });

  it("can be granted again once it certainly did not", async () => {
    const id = await lost();
    outcome = "expired";
    expect(await statusOf(id)).toBe("pending");
    expect((await perform({ type: "approve", requestId: id })).status).toBe(200);
    expect(await statusOf(id)).toBe("approved");
  });
});

describe("requests and failures at the edges", () => {
  it("closes an approval too old to look up instead of offering it again", async () => {
    const id = await fileRequest();
    signing.submit = () => Promise.reject(new OutcomeUnknownError(RESULT.hash));
    await perform({ type: "approve", requestId: id });
    outcome = "forgotten";
    expect(await statusOf(id)).toBe("denied");
  });

  it("accepts a reason with whitespace around it, which the agent signed", async () => {
    const response = await post("/api/requests", signedRequest({ reason: " needed\n" }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ reason: "needed" });
    expect((await post("/api/requests", signedRequest({ reason: " \n" }))).status).toBe(400);
  });

  it("tells the lead when a transaction certainly changed nothing", async () => {
    const id = await fileRequest();
    signing.submit = () => Promise.reject(new TransactionFailedError("expired"));
    const response = await perform({ type: "approve", requestId: id });
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("nothing has changed");
    expect(await statusOf(id)).toBe("pending");
  });
});

describe("adding an agent", () => {
  const newcomer = Keypair.random();
  const action = {
    type: "add-agent",
    label: "support-agent",
    publicKey: newcomer.publicKey(),
    perCallUsd: "0.5",
    monthlyUsd: "25",
    payees: [payee, payee],
    validDays: 30,
  };
  const joins = () => {
    signing.submit = async () => {
      account.state.push({ ...agentState(), ruleId: 2, key: agentKeyOf(newcomer) });
    };
  };

  it("creates the budget in dollars and prepays its storage", async () => {
    joins();
    expect(await (await perform(action)).json()).toEqual({ txHash: RESULT.hash });
    expect(account.calls[0]?.[1]).toMatchObject({
      agentKey: agentKeyOf(newcomer),
      validUntil: LEDGER + 30 * DAY,
      params: {
        payees: [payee],
        perCallUsd: 5_000_000n,
        periodUsd: 250_000_000n,
        periodLedgers: 30 * DAY,
        oracle: ORACLE_ID,
      },
    });
    expect(account.prepaid).toEqual([{ ruleId: 2, ledgers: 30 * DAY }]);
  });

  it("reports success with a warning when only the prepayment failed", async () => {
    joins();
    account.failPrepay = true;
    const response = await perform(action);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      txHash: RESULT.hash,
      warning: expect.stringContaining("storage"),
    });
  });

  it("rejects duplicate keys and malformed budgets", async () => {
    const twice = { ...action, publicKey: agentKeypair.publicKey() };
    expect((await begin(twice)).status).toBe(409);
    for (const bad of [
      { perCallUsd: "0" },
      { perCallUsd: "26" },
      { monthlyUsd: "-1" },
      { monthlyUsd: "1e9" },
      { label: "a name longer than twenty" },
      { label: "" },
      { publicKey: "GNOPE" },
      { payees: ["GNOPE"] },
      { validDays: 91 },
      { validDays: 0 },
    ]) {
      expect((await begin({ ...action, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect(account.calls).toHaveLength(0);
  });
});

describe("enrolling a browser passkey", () => {
  const point = (seed: number) =>
    Buffer.concat([Buffer.from([4]), Buffer.alloc(64, seed)]).toString("base64url");
  const enrollWith = (credentialId: string, publicKey = point(1), code = setupCode) =>
    post("/api/lead/passkeys", { setupCode: code, credentialId, publicKey }, consoleToken);

  it("takes the setup code, which the page never gives away", async () => {
    const html = await (await fetch(base + "/")).text();
    const overview = await (await fetch(`${base}/api/overview`)).text();
    expect(html + overview).not.toContain(setupCode);
    // All that a program on this machine can learn from the console itself.
    expect((await enrollWith("intruder", point(2), consoleToken)).status).toBe(403);
    expect((await enrollWith("intruder", point(2), "")).status).toBe(403);
    expect(enrolled).toHaveLength(0);
    expect((await enrollWith("browser")).status).toBe(201);
  });

  it("makes it a lead and then closes enrollment", async () => {
    expect((await enrollWith("browser")).status).toBe(201);
    expect((await begin({ type: "freeze", ruleId: 1, frozen: true }, "browser")).status).toBe(201);
    expect((await enrollWith("intruder", point(2))).status).toBe(403);
    expect(enrolled).toEqual(["browser"]);
  });

  it("lets only one of two simultaneous enrollments through", async () => {
    enroll = () => new Promise((resolve) => setTimeout(() => resolve(9), 30));
    const answers = await Promise.all([enrollWith("one"), enrollWith("two", point(2))]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 403]);
  });

  it("stays open after a failed attempt and rejects malformed keys", async () => {
    enroll = () => Promise.reject(new Error("network down"));
    expect((await enrollWith("browser")).status).toBe(500);
    expect((await enrollWith("browser", Buffer.alloc(65, 9).toString("base64url"))).status).toBe(
      400,
    );
    expect((await enrollWith("browser", "short")).status).toBe(400);
    enroll = async () => 9;
    expect((await enrollWith("browser")).status).toBe(201);
  });
});

describe("console pages", () => {
  it("keeps the overview up when payments cannot be read, so that agents can be frozen", async () => {
    refreshPayments = () => Promise.reject(new Error("RPC is down"));
    const response = await fetch(`${base}/api/overview`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      paymentsStale: true,
      agents: [{ label: "research-agent" }],
    });
  });

  it("says how each payment got through: the budget and its charge, an approval, or the lead", async () => {
    const payment = (id: string, ruleId: number | undefined, charge: Payment["charge"]) => ({
      id,
      txHash: id.padEnd(64, "0"),
      ledger: LEDGER,
      at: "2026-12-22T00:00:00Z",
      payee,
      amount: "3000000",
      ruleId,
      charge,
    });
    knownPayments = [
      payment("a", 1, { route: "budget", usd: 19_997n }),
      payment("b", 1, { route: "approval", amount: 3_000_000n }),
      payment("c", 0, undefined),
      payment("d", undefined, undefined),
    ];
    const { payments } = (await (await fetch(`${base}/api/overview`)).json()) as Overview;
    expect(payments.map(({ paidBy, coveredBy }) => [paidBy, coveredBy])).toEqual([
      ["research-agent", { route: "budget", usd: "0.0019997" }],
      ["research-agent", { route: "approval" }],
      ["lead", undefined],
      ["unknown", undefined],
    ]);
  });

  it("cannot be shown in a frame", async () => {
    const { headers } = await fetch(base + "/");
    expect(headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("answers unreadable bodies with a client error", async () => {
    const headers = { "content-type": "application/json" };
    const response = await fetch(`${base}/api/requests`, { method: "POST", headers, body: "{no" });
    expect(response.status).toBe(400);
  });

  it("explains why the policy refused an action", async () => {
    const id = await fileRequest();
    signing.submit = () =>
      Promise.reject(new SimulationFailedError("HostError: Error(Contract, #10)"));
    const response = await perform({ type: "approve", requestId: id });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("maximum number of pending approvals");
  });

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

  it("serves the page with the console token and returns 404 for unknown requests", async () => {
    const html = await (await fetch(base + "/")).text();
    expect(html).toContain(`content="${consoleToken}"`);
    expect((await fetch(`${base}/api/requests/missing`)).status).toBe(404);
  });
});

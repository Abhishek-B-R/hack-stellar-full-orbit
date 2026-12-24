import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AgentWallet } from "../agent/wallet.js";
import { rootPath } from "../config.js";
import type { RequestView } from "../console/app.js";
import type { Catalog } from "../gateway/app.js";
import { rpcServer, txUrl } from "../stellar/network.js";
import {
  UnexpectedOutcomeError,
  captureResources,
  submitRefusedTransfer,
  type AccountTransfer,
} from "../stellar/refused.js";
import { agentSigner } from "../stipend/auth.js";
import { STIPEND_ERRORS, type StipendErrorName } from "../stipend/errors.js";
import { toUnits } from "../stipend/units.js";
import type { EvidenceRow } from "./evidence.js";
import { ScriptedLead } from "./lead.js";
import { bold, dim, green, heading, red, step, yellow } from "./print.js";
import type { RunningServices } from "./services.js";
import {
  DEMO_BUDGET,
  type DemoAgent,
  type DemoEnvironment,
  type PaymentTemplate,
} from "./setup.js";

export interface ScenarioOptions {
  /** Wait for a person to approve in the console instead of the scripted passkey. */
  readonly interactive: boolean;
}

const POLL_MS = 2_000;
const APPROVAL_WAIT_MS = 10 * 60_000;
/** `UnvalidatedContext` of the OpenZeppelin smart account: the rule is past its expiry. */
const EXPIRED_RULE_ERROR = 3002;
/** Monthly budget, in USD, the lead raises the research agent to in step 8. */
const RAISED_MONTHLY_USD = "1.00";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Budget {
  agent: string;
  teamBalance: string;
  perCallLimitUsd: string;
  budget: { limitUsd: string; spentUsd: string; leftUsd: string };
  spentThroughApprovals: string;
}

interface Payment {
  amount: string;
  usdCharged: string;
  authorizedBy: string;
  transaction: string;
}

interface Purchase {
  result?: unknown;
  payment?: Payment | "none" | { status: "unconfirmed"; detail: string };
  paid?: false;
  refusedBy?: string;
  message?: string;
}

/**
 * Runs the scripted agent: a plain MCP client that talks to the Stipend MCP
 * server over stdio, exactly as a model-driven agent would. It walks through
 * payments inside the budget, every kind of refusal, a passkey approval, a
 * freeze and a raised budget, and returns the transaction behind each of them.
 */
export async function runScenario(
  environment: DemoEnvironment,
  services: RunningServices,
  options: ScenarioOptions,
): Promise<EvidenceRow[]> {
  const { account, research, contractor, orbitData, ledgerLens, token, feePayer } = environment;
  const lead = new ScriptedLead(services.consoleUrl, services.consoleToken, environment.lead);
  const evidence: EvidenceRow[] = [];
  const record = (step: string, outcome: string, txHash: string) =>
    evidence.push({ step, outcome, txHash });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", rootPath("src/mcp/main.ts")],
    cwd: rootPath("."),
    env: {
      ...(process.env as Record<string, string>),
      STIPEND_ACCOUNT_ID: account.contractId,
      STIPEND_AGENT_SECRET: research.keypair.secret(),
      STIPEND_GATEWAY_URL: services.gatewayUrl,
      STIPEND_CONSOLE_URL: services.consoleUrl,
    },
    stderr: "inherit",
  });
  const agent = new Client({ name: "scripted-demo-agent", version: "0.1.0" });
  await agent.connect(transport);

  /** Calls an MCP tool and parses its JSON answer. */
  const call = async <T>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
    const result = await agent.callTool({ name, arguments: args });
    const content = result.content as { type: string; text?: string }[];
    const text = content.find((part) => part.type === "text")?.text ?? "";
    if (result.isError) throw new Error(`${name} failed: ${text}`);
    return JSON.parse(text) as T;
  };

  const buy = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ payment?: Payment; refusedBy?: string }> => {
    const shown = Object.keys(args).length ? ` ${JSON.stringify(args)}` : "";
    step(`agent calls ${bold(name)}${dim(shown)}`);
    const purchase = await call<Purchase>("call_paid_tool", { name, arguments: args });
    const { payment, refusedBy } = purchase;
    if (refusedBy) {
      console.log(`    ${red("refused")} by rule ${bold(refusedBy)}: ${purchase.message}`);
      return { refusedBy };
    }
    // The MCP server reports a payment only once it has seen it on the ledger.
    if (!payment || payment === "none") throw new Error(`${name} was not paid for`);
    if ("status" in payment) throw new Error(payment.detail);
    const { amount, authorizedBy, transaction } = payment;
    console.log(`    ${green("paid")} ${amount} (${authorizedBy})  ${dim(txUrl(transaction))}`);
    console.log(`    ${dim(summarize(purchase.result))}`);
    return { payment };
  };
  const expectPaid = async (name: string, args: Record<string, unknown>) => {
    const { payment } = await buy(name, args);
    if (!payment) throw new Error(`expected ${name} to be paid for`);
    return payment;
  };
  const expectRefused = async (
    name: string,
    args: Record<string, unknown>,
    rule: StipendErrorName,
  ) => {
    const { refusedBy } = await buy(name, args);
    if (refusedBy !== rule) {
      throw new Error(`expected ${name} to be refused by ${rule}, got ${refusedBy ?? "a payment"}`);
    }
  };

  const transferBy = (signer: DemoAgent, payee: string, amount: bigint): AccountTransfer => ({
    accountId: account.contractId,
    ruleId: signer.ruleId,
    signer: agentSigner(account.contracts.ed25519VerifierId, signer.keypair),
    token: token.contractId,
    payee,
    amount,
  });
  /** The same payment again, by an agent that ignores the refusal and goes to the network. */
  const force = async (
    transfer: AccountTransfer,
    expectedError: number,
    template?: PaymentTemplate,
  ): Promise<string> => {
    step("a hijacked agent skips the check, signs anyway and submits straight to Stellar");
    const attempt = async () =>
      submitRefusedTransfer(
        transfer,
        template ??
          (await captureResources(transferBy(research, orbitData.publicKey(), 1n), feePayer)),
        expectedError,
        feePayer,
      );
    // The oracle writes a new price entry every five minutes. A payment caught
    // right then touches an entry its resources do not list; the next one is fine.
    const refused = await attempt().catch((error: unknown) => {
      if (error instanceof UnexpectedOutcomeError) return attempt();
      throw error;
    });
    console.log(
      `    ${red("failed on chain")} with contract error ${bold(String(refused.errorCode))}  ${dim(txUrl(refused.hash))}`,
    );
    return refused.hash;
  };

  const showBudget = async (): Promise<void> => {
    const state = await call<Budget>("get_budget");
    console.log(
      `    ${state.agent}: $${state.budget.spentUsd} of $${state.budget.limitUsd} spent this month, ` +
        `up to $${state.perCallLimitUsd} per call, ${state.spentThroughApprovals} through approvals; ` +
        `team account holds ${state.teamBalance}`,
    );
  };

  try {
    record(
      "Policy created",
      `The lead's passkey gives \`${research.label}\` $0.50 a month, $0.40 per call, one vendor`,
      research.createdTx,
    );

    heading("1. The agent discovers what it can buy and what it may spend");
    step("agent calls list_paid_tools");
    const catalog = await call<Catalog>("list_paid_tools");
    for (const tool of catalog.tools) {
      console.log(
        `    ${tool.name.padEnd(16)} ${tool.price.amount.padStart(6)} ${tool.price.asset}  ${dim(tool.vendor)}`,
      );
    }
    step("agent calls get_budget");
    await showBudget();

    heading("2. Paid calls inside the budget settle in USDC without anyone signing off");
    const first = await expectPaid("oracle_price", { symbol: "XLM" });
    record(
      "Paid call",
      `x402 payment of ${first.amount} for \`oracle_price\`, charged as $${first.usdCharged} at the Reflector price`,
      first.transaction,
    );
    await expectPaid("account_profile", { address: orbitData.publicKey() });
    const brief = { symbols: "XLM,BTC,ETH" };
    await expectPaid("market_brief", brief);

    heading("3. Over budget: a second brief would exceed the monthly budget");
    const briefPrice = catalog.tools.find((tool) => tool.name === "market_brief")?.price.amount;
    if (!briefPrice) throw new Error("the catalog has no market_brief");
    await expectRefused("market_brief", brief, "OverPeriodLimit");
    const overBudget = await force(
      transferBy(research, orbitData.publicKey(), toUnits(briefPrice)),
      errorCode("OverPeriodLimit"),
    );
    record(
      "Over-budget rejection",
      `Second ${briefPrice} USDC payment fails in \`__check_auth\` with \`OverPeriodLimit\` (policy error ${errorCode("OverPeriodLimit")})`,
      overBudget,
    );

    heading("4. The lead approves that one payment with a passkey");
    step("agent calls request_approval");
    const asked = await call<{ requestId: string }>("request_approval", {
      name: "market_brief",
      arguments: brief,
      reason: "Prices moved since the first brief; the report needs fresh numbers for all three.",
    });
    console.log(`    request ${asked.requestId} is waiting in the team console`);
    if (options.interactive) {
      console.log(
        yellow(
          `\n    Open ${services.setupUrl ?? services.consoleUrl}\n    Click "Set up passkey" once, then "Approve once".\n`,
        ),
      );
    } else {
      step("lead approves; the passkey signs the exact vendor and amount");
      await lead.perform({ type: "approve", requestId: asked.requestId });
    }
    const approvalTx = await waitForApproval(services, asked.requestId);
    if (approvalTx) {
      console.log(`    ${green("approved")}  ${dim(txUrl(approvalTx))}`);
      record(
        "Passkey approval",
        "One-time approval for exactly that vendor and amount",
        approvalTx,
      );
      const approved = await expectPaid("market_brief", brief);
      record(
        "Approved call",
        `x402 payment of ${approved.amount} that uses the approval up`,
        approved.transaction,
      );
      await expectRefused("market_brief", brief, "OverPeriodLimit");
    } else {
      console.log(`    ${red("the lead denied the request")}; the agent moves on without it`);
    }

    heading("5. Blocked vendor: Ledger Lens is not on the allowlist");
    await expectRefused(
      "asset_report",
      { code: token.code, issuer: token.issuer },
      "PayeeNotAllowed",
    );
    const blocked = await force(
      transferBy(research, ledgerLens.publicKey(), toUnits("0.01")),
      errorCode("PayeeNotAllowed"),
    );
    record(
      "Blocked vendor",
      `Payment to a vendor off the allowlist fails with \`PayeeNotAllowed\` (policy error ${errorCode("PayeeNotAllowed")})`,
      blocked,
    );

    heading("6. Expired policy: the contractor's key has run out");
    const ledgersToGo =
      contractor.validUntil + 1 - (await rpcServer(account.network).getLatestLedger()).sequence;
    step(
      `waiting for ledger ${contractor.validUntil + 1} (about ${Math.max(0, ledgersToGo) * 5} seconds)`,
    );
    while ((await rpcServer(account.network).getLatestLedger()).sequence <= contractor.validUntil) {
      await sleep(POLL_MS);
    }
    const wallet = new AgentWallet({
      accountId: account.contractId,
      contracts: account.contracts,
      agent: contractor.keypair,
      network: account.network,
    });
    const price = toUnits("0.002");
    const quote = await wallet.quote({
      token: token.contractId,
      payee: orbitData.publicKey(),
      amount: price,
    });
    if (quote.allowed || quote.denial.reason !== "Expired") {
      throw new Error("expected the contractor's key to have expired");
    }
    console.log(`    ${red("refused")} by rule ${bold("Expired")}: ${quote.denial.message}`);
    const expired = await force(
      transferBy(contractor, orbitData.publicKey(), price),
      EXPIRED_RULE_ERROR,
      environment.contractorTemplate,
    );
    record(
      "Expired policy",
      `Allowed vendor, budget left, but the key is past its last ledger: smart account error ${EXPIRED_RULE_ERROR}`,
      expired,
    );

    heading("7. The lead freezes the agent; its key stops working at once");
    const { ruleId } = research;
    step("lead freezes the agent with the passkey");
    const frozen = await lead.perform({ type: "freeze", ruleId, frozen: true });
    console.log(`    ${dim(txUrl(frozen))}`);
    record("Agent frozen", "The lead's passkey stops the agent", frozen);
    await expectRefused("oracle_price", { symbol: "BTC" }, "Frozen");
    step("lead unfreezes the agent");
    console.log(`    ${dim(txUrl(await lead.perform({ type: "freeze", ruleId, frozen: false })))}`);

    heading("8. The lead raises the budget; the brief it refused now fits");
    step("lead raises the monthly budget to $1.00 with the passkey");
    const raised = await lead.perform({
      type: "edit-budget",
      ruleId,
      perCallUsd: DEMO_BUDGET.perCallUsd,
      monthlyUsd: RAISED_MONTHLY_USD,
      payees: [orbitData.publicKey()],
    });
    console.log(`    ${dim(txUrl(raised))}`);
    record(
      "Budget raised",
      `The lead's passkey raises the monthly budget to $${RAISED_MONTHLY_USD}; what was spent still counts`,
      raised,
    );
    const refitted = await expectPaid("market_brief", brief);
    if (refitted.authorizedBy !== "budget") {
      throw new Error(`expected the raised budget to pay, not ${refitted.authorizedBy}`);
    }

    heading("9. Where the team stands afterwards");
    await showBudget();
    return evidence;
  } finally {
    await agent.close();
  }
}

/** Waits for the lead's answer. Returns the approval transaction, or undefined when denied. */
async function waitForApproval(
  services: RunningServices,
  requestId: string,
): Promise<string | undefined> {
  const deadline = Date.now() + APPROVAL_WAIT_MS;
  for (;;) {
    const response = await fetch(new URL(`/api/requests/${requestId}`, services.consoleUrl));
    if (!response.ok) throw new Error(`the console answered ${response.status}`);
    const request = (await response.json()) as RequestView;
    if (request.status === "approved" && request.approvalTx) return request.approvalTx;
    if (request.status === "denied") return undefined;
    if (Date.now() > deadline) throw new Error("timed out waiting for the lead to answer");
    await sleep(POLL_MS);
  }
}

function errorCode(name: StipendErrorName): number {
  const code = Object.entries(STIPEND_ERRORS).find(([, entry]) => entry.name === name)?.[0];
  return Number(code);
}

/** One-line rendering of a tool result for the terminal. */
function summarize(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  return text.length > 150 ? `${text.slice(0, 147)}...` : text;
}

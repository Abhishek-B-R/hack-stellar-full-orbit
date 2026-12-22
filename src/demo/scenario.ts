import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { rootPath } from "../config.js";
import type { RequestView } from "../console/app.js";
import type { Catalog } from "../gateway/app.js";
import { txUrl } from "../stellar/network.js";
import type { RunningServices } from "./services.js";
import type { DemoEnvironment } from "./setup.js";
import { bold, dim, green, heading, red, step, yellow } from "./print.js";

export interface ScenarioOptions {
  /** Wait for the owner to click in the console instead of approving automatically. */
  readonly interactive: boolean;
}

const POLL_MS = 2_000;
const APPROVAL_WAIT_MS = 10 * 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Budget {
  perCallLimit: string;
  asset: string;
  accountBalance: string;
  periodBudget: { limit: string; spent: string };
  lifetimeBudget: { limit: string; spent: string };
  spentThroughApprovals: string;
  payments: number;
}

interface Purchase {
  result?: { result: unknown };
  payment?: { amount: string; authorizedBy: string; transaction: string };
  paid?: false;
  refusedBy?: string;
  message?: string;
  nextStep?: string;
}

/**
 * Runs the scripted agent: a plain MCP client that talks to the Stipend MCP
 * server over stdio, exactly as a model-driven agent would, and walks through
 * allowed payments, refusals, an approval and a freeze.
 */
export async function runScenario(
  environment: DemoEnvironment,
  services: RunningServices,
  options: ScenarioOptions,
): Promise<void> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", rootPath("src/mcp/main.ts")],
    cwd: rootPath("."),
    env: {
      ...(process.env as Record<string, string>),
      STIPEND_ACCOUNT_ID: environment.state.accountId,
      STIPEND_AGENT_SECRET: environment.state.agentSecret,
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

  /** Performs an owner action through the console API, as the console UI does. */
  const asOwner = async <T>(path: string, body: unknown): Promise<T> => {
    const response = await fetch(new URL(path, services.consoleUrl), {
      method: "POST",
      headers: { "content-type": "application/json", "x-console-token": services.ownerToken },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`owner action ${path} failed: ${await response.text()}`);
    return (await response.json()) as T;
  };

  const buy = async (name: string, args: Record<string, unknown>): Promise<Purchase> => {
    const shown = Object.keys(args).length ? ` ${JSON.stringify(args)}` : "";
    step(`agent calls ${bold(name)}${dim(shown)}`);
    const purchase = await call<Purchase>("call_paid_tool", { name, arguments: args });
    if (purchase.payment) {
      console.log(
        `    ${green("paid")} ${purchase.payment.amount} (${purchase.payment.authorizedBy})  ${dim(txUrl(purchase.payment.transaction))}`,
      );
      console.log(`    ${dim(summarize(purchase.result?.result))}`);
    } else {
      console.log(
        `    ${red("refused")} by rule ${bold(purchase.refusedBy ?? "?")}: ${purchase.message}`,
      );
    }
    return purchase;
  };

  const showBudget = async (): Promise<Budget> => {
    const budget = await call<Budget>("get_budget");
    console.log(
      `    period ${budget.periodBudget.spent}/${budget.periodBudget.limit}, ` +
        `lifetime ${budget.lifetimeBudget.spent}/${budget.lifetimeBudget.limit}, ` +
        `per call up to ${budget.perCallLimit}, approved one-offs ${budget.spentThroughApprovals} ` +
        `${budget.asset}; account holds ${budget.accountBalance} ${budget.asset}`,
    );
    return budget;
  };

  try {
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

    heading("2. Payments inside the policy settle on Stellar without anyone signing off");
    await buy("oracle_price", { symbol: "XLM" });
    await buy("fx_rate", { currency: "EUR" });
    await buy("account_profile", { address: environment.orbitData.publicKey() });
    await buy("storage_costs", {});

    heading("3. A premium tool costs more than the per-call limit");
    const brief = { symbols: "XLM,BTC,ETH" };
    const refused = await buy("market_brief", brief);
    if (!refused.refusedBy) throw new Error("expected the premium call to be refused");

    step("agent calls request_approval");
    const asked = await call<{ requestId: string }>("request_approval", {
      name: "market_brief",
      arguments: brief,
      reason:
        "The user asked for a market overview; this brief covers all three assets in one call.",
    });
    console.log(`    request ${asked.requestId} is waiting in the owner console`);

    if (options.interactive) {
      console.log(
        yellow(`\n    Open ${services.consoleUrl} and click "Approve once" to continue.\n`),
      );
    } else {
      step("owner approves this one payment (an on-chain transaction)");
      const approved = await asOwner<RequestView>(`/api/requests/${asked.requestId}/approve`, {});
      console.log(`    ${green("approved")}  ${dim(txUrl(approved.approvalTx ?? ""))}`);
    }
    const deadline = Date.now() + APPROVAL_WAIT_MS;
    for (;;) {
      const { status } = await call<{ status: string }>("check_approval", {
        requestId: asked.requestId,
      });
      if (status === "approved") break;
      if (status === "denied") {
        console.log(
          `    ${red("the owner denied the request")}; the agent moves on without the brief`,
        );
        break;
      }
      if (Date.now() > deadline) throw new Error("timed out waiting for the owner to answer");
      await sleep(POLL_MS);
    }
    await buy("market_brief", brief);

    heading("4. A seller that is not on the allowlist cannot be paid");
    await buy("asset_report", {
      code: environment.state.token.code,
      issuer: environment.state.token.issuer,
    });

    heading("5. The owner freezes the agent; its key stops working at once");
    const agentKey = Buffer.from(environment.agent.rawPublicKey()).toString("hex");
    step("owner freezes the agent");
    const frozen = await asOwner<{ txHash: string }>(`/api/agents/${agentKey}/freeze`, {
      frozen: true,
    });
    console.log(`    ${dim(txUrl(frozen.txHash))}`);
    await buy("oracle_price", { symbol: "BTC" });
    step("owner unfreezes the agent");
    const thawed = await asOwner<{ txHash: string }>(`/api/agents/${agentKey}/freeze`, {
      frozen: false,
    });
    console.log(`    ${dim(txUrl(thawed.txHash))}`);
    await buy("oracle_price", { symbol: "BTC" });

    heading("6. Where the agent stands afterwards");
    await showBudget();
  } finally {
    await agent.close();
  }
}

/** One-line rendering of a tool result for the terminal. */
function summarize(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  return text.length > 150 ? `${text.slice(0, 147)}...` : text;
}

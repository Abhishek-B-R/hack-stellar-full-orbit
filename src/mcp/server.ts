import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApprovalClient, ApprovalRequestError } from "../agent/approvals.js";
import {
  AgentWallet,
  PaymentDeniedError,
  PaymentFailedError,
  type Invoice,
} from "../agent/wallet.js";
import type { Catalog, CatalogEntry } from "../gateway/app.js";
import { txUrl, type NetworkConfig } from "../stellar/network.js";
import { fromUnits } from "../stipend/units.js";
import { errorMessage } from "../util/errors.js";

export interface StipendMcpOptions {
  readonly wallet: AgentWallet;
  readonly approvals: ApprovalClient;
  /** Base URL of the paid API whose catalog this server exposes. */
  readonly gatewayUrl: string;
  readonly network: NetworkConfig;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const reply = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
});

const failure = (message: string): ToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

const toolArguments = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .default({})
  .describe("Arguments for the paid tool, as listed in its inputSchema");

/**
 * An MCP server that gives an agent a budgeted way to buy things.
 *
 * It exposes the paid API's catalog as data and five verbs around it: look at
 * what is for sale, look at the budget, buy, ask the lead when the budget
 * says no, and check on that request. The agent's key never leaves this
 * process and every limit is enforced by the team account on chain, so a
 * confused or hijacked agent can at worst spend what its budget allows.
 */
export function createStipendMcpServer(options: StipendMcpOptions): McpServer {
  const { wallet, approvals, network } = options;
  const server = new McpServer({ name: "stipend", version: "0.1.0" });

  const catalog = async (): Promise<Catalog> => {
    const response = await fetch(new URL("/v1/catalog", options.gatewayUrl));
    if (!response.ok) throw new Error(`the paid API catalog answered ${response.status}`);
    return (await response.json()) as Catalog;
  };

  const urlFor = (entry: CatalogEntry, args: Record<string, string | number | boolean>): string => {
    const url = new URL(entry.path, options.gatewayUrl);
    for (const [key, value] of Object.entries(args)) url.searchParams.set(key, String(value));
    return url.toString();
  };

  const findTool = async (name: string): Promise<CatalogEntry> => {
    const entry = (await catalog()).tools.find((tool) => tool.name === name);
    if (!entry) throw new Error(`there is no paid tool named "${name}"; call list_paid_tools`);
    return entry;
  };

  const describeInvoice = (invoice: Invoice, asset: string) => ({
    amount: `${fromUnits(invoice.amount)} ${asset}`,
    payee: invoice.payee,
    resource: invoice.resource,
  });

  /** Turns expected failures into tool errors the agent can read and act on. */
  const guarded =
    <Args>(handler: (args: Args) => Promise<ToolResult>) =>
    async (args: Args): Promise<ToolResult> => {
      try {
        return await handler(args);
      } catch (error) {
        if (!(error instanceof PaymentFailedError || error instanceof ApprovalRequestError)) {
          // Unexpected: keep the full error for whoever operates the server. stdout is the protocol.
          console.error("[stipend-mcp] tool failed:", error);
        }
        return failure(errorMessage(error));
      }
    };

  server.registerTool(
    "list_paid_tools",
    {
      description:
        "List the paid tools you can buy with call_paid_tool, with their prices, sellers and input schemas. Free.",
      inputSchema: {},
    },
    guarded(async () => reply(await catalog())),
  );

  server.registerTool(
    "get_budget",
    {
      description:
        "Show your budget and how much of it is used: monthly budget and per-call limit in US dollars, allowed vendors, expiry and any one-time approvals. Free.",
      inputSchema: {},
    },
    guarded(async () => {
      const [state, balance, tools] = await Promise.all([
        wallet.state(),
        wallet.accountBalance(),
        catalog(),
      ]);
      const asset = tools.tools[0]?.price.asset ?? "tokens";
      const { params, usage } = state;
      const ledger = await wallet.latestLedger();
      const periodOver = ledger - usage.periodStart >= params.periodLedgers;
      const spent = periodOver ? 0n : usage.periodSpentUsd;
      return reply({
        agent: state.label,
        frozen: state.frozen,
        expired: state.validUntil !== undefined && ledger > state.validUntil,
        payableIn: asset,
        teamBalance: `${fromUnits(balance)} ${asset}`,
        perCallLimitUsd: fromUnits(params.perCallUsd),
        budget: {
          limitUsd: fromUnits(params.periodUsd),
          spentUsd: fromUnits(spent),
          leftUsd: fromUnits(params.periodUsd > spent ? params.periodUsd - spent : 0n),
          periodDays: Number((params.periodLedgers / 17_280).toFixed(1)),
        },
        allowedVendors: params.payees,
        validUntilLedger: state.validUntil ?? null,
        spentThroughApprovals: `${fromUnits(usage.approvedSpent)} ${asset}`,
        payments: usage.payments,
        oneTimeApprovals: state.approvals
          .filter((approval) => approval.validUntil >= ledger)
          .map((approval) => ({
            payee: approval.payee,
            amount: `${fromUnits(approval.amount)} ${asset}`,
            validUntilLedger: approval.validUntil,
          })),
      });
    }),
  );

  server.registerTool(
    "call_paid_tool",
    {
      description:
        "Call a paid tool and pay for it from the team account. If your budget refuses the payment you are told which rule was hit and whether request_approval can help; nothing is spent in that case.",
      inputSchema: {
        name: z.string().describe("Name of the tool, from list_paid_tools"),
        arguments: toolArguments,
      },
    },
    guarded(async ({ name, arguments: args }) => {
      const entry = await findTool(name);
      try {
        const { response, receipt } = await wallet.fetch(urlFor(entry, args));
        const body: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
          return failure(
            `${name} failed with status ${response.status} and you were not charged: ${JSON.stringify(body)}`,
          );
        }
        return reply({
          result: body,
          payment: receipt
            ? {
                ...describeInvoice(receipt, entry.price.asset),
                authorizedBy: receipt.route === "Approval" ? "one-time approval" : "budget",
                usdCharged: fromUnits(receipt.usd),
                transaction: receipt.txHash,
                explorer: txUrl(receipt.txHash, network),
              }
            : "free",
        });
      } catch (error) {
        if (!(error instanceof PaymentDeniedError)) throw error;
        return reply({
          paid: false,
          refusedBy: error.denial.reason,
          message: error.denial.message,
          invoice: describeInvoice(error.invoice, entry.price.asset),
          nextStep: error.denial.approvable
            ? "Call request_approval with the same name and arguments and a short reason. The team lead can approve this single payment."
            : "An approval cannot lift this refusal. Tell the user.",
        });
      }
    }),
  );

  server.registerTool(
    "request_approval",
    {
      description:
        "Ask the team lead to approve one payment that your budget refused. Returns a request id; poll check_approval, then call call_paid_tool again once it is approved.",
      inputSchema: {
        name: z.string().describe("Name of the paid tool you want to call"),
        arguments: toolArguments,
        reason: z
          .string()
          .min(1)
          .max(280)
          .describe("Why this purchase is worth it, for the lead to read"),
      },
    },
    guarded(async ({ name, arguments: args, reason }) => {
      const entry = await findTool(name);
      const invoice = await wallet.invoiceFor(urlFor(entry, args));
      if (!invoice)
        return failure(`${name} did not ask for payment, so there is nothing to approve`);
      const request = await approvals.request(invoice, reason);
      return reply({
        requestId: request.id,
        status: request.status,
        asked: describeInvoice(invoice, entry.price.asset),
      });
    }),
  );

  server.registerTool(
    "check_approval",
    {
      description: "Check whether the team lead has answered an approval request.",
      inputSchema: { requestId: z.string().describe("Id returned by request_approval") },
    },
    guarded(async ({ requestId }) => {
      const request = await approvals.status(requestId);
      return reply({
        requestId: request.id,
        status: request.status,
        ...(request.approvalTx ? { approvalTransaction: txUrl(request.approvalTx, network) } : {}),
      });
    }),
  );

  return server;
}

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApprovalClient, ApprovalRequestError } from "../agent/approvals.js";
import {
  AgentWallet,
  PaymentDeniedError,
  PaymentFailedError,
  PaymentUnconfirmedError,
  type Invoice,
  type UnconfirmedPayment,
} from "../agent/wallet.js";
import { txUrl, type NetworkConfig } from "../stellar/network.js";
import { fromUnits, toUnits } from "../stipend/units.js";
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
 * The part of a paid API's catalog this server relies on. The catalog comes from
 * another server, so it is checked before any of it is used; fields it does
 * not need, such as descriptions and input schemas, are passed on as they are.
 */
const catalogEntrySchema = z.looseObject({
  name: z.string().min(1),
  path: z.string().min(1),
  price: z.looseObject({
    amount: z.string().regex(/^\d+(\.\d{1,7})?$/),
    asset: z.string().min(1),
    assetContract: z.string().min(1),
  }),
  payTo: z.string().min(1),
});
const catalogSchema = z.looseObject({ tools: z.array(catalogEntrySchema) });
type Catalog = z.infer<typeof catalogSchema>;
type CatalogEntry = z.infer<typeof catalogEntrySchema>;

const CATALOG_TIMEOUT_MS = 10_000;
/** An MCP client waits 60 seconds for a tool by default. Whatever happens has to be told before. */
const CALL_BUDGET_MS = 55_000;
/** Far above any real answer; bounds what a broken or hostile API can make us hold. */
const MAX_BODY_BYTES = 1_000_000;

/** Parses a JSON response body of bounded size. */
async function readJson(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new Error("the answer is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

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
    const response = await fetch(new URL("/v1/catalog", options.gatewayUrl), {
      redirect: "error",
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`the paid API catalog answered ${response.status}`);
    const parsed = catalogSchema.safeParse(await readJson(response));
    if (!parsed.success) throw new Error("the paid API's catalog is not in the expected format");
    return parsed.data;
  };

  const urlFor = (entry: CatalogEntry, args: Record<string, string | number | boolean>): string => {
    const url = new URL(entry.path, options.gatewayUrl);
    // A catalog must not be able to send the agent, or its payment, elsewhere.
    if (url.origin !== new URL(options.gatewayUrl).origin) {
      throw new Error(`the catalog lists "${entry.name}" on another server; refusing to call it`);
    }
    for (const [key, value] of Object.entries(args)) url.searchParams.set(key, String(value));
    return url.toString();
  };

  const findTool = async (name: string): Promise<CatalogEntry> => {
    const entry = (await catalog()).tools.find((tool) => tool.name === name);
    if (!entry) throw new Error(`there is no paid tool named "${name}"; call list_paid_tools`);
    return entry;
  };

  /** What the catalog says a tool costs. The invoice may not ask for more. */
  const advertised = (entry: CatalogEntry) => ({
    token: entry.price.assetContract,
    payee: entry.payTo,
    amount: toUnits(entry.price.amount),
  });

  const describeInvoice = (invoice: Invoice, asset: string) => ({
    amount: `${fromUnits(invoice.amount)} ${asset}`,
    payee: invoice.payee,
    resource: invoice.resource,
  });

  /** Tells the agent the truth about a payment nobody can vouch for: do not just pay again. */
  const describeUnconfirmed = (payment: UnconfirmedPayment, asset: string) => ({
    ...describeInvoice(payment, asset),
    status: "unconfirmed",
    detail: `The payment was sent, but ${payment.detail}.`,
    nextStep:
      `You may have been charged, or still be within ${payment.openForSeconds} seconds. ` +
      "Do not call the tool again before that. Then compare get_budget with what you expect.",
  });

  /** Turns expected failures into tool errors the agent can read and act on. */
  const guarded =
    <Args>(handler: (args: Args, call: { signal: AbortSignal }) => Promise<ToolResult>) =>
    async (args: Args, call: { signal: AbortSignal }): Promise<ToolResult> => {
      try {
        return await handler(args, call);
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
    guarded(async ({ name, arguments: args }, { signal }) => {
      const deadline = Date.now() + CALL_BUDGET_MS;
      const entry = await findTool(name);
      try {
        const { response, receipt, unconfirmed } = await wallet.fetch(urlFor(entry, args), {
          expected: advertised(entry),
          deadline,
          signal,
        });
        // A body that cannot be read must not hide what happened to the payment.
        const body = await readJson(response).catch((error: unknown) => ({
          unreadable: errorMessage(error),
        }));
        const payment = receipt
          ? {
              ...describeInvoice(receipt, entry.price.asset),
              authorizedBy: receipt.route === "Approval" ? "one-time approval" : "budget",
              usdCharged: fromUnits(receipt.usd),
              transaction: receipt.txHash,
              explorer: txUrl(receipt.txHash, network),
            }
          : unconfirmed
            ? describeUnconfirmed(unconfirmed, entry.price.asset)
            : "none";
        const answer = reply({
          ...(response.ok ? {} : { failed: `${name} answered with status ${response.status}` }),
          result: body,
          payment,
        });
        return response.ok ? answer : { ...answer, isError: true };
      } catch (error) {
        if (error instanceof PaymentUnconfirmedError) {
          const payment = describeUnconfirmed(error.payment, entry.price.asset);
          return { ...reply({ failed: `${name} did not answer`, payment }), isError: true };
        }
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
      const invoice = await wallet.invoiceFor(urlFor(entry, args), {
        expected: advertised(entry),
      });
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

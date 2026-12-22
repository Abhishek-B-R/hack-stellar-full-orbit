import { randomBytes, timingSafeEqual } from "node:crypto";
import express, { type Express, type Request } from "express";
import type { Keypair } from "@stellar/stellar-sdk";
import { z } from "zod";
import { tokenBalance, type TokenInfo } from "../stellar/assets.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import type { StipendAccount } from "../stipend/account.js";
import { verifyApprovalRequest } from "../stipend/approval-request.js";
import type { AgentState } from "../stipend/types.js";
import { fromUnits } from "../stipend/units.js";
import { HttpError, errorHandler, route } from "../util/http.js";
import { ApprovalInbox, type ApprovalRequest } from "./inbox.js";
import { PaymentFeed } from "./payments.js";

/** Testnet closes a ledger roughly every five seconds. */
const SECONDS_PER_LEDGER = 5;
/** How long an approval stays usable once granted: about one hour. */
const APPROVAL_TTL_LEDGERS = 720;
/** Requests older than this are refused, which bounds replay of a captured request. */
const REQUEST_MAX_AGE_SECONDS = 300;
const MAX_OPEN_REQUESTS_PER_AGENT = 8;
/** Host headers a browser on the same machine sends, with or without a port. */
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/;

/** The part of the account client the console uses. */
export type ConsoleAccount = Pick<
  StipendAccount,
  "contractId" | "agents" | "agent" | "quote" | "setFrozen" | "approve"
>;

export interface ConsoleOptions {
  readonly account: ConsoleAccount;
  /**
   * The owner's key. The demo console signs owner transactions on the server;
   * a hosted product would have the owner sign in their own wallet instead.
   */
  readonly owner: Keypair;
  readonly token: TokenInfo;
  /** Ledger the account was created on, where the payment feed starts. */
  readonly startLedger: number;
  /** Display names for known payee addresses. */
  readonly payeeNames?: Readonly<Record<string, string>>;
  /** File to persist approval requests in. */
  readonly inboxFile?: string;
  /** Bundled browser script of the console UI. */
  readonly script: string;
  readonly network?: NetworkConfig;
  /** Source of the current ledger sequence. Defaults to Stellar RPC; tests supply their own. */
  readonly latestLedger?: () => Promise<number>;
}

export interface AgentView {
  readonly key: string;
  readonly label: string;
  readonly frozen: boolean;
  readonly expired: boolean;
  readonly expiresInSeconds: number;
  readonly payees: { address: string; name?: string }[];
  readonly perCallLimit: string;
  readonly periodLimit: string;
  readonly periodHours: number;
  readonly totalLimit: string;
  readonly periodSpent: string;
  readonly totalSpent: string;
  /** Paid through one-time approvals, outside the budgets. */
  readonly approvedSpent: string;
  readonly payments: number;
  readonly approvals: {
    payee: string;
    payeeName?: string;
    amount: string;
    expiresInSeconds: number;
  }[];
}

export interface PaymentView {
  readonly txHash: string;
  readonly at: string;
  readonly payee: string;
  readonly payeeName?: string;
  readonly amount: string;
}

export interface RequestView extends Omit<ApprovalRequest, "amount"> {
  readonly amount: string;
  readonly payeeName?: string;
}

/** Everything the console UI shows, in display-ready form. */
export interface Overview {
  readonly network: string;
  readonly explorerUrl: string;
  readonly latestLedger: number;
  readonly account: {
    readonly contractId: string;
    readonly owner: string;
    readonly balance: string;
    readonly tokenCode: string;
    readonly tokenContractId: string;
    readonly isCircleUsdc: boolean;
  };
  readonly agents: AgentView[];
  readonly requests: RequestView[];
  readonly payments: PaymentView[];
}

export interface Console {
  readonly app: Express;
  /**
   * Secret that owner actions must present in the `x-console-token` header.
   * The served page carries it; other local tools that act for the owner,
   * such as the scripted demo, receive it here.
   */
  readonly ownerToken: string;
}

const requestSchema = z.object({
  accountId: z.string(),
  agentKey: z.string().regex(/^[0-9a-f]{64}$/),
  token: z.string(),
  payee: z.string(),
  amount: z.string().regex(/^[1-9]\d{0,30}$/),
  resource: z.string().url().max(500),
  reason: z.string().trim().min(1).max(280),
  timestamp: z.number().int(),
  signature: z.string().regex(/^[0-9a-f]{128}$/),
});

const freezeSchema = z.object({ frozen: z.boolean() });

/**
 * The owner console: a JSON API plus a small web UI to watch agents spend,
 * freeze them and answer their approval requests.
 */
export function createConsole(options: ConsoleOptions): Console {
  const network = options.network ?? TESTNET;
  const { account, owner, token } = options;
  const inbox = new ApprovalInbox(options.inboxFile);
  const feed = new PaymentFeed(account.contractId, token.contractId, options.startLedger, network);
  const latestLedger =
    options.latestLedger ?? (async () => (await rpcServer(network).getLatestLedger()).sequence);
  const nameOf = (address: string) => options.payeeNames?.[address];
  const named = <T extends object>(address: string, view: T) => {
    const name = nameOf(address);
    return name ? { ...view, payeeName: name } : view;
  };

  // Owner actions are triggered from a browser on the same machine. Without a
  // secret, any web page the owner visits could post to this port and approve
  // payments. The token is handed only to the page served from here.
  const ownerToken = randomBytes(24).toString("hex");
  const requireOwner = (req: Request): void => {
    const given = Buffer.from(req.get("x-console-token") ?? "");
    const expected = Buffer.from(ownerToken);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new HttpError(403, "missing or wrong console token", "forbidden");
    }
  };

  const agentView = (agent: AgentState, ledger: number): AgentView => {
    const { policy, usage } = agent;
    const periodElapsed = ledger - usage.periodStart >= policy.periodLedgers;
    return {
      key: agent.key,
      label: agent.label,
      frozen: agent.frozen,
      expired: ledger > policy.validUntil,
      expiresInSeconds: Math.max(0, policy.validUntil - ledger) * SECONDS_PER_LEDGER,
      payees: policy.payees.map((address) => {
        const name = nameOf(address);
        return name ? { address, name } : { address };
      }),
      perCallLimit: fromUnits(policy.perCallLimit),
      periodLimit: fromUnits(policy.periodLimit),
      periodHours: Number(((policy.periodLedgers * SECONDS_PER_LEDGER) / 3600).toFixed(1)),
      totalLimit: fromUnits(policy.totalLimit),
      periodSpent: fromUnits(periodElapsed ? 0n : usage.periodSpent),
      totalSpent: fromUnits(usage.totalSpent),
      approvedSpent: fromUnits(usage.approvedSpent),
      payments: usage.payments,
      approvals: agent.approvals
        .filter((approval) => approval.validUntil >= ledger)
        .map((approval) =>
          named(approval.payee, {
            payee: approval.payee,
            amount: fromUnits(approval.amount),
            expiresInSeconds: (approval.validUntil - ledger) * SECONDS_PER_LEDGER,
          }),
        ),
    };
  };

  const requestView = (request: ApprovalRequest): RequestView =>
    named(request.payee, { ...request, amount: fromUnits(BigInt(request.amount)) });

  const app = express();
  app.disable("x-powered-by");
  // The console is only ever reached as localhost. Refusing any other Host
  // header stops DNS rebinding, where a hostile page points its own domain at
  // 127.0.0.1 to read the owner token from the served page.
  app.use((req, _res, next) => {
    next(
      LOCAL_HOST.test(req.get("host") ?? "")
        ? undefined
        : new HttpError(403, "the console only answers on localhost", "forbidden_host"),
    );
  });
  app.use(express.json({ limit: "16kb" }));

  app.get("/", (_req, res) => {
    res.type("html").send(page(ownerToken));
  });
  app.get("/console.js", (_req, res) => {
    res.type("application/javascript").send(options.script);
  });

  app.get(
    "/api/overview",
    route(async (_req, res) => {
      const [ledger, agents, balance, payments] = await Promise.all([
        latestLedger(),
        account.agents(),
        tokenBalance(token.contractId, account.contractId, network),
        feed.latest(),
      ]);
      const overview: Overview = {
        network: network.caip2,
        explorerUrl: network.explorerUrl,
        latestLedger: ledger,
        account: {
          contractId: account.contractId,
          owner: owner.publicKey(),
          balance: fromUnits(balance),
          tokenCode: token.code,
          tokenContractId: token.contractId,
          isCircleUsdc: token.isCircleUsdc,
        },
        agents: agents.map((agent) => agentView(agent, ledger)),
        requests: inbox.list().map(requestView),
        payments: payments.map((payment) =>
          named(payment.payee, {
            txHash: payment.txHash,
            at: payment.at,
            payee: payment.payee,
            amount: fromUnits(BigInt(payment.amount)),
          }),
        ),
      };
      res.json(overview);
    }),
  );

  app.post(
    "/api/agents/:key/freeze",
    route(async (req, res) => {
      requireOwner(req);
      const body = freezeSchema.safeParse(req.body);
      const key = String(req.params.key);
      if (!body.success || !/^[0-9a-f]{64}$/.test(key)) {
        throw new HttpError(400, "expected an agent key and { frozen: boolean }", "bad_request");
      }
      if (!(await account.agent(key))) throw new HttpError(404, "unknown agent", "not_found");
      const tx = await account.setFrozen(owner, key, body.data.frozen);
      res.json({ txHash: tx.hash });
    }),
  );

  // Called by agents. Authenticated by the agent's signature, not by the console token.
  app.post(
    "/api/requests",
    route(async (req, res) => {
      const parsed = requestSchema.safeParse(req.body);
      if (!parsed.success) throw new HttpError(400, "malformed approval request", "bad_request");
      const request = parsed.data;

      const age = Math.abs(Date.now() / 1000 - request.timestamp);
      if (age > REQUEST_MAX_AGE_SECONDS)
        throw new HttpError(400, "request timestamp is stale", "stale");
      if (request.accountId !== account.contractId) {
        throw new HttpError(400, "request is for a different account", "wrong_account");
      }
      if (!verifyApprovalRequest(request)) {
        throw new HttpError(401, "signature does not match the agent key", "bad_signature");
      }
      const agent = await account.agent(request.agentKey);
      if (!agent) throw new HttpError(403, "not an agent of this account", "unknown_agent");

      // Only keep requests an approval can actually unblock.
      const quote = await account.quote(
        request.agentKey,
        request.token,
        request.payee,
        BigInt(request.amount),
      );
      if (quote.allowed) {
        throw new HttpError(409, "this payment is already allowed; just pay", "already_allowed");
      }
      if (!quote.denial.approvable) {
        throw new HttpError(
          409,
          `an approval cannot help: ${quote.denial.message}`,
          "not_approvable",
        );
      }
      if (inbox.pendingFor(request.agentKey).length >= MAX_OPEN_REQUESTS_PER_AGENT) {
        throw new HttpError(
          429,
          "too many open approval requests for this agent",
          "too_many_requests",
        );
      }

      const created = inbox.add({
        agentKey: request.agentKey,
        agentLabel: agent.label,
        token: request.token,
        payee: request.payee,
        amount: request.amount,
        resource: request.resource,
        reason: request.reason,
        deniedBy: quote.denial.reason,
      });
      res.status(201).json(requestView(created));
    }),
  );

  app.get("/api/requests/:id", (req, res) => {
    const request = inbox.get(String(req.params.id));
    if (!request) throw new HttpError(404, "unknown approval request", "not_found");
    res.json(requestView(request));
  });

  app.post(
    "/api/requests/:id/approve",
    route(async (req, res) => {
      requireOwner(req);
      const request = inbox.get(String(req.params.id));
      if (!request) throw new HttpError(404, "unknown approval request", "not_found");
      if (request.status !== "pending") {
        throw new HttpError(409, `request is already ${request.status}`, "already_decided");
      }
      // Mark it before the transaction so a double click cannot approve twice.
      inbox.update(request.id, { status: "approving" });
      try {
        const sequence = await latestLedger();
        const tx = await account.approve(
          owner,
          request.agentKey,
          request.payee,
          BigInt(request.amount),
          sequence + APPROVAL_TTL_LEDGERS,
        );
        const updated = inbox.update(request.id, {
          status: "approved",
          decidedAt: new Date().toISOString(),
          approvalTx: tx.hash,
        });
        res.json(requestView(updated));
      } catch (error) {
        inbox.update(request.id, { status: "pending" });
        throw error;
      }
    }),
  );

  app.post("/api/requests/:id/deny", (req, res) => {
    requireOwner(req);
    const request = inbox.get(String(req.params.id));
    if (!request) throw new HttpError(404, "unknown approval request", "not_found");
    if (request.status !== "pending") {
      throw new HttpError(409, `request is already ${request.status}`, "already_decided");
    }
    res.json(
      requestView(
        inbox.update(request.id, { status: "denied", decidedAt: new Date().toISOString() }),
      ),
    );
  });

  app.use(errorHandler("console"));
  return { app, ownerToken };
}

function page(ownerToken: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="console-token" content="${ownerToken}">
<title>Stipend console</title>
</head>
<body>
<div id="app"></div>
<script type="module" src="/console.js"></script>
</body>
</html>`;
}

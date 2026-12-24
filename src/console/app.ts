import { randomBytes } from "node:crypto";
import express, { type Express, type Request } from "express";
import { StrKey, type Keypair } from "@stellar/stellar-sdk";
import { z } from "zod";
import { tokenBalance, type TokenInfo } from "../stellar/assets.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import {
  OutcomeUnknownError,
  SimulationFailedError,
  TransactionFailedError,
  lookUp,
  type SubmittedTx,
} from "../stellar/tx.js";
import { LEAD_RULE_ID, type LeadCall, type StipendAccount } from "../stipend/account.js";
import { verifyApprovalRequest } from "../stipend/approval-request.js";
import { STIPEND_ERRORS, parseContractError } from "../stipend/errors.js";
import type { AgentState, BudgetParams } from "../stipend/types.js";
import { fromUnits, toUnits } from "../stipend/units.js";
import { errorMessage } from "../util/errors.js";
import { HttpError, errorHandler, route } from "../util/http.js";
import { ApprovalInbox, type ApprovalRequest } from "./inbox.js";
import { LeadSigning, sameSecret, type LeadPasskey, type SigningChallenge } from "./lead.js";
import { PaymentFeed } from "./payments.js";

/** Testnet closes a ledger roughly every five seconds. */
const SECONDS_PER_LEDGER = 5;
/** How long an approval stays usable once granted: about one hour. */
const APPROVAL_TTL_LEDGERS = 720;
const MAX_REMEMBERED_ACTIONS = 64;
const LEDGERS_PER_DAY = 17_280;
/** A budget month is 30 days. */
const MONTH_LEDGERS = 30 * LEDGERS_PER_DAY;
/** Requests older than this are refused, which bounds replay of a captured request. */
const REQUEST_MAX_AGE_SECONDS = 300;
const MAX_OPEN_REQUESTS_PER_AGENT = 8;
/** Host headers a browser on the same machine sends, with or without a port. */
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/;

/** The part of the account client the console uses. */
export type ConsoleAccount = Pick<
  StipendAccount,
  | "contractId"
  | "contracts"
  | "agents"
  | "quote"
  | "addAgentCall"
  | "removeRuleCall"
  | "setFrozenCall"
  | "setParamsCall"
  | "approveCall"
  | "prepayAgentStorage"
>;

export interface ConsoleOptions {
  readonly account: ConsoleAccount;
  /** Pays network fees for lead actions. Has no rights on the account. */
  readonly feePayer: Keypair;
  /** Passkeys that already are leads of the account. */
  readonly leads: readonly LeadPasskey[];
  /**
   * Makes a new passkey a lead of the account and returns its context rule.
   * Adding a lead takes the signature of an existing one, which the console
   * does not have, so whoever starts the console decides how that happens.
   * Left out, the console cannot enroll passkeys. It takes the setup code the
   * console returns to its operator, and it is called for one passkey only:
   * enrollment closes once it succeeds.
   */
  readonly enrollLead?: (passkey: Omit<LeadPasskey, "ruleId">) => Promise<number>;
  readonly token: TokenInfo;
  /** Price oracle and token symbol for budgets created here. */
  readonly pricing: Pick<BudgetParams, "oracle" | "oracleAsset" | "maxPriceAge">;
  /** Ledger the account was created on, where the payment feed starts. */
  readonly startLedger: number;
  /** Known vendors: address to display name. */
  readonly vendors?: Readonly<Record<string, string>>;
  /** File to persist approval requests in. */
  readonly inboxFile?: string;
  /** Bundled browser script of the console UI. */
  readonly script: string;
  readonly network?: NetworkConfig;
  /** Source of the current ledger sequence. Defaults to Stellar RPC; tests supply their own. */
  readonly latestLedger?: () => Promise<number>;
  /** Runs the lead's signing sessions. Tests supply their own. */
  readonly signing?: Pick<LeadSigning, "register" | "knows" | "begin" | "finish" | "cancel">;
  /** Finds out what became of a transaction. Defaults to Stellar RPC; tests supply their own. */
  readonly lookUp?: typeof lookUp;
  /** Reads the account's balance and payments. Tests supply their own. */
  readonly balance?: () => Promise<bigint>;
  readonly payments?: Pick<PaymentFeed, "known" | "refresh">;
}

export interface VendorView {
  readonly address: string;
  readonly name?: string;
}

export interface AgentView {
  readonly ruleId: number;
  readonly key: string;
  readonly label: string;
  readonly frozen: boolean;
  readonly expired: boolean;
  /** Undefined when the key never expires. */
  readonly expiresInSeconds?: number;
  readonly payees: VendorView[];
  /** Amounts in US dollars. */
  readonly perCallUsd: string;
  readonly periodUsd: string;
  readonly periodDays: number;
  readonly periodSpentUsd: string;
  readonly totalSpentUsd: string;
  /** Token amount paid through one-time approvals, outside the budget. */
  readonly approvedSpent: string;
  readonly payments: number;
  readonly approvals: {
    readonly payee: VendorView;
    readonly amount: string;
    readonly expiresInSeconds: number;
  }[];
}

export interface PaymentView {
  readonly id: string;
  readonly txHash: string;
  readonly at: string;
  readonly payee: VendorView;
  readonly amount: string;
  /** Label of the agent whose key authorized the payment, or "lead". */
  readonly paidBy: string;
  /**
   * How the policy let the payment through, as the ledger records it: charged
   * to the agent's budget, or covered by a one-time approval from the lead.
   * Undefined for the lead's own payments and when the ledger does not say.
   */
  readonly coveredBy?:
    { readonly route: "budget"; readonly usd: string } | { readonly route: "approval" };
}

export interface RequestView extends Omit<ApprovalRequest, "amount" | "payee"> {
  readonly amount: string;
  readonly payee: VendorView;
}

/** Everything the console UI shows, in display-ready form. */
export interface Overview {
  readonly network: string;
  readonly explorerUrl: string;
  readonly latestLedger: number;
  readonly account: {
    readonly contractId: string;
    readonly policyId: string;
    readonly balance: string;
    readonly tokenCode: string;
  };
  readonly vendors: VendorView[];
  readonly agents: AgentView[];
  readonly requests: RequestView[];
  readonly payments: PaymentView[];
  /** Set when the payments could not be brought up to date just now. */
  readonly paymentsStale: boolean;
  /** Whether a new passkey can be made a lead from the console, given the setup code. */
  readonly enrollment: "open" | "running" | "closed";
}

export interface Console {
  readonly app: Express;
  /**
   * Secret that lead endpoints require in the `x-console-token` header. It
   * keeps other web pages away from this port. It is no authorization, since any
   * program on this machine can read it off the page: moving money or changing
   * budgets always takes a passkey signature on top.
   */
  readonly consoleToken: string;
  /**
   * Secret that making a passkey a lead takes. The console never serves it;
   * whoever started the console has to hand it to the lead.
   */
  readonly setupCode: string;
}

const hexKey = z.string().regex(/^[0-9a-f]{64}$/);
const base64url = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(2_048);
const usd = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,7})?$/, "expected a dollar amount such as 25 or 0.50");
const paymentAddress = z
  .string()
  .refine(
    (value) => StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value),
    "expected a Stellar address (G... or C...)",
  );

/** What the lead can do from the console. Each one ends in a passkey prompt. */
const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("approve"), requestId: z.string().max(64) }),
  z.object({ type: z.literal("freeze"), ruleId: z.number().int().min(1), frozen: z.boolean() }),
  z.object({ type: z.literal("remove-agent"), ruleId: z.number().int().min(1) }),
  z.object({
    type: z.literal("edit-budget"),
    ruleId: z.number().int().min(1),
    perCallUsd: usd,
    monthlyUsd: usd,
    payees: z.array(paymentAddress).max(16),
  }),
  z.object({
    type: z.literal("add-agent"),
    /** The smart account framework allows 20 bytes. */
    label: z
      .string()
      .trim()
      .regex(/^[\x20-\x7e]{1,20}$/, "expected 1 to 20 plain characters"),
    publicKey: z
      .string()
      .refine((value) => StrKey.isValidEd25519PublicKey(value), "expected a public key (G...)"),
    perCallUsd: usd,
    monthlyUsd: usd,
    payees: z.array(paymentAddress).max(16),
    validDays: z.number().int().min(1).max(90),
  }),
]);
export type LeadAction = z.infer<typeof actionSchema>;

const beginSchema = z.object({ credentialId: base64url, action: actionSchema });
const enrollSchema = z.object({
  setupCode: z.string().max(200),
  credentialId: base64url,
  /** Uncompressed P-256 point, 65 bytes. */
  publicKey: base64url.length(87),
});
const assertionSchema = z.object({
  authenticatorData: base64url,
  clientDataJson: base64url,
  /** Raw `r || s`, 64 bytes. */
  signature: base64url.length(86),
});

const requestSchema = z.object({
  accountId: z.string(),
  agentKey: hexKey,
  token: z.string(),
  payee: paymentAddress,
  amount: z.string().regex(/^[1-9]\d{0,30}$/),
  resource: z.string().url().max(500),
  /** Kept as signed; only what is stored gets trimmed. */
  reason: z.string().max(280).regex(/\S/),
  timestamp: z.number().int(),
  signature: z.string().regex(/^[0-9a-f]{128}$/),
});

/**
 * The team console: a JSON API plus a small web UI where the lead watches
 * agents spend, gives them budgets, freezes them and answers their approval
 * requests. Every change is a transaction signed by the lead's passkey.
 */
export function createConsole(options: ConsoleOptions): Console {
  const network = options.network ?? TESTNET;
  const { account, token, feePayer } = options;
  const inbox = new ApprovalInbox(options.inboxFile);
  const feed =
    options.payments ??
    new PaymentFeed({
      accountId: account.contractId,
      policyId: account.contracts.policyId,
      tokenContractId: token.contractId,
      startLedger: options.startLedger,
      network,
    });
  const accountBalance =
    options.balance ?? (() => tokenBalance(token.contractId, account.contractId, network));
  const latestLedger =
    options.latestLedger ?? (async () => (await rpcServer(network).getLatestLedger()).sequence);
  const signing =
    options.signing ??
    new LeadSigning({
      accountId: account.contractId,
      webauthnVerifierId: account.contracts.webauthnVerifierId,
      feePayer,
      network,
    });
  for (const passkey of options.leads) signing.register(passkey);

  const vendorView = (address: string): VendorView => {
    const name = options.vendors?.[address];
    return name ? { address, name } : { address };
  };

  // Without a secret, any web page open on this machine could post to this
  // port and pop up passkey prompts. The token goes only to the page served here.
  const consoleToken = randomBytes(24).toString("hex");
  const setupCode = randomBytes(24).toString("base64url");
  const requireToken = (req: Request): void => {
    if (!sameSecret(req.get("x-console-token") ?? "", consoleToken)) {
      throw new HttpError(403, "missing or wrong console token", "forbidden");
    }
  };

  const agentView = (agent: AgentState, ledger: number): AgentView => {
    const { params, usage, validUntil } = agent;
    const periodElapsed = ledger - usage.periodStart >= params.periodLedgers;
    return {
      ruleId: agent.ruleId,
      key: agent.key,
      label: agent.label,
      frozen: agent.frozen,
      expired: validUntil !== undefined && ledger > validUntil,
      ...(validUntil === undefined
        ? {}
        : { expiresInSeconds: Math.max(0, validUntil - ledger) * SECONDS_PER_LEDGER }),
      payees: params.payees.map(vendorView),
      perCallUsd: fromUnits(params.perCallUsd),
      periodUsd: fromUnits(params.periodUsd),
      periodDays: Number((params.periodLedgers / LEDGERS_PER_DAY).toFixed(1)),
      periodSpentUsd: fromUnits(periodElapsed ? 0n : usage.periodSpentUsd),
      totalSpentUsd: fromUnits(usage.totalSpentUsd),
      approvedSpent: fromUnits(usage.approvedSpent),
      payments: usage.payments,
      approvals: agent.approvals
        .filter((approval) => approval.validUntil >= ledger)
        .map((approval) => ({
          payee: vendorView(approval.payee),
          amount: fromUnits(approval.amount),
          expiresInSeconds: (approval.validUntil - ledger) * SECONDS_PER_LEDGER,
        })),
    };
  };

  const requestView = (request: ApprovalRequest): RequestView => ({
    ...request,
    amount: fromUnits(BigInt(request.amount)),
    payee: vendorView(request.payee),
  });

  const pendingRequest = (id: string): ApprovalRequest => {
    const request = inbox.get(id);
    if (!request) throw new HttpError(404, "unknown approval request", "not_found");
    if (request.status !== "pending") {
      throw new HttpError(409, `request is already ${request.status}`, "already_decided");
    }
    return request;
  };

  const requireAgent = async (ruleId: number): Promise<AgentState> => {
    const agent = (await account.agents()).find((entry) => entry.ruleId === ruleId);
    if (!agent) throw new HttpError(404, "unknown agent", "not_found");
    return agent;
  };

  /** A budget's limits in USD units, checked the way the policy checks them. */
  const limits = (action: { perCallUsd: string; monthlyUsd: string }) => {
    const perCallUsd = toUnits(action.perCallUsd);
    const periodUsd = toUnits(action.monthlyUsd);
    if (perCallUsd <= 0n || periodUsd < perCallUsd) {
      throw new HttpError(
        400,
        "the per-call limit must be above zero and within the monthly budget",
        "bad_request",
      );
    }
    return { perCallUsd, periodUsd };
  };

  /** Checks an action and turns it into the contract call the passkey will sign. */
  const prepare = async (action: LeadAction): Promise<LeadCall> => {
    switch (action.type) {
      case "approve": {
        const request = pendingRequest(action.requestId);
        await requireAgent(request.ruleId);
        return account.approveCall(
          request.ruleId,
          request.payee,
          BigInt(request.amount),
          (await latestLedger()) + APPROVAL_TTL_LEDGERS,
        );
      }
      case "freeze":
        await requireAgent(action.ruleId);
        return account.setFrozenCall(action.ruleId, action.frozen);
      case "remove-agent":
        await requireAgent(action.ruleId);
        return account.removeRuleCall(action.ruleId);
      case "edit-budget": {
        const agent = await requireAgent(action.ruleId);
        // Only the limits and vendors change. Pricing and the period length stay
        // as they are, and the policy keeps what was already spent this period.
        return account.setParamsCall(action.ruleId, {
          ...agent.params,
          ...limits(action),
          payees: [...new Set(action.payees)],
        });
      }
      case "add-agent": {
        const { perCallUsd, periodUsd } = limits(action);
        const agentKey = Buffer.from(StrKey.decodeEd25519PublicKey(action.publicKey)).toString(
          "hex",
        );
        if ((await account.agents()).some((agent) => agent.key === agentKey)) {
          throw new HttpError(409, "this key already has a budget", "duplicate_agent");
        }
        return account.addAgentCall({
          agentKey,
          label: action.label,
          token: token.contractId,
          validUntil: (await latestLedger()) + action.validDays * LEDGERS_PER_DAY,
          params: {
            ...options.pricing,
            payees: [...new Set(action.payees)],
            perCallUsd,
            periodUsd,
            periodLedgers: MONTH_LEDGERS,
          },
        });
      }
    }
  };

  /** Follow-up work once an action's transaction is on chain. */
  const complete = async (action: LeadAction, tx: SubmittedTx): Promise<void> => {
    if (action.type === "approve") {
      inbox.update(action.requestId, {
        status: "approved",
        decidedAt: new Date().toISOString(),
        approvalTx: tx.hash,
      });
    }
    if (action.type === "remove-agent") inbox.closeRule(action.ruleId);
    if (action.type === "add-agent") {
      const agentKey = Buffer.from(StrKey.decodeEd25519PublicKey(action.publicKey)).toString("hex");
      const added = (await account.agents()).find((agent) => agent.key === agentKey);
      if (!added) throw new Error("the new agent is not visible on chain yet");
      await account.prepayAgentStorage(added.ruleId, action.validDays * LEDGERS_PER_DAY, feePayer);
    }
  };

  /** Approvals this process is waiting for itself. */
  const inFlight = new Set<string>();

  /**
   * Settles approvals whose transaction was sent but whose outcome was never
   * learned, because RPC was down or the console was stopped. Until then a
   * request stays closed: approving it again could allow the payment twice.
   */
  const reconcile = async (): Promise<void> => {
    for (const request of inbox.list()) {
      if (request.status !== "approving" || inFlight.has(request.id)) continue;
      try {
        await settle(request);
      } catch (error) {
        // Tried again next time. It must not take the rest of the console down.
        console.error("[console] cannot settle an approval yet:", errorMessage(error));
      }
    }
  };
  const settle = async (request: ApprovalRequest): Promise<void> => {
    const { id, approvalTx, approvalTxValidUntil = 0 } = request;
    // Without a transaction nothing was ever sent.
    const found = approvalTx
      ? await (options.lookUp ?? lookUp)(
          { hash: approvalTx, validUntil: approvalTxValidUntil },
          network,
        )
      : "expired";
    if (found === "pending" || inFlight.has(id) || inbox.get(id)?.status !== "approving") return;
    if (found === "forgotten") {
      // It may have been granted and used long ago. The agent can ask again, and
      // the lead then decides on a new request instead of on this one.
      inbox.update(id, { status: "denied", decidedAt: new Date().toISOString() });
    } else if (found !== "expired" && found.status === "SUCCESS") {
      inbox.update(id, { status: "approved", decidedAt: new Date().toISOString() });
    } else {
      inbox.update(id, {
        status: "pending",
        approvalTx: undefined,
        approvalTxValidUntil: undefined,
      });
    }
  };

  /** Requests accepted recently, by signature, until they are too old to be accepted anyway. */
  const seenRequests = new Map<string, number>();
  const requireFresh = (signature: string): void => {
    const now = Date.now();
    for (const [seen, at] of seenRequests) {
      if (now - at > 2 * REQUEST_MAX_AGE_SECONDS * 1_000) seenRequests.delete(seen);
    }
    if (seenRequests.has(signature)) {
      throw new HttpError(409, "this request was filed already", "replayed");
    }
  };

  let enrollment: "open" | "running" | "closed" = options.enrollLead ? "open" : "closed";

  /** Actions waiting for their passkey signature, by signing session. Oldest first. */
  const actions = new Map<string, LeadAction>();
  const remember = (sessionId: string, action: LeadAction): void => {
    actions.set(sessionId, action);
    // Prompts nobody answered leave their action behind; drop the oldest.
    const [oldest] = actions.keys();
    if (actions.size > MAX_REMEMBERED_ACTIONS && oldest !== undefined) actions.delete(oldest);
  };

  const app = express();
  app.disable("x-powered-by");
  // The console is only ever reached as localhost. Refusing any other Host
  // header stops DNS rebinding, where a hostile page points its own domain at
  // 127.0.0.1 to read the console token from the served page.
  app.use((req, _res, next) => {
    next(
      LOCAL_HOST.test(req.get("host") ?? "")
        ? undefined
        : new HttpError(403, "the console only answers on localhost", "forbidden_host"),
    );
  });
  // No other site may show the console in a frame and trick the lead into clicking.
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    });
    next();
  });
  app.use(express.json({ limit: "16kb" }));

  app.get("/", (_req, res) => {
    res.type("html").send(page(consoleToken));
  });
  app.get("/console.js", (_req, res) => {
    res.type("application/javascript").send(options.script);
  });

  app.get(
    "/api/overview",
    route(async (_req, res) => {
      const [ledger, agents, balance, paymentsStale] = await Promise.all([
        latestLedger(),
        account.agents(),
        accountBalance(),
        // The lead has to be able to freeze an agent even when the history cannot be read.
        feed.refresh().then(
          () => false,
          (error: unknown) => {
            console.error("[console] could not read payments:", errorMessage(error));
            return true;
          },
        ),
        reconcile(),
      ]);
      const labels = new Map(agents.map((agent) => [agent.ruleId, agent.label]));
      const overview: Overview = {
        network: network.caip2,
        explorerUrl: network.explorerUrl,
        latestLedger: ledger,
        account: {
          contractId: account.contractId,
          policyId: account.contracts.policyId,
          balance: fromUnits(balance),
          tokenCode: token.code,
        },
        vendors: Object.keys(options.vendors ?? {}).map(vendorView),
        agents: agents.map((agent) => agentView(agent, ledger)),
        requests: inbox.list().map(requestView),
        payments: feed.known().map((payment) => ({
          id: payment.id,
          txHash: payment.txHash,
          at: payment.at,
          payee: vendorView(payment.payee),
          amount: fromUnits(BigInt(payment.amount)),
          paidBy:
            payment.ruleId === undefined
              ? "unknown"
              : (labels.get(payment.ruleId) ??
                (payment.ruleId === LEAD_RULE_ID ? "lead" : `rule ${payment.ruleId}`)),
          ...(payment.charge && {
            coveredBy:
              payment.charge.route === "budget"
                ? { route: "budget", usd: fromUnits(payment.charge.usd) }
                : { route: "approval" },
          }),
        })),
        paymentsStale,
        enrollment,
      };
      res.json(overview);
    }),
  );

  // Makes the browser's passkey a lead of the account.
  app.post(
    "/api/lead/passkeys",
    route(async (req, res) => {
      requireToken(req);
      const body = enrollSchema.safeParse(req.body);
      if (!body.success) throw new HttpError(400, "malformed passkey", "bad_request");
      if (!options.enrollLead || enrollment !== "open") {
        throw new HttpError(403, "this console does not enroll passkeys", "enrollment_closed");
      }
      if (!sameSecret(body.data.setupCode, setupCode)) {
        throw new HttpError(
          403,
          "open the setup link printed in the terminal that runs the console",
          "wrong_setup_code",
        );
      }
      const { credentialId } = body.data;
      const publicKey = Buffer.from(body.data.publicKey, "base64url");
      if (publicKey.length !== 65 || publicKey[0] !== 0x04) {
        throw new HttpError(400, "expected an uncompressed P-256 public key", "bad_request");
      }
      if (signing.knows(credentialId)) {
        throw new HttpError(409, "this passkey is a lead already", "already_enrolled");
      }
      enrollment = "running";
      try {
        const { enrollLead } = options;
        const ruleId = await refusals(() => enrollLead({ credentialId, publicKey }));
        signing.register({ credentialId, publicKey, ruleId });
        enrollment = "closed";
      } catch (error) {
        // Also when the outcome is unknown: at worst, one device ends up with two passkeys.
        enrollment = "open";
        throw error instanceof OutcomeUnknownError ? outcomeUnknown(error) : error;
      }
      res.status(201).json({ credentialId });
    }),
  );

  app.get("/api/lead/passkeys/:credentialId", (req, res) => {
    res.json({ registered: signing.knows(String(req.params.credentialId)) });
  });

  // Step one of a lead action: prepare the transaction, return what to sign.
  app.post(
    "/api/lead/actions",
    route(async (req, res) => {
      requireToken(req);
      const body = beginSchema.safeParse(req.body);
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error), "bad_request");
      const { credentialId, action } = body.data;
      const challenge: SigningChallenge = await refusals(async () =>
        signing.begin(await prepare(action), credentialId),
      );
      remember(challenge.sessionId, action);
      res.status(201).json(challenge);
    }),
  );

  // Step two: the passkey's answer. The account contract verifies it.
  app.post(
    "/api/lead/actions/:sessionId",
    route(async (req, res) => {
      requireToken(req);
      const body = assertionSchema.safeParse(req.body);
      if (!body.success) throw new HttpError(400, "malformed passkey assertion", "bad_request");
      const sessionId = String(req.params.sessionId);
      const action = actions.get(sessionId);
      if (!action) {
        throw new HttpError(404, "this passkey prompt has expired; start again", "no_session");
      }
      actions.delete(sessionId);
      if (action.type === "approve") {
        // Two prompts can be open for one request; only the first may go through.
        const request = inbox.get(action.requestId);
        if (request?.status !== "pending") {
          signing.cancel(sessionId);
          throw new HttpError(409, "this request has been answered already", "already_decided");
        }
      }
      const requestId = action.type === "approve" ? action.requestId : undefined;
      const assertion = {
        authenticatorData: Buffer.from(body.data.authenticatorData, "base64url"),
        clientDataJson: Buffer.from(body.data.clientDataJson, "base64url"),
        signature: Buffer.from(body.data.signature, "base64url"),
      };
      let tx: SubmittedTx;
      try {
        if (requestId) {
          inFlight.add(requestId);
          inbox.update(requestId, { status: "approving" });
        }
        tx = await refusals(() =>
          signing.finish(sessionId, assertion, ({ hash, validUntil }) => {
            // Written down before anything is sent, so that not even a crash loses track of it.
            if (requestId) {
              inbox.update(requestId, { approvalTx: hash, approvalTxValidUntil: validUntil });
            }
          }),
        );
      } catch (error) {
        if (error instanceof OutcomeUnknownError) {
          throw outcomeUnknown(error);
        }
        // Certain not to be on chain: open the request again.
        if (requestId) {
          signing.cancel(sessionId);
          inbox.update(requestId, {
            status: "pending",
            approvalTx: undefined,
            approvalTxValidUntil: undefined,
          });
        }
        throw error;
      } finally {
        if (requestId) inFlight.delete(requestId);
      }
      try {
        await complete(action, tx);
      } catch (error) {
        // The action itself is on chain; saying it failed would invite a second one.
        console.error("[console] follow-up work failed:", error);
        res.json({
          txHash: tx.hash,
          warning:
            action.type === "add-agent"
              ? "The action succeeded, but preparing the agent's storage did not. " +
                "Its first payment may cost too much to settle; remove the agent and add it again."
              : "The action succeeded, but the console could not record it. Reload the page.",
        });
        return;
      }
      res.json({ txHash: tx.hash });
    }),
  );

  app.delete("/api/lead/actions/:sessionId", (req, res) => {
    requireToken(req);
    const sessionId = String(req.params.sessionId);
    actions.delete(sessionId);
    signing.cancel(sessionId);
    res.status(204).end();
  });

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
      requireFresh(request.signature);
      // Held while the request is checked, so that the same signed request sent
      // twice at once is filed once. Released if it is not filed after all.
      seenRequests.set(request.signature, Date.now());
      let created: ApprovalRequest;
      try {
        const agent = (await account.agents()).findLast((entry) => entry.key === request.agentKey);
        if (!agent) throw new HttpError(403, "not an agent of this account", "unknown_agent");
        if (request.token !== agent.token || request.token !== token.contractId) {
          throw new HttpError(409, "the agent has no budget in this token", "not_approvable");
        }

        // Only keep requests an approval can actually unblock.
        const quote = await account.quote(agent.ruleId, request.payee, BigInt(request.amount));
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

        created = inbox.add({
          agentKey: request.agentKey,
          agentLabel: agent.label,
          ruleId: agent.ruleId,
          token: request.token,
          payee: request.payee,
          amount: request.amount,
          resource: request.resource,
          reason: request.reason.trim(),
          deniedBy: quote.denial.reason,
        });
      } catch (error) {
        seenRequests.delete(request.signature);
        throw error;
      }
      res.status(201).json(requestView(created));
    }),
  );

  app.get(
    "/api/requests/:id",
    route(async (req, res) => {
      await reconcile();
      const request = inbox.get(String(req.params.id));
      if (!request) throw new HttpError(404, "unknown approval request", "not_found");
      res.json(requestView(request));
    }),
  );

  // Turning a request down changes nothing on chain, so it needs no passkey.
  app.post("/api/requests/:id/deny", (req, res) => {
    requireToken(req);
    const request = pendingRequest(String(req.params.id));
    res.json(
      requestView(
        inbox.update(request.id, { status: "denied", decidedAt: new Date().toISOString() }),
      ),
    );
  });

  app.use(errorHandler("console"));
  return { app, consoleToken, setupCode };
}

const outcomeUnknown = (error: OutcomeUnknownError) =>
  new HttpError(
    502,
    `Stellar did not say whether transaction ${error.hash} went through. ` +
      "Look at the current state before you try again.",
    "outcome_unknown",
  );

/** Turns a refusal by the contracts into an answer the lead can read. */
async function refusals<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof TransactionFailedError) {
      console.error("[console] a lead action did not go through:", error.message);
      throw new HttpError(
        502,
        "Stellar did not carry this action out, so nothing has changed. You can try again.",
        "not_carried_out",
      );
    }
    if (!(error instanceof SimulationFailedError)) throw error;
    console.error("[console] the account refused a lead action:", error.message);
    const code = parseContractError(error.detail);
    throw new HttpError(
      422,
      code === undefined
        ? "the team account refused this action; the passkey may no longer be a lead"
        : `the budget policy refused this action: ${STIPEND_ERRORS[code].message}`,
      "refused",
    );
  }
}

function page(consoleToken: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="console-token" content="${consoleToken}">
<title>Stipend console</title>
</head>
<body>
<div id="app"></div>
<script type="module" src="/console.js"></script>
</body>
</html>`;
}

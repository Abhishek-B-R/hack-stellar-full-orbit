import type { Keypair } from "@stellar/stellar-sdk";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { tokenBalance, checkTransfer } from "../stellar/assets.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import {
  StipendAccount,
  agentKeyOf,
  type Quote,
  type SharedContracts,
} from "../stipend/account.js";
import { signedNonce } from "../stipend/auth.js";
import { PolicyDeniedError } from "../stipend/errors.js";
import { createStipendSigner } from "../stipend/signer.js";
import type { AgentState, Route } from "../stipend/types.js";
import { errorMessage } from "../util/errors.js";

/** What a payment was for and where it went. */
export interface Invoice {
  /** URL of the paid resource. */
  readonly resource: string;
  readonly description?: string;
  /** Token contract the price is quoted in. */
  readonly token: string;
  readonly payee: string;
  /** Price in token units. */
  readonly amount: bigint;
}

/** Proof that an invoice was paid on chain. */
export interface Receipt extends Invoice {
  readonly txHash: string;
  /** Whether the standing budget or a one-time approval authorized it. */
  readonly route: Route;
  /** USD units charged to the budget; zero for an approved one-off. */
  readonly usd: bigint;
}

/** The account refused to pay an invoice. Nothing was signed and nothing was spent. */
export class PaymentDeniedError extends Error {
  constructor(
    readonly invoice: Invoice,
    readonly denial: PolicyDeniedError,
  ) {
    super(denial.message);
    this.name = "PaymentDeniedError";
  }
}

/** The server asked for a payment this wallet does not make. Nothing was signed and nothing was spent. */
export class PaymentFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentFailedError";
  }
}

/**
 * A signed payment went to the server, but the ledger does not show it. The
 * server may still settle it until the signature runs out, so this is neither
 * paid nor unpaid.
 */
export interface UnconfirmedPayment extends Invoice {
  /** What is known about why, partly in the server's words. */
  readonly detail: string;
  /** How long the server can still settle the payment, in seconds. */
  readonly openForSeconds: number;
}

/** The server gave no answer at all to a request that carried a signed payment. */
export class PaymentUnconfirmedError extends Error {
  constructor(readonly payment: UnconfirmedPayment) {
    super(`the payment was sent, but ${payment.detail}`);
    this.name = "PaymentUnconfirmedError";
  }
}

export interface PaidResponse {
  readonly response: Response;
  /** Present when the request was paid for, whatever the response says. */
  readonly receipt?: Receipt;
  /** Present when a payment was sent and its settlement could not be confirmed. */
  readonly unconfirmed?: UnconfirmedPayment;
}

export interface FetchOptions {
  /** What the caller was told the resource costs. A dearer invoice is not paid. */
  readonly expected?: Pick<Invoice, "token" | "payee" | "amount">;
  /**
   * When the caller stops listening, in Unix milliseconds. No payment is sent
   * unless there is enough time left to report back on it.
   */
  readonly deadline?: number;
  /** Aborted once the caller has lost interest. After that no payment is sent. */
  readonly signal?: AbortSignal;
}

/**
 * Longest validity of a payment signature a server may ask for. Until it runs
 * out the server can settle the payment, whatever it answered.
 */
const MAX_PAYMENT_SECONDS = 300;
const INVOICE_TIMEOUT_MS = 10_000;
const PAID_TIMEOUT_MS = 40_000;
/** Least time a server gets to settle a payment and answer. Settling takes a ledger or two. */
const MIN_PAID_MS = 15_000;
/** Time kept back for looking a settled payment up on the ledger. */
const CONFIRM_MS = 8_000;
const CONFIRM_INTERVAL_MS = 1_000;
/** Slack for the clocks when waiting for a signature to run out. */
const EXPIRY_MARGIN_MS = 15_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface AgentWalletOptions {
  /** Address of the team smart account the agent spends from. */
  readonly accountId: string;
  /** Policy and verifier contracts the account uses. */
  readonly contracts: SharedContracts;
  /** The agent's session key. It holds no funds. */
  readonly agent: Keypair;
  readonly network?: NetworkConfig;
}

/**
 * The agent's side of Stipend: an HTTP client that pays x402 invoices from a
 * team smart account.
 *
 * Before signing anything it asks the policy contract whether the payment
 * fits the agent's budget. A refusal therefore surfaces as a typed error with
 * the exact rule that was hit, which is what lets an agent ask the lead for
 * an approval instead of retrying blindly.
 */
export class AgentWallet {
  readonly account: StipendAccount;
  readonly agentKey: string;
  private readonly network: NetworkConfig;
  private readonly agent: Keypair;
  private ruleId: number | undefined;
  /**
   * Payments that were sent and not confirmed, by URL, with the time until which
   * they can still be settled. Paying for the same thing again before that could
   * mean paying twice.
   */
  private readonly unresolved = new Map<string, number>();

  constructor(options: AgentWalletOptions) {
    this.network = options.network ?? TESTNET;
    this.agent = options.agent;
    this.account = new StipendAccount(options.accountId, options.contracts, this.network);
    this.agentKey = agentKeyOf(options.agent);
  }

  /** The agent's budget and usage as recorded on chain. */
  async state(): Promise<AgentState> {
    if (this.ruleId !== undefined) {
      const known = await this.account.agent(this.ruleId);
      if (known) return known;
      this.ruleId = undefined;
    }
    // The newest rule wins should the lead have registered the same key twice.
    const state = (await this.account.agents()).findLast((agent) => agent.key === this.agentKey);
    if (!state) throw new Error("this agent key has no budget on the team account");
    this.ruleId = state.ruleId;
    return state;
  }

  /** An x402 client that signs as this agent under its context rule. */
  private httpClient(ruleId: number): x402HTTPClient {
    const signer = createStipendSigner({
      accountId: this.account.contractId,
      ruleId,
      agent: this.agent,
      ed25519VerifierId: this.account.contracts.ed25519VerifierId,
    });
    const scheme = new ExactStellarScheme(signer, {
      url: this.network.rpcUrl,
      horizonUrl: this.network.horizonUrl,
    });
    // The x402 client refuses anything above one dollar by default. What this
    // agent may spend is up to its budget and the lead, checked on chain.
    const client = new x402Client().setSpendControls(false);
    return new x402HTTPClient(client.register(this.network.caip2, scheme));
  }

  /** The ledger the network is on, for reading expiries. */
  async latestLedger(): Promise<number> {
    return (await rpcServer(this.network).getLatestLedger()).sequence;
  }

  /** Stablecoin balance of the team account, in token units. */
  async accountBalance(): Promise<bigint> {
    const { token } = await this.state();
    return tokenBalance(token, this.account.contractId, this.network);
  }

  /**
   * Performs a GET request and pays for it if the server answers
   * `402 Payment Required`. Redirects are errors: a payment is meant for the
   * server that was asked, and no other.
   *
   * The server's word is not taken for whether it was paid: `receipt` is only
   * set for a transfer that is on the ledger.
   *
   * @throws PaymentDeniedError when the account policy refuses the payment.
   * @throws PaymentFailedError when the invoice is not acceptable. Nothing was signed.
   * @throws PaymentUnconfirmedError when the server did not answer the paid request.
   */
  async fetch(url: string, options: FetchOptions = {}): Promise<PaidResponse> {
    const deadline = options.deadline ?? Date.now() + 2 * PAID_TIMEOUT_MS;
    this.requireResolved(url);
    const first = await this.request(url, INVOICE_TIMEOUT_MS);
    if (first.status !== 402) return { response: first };

    const paymentRequired = this.readPaymentRequired(first);
    // The invoice is in the headers; do not leave the body hanging.
    await first.body?.cancel();
    const state = await this.state();
    const requirements = this.selectRequirements(paymentRequired, state.token);
    const invoice = toInvoice(url, paymentRequired, requirements);
    if (options.expected) requireExpected(invoice, options.expected);

    const quote = await this.quote(invoice);
    if (!quote.allowed) throw new PaymentDeniedError(invoice, quote.denial);
    const http = this.httpClient(state.ruleId);

    let headers: Record<string, string>;
    let nonce: bigint;
    try {
      const payload = await http.createPaymentPayload({
        ...paymentRequired,
        accepts: [requirements],
      });
      headers = http.encodePaymentSignatureHeader(payload);
      nonce = signedNonce(String(payload.payload.transaction), this.account.contractId);
    } catch (error) {
      // The policy can change between the quote and the signature, for
      // example when the owner freezes the agent. Ask again to learn why.
      const retry = await this.quote(invoice);
      if (!retry.allowed) throw new PaymentDeniedError(invoice, retry.denial);
      throw error;
    }

    // The signature is still in this process, so stopping here costs nothing.
    const available = deadline - Date.now() - CONFIRM_MS;
    if (options.signal?.aborted || available < MIN_PAID_MS) {
      throw new PaymentFailedError(
        "getting ready to pay took too long, so nothing was paid; you can try again",
      );
    }
    // Another call for the same thing may have got here first.
    this.requireResolved(url);

    // From here on the server holds a payment it can settle.
    const { maxTimeoutSeconds: openForSeconds } = requirements;
    this.unresolved.set(url, Date.now() + openForSeconds * 1_000 + EXPIRY_MARGIN_MS);
    const unconfirmed = (detail: string): UnconfirmedPayment => ({
      ...invoice,
      detail,
      openForSeconds,
    });
    let paid: Response;
    try {
      paid = await this.request(url, Math.min(PAID_TIMEOUT_MS, available), headers);
    } catch (error) {
      throw new PaymentUnconfirmedError(unconfirmed(`no answer came back: ${errorMessage(error)}`));
    }
    const settlement = await this.confirm(http, paid, invoice, nonce);
    if ("problem" in settlement) {
      return { response: paid, unconfirmed: unconfirmed(settlement.problem) };
    }
    this.unresolved.delete(url);
    return {
      response: paid,
      receipt: { ...invoice, txHash: settlement.txHash, route: quote.route, usd: quote.usd },
    };
  }

  /** Refuses to pay for something again while an earlier payment for it is open. */
  private requireResolved(url: string): void {
    const now = Date.now();
    for (const [key, until] of this.unresolved) if (until <= now) this.unresolved.delete(key);
    const until = this.unresolved.get(url);
    if (until === undefined) return;
    throw new PaymentFailedError(
      "an earlier payment for exactly this call may still go through; nothing was paid now. " +
        `Try again in ${Math.ceil((until - now) / 1_000)} seconds`,
    );
  }

  /** Checks the settlement a response claims against the ledger. */
  private async confirm(
    http: x402HTTPClient,
    paid: Response,
    invoice: Invoice,
    nonce: bigint,
  ): Promise<{ txHash: string } | { problem: string }> {
    let settlement;
    try {
      settlement = http.getPaymentSettleResponse((name) => paid.headers.get(name));
    } catch {
      return { problem: `the server answered ${paid.status} without saying whether it settled it` };
    }
    const { transaction, errorReason } = settlement;
    if (!/^[0-9a-f]{64}$/i.test(transaction ?? "")) {
      return {
        problem: `the server says it did not settle it: ${errorReason ?? "no reason given"}`,
      };
    }
    const transfer = {
      token: invoice.token,
      from: this.account.contractId,
      to: invoice.payee,
      amount: invoice.amount,
      nonce,
    };
    const giveUpAt = Date.now() + CONFIRM_MS - CONFIRM_INTERVAL_MS;
    let problem: string;
    // The node that answers here can be a ledger behind the one that settled.
    do {
      const found = await checkTransfer(transaction, transfer, this.network).catch(
        (error: unknown) => error,
      );
      if (found === "confirmed") return { txHash: transaction };
      if (found === "different") {
        return {
          problem: `transaction ${transaction}, which the server names, is not this payment`,
        };
      }
      problem =
        found === "missing"
          ? `transaction ${transaction} is not on the ledger yet`
          : `transaction ${transaction} could not be checked: ${errorMessage(found)}`;
      await sleep(CONFIRM_INTERVAL_MS);
    } while (Date.now() < giveUpAt);
    return { problem };
  }

  /**
   * Fetches the invoice a URL would charge, without paying it. Returns
   * undefined when the resource is free.
   */
  async invoiceFor(url: string, options: FetchOptions = {}): Promise<Invoice | undefined> {
    const response = await this.request(url, INVOICE_TIMEOUT_MS);
    // Only the headers matter here; do not leave the body hanging.
    await response.body?.cancel();
    if (response.status !== 402) return undefined;
    const paymentRequired = this.readPaymentRequired(response);
    const { token } = await this.state();
    const invoice = toInvoice(
      url,
      paymentRequired,
      this.selectRequirements(paymentRequired, token),
    );
    if (options.expected) requireExpected(invoice, options.expected);
    return invoice;
  }

  /** Asks the policy contract whether an invoice would be paid, without paying. */
  async quote(invoice: Pick<Invoice, "token" | "payee" | "amount">): Promise<Quote> {
    const state = await this.state();
    if (invoice.token !== state.token) {
      // The agent's rule is scoped to one token; the account refuses any other.
      return { allowed: false, denial: new PolicyDeniedError(4) };
    }
    return this.account.quote(state.ruleId, invoice.payee, invoice.amount);
  }

  private request(
    url: string,
    timeoutMs: number,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    // The signal also covers reading the body, so a trickling server cannot hold the agent.
    return fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  }

  /** Reads the invoice from the response header, where x402 version 2 puts it. */
  private readPaymentRequired(response: Response): PaymentRequired {
    try {
      return new x402HTTPClient(new x402Client()).getPaymentRequiredResponse((name) =>
        response.headers.get(name),
      );
    } catch {
      throw new PaymentFailedError("the server answered 402 without a readable x402 invoice");
    }
  }

  /** Picks the payment option this wallet can use, in the agent's own token if there is one. */
  private selectRequirements(paymentRequired: PaymentRequired, token: string): PaymentRequirements {
    const options = paymentRequired.accepts.filter(
      (option) => option.scheme === "exact" && option.network === this.network.caip2,
    );
    const match = options.find((option) => option.asset === token) ?? options[0];
    if (!match) {
      throw new PaymentFailedError(
        `the server does not accept x402 exact payments on ${this.network.caip2}`,
      );
    }
    if (!/^[1-9]\d{0,37}$/.test(match.amount)) {
      throw new PaymentFailedError("the server's invoice has no valid amount");
    }
    const { maxTimeoutSeconds: seconds } = match;
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_PAYMENT_SECONDS) {
      throw new PaymentFailedError(
        `the server wants a payment it can settle for ${seconds} seconds; the limit is ${MAX_PAYMENT_SECONDS}`,
      );
    }
    return match;
  }
}

/** Refuses an invoice that asks for something else than what was advertised. */
function requireExpected(
  invoice: Invoice,
  expected: Pick<Invoice, "token" | "payee" | "amount">,
): void {
  if (
    invoice.token !== expected.token ||
    invoice.payee !== expected.payee ||
    invoice.amount > expected.amount
  ) {
    throw new PaymentFailedError(
      "the invoice does not match the advertised price, token or seller; nothing was paid",
    );
  }
}

function toInvoice(
  url: string,
  paymentRequired: PaymentRequired,
  requirements: PaymentRequirements,
): Invoice {
  return {
    // The address that was asked, not the one the server claims.
    resource: url,
    ...(paymentRequired.resource?.description
      ? { description: paymentRequired.resource.description }
      : {}),
    token: requirements.asset,
    payee: requirements.payTo,
    amount: BigInt(requirements.amount),
  };
}

import type { Keypair } from "@stellar/stellar-sdk";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { tokenBalance } from "../stellar/assets.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import {
  StipendAccount,
  agentKeyOf,
  type Quote,
  type SharedContracts,
} from "../stipend/account.js";
import { PolicyDeniedError } from "../stipend/errors.js";
import { createStipendSigner } from "../stipend/signer.js";
import type { AgentState, Route } from "../stipend/types.js";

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

/** The server asked for a payment this wallet cannot make, or rejected the one it made. */
export class PaymentFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentFailedError";
  }
}

export interface PaidResponse {
  readonly response: Response;
  /** Present when the request had to be paid for. */
  readonly receipt?: Receipt;
}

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
    return new x402HTTPClient(new x402Client().register(this.network.caip2, scheme));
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
   * Performs an HTTP request and pays for it if the server answers
   * `402 Payment Required`.
   *
   * @throws PaymentDeniedError when the account policy refuses the payment.
   * @throws PaymentFailedError when the invoice cannot be paid from Stellar or the server rejects the payment.
   */
  async fetch(url: string, init?: RequestInit): Promise<PaidResponse> {
    const first = await fetch(url, init);
    if (first.status !== 402) return { response: first };

    const paymentRequired = await this.readPaymentRequired(first);
    const requirements = this.selectRequirements(paymentRequired);
    const invoice = toInvoice(url, paymentRequired, requirements);

    const quote = await this.quote(invoice);
    if (!quote.allowed) throw new PaymentDeniedError(invoice, quote.denial);
    const http = this.httpClient((await this.state()).ruleId);

    let headers: Record<string, string>;
    try {
      const payload = await http.createPaymentPayload({
        ...paymentRequired,
        accepts: [requirements],
      });
      headers = http.encodePaymentSignatureHeader(payload);
    } catch (error) {
      // The policy can change between the quote and the signature, for
      // example when the owner freezes the agent. Ask again to learn why.
      const retry = await this.quote(invoice);
      if (!retry.allowed) throw new PaymentDeniedError(invoice, retry.denial);
      throw error;
    }

    const paid = await fetch(url, {
      ...init,
      headers: { ...headersToRecord(init?.headers), ...headers },
    });
    if (paid.status === 402) {
      const reason = await this.readPaymentRequired(paid).then(
        (body) => body.error ?? "no reason given",
        () => "no reason given",
      );
      throw new PaymentFailedError(`the server rejected the payment: ${reason}`);
    }
    if (!paid.ok) return { response: paid };

    const settlement = http.getPaymentSettleResponse((name) => paid.headers.get(name));
    if (!settlement.success || !settlement.transaction) {
      throw new PaymentFailedError(
        `the payment was not settled: ${settlement.errorReason ?? "unknown reason"}`,
      );
    }
    return {
      response: paid,
      receipt: { ...invoice, txHash: settlement.transaction, route: quote.route, usd: quote.usd },
    };
  }

  /**
   * Fetches the invoice a URL would charge, without paying it. Returns
   * undefined when the resource is free.
   */
  async invoiceFor(url: string, init?: RequestInit): Promise<Invoice | undefined> {
    const response = await fetch(url, init);
    if (response.status !== 402) return undefined;
    const paymentRequired = await this.readPaymentRequired(response);
    return toInvoice(url, paymentRequired, this.selectRequirements(paymentRequired));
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

  private async readPaymentRequired(response: Response): Promise<PaymentRequired> {
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => undefined);
    try {
      return new x402HTTPClient(new x402Client()).getPaymentRequiredResponse(
        (name) => response.headers.get(name),
        body,
      );
    } catch {
      throw new PaymentFailedError("the server answered 402 without a readable x402 invoice");
    }
  }

  private selectRequirements(paymentRequired: PaymentRequired): PaymentRequirements {
    const match = paymentRequired.accepts.find(
      (option) => option.scheme === "exact" && option.network === this.network.caip2,
    );
    if (!match) {
      throw new PaymentFailedError(
        `the server does not accept x402 exact payments on ${this.network.caip2}`,
      );
    }
    return match;
  }
}

function toInvoice(
  url: string,
  paymentRequired: PaymentRequired,
  requirements: PaymentRequirements,
): Invoice {
  return {
    resource: paymentRequired.resource?.url ?? url,
    ...(paymentRequired.resource?.description
      ? { description: paymentRequired.resource.description }
      : {}),
    token: requirements.asset,
    payee: requirements.payTo,
    amount: BigInt(requirements.amount),
  };
}

function headersToRecord(headers: RequestInit["headers"]): Record<string, string> {
  if (!headers) return {};
  return Object.fromEntries(new Headers(headers).entries());
}

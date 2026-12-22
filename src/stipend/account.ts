import { Address, Contract, Keypair, xdr } from "@stellar/stellar-sdk";
import type { Deployment } from "../deploy/deployment.js";
import { deployContract, invocation, readContract } from "../stellar/contract.js";
import { TESTNET, type NetworkConfig } from "../stellar/network.js";
import {
  SimulationFailedError,
  extendEntries,
  invokeHostFunction,
  type SubmittedTx,
} from "../stellar/tx.js";
import { externalSigner, signAccountEntry, type AccountSigner } from "./auth.js";
import { PolicyDeniedError, parseContractError } from "./errors.js";
import {
  address,
  agentFromRaw,
  agentKeyOfRule,
  budgetParamsToScVal,
  i128,
  u32,
  variant,
  type AgentState,
  type BudgetParams,
  type RawBudget,
  type RawContextRule,
  type Route,
} from "./types.js";

/** Id of the rule the constructor creates for the team lead. */
export const LEAD_RULE_ID = 0;
/** How long a lead signature stays valid: about ten minutes. */
export const LEAD_SIGNATURE_LEDGERS = 120;

/**
 * The smart account framework tops an entry up to 30 days of lifetime whenever
 * it reads one that has less than 29 days left.
 */
const FRAMEWORK_TTL_LEDGERS = 30 * 17_280;

/** `ContextRuleNotFound` of the smart account framework, as simulation reports it. */
const RULE_NOT_FOUND = "Error(Contract, #3000)";

/** Hex form of an agent keypair's public key, as used throughout the client. */
export function agentKeyOf(keypair: Keypair): string {
  return Buffer.from(keypair.rawPublicKey()).toString("hex");
}

/** Addresses of the shared contracts an account works with. */
export interface SharedContracts {
  readonly policyId: string;
  readonly ed25519VerifierId: string;
  readonly webauthnVerifierId: string;
}

export function sharedContracts(deployment: Deployment): SharedContracts {
  return {
    policyId: deployment.shared.stipend_policy.contractId,
    ed25519VerifierId: deployment.shared.ed25519_verifier.contractId,
    webauthnVerifierId: deployment.shared.webauthn_verifier.contractId,
  };
}

/** The outcome of asking the policy whether a payment would be authorized. */
export type Quote =
  | {
      readonly allowed: true;
      readonly route: Route;
      /** USD units charged to the budget; zero for an approved one-off. */
      readonly usd: bigint;
    }
  | { readonly allowed: false; readonly denial: PolicyDeniedError };

/** Who acts for the account in a lead call, and who pays the network fee. */
export interface LeadContext {
  readonly signer: AccountSigner;
  /** Context rule the signer belongs to. Defaults to the constructor's lead rule. */
  readonly ruleId?: number;
  /** Any funded Stellar account; it only submits the transaction and gains no rights. */
  readonly feePayer: Keypair;
}

/** One call only the lead may make, not signed yet. */
export type LeadCall = xdr.HostFunction;

/**
 * Client for one team smart account and its budgets.
 *
 * Reads go through simulation and cost nothing. Writes are lead calls: they
 * are authorized by the account itself, which means by the lead's passkey.
 */
export class StipendAccount {
  constructor(
    readonly contractId: string,
    readonly contracts: SharedContracts,
    readonly network: NetworkConfig = TESTNET,
  ) {}

  /** Deploys a new account controlled by `lead`, for example a passkey. */
  static async deploy(options: {
    readonly wasmHash: string;
    readonly lead: xdr.ScVal;
    readonly contracts: SharedContracts;
    readonly feePayer: Keypair;
    readonly network?: NetworkConfig;
  }): Promise<{ account: StipendAccount; txHash: string }> {
    const network = options.network ?? TESTNET;
    const deployed = await deployContract(
      options.wasmHash,
      [xdr.ScVal.scvVec([options.lead]), xdr.ScVal.scvMap([])],
      { source: options.feePayer, network },
    );
    return {
      account: new StipendAccount(deployed.contractId, options.contracts, network),
      txHash: deployed.txHash,
    };
  }

  // -- Reads ----------------------------------------------------------------

  /** The agent whose context rule has this id, if the policy guards that rule. */
  async agent(ruleId: number): Promise<AgentState | undefined> {
    const raw = await readContract<RawBudget | null>(
      this.contracts.policyId,
      "budget",
      [address(this.contractId), u32(ruleId)],
      this.network,
    );
    if (!raw) return undefined;
    const rule = await readContract<RawContextRule>(
      this.contractId,
      "get_context_rule",
      [u32(ruleId)],
      this.network,
    ).catch((error: unknown) => {
      // The lead may remove the rule between the two reads.
      if (error instanceof SimulationFailedError && error.detail.includes(RULE_NOT_FOUND)) {
        return undefined;
      }
      throw error;
    });
    if (!rule) return undefined;
    const key = agentKeyOfRule(rule, this.contracts.ed25519VerifierId);
    return key ? agentFromRaw(rule, key, raw) : undefined;
  }

  /** All agents with a budget, oldest first. */
  async agents(): Promise<AgentState[]> {
    const ruleIds = await readContract<number[]>(
      this.contracts.policyId,
      "rules",
      [address(this.contractId)],
      this.network,
    );
    const agents = await Promise.all(ruleIds.map((id) => this.agent(id)));
    return agents.filter((agent): agent is AgentState => agent !== undefined);
  }

  /** Asks the policy whether the agent could make this payment right now. Spends nothing. */
  async quote(ruleId: number, payee: string, amount: bigint): Promise<Quote> {
    try {
      const { route, usd } = await readContract<{ route: [Route]; usd: bigint }>(
        this.contracts.policyId,
        "quote",
        [address(this.contractId), u32(ruleId), address(payee), i128(amount)],
        this.network,
      );
      return { allowed: true, route: route[0], usd };
    } catch (error) {
      const code =
        error instanceof SimulationFailedError ? parseContractError(error.detail) : undefined;
      if (code === undefined) throw error;
      return { allowed: false, denial: new PolicyDeniedError(code) };
    }
  }

  // -- Lead calls -----------------------------------------------------------

  /** Gives an agent key a budget on this account: one context rule guarded by the policy. */
  addAgentCall(options: {
    /** Hex ed25519 public key of the agent's session key. */
    readonly agentKey: string;
    /** At most 20 bytes, a limit of the smart account framework. */
    readonly label: string;
    readonly token: string;
    readonly validUntil: number | undefined;
    readonly params: BudgetParams;
  }): LeadCall {
    return invocation(this.contractId, "add_context_rule", [
      variant("CallContract", address(options.token)),
      xdr.ScVal.scvString(options.label),
      options.validUntil === undefined ? xdr.ScVal.scvVoid() : u32(options.validUntil),
      xdr.ScVal.scvVec([
        externalSigner(this.contracts.ed25519VerifierId, Buffer.from(options.agentKey, "hex")),
      ]),
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: address(this.contracts.policyId),
          val: budgetParamsToScVal(options.params),
        }),
      ]),
    ]);
  }

  /** Adds another lead, for example the passkey of the browser the console runs in. */
  addLeadCall(signer: xdr.ScVal, name: string): LeadCall {
    return invocation(this.contractId, "add_context_rule", [
      variant("Default"),
      xdr.ScVal.scvString(name),
      xdr.ScVal.scvVoid(),
      xdr.ScVal.scvVec([signer]),
      xdr.ScVal.scvMap([]),
    ]);
  }

  /** Removes an agent or a lead. Its key stops working immediately. */
  removeRuleCall(ruleId: number): LeadCall {
    return invocation(this.contractId, "remove_context_rule", [u32(ruleId)]);
  }

  setParamsCall(ruleId: number, params: BudgetParams): LeadCall {
    return invocation(this.contracts.policyId, "set_params", [
      address(this.contractId),
      u32(ruleId),
      budgetParamsToScVal(params),
    ]);
  }

  setFrozenCall(ruleId: number, frozen: boolean): LeadCall {
    return invocation(this.contracts.policyId, "set_frozen", [
      address(this.contractId),
      u32(ruleId),
      xdr.ScVal.scvBool(frozen),
    ]);
  }

  /** Grants a one-time approval for a payment the budget would refuse. */
  approveCall(ruleId: number, payee: string, amount: bigint, validUntil: number): LeadCall {
    return invocation(this.contracts.policyId, "approve", [
      address(this.contractId),
      u32(ruleId),
      address(payee),
      i128(amount),
      u32(validUntil),
    ]);
  }

  /**
   * Prepays the storage an agent's payments read, for `ledgers` from now.
   *
   * The smart account framework extends the lifetime of its own entries when
   * it reads them. Left alone, that rent lands on whichever payment comes
   * first, and on a congested network it is thousands of times the payment's
   * normal fee, which no x402 facilitator will sponsor. Extending the entries
   * past the framework's threshold up front leaves payments nothing to extend.
   * The token contract treats balances the same way, so the account's balance
   * is covered too. That entry exists once the account has been funded.
   */
  async prepayAgentStorage(
    ruleId: number,
    ledgers: number,
    feePayer: Keypair,
  ): Promise<SubmittedTx> {
    const rule = await readContract<RawContextRule>(
      this.contractId,
      "get_context_rule",
      [u32(ruleId)],
      this.network,
    );
    const entry = (contractId: string, key: xdr.ScVal) =>
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(contractId).toScAddress(),
          key,
          durability: xdr.ContractDataDurability.persistent,
        }),
      );
    const [kind, token] = rule.context_type;
    if (kind !== "CallContract" || typeof token !== "string") {
      throw new Error(`rule ${ruleId} is not an agent's rule`);
    }
    const instance = (contractId: string) => new Contract(contractId).getFootprint();
    const own = (name: string, id: number) => entry(this.contractId, variant(name, u32(id)));
    return extendEntries(
      [
        own("ContextRuleData", ruleId),
        ...rule.signer_ids.map((id) => own("SignerData", id)),
        ...rule.policy_ids.map((id) => own("PolicyData", id)),
        instance(this.contractId),
        instance(token),
        entry(token, variant("Balance", address(this.contractId))),
      ],
      FRAMEWORK_TTL_LEDGERS + ledgers,
      feePayer,
      this.network,
    );
  }

  /** Signs a lead call with the lead's key and submits it. */
  submit(call: LeadCall, lead: LeadContext): Promise<SubmittedTx> {
    return invokeHostFunction(call, {
      source: lead.feePayer,
      network: this.network,
      signAuth: (entries, latestLedger) =>
        Promise.all(
          entries.map((entry) =>
            signAccountEntry(entry, {
              accountId: this.contractId,
              ruleId: lead.ruleId ?? LEAD_RULE_ID,
              signer: lead.signer,
              validUntilLedger: latestLedger + LEAD_SIGNATURE_LEDGERS,
              networkPassphrase: this.network.passphrase,
            }),
          ),
        ),
    });
  }
}

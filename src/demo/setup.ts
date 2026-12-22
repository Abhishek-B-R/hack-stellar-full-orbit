import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { rootPath } from "../config.js";
import { ensureDeployment, keepAlive, type Deployment } from "../deploy/deployment.js";
import { addTrustline, fundWithFriendbot } from "../stellar/accounts.js";
import { TESTNET_USDC, acquireUsdc, transferToken, type TokenInfo } from "../stellar/assets.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import { captureResources } from "../stellar/refused.js";
import type { SubmittedTx } from "../stellar/tx.js";
import {
  LEAD_RULE_ID,
  StipendAccount,
  agentKeyOf,
  sharedContracts,
  type LeadContext,
} from "../stipend/account.js";
import { agentSigner } from "../stipend/auth.js";
import { SoftwarePasskey } from "../stipend/passkey.js";
import type { BudgetParams, RawContextRule } from "../stipend/types.js";
import { toUnits } from "../stipend/units.js";

export const STATE_FILE = ".stipend/demo.json";
const LEDGERS_PER_DAY = 17_280;
const MONTH_LEDGERS = 30 * LEDGERS_PER_DAY;

/** Reflector's crypto price feed on testnet, quoting in USD. */
export const PRICING = {
  oracle: "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63",
  oracleAsset: "USDC",
  /** Reflector updates every five minutes; an hour tolerates a short outage. */
  maxPriceAge: 3_600,
} as const;

/** The research agent's budget in US dollars. Sized so that one run reaches the limit. */
export const DEMO_BUDGET = {
  label: "research-agent",
  perCallUsd: "0.40",
  monthlyUsd: "0.50",
  validDays: 30,
} as const;
/** USDC the team account starts with. */
const FUNDING = "1.5";
/**
 * Lifetime of the contractor's key: about a minute, so the run can watch it
 * expire. Shorter leaves too little room on a slow testnet day: the key has to
 * outlive the transaction that creates it and the simulation that follows.
 */
const CONTRACTOR_LEDGERS = 12;

/** Resources of an allowed payment, used to submit one that will be refused. */
export type PaymentTemplate = Awaited<ReturnType<typeof captureResources>>;

export interface DemoAgent {
  readonly label: string;
  readonly keypair: Keypair;
  readonly ruleId: number;
  /** Transaction that created the agent's budget. */
  readonly createdTx: string;
  /** Last ledger on which the key works. */
  readonly validUntil: number;
}

/** Everything one demo run works with. All keys are throwaway testnet keys. */
export interface DemoEnvironment {
  readonly deployment: Deployment;
  readonly account: StipendAccount;
  readonly token: TokenInfo;
  /** Ledger the account was created on. */
  readonly startLedger: number;
  readonly lead: SoftwarePasskey;
  /** Pays network fees; has no rights on the account. */
  readonly feePayer: Keypair;
  readonly facilitator: Keypair;
  /** Sellers behind the paid API. The agents' budgets allow only the first. */
  readonly orbitData: Keypair;
  readonly ledgerLens: Keypair;
  readonly research: DemoAgent;
  readonly contractor: DemoAgent;
  readonly contractorTemplate: PaymentTemplate;
  readonly deployTx: string;
}

export function leadContext(environment: {
  readonly account: StipendAccount;
  readonly lead: SoftwarePasskey;
  readonly feePayer: Keypair;
}): LeadContext {
  return {
    signer: environment.lead.accountSigner(environment.account.contracts.webauthnVerifierId),
    ruleId: LEAD_RULE_ID,
    feePayer: environment.feePayer,
  };
}

/** Id of the context rule a rule-creating transaction returned. */
export function createdRuleId(tx: SubmittedTx): number {
  if (!tx.returnValue) throw new Error("the transaction returned no context rule");
  return (scValToNative(tx.returnValue) as RawContextRule).id;
}

/**
 * Creates a complete demo team on testnet from nothing: Friendbot accounts,
 * USDC from the DEX, a team account controlled by a passkey, and two agents
 * with budgets, one of them on a key that is about to expire.
 */
export async function provision(
  consoleOrigin: string,
  log: (message: string) => void,
  network: NetworkConfig = TESTNET,
): Promise<DemoEnvironment> {
  log("checking that the contracts are live on testnet");
  const deployment = await ensureDeployment(network, log);
  await keepAlive(deployment, { minDays: 1, targetDays: 7 }, network, log);
  const contracts = sharedContracts(deployment);

  const feePayer = Keypair.random();
  const facilitator = Keypair.random();
  const orbitData = Keypair.random();
  const ledgerLens = Keypair.random();
  const lead = SoftwarePasskey.generate(consoleOrigin);

  log("creating accounts with Friendbot and buying testnet USDC on the Stellar DEX");
  await Promise.all(
    [feePayer, facilitator, orbitData, ledgerLens].map((keypair) =>
      fundWithFriendbot(keypair.publicKey(), network),
    ),
  );
  const [token] = await Promise.all([
    acquireUsdc(feePayer, "2", network),
    addTrustline(orbitData, TESTNET_USDC, network),
    addTrustline(ledgerLens, TESTNET_USDC, network),
  ]);

  log("deploying the team account, controlled by the lead's passkey");
  const { sequence: startLedger } = await rpcServer(network).getLatestLedger();
  const { account, txHash: deployTx } = await StipendAccount.deploy({
    wasmHash: deployment.code.stipend_account.wasmHash,
    lead: lead.accountSigner(contracts.webauthnVerifierId).signer,
    contracts,
    feePayer,
    network,
  });
  await transferToken(feePayer, token.contractId, account.contractId, toUnits(FUNDING), network);

  const params: BudgetParams = {
    ...PRICING,
    payees: [orbitData.publicKey()],
    perCallUsd: toUnits(DEMO_BUDGET.perCallUsd),
    periodUsd: toUnits(DEMO_BUDGET.monthlyUsd),
    periodLedgers: MONTH_LEDGERS,
  };
  const context = leadContext({ account, lead, feePayer });
  const hire = async (label: string, lifetime: number): Promise<DemoAgent> => {
    const keypair = Keypair.random();
    const { sequence } = await rpcServer(network).getLatestLedger();
    const validUntil = sequence + lifetime;
    const tx = await account.submit(
      account.addAgentCall({
        agentKey: agentKeyOf(keypair),
        label,
        token: token.contractId,
        validUntil,
        params,
      }),
      context,
    );
    return { label, keypair, ruleId: createdRuleId(tx), createdTx: tx.hash, validUntil };
  };

  log("the lead gives two agents a budget, signed with the passkey");
  const lifetime = DEMO_BUDGET.validDays * LEDGERS_PER_DAY;
  const research = await hire(DEMO_BUDGET.label, lifetime);
  await account.prepayAgentStorage(research.ruleId, lifetime, feePayer);
  const contractor = await hire("contractor-agent", CONTRACTOR_LEDGERS);
  // Only while the key is still valid can its payment be simulated.
  const contractorTemplate = await captureResources(
    {
      accountId: account.contractId,
      ruleId: contractor.ruleId,
      signer: agentSigner(contracts.ed25519VerifierId, contractor.keypair),
      token: token.contractId,
      payee: orbitData.publicKey(),
      amount: 1n,
    },
    feePayer,
    network,
  );

  // For pointing your own MCP client at this team while the demo is running.
  const file = rootPath(STATE_FILE);
  mkdirSync(dirname(file), { recursive: true });
  const saved = {
    note: "Throwaway testnet keys of the last demo run. Never fund these on mainnet.",
    STIPEND_ACCOUNT_ID: account.contractId,
    STIPEND_AGENT_SECRET: research.keypair.secret(),
  };
  writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });

  return {
    deployment,
    account,
    token,
    startLedger,
    lead,
    feePayer,
    facilitator,
    orbitData,
    ledgerLens,
    research,
    contractor,
    contractorTemplate,
    deployTx,
  };
}

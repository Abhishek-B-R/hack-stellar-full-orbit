import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { rootPath } from "../config.js";
import { ensureCode } from "../deploy/code.js";
import { addTrustline, fundWithFriendbot } from "../stellar/accounts.js";
import {
  acquireStablecoin,
  assetOf,
  tokenBalance,
  transferToken,
  type TokenInfo,
} from "../stellar/assets.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import { StipendAccount, agentKeyOf } from "../stipend/account.js";
import type { Policy } from "../stipend/types.js";
import { toUnits } from "../stipend/units.js";

const STATE_FILE = rootPath(".stipend/demo.json");
const STATE_VERSION = 1;
const LEDGERS_PER_DAY = 17_280;

/** The demo agent's policy, in the stablecoin. Chosen so that one run shows every rule. */
export const DEMO_POLICY = {
  label: "research-agent",
  perCallLimit: "0.01",
  periodLimit: "0.05",
  totalLimit: "0.25",
  funding: "3",
} as const;

/** What one scripted run needs: budget for its in-policy calls and balance for all of them. */
const RUN_BUDGET = { policy: "0.02", balance: "1" } as const;

/**
 * Everything one demo environment consists of. Secrets here belong to
 * throwaway testnet accounts funded by Friendbot; the file is git-ignored.
 */
export interface DemoState {
  readonly version: number;
  readonly createdAt: string;
  readonly ownerSecret: string;
  readonly agentSecret: string;
  readonly facilitatorSecret: string;
  /** Sellers behind the paid API. The agent's policy allows only the first. */
  readonly orbitDataSecret: string;
  readonly ledgerLensSecret: string;
  readonly accountId: string;
  readonly token: TokenInfo;
  /** Ledger the account was created on. */
  readonly startLedger: number;
  readonly transactions: {
    readonly deployAccount: string;
    readonly fundAccount: string;
    readonly setAgent: string;
  };
}

export interface DemoEnvironment {
  readonly state: DemoState;
  readonly owner: Keypair;
  readonly agent: Keypair;
  readonly facilitator: Keypair;
  readonly orbitData: Keypair;
  readonly ledgerLens: Keypair;
  readonly account: StipendAccount;
  /** True when this call created the environment rather than reusing a saved one. */
  readonly fresh: boolean;
}

type Log = (message: string) => void;

function toEnvironment(state: DemoState, fresh: boolean, network: NetworkConfig): DemoEnvironment {
  return {
    state,
    owner: Keypair.fromSecret(state.ownerSecret),
    agent: Keypair.fromSecret(state.agentSecret),
    facilitator: Keypair.fromSecret(state.facilitatorSecret),
    orbitData: Keypair.fromSecret(state.orbitDataSecret),
    ledgerLens: Keypair.fromSecret(state.ledgerLensSecret),
    account: new StipendAccount(state.accountId, network),
    fresh,
  };
}

function readState(): DemoState | undefined {
  try {
    const state = JSON.parse(readFileSync(STATE_FILE, "utf8")) as DemoState;
    return state.version === STATE_VERSION ? state : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * A saved environment is reusable while another full run fits: the agent is
 * registered and not frozen, its key has time left, and both the account
 * balance and the remaining budgets cover what one run spends.
 */
async function stillUsable(state: DemoState, network: NetworkConfig): Promise<boolean> {
  try {
    const account = new StipendAccount(state.accountId, network);
    const [agent, balance, { sequence }] = await Promise.all([
      account.agent(agentKeyOf(Keypair.fromSecret(state.agentSecret))),
      tokenBalance(state.token.contractId, state.accountId, network),
      rpcServer(network).getLatestLedger(),
    ]);
    if (!agent || agent.frozen) return false;
    const { policy, usage } = agent;
    const periodOver = sequence - usage.periodStart >= policy.periodLedgers;
    const periodLeft = policy.periodLimit - (periodOver ? 0n : usage.periodSpent);
    const totalLeft = policy.totalLimit - usage.totalSpent;
    const perRun = toUnits(RUN_BUDGET.policy);
    return (
      // Leave at least an hour so the run does not expire halfway through.
      policy.validUntil > sequence + 720 &&
      balance >= toUnits(RUN_BUDGET.balance) &&
      periodLeft >= perRun &&
      totalLeft >= perRun
    );
  } catch {
    return false;
  }
}

/**
 * Creates a complete demo environment on testnet from nothing: five Friendbot
 * accounts, a stablecoin balance, a stipend account holding it and one agent
 * with a policy.
 */
async function provision(network: NetworkConfig, log: Log): Promise<DemoState> {
  log("checking that the contract code is live on testnet");
  const code = await ensureCode(network);

  const owner = Keypair.random();
  const agent = Keypair.random();
  const facilitator = Keypair.random();
  const orbitData = Keypair.random();
  const ledgerLens = Keypair.random();

  log("creating owner, facilitator and two seller accounts with Friendbot");
  await Promise.all(
    [owner, facilitator, orbitData, ledgerLens].map((keypair) =>
      fundWithFriendbot(keypair.publicKey(), network),
    ),
  );

  log("buying testnet USDC for the owner on the Stellar DEX");
  const token = await acquireStablecoin(owner, "4", network);
  if (!token.isCircleUsdc) {
    log(`the DEX had no USDC liquidity; using a stand-in token ${token.code} issued for this run`);
  }
  await Promise.all(
    [orbitData, ledgerLens].map((seller) => addTrustline(seller, assetOf(token), network)),
  );

  log("deploying the owner's stipend account");
  const { account, txHash: deployAccount } = await StipendAccount.deploy(
    code.wasmHash,
    owner,
    network,
  );
  const { sequence: startLedger } = await rpcServer(network).getLatestLedger();

  log(`funding the account with ${DEMO_POLICY.funding} ${token.code}`);
  const fundAccount = await transferToken(
    owner,
    token.contractId,
    account.contractId,
    toUnits(DEMO_POLICY.funding),
    network,
  );

  log("registering the agent key with its spending policy");
  const policy: Policy = {
    token: token.contractId,
    payees: [orbitData.publicKey()],
    perCallLimit: toUnits(DEMO_POLICY.perCallLimit),
    periodLimit: toUnits(DEMO_POLICY.periodLimit),
    periodLedgers: LEDGERS_PER_DAY,
    totalLimit: toUnits(DEMO_POLICY.totalLimit),
    validUntil: startLedger + LEDGERS_PER_DAY,
  };
  const setAgent = await account.setAgent(owner, agentKeyOf(agent), DEMO_POLICY.label, policy);

  return {
    version: STATE_VERSION,
    createdAt: new Date().toISOString(),
    ownerSecret: owner.secret(),
    agentSecret: agent.secret(),
    facilitatorSecret: facilitator.secret(),
    orbitDataSecret: orbitData.secret(),
    ledgerLensSecret: ledgerLens.secret(),
    accountId: account.contractId,
    token,
    // The account cannot have paid anything before it existed; a small margin
    // covers the ledgers that closed while it was being deployed.
    startLedger: startLedger - 5,
    transactions: { deployAccount, fundAccount, setAgent: setAgent.hash },
  };
}

/**
 * Returns a ready demo environment, reusing the one saved in `.stipend/` when
 * it is still usable and creating a new one otherwise.
 */
export async function loadOrProvision(
  log: Log,
  options: { fresh?: boolean; network?: NetworkConfig } = {},
): Promise<DemoEnvironment> {
  const network = options.network ?? TESTNET;
  if (!options.fresh) {
    const saved = readState();
    if (saved && (await stillUsable(saved, network))) return toEnvironment(saved, false, network);
  }
  const state = await provision(network, log);
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  return toEnvironment(state, true, network);
}

import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { deployContract, invokeContract, readContract } from "../stellar/contract.js";
import { TESTNET, type NetworkConfig } from "../stellar/network.js";
import { SimulationFailedError, type SubmittedTx } from "../stellar/tx.js";
import { PolicyDeniedError, parseContractError } from "./errors.js";
import {
  agentFromRaw,
  policyToScVal,
  type AgentState,
  type Policy,
  type RawAgent,
  type Route,
} from "./types.js";

const keyToScVal = (agentKey: string) => xdr.ScVal.scvBytes(Buffer.from(agentKey, "hex"));
const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const u32 = (value: number) => nativeToScVal(value, { type: "u32" });
const address = (value: string) => Address.fromString(value).toScVal();

/** Hex form of an agent keypair's public key, as used throughout the client. */
export function agentKeyOf(keypair: Keypair): string {
  return Buffer.from(keypair.rawPublicKey()).toString("hex");
}

/** The outcome of asking the contract whether a payment would be authorized. */
export type Quote =
  | { readonly allowed: true; readonly route: Route }
  | { readonly allowed: false; readonly denial: PolicyDeniedError };

/**
 * Client for one deployed stipend-account contract.
 *
 * Reads go through simulation and cost nothing. Writes are owner functions
 * and need the owner's keypair.
 */
export class StipendAccount {
  constructor(
    readonly contractId: string,
    readonly network: NetworkConfig = TESTNET,
  ) {}

  /** Deploys a new account owned by `owner` from already uploaded contract code. */
  static async deploy(
    wasmHash: string,
    owner: Keypair,
    network: NetworkConfig = TESTNET,
  ): Promise<{ account: StipendAccount; txHash: string }> {
    const deployed = await deployContract(wasmHash, [address(owner.publicKey())], {
      source: owner,
      network,
    });
    return { account: new StipendAccount(deployed.contractId, network), txHash: deployed.txHash };
  }

  owner(): Promise<string> {
    return this.read<string>("owner");
  }

  /** Hex keys of all registered agents, oldest first. */
  async agentKeys(): Promise<string[]> {
    const keys = await this.read<Uint8Array[]>("agent_keys");
    return keys.map((key) => Buffer.from(key).toString("hex"));
  }

  async agent(agentKey: string): Promise<AgentState | undefined> {
    const raw = await this.read<RawAgent | null>("agent", [keyToScVal(agentKey)]);
    return raw ? agentFromRaw(agentKey, raw) : undefined;
  }

  async agents(): Promise<AgentState[]> {
    const keys = await this.agentKeys();
    const agents = await Promise.all(keys.map((key) => this.agent(key)));
    return agents.filter((agent): agent is AgentState => agent !== undefined);
  }

  /** Asks the contract whether the agent could make this payment right now. Spends nothing. */
  async quote(agentKey: string, token: string, payee: string, amount: bigint): Promise<Quote> {
    try {
      const [route] = await this.read<[Route]>("quote", [
        keyToScVal(agentKey),
        address(token),
        address(payee),
        i128(amount),
      ]);
      return { allowed: true, route };
    } catch (error) {
      const code =
        error instanceof SimulationFailedError ? parseContractError(error.detail) : undefined;
      if (code === undefined) throw error;
      return { allowed: false, denial: new PolicyDeniedError(code) };
    }
  }

  setAgent(owner: Keypair, agentKey: string, label: string, policy: Policy): Promise<SubmittedTx> {
    return this.write(owner, "set_agent", [
      keyToScVal(agentKey),
      nativeToScVal(label, { type: "string" }),
      policyToScVal(policy),
    ]);
  }

  removeAgent(owner: Keypair, agentKey: string): Promise<SubmittedTx> {
    return this.write(owner, "remove_agent", [keyToScVal(agentKey)]);
  }

  setFrozen(owner: Keypair, agentKey: string, frozen: boolean): Promise<SubmittedTx> {
    return this.write(owner, "set_frozen", [keyToScVal(agentKey), xdr.ScVal.scvBool(frozen)]);
  }

  /** Grants a one-time approval for a payment the policy would refuse. */
  approve(
    owner: Keypair,
    agentKey: string,
    payee: string,
    amount: bigint,
    validUntil: number,
  ): Promise<SubmittedTx> {
    return this.write(owner, "approve", [
      keyToScVal(agentKey),
      address(payee),
      i128(amount),
      u32(validUntil),
    ]);
  }

  withdraw(owner: Keypair, token: string, to: string, amount: bigint): Promise<SubmittedTx> {
    return this.write(owner, "withdraw", [address(token), address(to), i128(amount)]);
  }

  private read<T>(method: string, args: xdr.ScVal[] = []): Promise<T> {
    return readContract<T>(this.contractId, method, args, this.network);
  }

  private write(owner: Keypair, method: string, args: xdr.ScVal[]): Promise<SubmittedTx> {
    return invokeContract(this.contractId, method, args, { source: owner, network: this.network });
  }
}

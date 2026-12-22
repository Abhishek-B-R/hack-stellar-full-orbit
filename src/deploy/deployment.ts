import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { Contract, Keypair, xdr } from "@stellar/stellar-sdk";
import { rootPath } from "../config.js";
import { ensureXlm, fundWithFriendbot } from "../stellar/accounts.js";
import { deployContract } from "../stellar/contract.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import {
  estimateExtensionFee,
  estimateResourceFee,
  extendEntries,
  invokeHostFunction,
} from "../stellar/tx.js";

/** The contracts of this repository, by the name of their build artifact. */
export const CONTRACTS = [
  "stipend_account",
  "stipend_policy",
  "ed25519_verifier",
  "webauthn_verifier",
] as const;
export type ContractName = (typeof CONTRACTS)[number];

/** Contracts that hold no per-team setup and are deployed once for everybody. */
export const SHARED_CONTRACTS = [
  "stipend_policy",
  "ed25519_verifier",
  "webauthn_verifier",
] as const;
export type SharedContractName = (typeof SHARED_CONTRACTS)[number];

export interface CodeRecord {
  /** SHA-256 of the contract code; also its identifier on the ledger. */
  readonly wasmHash: string;
  /** Transaction that uploaded the code, or empty when someone else had uploaded it already. */
  readonly uploadTx: string;
}

export interface InstanceRecord {
  readonly contractId: string;
  readonly deployTx: string;
}

/** Where the contracts live on testnet. Committed so that every run reuses one deployment. */
export interface Deployment {
  readonly network: "testnet";
  readonly updatedAt: string;
  readonly code: Readonly<Record<ContractName, CodeRecord>>;
  readonly shared: Readonly<Record<SharedContractName, InstanceRecord>>;
}

const RECORD_PATH = rootPath("deployments/testnet.json");

export function readWasm(name: ContractName): Buffer {
  return readFileSync(rootPath(`artifacts/${name}.wasm`));
}

export function wasmHashOf(wasm: Uint8Array): string {
  return createHash("sha256").update(wasm).digest("hex");
}

export function readDeployment(): Deployment | undefined {
  try {
    return JSON.parse(readFileSync(RECORD_PATH, "utf8")) as Deployment;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Ledgers per day at the network's five second target. */
const LEDGERS_PER_DAY = 17_280;

const codeKey = (wasmHash: string) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, "hex") }));
const instanceKey = (contractId: string) => new Contract(contractId).getFootprint();

/** How many ledgers an entry stays live for; undefined when it is missing or archived. */
async function remainingLedgers(
  key: xdr.LedgerKey,
  network: NetworkConfig,
): Promise<number | undefined> {
  const response = await rpcServer(network).getLedgerEntries(key);
  const entry = response.entries[0];
  if (!entry) return undefined;
  if (entry.liveUntilLedgerSeq === undefined) return Number.POSITIVE_INFINITY;
  const left = entry.liveUntilLedgerSeq - response.latestLedger;
  return left >= 0 ? left : undefined;
}

/** Whether contract code with this hash is live on the ledger. */
export async function codeIsLive(
  wasmHash: string,
  network: NetworkConfig = TESTNET,
): Promise<boolean> {
  return (await remainingLedgers(codeKey(wasmHash), network)) !== undefined;
}

type Log = (message: string) => void;

/**
 * Uploads one contract's code. Uploading is the expensive step: rent for new
 * ledger entries on testnet is priced by how full the network is and can run
 * to thousands of XLM for a contract of a few tens of kilobytes. The deployer
 * therefore tops itself up from Friendbot until it can cover the simulated fee.
 */
async function uploadCode(
  name: ContractName,
  deployer: Keypair,
  network: NetworkConfig,
): Promise<CodeRecord> {
  const wasm = readWasm(name);
  const func = xdr.HostFunction.hostFunctionTypeUploadContractWasm(wasm);
  const fee = await estimateResourceFee(func, deployer.publicKey(), network);
  // Leave headroom for fee movement between estimate and submission.
  await ensureXlm(deployer.publicKey(), (fee * 12n) / 10n + 50_000_000n, network);
  const tx = await invokeHostFunction(func, { source: deployer, network });
  return { wasmHash: wasmHashOf(wasm), uploadTx: tx.hash };
}

/**
 * Returns a deployment whose code and shared contracts are live and match the
 * committed artifacts, uploading and deploying whatever testnet is missing
 * (for example after a testnet reset or once an entry has been archived).
 * Anything it had to create is recorded in `deployments/testnet.json`.
 */
export async function ensureDeployment(
  network: NetworkConfig = TESTNET,
  log: Log = () => undefined,
): Promise<Deployment> {
  const recorded = readDeployment();
  let deployer: Keypair | undefined;
  const getDeployer = async (): Promise<Keypair> => {
    if (!deployer) {
      deployer = Keypair.random();
      await fundWithFriendbot(deployer.publicKey(), network);
    }
    return deployer;
  };
  let changed = false;

  const code = {} as Record<ContractName, CodeRecord>;
  for (const name of CONTRACTS) {
    const wasmHash = wasmHashOf(readWasm(name));
    const known = recorded?.code[name];
    if (await codeIsLive(wasmHash, network)) {
      // Live but not recorded here: somebody else uploaded the same code.
      code[name] = known?.wasmHash === wasmHash ? known : { wasmHash, uploadTx: "" };
    } else {
      log(`uploading ${name} contract code to testnet (the expensive step, done once)`);
      code[name] = await uploadCode(name, await getDeployer(), network);
    }
    changed ||= code[name] !== known;
  }

  const shared = {} as Record<SharedContractName, InstanceRecord>;
  for (const name of SHARED_CONTRACTS) {
    const known = recorded?.shared[name];
    // A shared contract is reused only while it still runs the committed code.
    const current = recorded?.code[name].wasmHash === code[name].wasmHash;
    if (
      known &&
      current &&
      (await remainingLedgers(instanceKey(known.contractId), network)) !== undefined
    ) {
      shared[name] = known;
      continue;
    }
    log(`deploying the shared ${name} contract`);
    const deployed = await deployContract(code[name].wasmHash, [], {
      source: await getDeployer(),
      network,
    });
    shared[name] = { contractId: deployed.contractId, deployTx: deployed.txHash };
    changed = true;
  }

  if (!changed && recorded) return recorded;
  const deployment: Deployment = {
    network: "testnet",
    updatedAt: new Date().toISOString(),
    code,
    shared,
  };
  writeFileSync(RECORD_PATH, `${JSON.stringify(deployment, null, 2)}\n`);
  return deployment;
}

/**
 * Makes sure the deployment's code and shared contracts stay live for at least
 * `minDays`, extending those that would not to `targetDays`. Storage on Stellar
 * is rented, and a fresh upload on testnet is paid up for a week only.
 *
 * Rent is priced by size, so this costs thousands of testnet XLM for a longer
 * stretch. A throwaway account collects it from Friendbot.
 */
export async function keepAlive(
  deployment: Deployment,
  options: { readonly minDays: number; readonly targetDays: number },
  network: NetworkConfig = TESTNET,
  log: Log = () => undefined,
): Promise<void> {
  const keys: [string, xdr.LedgerKey][] = [
    ...CONTRACTS.map((name): [string, xdr.LedgerKey] => [
      `${name} code`,
      codeKey(deployment.code[name].wasmHash),
    ]),
    ...SHARED_CONTRACTS.map((name): [string, xdr.LedgerKey] => [
      `${name} contract`,
      instanceKey(deployment.shared[name].contractId),
    ]),
  ];
  const left = await Promise.all(keys.map(([, key]) => remainingLedgers(key, network)));
  const due = keys.filter((_, index) => (left[index] ?? 0) < options.minDays * LEDGERS_PER_DAY);
  if (due.length === 0) return;

  const payer = Keypair.random();
  await fundWithFriendbot(payer.publicKey(), network);
  for (const [name, key] of due) {
    log(`paying rent for the ${name}, ${options.targetDays} days`);
    const extendTo = Math.round(options.targetDays * LEDGERS_PER_DAY);
    const fee = await estimateExtensionFee([key], extendTo, payer.publicKey(), network);
    await ensureXlm(payer.publicKey(), (fee * 11n) / 10n + 50_000_000n, network);
    await extendEntries([key], extendTo, payer, network);
  }
}

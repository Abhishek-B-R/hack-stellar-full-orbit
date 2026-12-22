import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { ensureXlm, fundWithFriendbot } from "../stellar/accounts.js";
import { TESTNET, rpcServer, type NetworkConfig } from "../stellar/network.js";
import { estimateResourceFee, invokeHostFunction } from "../stellar/tx.js";

const WASM_PATH = fileURLToPath(new URL("../../artifacts/stipend_account.wasm", import.meta.url));
const RECORD_PATH = fileURLToPath(new URL("../../deployments/testnet.json", import.meta.url));

/** Where the contract code lives on testnet. Committed so that every run reuses one upload. */
export interface CodeDeployment {
  readonly network: "testnet";
  /** SHA-256 of the contract code; also its identifier on the ledger. */
  readonly wasmHash: string;
  /** Transaction that uploaded the code. */
  readonly uploadTx: string;
  readonly uploadedAt: string;
}

export function readWasm(): Buffer {
  return readFileSync(WASM_PATH);
}

export function wasmHashOf(wasm: Uint8Array): string {
  return createHash("sha256").update(wasm).digest("hex");
}

export function readCodeDeployment(): CodeDeployment | undefined {
  try {
    return JSON.parse(readFileSync(RECORD_PATH, "utf8")) as CodeDeployment;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Whether contract code with this hash is live on the ledger. */
export async function codeIsLive(
  wasmHash: string,
  network: NetworkConfig = TESTNET,
): Promise<boolean> {
  const key = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, "hex") }),
  );
  const response = await rpcServer(network).getLedgerEntries(key);
  const entry = response.entries[0];
  if (!entry) return false;
  return (
    entry.liveUntilLedgerSeq === undefined || entry.liveUntilLedgerSeq >= response.latestLedger
  );
}

/**
 * Uploads the committed contract code with a throwaway Friendbot account and
 * records the result in `deployments/testnet.json`.
 *
 * Uploading is the one expensive step: rent for new ledger entries on testnet
 * is priced by how full the network is, and can run to thousands of XLM for a
 * 20 kB contract. The uploader therefore tops itself up from Friendbot until
 * it can cover the simulated fee.
 */
export async function uploadCode(network: NetworkConfig = TESTNET): Promise<CodeDeployment> {
  const wasm = readWasm();
  const uploader = Keypair.random();
  await fundWithFriendbot(uploader.publicKey(), network);

  const func = xdr.HostFunction.hostFunctionTypeUploadContractWasm(wasm);
  const fee = await estimateResourceFee(func, uploader.publicKey(), network);
  // Leave headroom for fee movement between estimate and submission.
  await ensureXlm(uploader.publicKey(), (fee * 12n) / 10n + 50_000_000n, network);
  const tx = await invokeHostFunction(func, { source: uploader, network });

  const deployment: CodeDeployment = {
    network: "testnet",
    wasmHash: wasmHashOf(wasm),
    uploadTx: tx.hash,
    uploadedAt: new Date().toISOString(),
  };
  writeFileSync(RECORD_PATH, `${JSON.stringify(deployment, null, 2)}\n`);
  return deployment;
}

/**
 * Returns a deployment whose code is live and matches the committed artifact,
 * uploading the code first if testnet does not have it (for example after a
 * testnet reset or once the entry has been archived).
 */
export async function ensureCode(network: NetworkConfig = TESTNET): Promise<CodeDeployment> {
  const recorded = readCodeDeployment();
  const expectedHash = wasmHashOf(readWasm());
  if (!(await codeIsLive(expectedHash, network))) return uploadCode(network);
  if (recorded?.wasmHash === expectedHash) return recorded;
  // Live on the ledger but uploaded by somebody else: nothing to pay for, nothing to record.
  return { network: "testnet", wasmHash: expectedHash, uploadTx: "", uploadedAt: "" };
}

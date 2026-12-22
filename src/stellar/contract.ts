import { createHash, randomBytes } from "node:crypto";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { TESTNET, rpcServer, type NetworkConfig } from "./network.js";
import {
  SimulationFailedError,
  invokeHostFunction,
  type InvokeOptions,
  type SubmittedTx,
} from "./tx.js";

/** A well known account that exists on every network; used as the source of read-only simulations. */
const READ_ONLY_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/** Uploads contract code and returns its hash. Uploading the same code twice is harmless. */
export async function uploadWasm(wasm: Uint8Array, options: InvokeOptions): Promise<string> {
  const func = xdr.HostFunction.hostFunctionTypeUploadContractWasm(Buffer.from(wasm));
  await invokeHostFunction(func, options);
  return createHash("sha256").update(wasm).digest("hex");
}

export interface DeployedContract {
  readonly contractId: string;
  readonly txHash: string;
}

/** Creates a contract instance from uploaded code, running its constructor. */
export async function deployContract(
  wasmHash: string,
  constructorArgs: xdr.ScVal[],
  options: InvokeOptions,
): Promise<DeployedContract> {
  const op = Operation.createCustomContract({
    address: Address.fromString(options.source.publicKey()),
    wasmHash: Buffer.from(wasmHash, "hex"),
    salt: randomBytes(32),
    constructorArgs,
  });
  if (op.body.type !== "invokeHostFunction") throw new Error("unexpected operation type");
  const func = op.body.invokeHostFunctionOp.hostFunction;
  const tx = await invokeHostFunction(func, options);
  if (!tx.returnValue) throw new Error("contract creation returned no address");
  return { contractId: Address.fromScVal(tx.returnValue).toString(), txHash: tx.hash };
}

/** Builds the host function for a contract call. */
export function invocation(
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): xdr.HostFunction {
  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contractId).toScAddress(),
      functionName: method,
      args,
    }),
  );
}

/** Invokes a contract function in a transaction and waits for it to succeed. */
export function invokeContract(
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  options: InvokeOptions,
): Promise<SubmittedTx> {
  return invokeHostFunction(invocation(contractId, method, args), options);
}

/** Calls a contract function through simulation only and decodes the result. Costs nothing. */
export async function readContract<T>(
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
  network: NetworkConfig = TESTNET,
): Promise<T> {
  const tx = new TransactionBuilder(new Account(READ_ONLY_SOURCE, "0"), {
    fee: BASE_FEE.toString(),
    networkPassphrase: network.passphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpcServer(network).simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new SimulationFailedError(sim.error);
  if (!sim.result) throw new SimulationFailedError(`${method} returned no value`);
  return scValToNative(sim.result.retval) as T;
}

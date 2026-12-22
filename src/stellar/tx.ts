import {
  Account,
  BASE_FEE,
  FeeBumpTransaction,
  Keypair,
  Operation,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { TESTNET, rpcServer, type NetworkConfig } from "./network.js";

const POLL_INTERVAL_MS = 1_000;
const POLL_ATTEMPTS = 60;
const TX_TIMEOUT_SECONDS = 120;

/** Raised when a transaction is rejected or fails on chain. */
export class TransactionFailedError extends Error {
  constructor(
    message: string,
    readonly hash?: string,
  ) {
    super(message);
    this.name = "TransactionFailedError";
  }
}

/** Raised when preflight simulation rejects an invocation. */
export class SimulationFailedError extends Error {
  constructor(readonly detail: string) {
    super(`simulation failed: ${detail}`);
    this.name = "SimulationFailedError";
  }
}

export interface SubmittedTx {
  readonly hash: string;
  readonly returnValue: xdr.ScVal | undefined;
  /** Total fee charged to the source account, in stroops. */
  readonly feeCharged: bigint;
}

/** Rewrites the authorization entries returned by simulation, for example to sign them. */
export type AuthSigner = (
  entries: xdr.SorobanAuthorizationEntry[],
  latestLedger: number,
) => Promise<xdr.SorobanAuthorizationEntry[]>;

export interface InvokeOptions {
  readonly source: Keypair;
  readonly network?: NetworkConfig;
  /** Signs non source-account authorization entries. Triggers a second, enforcing simulation. */
  readonly signAuth?: AuthSigner;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Submits a signed transaction and waits until it is final. */
export async function sendAndConfirm(
  tx: Transaction | FeeBumpTransaction,
  network: NetworkConfig = TESTNET,
): Promise<SubmittedTx> {
  const server = rpcServer(network);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") {
    const code = sent.errorResult?.result.type ?? "unknown";
    throw new TransactionFailedError(`transaction rejected (${sent.status}: ${code})`, sent.hash);
  }
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const result = await server.getTransaction(sent.hash);
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        hash: sent.hash,
        returnValue: result.returnValue,
        feeCharged: BigInt(result.resultXdr.feeCharged.toString()),
      };
    }
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new TransactionFailedError(
        `transaction failed on chain (${result.resultXdr.result.type})`,
        sent.hash,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new TransactionFailedError("timed out waiting for transaction", sent.hash);
}

/** The fee field of a regular transaction is a uint32; larger fees need a fee bump envelope. */
const MAX_PLAIN_FEE = 0xffff_ffffn;

function buildTx(account: Account, op: xdr.Operation, network: NetworkConfig): Transaction {
  return new TransactionBuilder(account, {
    fee: BASE_FEE.toString(),
    networkPassphrase: network.passphrase,
  })
    .addOperation(op)
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();
}

function requireSuccess(
  sim: rpc.Api.SimulateTransactionResponse,
): rpc.Api.SimulateTransactionSuccessResponse {
  if (rpc.Api.isSimulationError(sim)) throw new SimulationFailedError(sim.error);
  if (rpc.Api.isSimulationRestore(sim)) {
    throw new SimulationFailedError("ledger entries are archived and need restoring first");
  }
  return sim;
}

/**
 * Attaches simulated Soroban data to a transaction without folding the
 * resource fee into the uint32 `fee` field, which `TransactionBuilder` refuses
 * to do above 2^32 stroops. The fee bump that wraps the result pays instead.
 */
function innerForFeeBump(
  tx: Transaction,
  sim: rpc.Api.SimulateTransactionSuccessResponse,
  network: NetworkConfig,
): Transaction {
  const envelope = tx.toEnvelope();
  if (envelope.type !== "envelopeTypeTx") throw new Error("expected a v1 transaction envelope");
  const patched = new xdr.Transaction({
    ...envelope.value.tx,
    ext: xdr.TransactionExt.sorobanData(sim.transactionData.build()),
  });
  return new Transaction(
    xdr.TransactionEnvelope.envelopeTypeTx(
      new xdr.TransactionV1Envelope({ tx: patched, signatures: [] }),
    ),
    network.passphrase,
  );
}

/** Simulates a host function and returns the resource fee it would need, in stroops. */
export async function estimateResourceFee(
  func: xdr.HostFunction,
  source: string,
  network: NetworkConfig = TESTNET,
): Promise<bigint> {
  const server = rpcServer(network);
  const account = await server.getAccount(source);
  const op = Operation.invokeHostFunction({ func, auth: [] });
  const sim = requireSuccess(await server.simulateTransaction(buildTx(account, op, network)));
  return BigInt(sim.minResourceFee);
}

/**
 * Simulates, signs and submits a single Soroban host function operation.
 *
 * When `signAuth` is given, the entries produced by the recording simulation
 * are signed and the transaction is simulated again in enforcing mode, so the
 * footprint and fee cover whatever the custom account does in `__check_auth`.
 */
export async function invokeHostFunction(
  func: xdr.HostFunction,
  options: InvokeOptions,
): Promise<SubmittedTx> {
  const network = options.network ?? TESTNET;
  const server = rpcServer(network);
  const account = await server.getAccount(options.source.publicKey());
  const sequence = account.sequenceNumber();

  let op = Operation.invokeHostFunction({ func, auth: [] });
  let sim = requireSuccess(await server.simulateTransaction(buildTx(account, op, network)));

  if (options.signAuth) {
    const auth = await options.signAuth(sim.result?.auth ?? [], sim.latestLedger);
    op = Operation.invokeHostFunction({ func, auth });
    // TransactionBuilder.build() bumps the sequence, so simulate on a copy.
    const probe = new Account(account.accountId(), sequence);
    sim = requireSuccess(await server.simulateTransaction(buildTx(probe, op, network)));
  }

  const fresh = new Account(account.accountId(), sequence);
  const totalFee = BigInt(sim.minResourceFee) + BigInt(BASE_FEE);
  if (totalFee <= MAX_PLAIN_FEE) {
    const prepared = rpc.assembleTransaction(buildTx(fresh, op, network), sim).build();
    prepared.sign(options.source);
    return sendAndConfirm(prepared, network);
  }

  // Storage rent on a congested network can push the resource fee past what a
  // plain transaction can declare. A fee bump envelope carries an int64 fee,
  // so the same account wraps and pays for its own transaction.
  const inner = innerForFeeBump(buildTx(fresh, op, network), sim, network);
  inner.sign(options.source);
  const bump = TransactionBuilder.buildFeeBumpTransaction(
    options.source,
    BASE_FEE.toString(),
    inner,
    network.passphrase,
  );
  bump.sign(options.source);
  return sendAndConfirm(bump, network);
}

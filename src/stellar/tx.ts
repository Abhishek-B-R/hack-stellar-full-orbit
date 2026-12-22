import {
  Account,
  BASE_FEE,
  FeeBumpTransaction,
  Keypair,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { TESTNET, rpcServer, type NetworkConfig } from "./network.js";

const POLL_INTERVAL_MS = 1_000;
const TX_TIMEOUT_SECONDS = 120;
/**
 * How long past a transaction's validity to keep asking what became of it.
 * Only then is there an answer in every case, unless RPC itself is down.
 */
const GRACE_SECONDS = 60;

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

/**
 * Raised when a transaction was submitted but RPC could not say what became of
 * it. It may be on chain. Repeating the action blindly could do it twice.
 */
export class OutcomeUnknownError extends Error {
  constructor(readonly hash: string) {
    super(`could not find out whether transaction ${hash} went through; check it before retrying`);
    this.name = "OutcomeUnknownError";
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
  /**
   * Called right before the transaction is sent, with what it takes to look its
   * outcome up later. Throwing here stops the submission.
   */
  readonly onSubmit?: (submission: Submission) => void;
}

/** A transaction that is about to be sent, or was. */
export interface Submission {
  readonly hash: string;
  /** Unix time in seconds after which the network no longer accepts it. */
  readonly validUntil: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type FinalTransaction =
  rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse;

/** Hash that identifies a transaction on the network, in hex. */
export const hashOf = (tx: Transaction | FeeBumpTransaction): string =>
  Buffer.from(tx.hash()).toString("hex");

export function submissionOf(tx: Transaction | FeeBumpTransaction): Submission {
  const { timeBounds } = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
  const validUntil = Number(timeBounds?.maxTime ?? 0);
  // Without an expiry a lost transaction could still land at any later time.
  if (validUntil === 0) throw new Error("transactions must carry a time bound");
  return { hash: hashOf(tx), validUntil };
}

/**
 * Looks a submitted transaction up. "pending" means it may still land,
 * "expired" that it never will, and "forgotten" that RPC no longer keeps records from when it could have.
 */
export async function lookUp(
  { hash, validUntil }: Submission,
  network: NetworkConfig = TESTNET,
): Promise<FinalTransaction | "pending" | "expired" | "forgotten"> {
  const result = await rpcServer(network).getTransaction(hash);
  if (result.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return result;
  if (Number(result.latestLedgerCloseTime) <= validUntil) return "pending";
  return Number(result.oldestLedgerCloseTime) > validUntil ? "forgotten" : "expired";
}

/**
 * Submits a signed transaction and waits until it is in a ledger, successful
 * or not.
 *
 * An RPC error says nothing about the transaction: the node may have accepted
 * it before the connection broke. So errors are retried, which is safe because
 * the network takes the same transaction only once, until the transaction is
 * found or can no longer land.
 *
 * @throws TransactionFailedError when it certainly did not reach a ledger.
 * @throws OutcomeUnknownError when RPC gave no answer until the end.
 */
export async function submitAndWait(
  tx: Transaction | FeeBumpTransaction,
  network: NetworkConfig = TESTNET,
): Promise<FinalTransaction> {
  const server = rpcServer(network);
  const submission = submissionOf(tx);
  const { hash } = submission;
  const giveUpAt = (submission.validUntil + GRACE_SECONDS) * 1_000;

  let accepted = false;
  /** Whether an earlier attempt broke off, so that the node may have the transaction already. */
  let ambiguous = false;
  do {
    try {
      if (!accepted) {
        const sent = await server.sendTransaction(tx).catch((error: unknown) => {
          ambiguous = true;
          throw error;
        });
        if (sent.status === "PENDING" || sent.status === "DUPLICATE") accepted = true;
        // After an attempt that broke off, a refusal can mean that one went through.
        if (sent.status === "ERROR" && !ambiguous) {
          const code = sent.errorResult?.result.type ?? "unknown";
          throw new TransactionFailedError(`transaction rejected (${code})`, hash);
        }
      }
      const found = await lookUp(submission, network);
      if (found === "expired") {
        throw new TransactionFailedError("the transaction expired without reaching a ledger", hash);
      }
      if (typeof found === "object") return found;
    } catch (error) {
      if (error instanceof TransactionFailedError) throw error;
      // Anything else is a failure to ask, not an answer. Ask again.
    }
    await sleep(POLL_INTERVAL_MS);
  } while (Date.now() < giveUpAt);
  throw new OutcomeUnknownError(hash);
}

/** Submits a signed transaction and waits until it has succeeded. */
export async function sendAndConfirm(
  tx: Transaction | FeeBumpTransaction,
  network: NetworkConfig = TESTNET,
): Promise<SubmittedTx> {
  const result = await submitAndWait(tx, network);
  const hash = hashOf(tx);
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new TransactionFailedError(
      `transaction failed on chain (${result.resultXdr.result.type})`,
      hash,
    );
  }
  return {
    hash,
    returnValue: result.returnValue,
    feeCharged: BigInt(result.resultXdr.feeCharged.toString()),
  };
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

const submitQueues = new Map<string, Promise<unknown>>();

/**
 * Runs tasks that spend the same account's sequence numbers one after another,
 * so that concurrent submissions cannot collide. Everything that submits a
 * transaction goes through here.
 */
export function inOrder<T>(source: string, task: () => Promise<T>): Promise<T> {
  const result = (submitQueues.get(source) ?? Promise.resolve()).then(task, task);
  submitQueues.set(
    source,
    result.catch(() => undefined),
  );
  return result;
}

/**
 * Simulates, signs and submits a single Soroban host function operation.
 *
 * When `signAuth` is given, the entries produced by the recording simulation
 * are signed and the transaction is simulated again in enforcing mode, so the
 * footprint and fee cover whatever the custom account does in `__check_auth`.
 * Signing may take as long as it needs: it can wait for a person.
 */
export async function invokeHostFunction(
  func: xdr.HostFunction,
  options: InvokeOptions,
): Promise<SubmittedTx> {
  const network = options.network ?? TESTNET;
  const server = rpcServer(network);
  const { source } = options;

  let auth: xdr.SorobanAuthorizationEntry[] = [];
  if (options.signAuth) {
    const account = await server.getAccount(source.publicKey());
    const probe = Operation.invokeHostFunction({ func, auth: [] });
    const recorded = requireSuccess(
      await server.simulateTransaction(buildTx(account, probe, network)),
    );
    auth = await options.signAuth(recorded.result?.auth ?? [], recorded.latestLedger);
  }

  return inOrder(source.publicKey(), async () => {
    const account = await server.getAccount(source.publicKey());
    const sequence = account.sequenceNumber();
    const fresh = () => new Account(source.publicKey(), sequence);

    let op = Operation.invokeHostFunction({ func, auth });
    const sim = requireSuccess(await server.simulateTransaction(buildTx(fresh(), op, network)));
    // Entries for the source account need no signature of their own, but the
    // operation has to carry them.
    if (!options.signAuth) {
      op = Operation.invokeHostFunction({ func, auth: sim.result?.auth ?? [] });
    }

    return sendWithResourceFee(
      () => buildTx(fresh(), op, network),
      sim,
      source,
      network,
      options.onSubmit,
    );
  });
}

function extensionTx(
  account: Account,
  keys: xdr.LedgerKey[],
  extendTo: number,
  network: NetworkConfig,
): Transaction {
  return new TransactionBuilder(account, {
    fee: BASE_FEE.toString(),
    networkPassphrase: network.passphrase,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();
}

/** Resource fee in stroops that `extendEntries` would pay for the same arguments. */
export async function estimateExtensionFee(
  keys: xdr.LedgerKey[],
  extendTo: number,
  source: string,
  network: NetworkConfig = TESTNET,
): Promise<bigint> {
  const server = rpcServer(network);
  const tx = extensionTx(await server.getAccount(source), keys, extendTo, network);
  return BigInt(requireSuccess(await server.simulateTransaction(tx)).minResourceFee);
}

/**
 * Extends the lifetime of ledger entries so that they stay live for at least
 * `extendTo` more ledgers. Anyone may pay for this; it changes no data.
 */
export async function extendEntries(
  keys: xdr.LedgerKey[],
  extendTo: number,
  source: Keypair,
  network: NetworkConfig = TESTNET,
): Promise<SubmittedTx> {
  const server = rpcServer(network);
  return inOrder(source.publicKey(), async () => {
    const account = await server.getAccount(source.publicKey());
    const sequence = account.sequenceNumber();
    const build = () =>
      extensionTx(new Account(source.publicKey(), sequence), keys, extendTo, network);
    const sim = requireSuccess(await server.simulateTransaction(build()));
    return sendWithResourceFee(build, sim, source, network);
  });
}

/** Signs and submits a simulated transaction, whatever its resource fee. */
async function sendWithResourceFee(
  build: () => Transaction,
  sim: rpc.Api.SimulateTransactionSuccessResponse,
  source: Keypair,
  network: NetworkConfig,
  onSubmit?: InvokeOptions["onSubmit"],
): Promise<SubmittedTx> {
  if (BigInt(sim.minResourceFee) + BigInt(BASE_FEE) <= MAX_PLAIN_FEE) {
    const prepared = rpc.assembleTransaction(build(), sim).build();
    prepared.sign(source);
    onSubmit?.(submissionOf(prepared));
    return sendAndConfirm(prepared, network);
  }
  // Storage rent on a congested network can push the resource fee past what a
  // plain transaction can declare. A fee bump envelope carries an int64 fee,
  // so the same account wraps and pays for its own transaction.
  const inner = innerForFeeBump(build(), sim, network);
  inner.sign(source);
  const bump = TransactionBuilder.buildFeeBumpTransaction(
    source,
    BASE_FEE.toString(),
    inner,
    network.passphrase,
  );
  bump.sign(source);
  onSubmit?.(submissionOf(bump));
  return sendAndConfirm(bump, network);
}

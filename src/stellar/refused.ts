import {
  Account,
  BASE_FEE,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { signAccountEntry, type AccountSigner } from "../stipend/auth.js";
import { address } from "../stipend/types.js";
import { invocation } from "./contract.js";
import { TESTNET, rpcServer, type NetworkConfig } from "./network.js";
import { SimulationFailedError, inOrder } from "./tx.js";

/** A token transfer out of a smart account, authorized by one of its signers. */
export interface AccountTransfer {
  readonly accountId: string;
  readonly ruleId: number;
  readonly signer: AccountSigner;
  readonly token: string;
  readonly payee: string;
  readonly amount: bigint;
}

/** A transaction the network accepted into a ledger and then refused to execute. */
export interface RefusedTx {
  readonly hash: string;
  readonly ledger: number;
  /** Contract error the diagnostics of the failed transaction carry. */
  readonly errorCode: number;
}

/** The transaction failed, but for another reason than the one it was meant to show. */
export class UnexpectedOutcomeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnexpectedOutcomeError";
  }
}

type SorobanData = xdr.SorobanTransactionData;

const SIGNATURE_LEDGERS = 60;
const TX_TIMEOUT_SECONDS = 120;
/** Headroom over the simulated resources, since the refused call was never simulated itself. */
const RESOURCE_MARGIN = 1.5;

async function signedTransfer(
  transfer: AccountTransfer,
  feePayer: Keypair,
  network: NetworkConfig,
) {
  const server = rpcServer(network);
  const func = invocation(transfer.token, "transfer", [
    address(transfer.accountId),
    address(transfer.payee),
    nativeToScVal(transfer.amount, { type: "i128" }),
  ]);
  const account = await server.getAccount(feePayer.publicKey());
  const sequence = account.sequenceNumber();
  const build = (
    auth: xdr.SorobanAuthorizationEntry[],
    data?: SorobanData,
    fee = BigInt(BASE_FEE),
  ) => {
    const builder = new TransactionBuilder(new Account(feePayer.publicKey(), sequence), {
      fee: fee.toString(),
      networkPassphrase: network.passphrase,
    })
      .addOperation(Operation.invokeHostFunction({ func, auth }))
      .setTimeout(TX_TIMEOUT_SECONDS);
    if (data) builder.setSorobanData(data);
    return builder.build();
  };
  // Recording mode does not run `__check_auth`, so this works for any transfer.
  const recorded = await server.simulateTransaction(build([]));
  if (!rpc.Api.isSimulationSuccess(recorded)) {
    throw new SimulationFailedError("error" in recorded ? recorded.error : "simulation failed");
  }
  const auth = await Promise.all(
    (recorded.result?.auth ?? []).map((entry) =>
      signAccountEntry(entry, {
        accountId: transfer.accountId,
        ruleId: transfer.ruleId,
        signer: transfer.signer,
        validUntilLedger: recorded.latestLedger + SIGNATURE_LEDGERS,
        networkPassphrase: network.passphrase,
      }),
    ),
  );
  return { build, auth, recorded };
}

/**
 * Resources an allowed transfer by the same signer needs, `__check_auth`
 * included. Simulates only; nothing is submitted.
 */
export async function captureResources(
  allowed: AccountTransfer,
  feePayer: Keypair,
  network: NetworkConfig = TESTNET,
): Promise<{ data: SorobanData; resourceFee: bigint }> {
  const { build, auth } = await signedTransfer(allowed, feePayer, network);
  const sim = await rpcServer(network).simulateTransaction(build(auth));
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new SimulationFailedError("error" in sim ? sim.error : "simulation failed");
  }
  return { data: sim.transactionData.build(), resourceFee: BigInt(sim.minResourceFee) };
}

/**
 * Submits a transfer the account is expected to refuse, and returns the failed
 * transaction.
 *
 * A well-behaved client never gets this far: simulation fails first. But
 * simulation is a courtesy, not a control. This is what an agent does that
 * skips it, whether hijacked or merely buggy: it signs with its own valid key
 * and sends the payment straight to the network. The account contract then
 * refuses it in consensus, which leaves a public record of the attempt.
 *
 * A failing call cannot be simulated for its resources, so they come from
 * `template`, a similar call that is allowed.
 *
 * @param expectedError contract error the refusal must carry. A transaction can
 *   also fail for dull reasons, such as too small a resource limit, and that
 *   would prove nothing about the policy.
 * @throws when the transfer goes through after all or fails for another reason.
 */
export function submitRefusedTransfer(
  transfer: AccountTransfer,
  template: { readonly data: SorobanData; readonly resourceFee: bigint },
  expectedError: number,
  feePayer: Keypair,
  network: NetworkConfig = TESTNET,
): Promise<RefusedTx> {
  return inOrder(feePayer.publicKey(), async () => {
    const server = rpcServer(network);
    const { build, auth, recorded } = await signedTransfer(transfer, feePayer, network);

    const { resources: ownResources } = recorded.transactionData.build();
    const own = ownResources.footprint;
    const base = template.data.resources;
    const seen = new Set<string>();
    const unique = (keys: xdr.LedgerKey[]) =>
      keys.filter((key) => {
        const id = Buffer.from(key.toXdr()).toString("base64");
        return seen.has(id) ? false : Boolean(seen.add(id));
      });
    const grow = (value: number) => Math.ceil(value * RESOURCE_MARGIN);
    // The nonce of the template's signature is not part of this transaction.
    const relevant = (key: xdr.LedgerKey) =>
      !(key.type === "contractData" && key.contractData.key.type === "scvLedgerKeyNonce");
    const nonces = auth.flatMap((entry) => {
      const { credentials } = entry;
      const signed =
        credentials.type === "sorobanCredentialsAddress"
          ? credentials.address
          : credentials.type === "sorobanCredentialsAddressV2"
            ? credentials.addressV2
            : undefined;
      if (!signed) return [];
      return [
        xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract: signed.address,
            key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: signed.nonce })),
            durability: xdr.ContractDataDurability.temporary,
          }),
        ),
      ];
    });
    const readWrite = unique([
      ...nonces,
      ...own.readWrite.filter(relevant),
      ...base.footprint.readWrite.filter(relevant),
    ]);
    const readOnly = unique([...own.readOnly, ...base.footprint.readOnly]);
    const resourceFee = BigInt(Math.ceil(Number(template.resourceFee) * 2));
    const data = new SorobanDataBuilder()
      .setFootprint(readOnly, readWrite)
      // The transfer may touch entries the template does not, such as another
      // payee's trustline, so byte limits have to cover both.
      .setResources(
        grow(base.instructions),
        grow(base.diskReadBytes + ownResources.diskReadBytes),
        grow(base.writeBytes + ownResources.writeBytes),
      )
      .setResourceFee(resourceFee)
      .build();

    const tx = build(auth, data);
    tx.sign(feePayer);
    const sent = await server.sendTransaction(tx);
    if (sent.status !== "PENDING") {
      throw new Error(`the network did not accept the transaction (${sent.status})`);
    }
    const result = await server.pollTransaction(sent.hash, { attempts: TX_TIMEOUT_SECONDS + 15 });
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`the account paid an invoice it should have refused (${sent.hash})`);
    }
    if (result.status !== rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`the transaction did not reach a ledger (${sent.hash})`);
    }
    const errorCodes = contractErrorCodes(result.diagnosticEventsXdr ?? []);
    if (!errorCodes.includes(expectedError)) {
      throw new UnexpectedOutcomeError(
        `the transfer failed, but not with contract error ${expectedError} ` +
          `(found: ${errorCodes.join(", ") || "none"}; ${sent.hash})`,
      );
    }
    return { hash: sent.hash, ledger: result.ledger, errorCode: expectedError };
  });
}

/** Contract error codes in a failed transaction's diagnostics, in order of appearance. */
function contractErrorCodes(events: xdr.DiagnosticEvent[]): number[] {
  const codes: number[] = [];
  for (const { event } of events) {
    for (const topic of event.body.v0.topics) {
      if (topic.type !== "scvError") continue;
      const native = scValToNative(topic) as { type?: string; code?: number };
      if (native.type === "contract" && typeof native.code === "number") codes.push(native.code);
    }
  }
  return [...new Set(codes)];
}

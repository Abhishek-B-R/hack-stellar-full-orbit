import {
  Address,
  Asset,
  Keypair,
  Operation,
  nativeToScVal,
  rpc,
  StrKey,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  NoLiquidityError,
  addTrustline,
  buyWithXlm,
  fundWithFriendbot,
  submitClassic,
} from "./accounts.js";
import { invokeContract, readContract } from "./contract.js";
import { TESTNET, rpcServer, type NetworkConfig } from "./network.js";
import { invokeHostFunction } from "./tx.js";

/** Circle's USDC on Stellar testnet. */
export const TESTNET_USDC = new Asset(
  "USDC",
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
);

/** A classic asset together with the address of its Stellar Asset Contract. */
export interface TokenInfo {
  readonly code: string;
  readonly issuer: string;
  readonly contractId: string;
}

export function tokenInfo(asset: Asset, network: NetworkConfig = TESTNET): TokenInfo {
  const issuer = asset.getIssuer();
  if (!issuer) throw new Error("the native asset has no issuer and cannot be used as a stablecoin");
  return {
    code: asset.getCode(),
    issuer,
    contractId: asset.contractId(network.passphrase),
  };
}

export function assetOf(token: TokenInfo): Asset {
  return new Asset(token.code, token.issuer);
}

/** Token balance of any address, account or contract, in token units. */
export function tokenBalance(
  tokenContractId: string,
  holder: string,
  network: NetworkConfig = TESTNET,
): Promise<bigint> {
  return readContract<bigint>(
    tokenContractId,
    "balance",
    [Address.fromString(holder).toScVal()],
    network,
  );
}

/** Amount in a transfer event: a bare i128, or a map carrying it when the payee is a muxed account. */
export function transferredAmount(value: xdr.ScVal): bigint | undefined {
  const native: unknown = scValToNative(value);
  if (typeof native === "bigint") return native;
  const { amount } = (typeof native === "object" && native !== null ? native : {}) as {
    amount?: unknown;
  };
  return typeof amount === "bigint" ? amount : undefined;
}

export interface Transfer {
  readonly token: string;
  readonly from: string;
  readonly to: string;
  readonly amount: bigint;
  /** Nonce of the authorization `from` signed for it. */
  readonly nonce: bigint;
}

/**
 * Checks on the ledger whether a transaction made exactly this transfer.
 *
 * Token, parties and amount are not enough: an older payment can look the same.
 * The nonce ties the transaction to one signature, since the network records it
 * when, and only when, that signature is used.
 *
 * @returns "missing" when RPC does not know the transaction, at least not yet.
 */
export async function checkTransfer(
  txHash: string,
  transfer: Transfer,
  network: NetworkConfig = TESTNET,
): Promise<"confirmed" | "different" | "missing"> {
  const result = await rpcServer(network).getTransaction(txHash);
  if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return "missing";
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) return "different";
  const moved = result.events.contractEventsXdr.flat().some((event) => {
    if (!event.contractId || event.body.type !== "v0") return false;
    if (StrKey.encodeContract(event.contractId.value) !== transfer.token) return false;
    const [name, from, to] = event.body.v0.topics.map((topic): unknown => scValToNative(topic));
    return (
      name === "transfer" &&
      from === transfer.from &&
      to === transfer.to &&
      transferredAmount(event.body.v0.data) === transfer.amount
    );
  });
  return moved && usedNonce(result.resultMetaXdr, transfer) ? "confirmed" : "different";
}

/** Whether a transaction used up a signature, going by the nonce entries it created. */
function usedNonce(
  meta: xdr.TransactionMeta,
  { from, nonce }: Pick<Transfer, "from" | "nonce">,
): boolean {
  if (meta.type !== "v3" && meta.type !== "v4") return false;
  return meta.value.operations.some(({ changes }) =>
    changes.some((change) => {
      if (change.type !== "ledgerEntryCreated") return false;
      const { data } = change.value;
      if (data.type !== "contractData") return false;
      const { contract, key } = data.contractData;
      return (
        key.type === "scvLedgerKeyNonce" &&
        key.nonceKey.nonce === nonce &&
        Address.fromScAddress(contract).toString() === from
      );
    }),
  );
}

/** Transfers tokens out of a classic account through the token contract. */
export async function transferToken(
  from: Keypair,
  tokenContractId: string,
  to: string,
  amount: bigint,
  network: NetworkConfig = TESTNET,
): Promise<string> {
  const tx = await invokeContract(
    tokenContractId,
    "transfer",
    [
      Address.fromString(from.publicKey()).toScVal(),
      Address.fromString(to).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ],
    { source: from, network },
  );
  return tx.hash;
}

/**
 * Buys Circle testnet USDC for `buyer` on the testnet DEX, paid with Friendbot
 * XLM. There is no fallback token: without USDC liquidity this throws
 * `NoLiquidityError`.
 */
export async function acquireUsdc(
  buyer: Keypair,
  amount: string,
  network: NetworkConfig = TESTNET,
): Promise<TokenInfo> {
  await addTrustline(buyer, TESTNET_USDC, network);
  await buyWithXlm(buyer, TESTNET_USDC, amount, network);
  return tokenInfo(TESTNET_USDC, network);
}

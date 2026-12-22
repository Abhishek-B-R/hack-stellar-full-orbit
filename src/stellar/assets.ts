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
}

/** Whether a transaction succeeded and made exactly this transfer, according to the ledger. */
export async function transferHappened(
  txHash: string,
  transfer: Transfer,
  network: NetworkConfig = TESTNET,
): Promise<boolean> {
  const result = await rpcServer(network).getTransaction(txHash);
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) return false;
  return result.events.contractEventsXdr.flat().some((event) => {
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

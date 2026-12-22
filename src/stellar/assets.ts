import { Address, Asset, Keypair, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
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
  /** False when the token is a stand-in issued by the demo itself. */
  readonly isCircleUsdc: boolean;
}

export function tokenInfo(asset: Asset, network: NetworkConfig = TESTNET): TokenInfo {
  const issuer = asset.getIssuer();
  if (!issuer) throw new Error("the native asset has no issuer and cannot be used as a stablecoin");
  return {
    code: asset.getCode(),
    issuer,
    contractId: asset.contractId(network.passphrase),
    isCircleUsdc: asset.equals(TESTNET_USDC),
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

async function contractExists(contractId: string, network: NetworkConfig): Promise<boolean> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
  const response = await rpcServer(network).getLedgerEntries(key);
  return response.entries.length > 0;
}

/**
 * Gives `buyer` a stablecoin balance to run the demo with.
 *
 * The first choice is real Circle testnet USDC bought on the testnet DEX with
 * Friendbot XLM. Should the DEX have no liquidity (for example right after a
 * testnet reset), the demo issues its own stand-in dollar token so that the
 * run still completes; the returned info says which one was used.
 */
export async function acquireStablecoin(
  buyer: Keypair,
  amount: string,
  network: NetworkConfig = TESTNET,
): Promise<TokenInfo> {
  try {
    await addTrustline(buyer, TESTNET_USDC, network);
    await buyWithXlm(buyer, TESTNET_USDC, amount, network);
    return tokenInfo(TESTNET_USDC, network);
  } catch (error) {
    if (!(error instanceof NoLiquidityError)) throw error;
  }

  const issuer = Keypair.random();
  await fundWithFriendbot(issuer.publicKey(), network);
  const asset = new Asset("USDX", issuer.publicKey());
  await addTrustline(buyer, asset, network);
  await submitClassic(
    issuer,
    [Operation.payment({ destination: buyer.publicKey(), asset, amount })],
    network,
  );
  const token = tokenInfo(asset, network);
  if (!(await contractExists(token.contractId, network))) {
    const op = Operation.createStellarAssetContract({ asset });
    if (op.body.type !== "invokeHostFunction") throw new Error("unexpected operation type");
    await invokeHostFunction(op.body.invokeHostFunctionOp.hostFunction, {
      source: issuer,
      network,
    });
  }
  return token;
}

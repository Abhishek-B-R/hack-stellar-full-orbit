import { Asset, NotFoundError } from "@stellar/stellar-sdk";
import { horizonServer, type NetworkConfig } from "../../stellar/network.js";

export interface AccountProfile {
  readonly address: string;
  readonly exists: boolean;
  /** Ledger sequence encoded in the account's sequence number, a proxy for its age. */
  readonly createdAtLedger?: number;
  readonly balances?: { asset: string; balance: string }[];
  readonly signers?: number;
  readonly thresholds?: { low: number; medium: number; high: number };
  readonly flags?: { authRequired: boolean; authRevocable: boolean; authClawbackEnabled: boolean };
  /** Plain-language observations a payer may want to know before sending funds. */
  readonly notes: string[];
}

/** Summarizes a classic account from Horizon: what it holds and how it is controlled. */
export async function accountProfile(
  address: string,
  network: NetworkConfig,
): Promise<AccountProfile> {
  let account;
  try {
    account = await horizonServer(network).loadAccount(address);
  } catch (error) {
    if (error instanceof NotFoundError) {
      return {
        address,
        exists: false,
        notes: ["The account does not exist on this network. Payments to it will fail."],
      };
    }
    throw error;
  }

  const balances = account.balances.map((balance) => ({
    asset:
      balance.asset_type === "native"
        ? "XLM"
        : balance.asset_type === "liquidity_pool_shares"
          ? `pool:${balance.liquidity_pool_id}`
          : `${balance.asset_code}:${balance.asset_issuer}`,
    balance: balance.balance,
  }));
  const notes: string[] = [];
  if (account.signers.length > 1) notes.push(`Controlled by ${account.signers.length} signers.`);
  if (account.flags.auth_clawback_enabled) {
    notes.push("Assets issued by this account can be clawed back by the issuer.");
  }
  if (balances.length === 1) notes.push("Holds only XLM: it cannot receive other assets yet.");

  return {
    address,
    exists: true,
    // A new account's sequence number starts at its creation ledger shifted left by 32 bits.
    createdAtLedger: Number(BigInt(account.sequenceNumber()) >> 32n),
    balances,
    signers: account.signers.length,
    thresholds: {
      low: account.thresholds.low_threshold,
      medium: account.thresholds.med_threshold,
      high: account.thresholds.high_threshold,
    },
    flags: {
      authRequired: account.flags.auth_required,
      authRevocable: account.flags.auth_revocable,
      authClawbackEnabled: account.flags.auth_clawback_enabled,
    },
    notes,
  };
}

export interface AssetReport {
  readonly code: string;
  readonly issuer: string;
  readonly found: boolean;
  readonly holders?: { authorized: number; unauthorized: number };
  readonly supply?: { authorized: string; inLiquidityPools: string; inContracts: string };
  /** Address of the asset's token contract, whether or not it is deployed yet. */
  readonly contractId?: string;
}

/** Distribution statistics of a classic asset from Horizon. */
export async function assetReport(
  code: string,
  issuer: string,
  network: NetworkConfig,
): Promise<AssetReport> {
  const page = await horizonServer(network).assets().forCode(code).forIssuer(issuer).call();
  const record = page.records[0];
  if (!record) return { code, issuer, found: false };
  return {
    code,
    issuer,
    found: true,
    holders: {
      authorized: record.accounts.authorized,
      unauthorized: record.accounts.unauthorized,
    },
    supply: {
      authorized: record.balances.authorized,
      inLiquidityPools: record.liquidity_pools_amount,
      inContracts: record.contracts_amount,
    },
    contractId: new Asset(code, issuer).contractId(network.passphrase),
  };
}

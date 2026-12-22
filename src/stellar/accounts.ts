import {
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { TESTNET, horizonServer, rpcServer, type NetworkConfig } from "./network.js";
import {
  OutcomeUnknownError,
  TransactionFailedError,
  inOrder,
  sendAndConfirm,
  type SubmittedTx,
} from "./tx.js";
import { errorMessage } from "../util/errors.js";

const FRIENDBOT_ATTEMPTS = 4;
const BUY_ATTEMPTS = 3;
const TX_TIMEOUT_SECONDS = 120;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Creates and funds a testnet account through Friendbot. Safe to call for an existing account. */
export async function fundWithFriendbot(
  publicKey: string,
  network: NetworkConfig = TESTNET,
): Promise<void> {
  let lastError = "unknown error";
  for (let attempt = 1; attempt <= FRIENDBOT_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(
        `${network.friendbotUrl}/?addr=${encodeURIComponent(publicKey)}`,
      );
      if (response.ok) return;
      const body = await response.text();
      // Friendbot answers 400 when the account already exists, which is fine for us.
      if (response.status === 400 && /already|exist/i.test(body)) return;
      lastError = `HTTP ${response.status}: ${body.slice(0, 200)}`;
    } catch (error) {
      lastError = errorMessage(error);
    }
    if (attempt < FRIENDBOT_ATTEMPTS) console.error(`  Friendbot is slow (${lastError}), retrying`);
    await sleep(1_500 * attempt);
  }
  throw new Error(`Friendbot could not fund ${publicKey}: ${lastError}`);
}

/** Submits classic (non Soroban) operations signed by a single key. */
export function submitClassic(
  source: Keypair,
  operations: xdr.Operation[],
  network: NetworkConfig = TESTNET,
): Promise<SubmittedTx> {
  return inOrder(source.publicKey(), async () => {
    const account = await rpcServer(network).getAccount(source.publicKey());
    const builder = new TransactionBuilder(account, {
      fee: (Number(BASE_FEE) * 10).toString(),
      networkPassphrase: network.passphrase,
    }).setTimeout(TX_TIMEOUT_SECONDS);
    for (const op of operations) builder.addOperation(op);
    const tx = builder.build();
    tx.sign(source);
    return sendAndConfirm(tx, network);
  });
}

/** Adds a trustline so `source` can hold a classic asset. */
export function addTrustline(
  source: Keypair,
  asset: Asset,
  network: NetworkConfig = TESTNET,
): Promise<SubmittedTx> {
  return submitClassic(source, [Operation.changeTrust({ asset })], network);
}

/** Thrown when the testnet DEX cannot fill a purchase. */
export class NoLiquidityError extends Error {
  constructor(asset: Asset, amount: string) {
    super(`testnet DEX has no path to buy ${amount} ${asset.getCode()} with XLM`);
    this.name = "NoLiquidityError";
  }
}

/**
 * Buys exactly `amount` of `asset` with XLM on the testnet DEX.
 * The buyer must already trust the asset. Slippage is capped at 10 percent
 * over the quote Horizon returns.
 */
export async function buyWithXlm(
  buyer: Keypair,
  asset: Asset,
  amount: string,
  network: NetworkConfig = TESTNET,
): Promise<SubmittedTx> {
  // Testnet order books move and Horizon hiccups; one bad quote must not end a demo.
  for (let attempt = 1; ; attempt++) {
    try {
      return await buyOnce(buyer, asset, amount, network);
    } catch (error) {
      // An unknown outcome may be a purchase that went through: never buy twice.
      if (attempt >= BUY_ATTEMPTS || error instanceof OutcomeUnknownError) throw error;
      await sleep(1_000 * attempt);
    }
  }
}

async function buyOnce(
  buyer: Keypair,
  asset: Asset,
  amount: string,
  network: NetworkConfig,
): Promise<SubmittedTx> {
  const paths = await horizonServer(network)
    .strictReceivePaths([Asset.native()], asset, amount)
    .call();
  const best = paths.records
    .slice()
    .sort((a, b) => Number(a.source_amount) - Number(b.source_amount))[0];
  if (!best) throw new NoLiquidityError(asset, amount);
  const sendMax = (Number(best.source_amount) * 1.1).toFixed(7);
  const path = best.path.map((hop) =>
    hop.asset_type === "native" ? Asset.native() : new Asset(hop.asset_code, hop.asset_issuer),
  );
  try {
    return await submitClassic(
      buyer,
      [
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax,
          destination: buyer.publicKey(),
          destAsset: asset,
          destAmount: amount,
          path,
        }),
      ],
      network,
    );
  } catch (error) {
    // The quote can go stale between the path lookup and the trade.
    if (error instanceof TransactionFailedError) throw new NoLiquidityError(asset, amount);
    throw error;
  }
}

const STROOPS_PER_XLM = 10_000_000n;

/** Spendable XLM balance of an account, in stroops. */
export async function xlmBalance(
  publicKey: string,
  network: NetworkConfig = TESTNET,
): Promise<bigint> {
  const account = await horizonServer(network).loadAccount(publicKey);
  const native = account.balances.find((balance) => balance.asset_type === "native");
  return native ? BigInt(Math.round(Number(native.balance) * Number(STROOPS_PER_XLM))) : 0n;
}

/**
 * Raises the XLM balance of `target` to at least `stroops` by creating
 * Friendbot accounts and merging them into it. Used when storage rent on
 * testnet makes a transaction cost more than one Friendbot grant.
 */
export async function ensureXlm(
  target: string,
  stroops: bigint,
  network: NetworkConfig = TESTNET,
): Promise<void> {
  const MAX_DONORS = 12;
  for (let donors = 0; (await xlmBalance(target, network)) < stroops; donors++) {
    if (donors >= MAX_DONORS) {
      throw new Error(`could not raise ${stroops} stroops for ${target} from Friendbot`);
    }
    const donor = Keypair.random();
    await fundWithFriendbot(donor.publicKey(), network);
    await submitClassic(donor, [Operation.accountMerge({ destination: target })], network);
  }
}

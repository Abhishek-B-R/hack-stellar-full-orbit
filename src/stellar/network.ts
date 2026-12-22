import "../config.js";
import { Horizon, Networks, rpc } from "@stellar/stellar-sdk";

/** Everything needed to talk to one Stellar network. */
export interface NetworkConfig {
  /** CAIP-2 identifier used by x402, for example `stellar:testnet`. */
  readonly caip2: `${string}:${string}`;
  readonly passphrase: string;
  readonly rpcUrl: string;
  readonly horizonUrl: string;
  readonly friendbotUrl: string;
  readonly explorerUrl: string;
}

/**
 * Stipend only ever targets testnet. There is deliberately no mainnet entry:
 * the demo generates throwaway keys and funds them from Friendbot.
 */
export const TESTNET: NetworkConfig = {
  caip2: "stellar:testnet",
  passphrase: Networks.TESTNET,
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  horizonUrl: process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  explorerUrl: "https://stellar.expert/explorer/testnet",
};

/** The SDK refuses plain http unless told otherwise; a local node has nothing else. */
const allowHttp = (url: string) => ({ allowHttp: url.startsWith("http://") });

export function rpcServer(network: NetworkConfig = TESTNET): rpc.Server {
  return new rpc.Server(network.rpcUrl, allowHttp(network.rpcUrl));
}

export function horizonServer(network: NetworkConfig = TESTNET): Horizon.Server {
  return new Horizon.Server(network.horizonUrl, allowHttp(network.horizonUrl));
}

export function txUrl(hash: string, network: NetworkConfig = TESTNET): string {
  return `${network.explorerUrl}/tx/${hash}`;
}

export function contractUrl(id: string, network: NetworkConfig = TESTNET): string {
  return `${network.explorerUrl}/contract/${id}`;
}

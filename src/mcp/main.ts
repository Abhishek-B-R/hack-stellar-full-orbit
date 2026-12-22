/**
 * Entry point of the Stipend MCP server, speaking MCP over stdio.
 *
 * Configuration comes from the environment:
 *   STIPEND_ACCOUNT_ID    address of the stipend account contract (C...)
 *   STIPEND_AGENT_SECRET  secret seed of the agent session key (S...)
 *   STIPEND_GATEWAY_URL   paid API to buy from   (default http://127.0.0.1:4021)
 *   STIPEND_CONSOLE_URL   owner console for approvals (default http://127.0.0.1:4020)
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { ApprovalClient } from "../agent/approvals.js";
import { AgentWallet } from "../agent/wallet.js";
import { TESTNET } from "../stellar/network.js";
import { createStipendMcpServer } from "./server.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    // stdout carries the protocol, so diagnostics go to stderr.
    console.error(`${name} is not set. See .env.example.`);
    process.exit(1);
  }
  return value;
}

const accountId = required("STIPEND_ACCOUNT_ID");
if (!StrKey.isValidContract(accountId)) {
  console.error("STIPEND_ACCOUNT_ID must be a contract address (C...).");
  process.exit(1);
}
let agent: Keypair;
try {
  agent = Keypair.fromSecret(required("STIPEND_AGENT_SECRET"));
} catch {
  console.error("STIPEND_AGENT_SECRET must be a Stellar secret seed (S...).");
  process.exit(1);
}

const server = createStipendMcpServer({
  wallet: new AgentWallet({ accountId, agent, network: TESTNET }),
  approvals: new ApprovalClient(
    process.env.STIPEND_CONSOLE_URL ?? "http://127.0.0.1:4020",
    accountId,
    agent,
  ),
  gatewayUrl: process.env.STIPEND_GATEWAY_URL ?? "http://127.0.0.1:4021",
  network: TESTNET,
});
await server.connect(new StdioServerTransport());

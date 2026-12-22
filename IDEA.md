# Stipend

Spending-controlled wallets for AI agents that pay for APIs over x402 on Stellar.

## The problem

Agents are starting to buy things: API calls, data, compute. x402 makes the payment itself easy,
but it leaves the owner of the agent with a bad choice:

1. Give the agent a funded private key. One prompt injection or one runaway loop and the whole
   balance is gone. Nothing limits what the key can do.
2. Keep a human in the loop for every payment. Then it is not an agent anymore.

Every team that lets an agent spend money ends up writing the same fragile off-chain checks
(budgets in a database, allowlists in config) around a key that can still do anything.

## The idea

Stipend moves those checks into the wallet itself.

The owner deploys a small Soroban smart account and funds it with a stablecoin. For each agent
the owner registers a session key with a policy:

- which token it may spend
- which payees it may pay (allowlist)
- a cap per call
- a budget per period (for example per day)
- a lifetime budget
- an expiry
- a freeze switch

The agent pays x402 invoices straight from that account with the standard x402 `exact` scheme.
The account's `__check_auth` runs inside the payment transaction and rejects anything outside
the policy. The agent never holds funds and never holds a key that can do more than the policy
says. The owner can freeze or revoke the key in one transaction.

When a payment falls outside the policy (a new payee, or a price above the cap) the agent does
not fail silently and does not get a blank cheque. It files an approval request. The owner
approves that one payment on chain as a one-time approval, and the agent retries.

## Who it is for

- Developers and small teams running agents that call paid APIs and paid MCP tools.
- Platform teams that hand out budgets to many agents and need a hard limit plus an audit trail.
- API sellers on x402 who want buyers that can prove they are budgeted, not just funded.

## Why this is different

Policy wallets for agents are an obvious idea and several projects have built one. Stipend
focuses on three things that decide whether such a wallet is usable in practice:

1. It speaks unmodified x402. The payer is a contract address, the payload is a normal `exact`
   payload, and the official `@x402/stellar` client, server and facilitator packages are used as
   they ship. No fork of the protocol and no special merchant integration.
2. The payment path is state-neutral. A policy check that grows storage or extends TTLs pays
   Soroban rent on every call. On testnet in December 2026 that rent is priced very high, so a
   careless design costs more in fees than the API call is worth. The Stipend account keeps all
   per-agent state in one fixed-size entry, emits no events during payment and never extends a
   TTL while paying. Measured cost and transaction hashes are in the README.
3. Denials are a workflow, not a dead end. One-time on-chain approvals let an owner say yes to a
   single out-of-policy payment without loosening the policy.

## Scope for the hackathon

In scope, and verified end to end on Stellar testnet:

- `stipend-account`: Soroban contract (Rust) with unit tests. Owner functions, per-agent
  policies, one-time approvals, `__check_auth` enforcement, a read-only `quote` for preflight.
- TypeScript client: deploy and manage accounts, read usage, and an x402 signer that plugs the
  smart account into the official x402 client.
- Paid API gateway: an x402-protected HTTP API with real, useful endpoints priced in USDC.
- Facilitator: verification and settlement with sponsored fees, hosted or self-hosted.
- MCP server: lets any MCP-compatible agent discover paid tools, check its budget, pay and
  request approvals.
- Owner console: a small web UI to see budgets and payments, freeze agents and approve requests.
- One command (`npm run demo`) that provisions fresh testnet accounts, runs a scripted agent
  through allowed and denied payments, and leaves the console running.

Out of scope:

- Mainnet. Everything runs on testnet with Friendbot-funded throwaway keys.
- Passkey owners. The owner is any Stellar address, so a passkey wallet can own an account, but
  the demo uses a plain keypair.
- Payment channels and streaming. Each call settles on chain.
- A language model. The demo agent is scripted so that the run is deterministic and needs no API
  keys; the MCP server is what a real agent would connect to.

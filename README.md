# Stipend

**Spending-controlled wallets for AI agents that pay for APIs over x402 on Stellar.**

Give an agent a key that can spend your USDC, and the only thing between a prompt injection and
an empty wallet is the agent's good behaviour. Stipend moves that control on chain. The owner
keeps the money in a Soroban smart account and hands each agent a session key with a policy:
which token, which sellers, how much per call, how much per day, how much in total, until when.
The agent pays ordinary x402 invoices from that account. The contract checks every payment
against the policy inside `__check_auth`, so a payment outside the policy cannot settle no
matter what the agent, its host or its prompt says. When the policy says no, the agent can ask,
and the owner can approve that single payment on chain.

Built for Stellar Hacks: Full Orbit. Runs on Stellar testnet. One command starts the demo.

## Who it is for

- **People and teams running agents** that need to buy data, compute or API calls and should
  not hold an unrestricted wallet. One funded account can serve many agents, each with its own
  key, budget and kill switch.
- **API sellers using x402.** Nothing changes for them. A Stipend account pays the standard
  `exact` scheme on Stellar, so any x402 resource server and facilitator that accept contract
  payers work as they are.

## What is in the box

| Piece | Where | What it does |
| --- | --- | --- |
| Smart account contract | `contracts/stipend-account` | Soroban custom account. Holds the funds, stores one policy per agent key, enforces it in `__check_auth`, supports one-time approvals, freeze and withdraw. 41 tests. |
| Client and x402 signer | `src/stipend` | TypeScript client for the contract and a signer that plugs into the official `@x402/stellar` client unmodified. |
| Agent wallet | `src/agent` | `fetch` that pays 402 invoices from the account, with an on-chain preflight that tells the agent which rule a refused payment would hit. |
| MCP server | `src/mcp` | Five tools for any MCP client: `list_paid_tools`, `get_budget`, `call_paid_tool`, `request_approval`, `check_approval`. |
| Paid API | `src/gateway` | Six x402-protected endpoints with live data: Reflector oracle prices and FX rates, account profiles, Soroban storage costs, a premium market brief, an asset report from a second seller. |
| Facilitator | `src/facilitator` | Self-hosted x402 facilitator built on the unmodified `@x402/stellar` facilitator scheme. Verifies, sponsors fees and settles. |
| Owner console | `src/console`, `web` | Web UI and API: balances, budget meters per agent, payments read from chain events, approval inbox, freeze switch. |
| Demo | `scripts/demo.ts` | Provisions everything on testnet and walks a scripted agent through every rule. |

```mermaid
sequenceDiagram
    participant A as Agent (MCP client)
    participant M as Stipend MCP server
    participant G as Paid API (x402)
    participant F as Facilitator
    participant C as Stipend account (Soroban)
    participant O as Owner console

    A->>M: call_paid_tool(oracle_price)
    M->>G: GET /v1/oracle/price
    G-->>M: 402 Payment Required (0.002 USDC)
    M->>C: quote(agent, token, payee, amount) by simulation
    C-->>M: allowed by policy
    M->>G: retry with payment signed by the agent key
    G->>F: verify and settle
    F->>C: USDC transfer, __check_auth enforces the policy
    G-->>M: 200 with data and receipt
    Note over A,O: When the policy refuses
    M->>O: approval request signed by the agent key
    O->>C: owner approves one payment on chain
    M->>G: pay again, authorized by the one-time approval
```

## How to run

Prerequisites: Node.js 22.12 or newer and internet access to Stellar testnet. No Rust toolchain,
no wallet, no account and no `.env` file are needed for the demo; the compiled contract is
committed in `artifacts/`.

```bash
git clone https://github.com/Abhishek-B-R/hack-stellar-full-orbit.git
cd hack-stellar-full-orbit
npm install && npm run demo
```

The first run takes about a minute and a half. It creates throwaway testnet accounts with
Friendbot, buys testnet USDC on the Stellar DEX, deploys a fresh Stipend account from the
contract code that is already on testnet, funds it, registers an agent key with a policy, starts
the facilitator, the paid API and the owner console on localhost, and then runs a scripted agent
through the MCP server:

1. The agent lists what it can buy and reads its budget.
2. Four purchases inside the policy settle on Stellar with nobody signing off.
3. A premium tool costs 0.75 USDC against a per-call limit of 0.01. The contract refuses, the
   agent files an approval request, the owner approves it on chain, the agent pays once.
4. A tool sold by a second seller that is not on the allowlist is refused.
5. The owner freezes the agent; its next payment is refused. Unfreeze, and it works again.

Every payment and owner action prints a link to the transaction on Stellar Expert. When the run
ends the owner console stays up at <http://127.0.0.1:4020>.

Variations:

```bash
npm run demo -- --interactive   # you click "Approve once" in the console yourself
npm run demo -- --fresh         # ignore the saved environment and create a new one
npm run demo -- --exit          # stop when the scripted run is done
```

The demo saves its throwaway keys in `.stipend/demo.json` (git-ignored) and reuses the
environment while it still has budget and balance for another run.

### Use it from your own MCP client

Leave `npm run demo` running so the paid API and console are up, take `accountId` and
`agentSecret` from `.stipend/demo.json`, and register the server with any MCP client that
launches stdio servers:

```json
{
  "mcpServers": {
    "stipend": {
      "command": "npm",
      "args": ["run", "--silent", "mcp"],
      "cwd": "/path/to/hack-stellar-full-orbit",
      "env": {
        "STIPEND_ACCOUNT_ID": "C...",
        "STIPEND_AGENT_SECRET": "S..."
      }
    }
  }
}
```

Then ask the agent to look up a price. Requests over its limits show up in the console.

### Checks

```bash
npm test             # 50 unit tests, no network
npm run typecheck
npm run format:check
cargo test           # 41 contract tests (needs Rust)
```

Rebuilding the contract needs Rust with the `wasm32v1-none` target and `stellar-cli`:
`npm run contracts:build`. `npm run deploy` uploads the committed build to testnet if it is not
already live there (see the cost note below).

## On testnet

Contract code, uploaded once and shared by every account the demo creates:

| | |
| --- | --- |
| Wasm hash | `9925080bce647fd41553aa5b04fb49ddefb3af9e66e6c0f5ec9307409f8d63bf` |
| Upload transaction | [`664f724f...2aaa1694`](https://stellar.expert/explorer/testnet/tx/664f724f282332eda21e123e3d888bc966226d579e9ea1b8ca9760072aaa1694) |

A recorded demo run from 2026-12-22. Each run of the demo deploys its own account and prints
its own links, so you can reproduce all of this yourself.

| Step | Transaction |
| --- | --- |
| Stipend account `CD5FFQNJ25QRGN5PMUUJP6H3MK6P5HZZPR5UKYPRBTIDAZMEBUCQJWOD` | [contract](https://stellar.expert/explorer/testnet/contract/CD5FFQNJ25QRGN5PMUUJP6H3MK6P5HZZPR5UKYPRBTIDAZMEBUCQJWOD) |
| Deploy the account | [`cdf114eb...`](https://stellar.expert/explorer/testnet/tx/cdf114ebb02d2192566027c4f6406baa2f7d966b70caceb7b334076081ef8cdb) |
| Register the agent and its policy | [`aa45405b...`](https://stellar.expert/explorer/testnet/tx/aa45405bdfff7d1941ee21f863827f477f8a5d89dfe9f0c8e00210ea5a0d9b37) |
| x402 payment authorized by policy (0.002 USDC) | [`63d78995...`](https://stellar.expert/explorer/testnet/tx/63d789957de0b48f820bf9f8c8b474827e42bbc5c507826b215107b0a80410a8) |
| Owner approves one 0.75 USDC payment | [`9a04c3d2...`](https://stellar.expert/explorer/testnet/tx/9a04c3d2094ee159ac943d4fcbd7d7fdc1b73dcf6f8f003d09fef0d80556ec8a) |
| x402 payment authorized by that approval | [`b86161ae...`](https://stellar.expert/explorer/testnet/tx/b86161ae4ebb1b8b283081e4dee20287df04c4d0f5a772b0f6af30caeb20b839) |
| Owner freezes the agent | [`1bf4de34...`](https://stellar.expert/explorer/testnet/tx/1bf4de3453c8bc1a57a7c47df1d44bbbe309d847187931c1974bd91a70cadad2) |
| Owner unfreezes the agent | [`c6389ae7...`](https://stellar.expert/explorer/testnet/tx/c6389ae7dfe1c87aaff958494a4b07b24b2a701deabc4304420c920dc8c9eb9c) |

Other testnet contracts the project reads or pays with: Circle testnet USDC
`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`, Reflector crypto feed
`CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`, Reflector FX feed
`CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W`.

## How the policy is enforced

An agent key can authorize exactly one thing: `transfer(account, payee, amount)` on the token
named in its policy. `__check_auth` verifies the ed25519 signature, then for every
authorization context:

- any contract call other than that transfer is refused (no approvals to third parties, no
  calls to the account's own admin functions, no contract deployment);
- the agent must exist, not be frozen and not be past `valid_until`;
- the payee must be on the allowlist, the amount at or under the per-call limit, and the
  period and lifetime budgets must have room. The period rolls over lazily on the next payment;
- otherwise a matching one-time approval from the owner (same payee, amount up to the approved one, not expired)
  is consumed. Approved one-offs are tracked separately and do not eat the regular budgets.

Owner functions (`set_agent`, `remove_agent`, `set_frozen`, `approve`, `withdraw`,
`set_owner`) require the owner address, which can itself be any Stellar account or contract.

The read-only `quote` function runs the same policy code without spending, so an agent learns
that a payment would be refused, and by which rule, before it signs anything.

### Design choices that came from measuring testnet

- **No events and no state growth on the payment path.** The x402 facilitator scheme rejects
  any simulated transaction that emits something other than the single token transfer event,
  and Soroban rent makes every extra byte expensive. Each agent is one fixed-size ledger entry
  that is rewritten in place. Owner actions do emit events.
- **Payments cost about 0.005 XLM in network fees**, paid by the facilitator, not the agent.
  Measured on the transactions above: 49,132 and 49,138 stroops charged.
- **Why a self-hosted facilitator.** On the day of the recorded run testnet priced even a
  plain account-to-account x402 payment at 58,034 stroops in simulation and a Stipend payment
  at 56,407. Both are over the 50,000 stroop ceiling that the facilitator scheme applies by
  default, and the hosted x402.org facilitator rejected the payment with
  `fee_exceeds_maximum`. The facilitator here is the same scheme code with the ceiling set to
  500,000 stroops.
- **Uploading contract code is expensive on testnet right now.** Live Soroban state is above
  the network target (about 7.09 GB against 7.0 GB), which puts rent on the steep part of the
  curve: uploading the 20 kB contract cost about 2,085 XLM and needed a fee-bump envelope
  because the fee no longer fits the 32-bit fee field. That is why the code is uploaded once
  and the demo only deploys instances (about 3 XLM each). `npm run deploy` handles all of this
  with Friendbot funds if testnet is reset.

## Unfinished, mocked or simplified

Read this before judging what is real.

- **Testnet only.** Nothing here has been deployed to mainnet or audited. Do not use it with
  real funds.
- **The console holds the owner key on the server.** The demo console signs owner
  transactions with a throwaway key kept in `.stipend/demo.json`. A real product would have
  the owner sign in their own wallet or with a passkey smart account. The contract already
  accepts any address as owner; the wallet integration is not built.
- **The console is local and single-user.** It binds to localhost and protects owner actions
  with a per-process token. There are no user accounts.
- **Approval requests are stored off chain** in a JSON file next to the console. Only the
  approval itself is on chain. Agents authenticate their requests with their key.
- **The demo agent is scripted.** It is a real MCP client talking to the real MCP server over
  stdio, but it follows a fixed script; no language model is involved or required.
- **The sellers are demo sellers.** "Orbit Data" and "Ledger Lens" are two throwaway accounts
  behind one local server. Their data is real (Reflector contracts, Horizon, network settings),
  the businesses are not.
- **Stand-in token fallback.** The demo buys Circle's testnet USDC on the testnet DEX. If the
  DEX has no liquidity it issues its own `USDX` asset instead and says so in the output and in
  the console.
- **No policy editing in the console UI.** The console shows policies, approves, denies and
  freezes. Changing a policy or adding an agent goes through the client library
  (`StipendAccount.setAgent`).
- **One token per agent policy**, and limits are per agent, not per seller.
- **Contract storage lifetime.** Agent entries are extended to their expiry when a policy is
  set; long-lived deployments would need a keeper to extend the contract instance.
- **Testnet resets** wipe the uploaded code and every account. After a reset `npm run demo`
  uploads the code again by itself, which takes longer and depends on Friendbot being generous
  enough to cover the rent described above.

## Repository layout

```
contracts/stipend-account   Soroban contract and tests
artifacts/                  compiled contract used by the demo
deployments/testnet.json    where the contract code lives on testnet
src/stipend                 contract client, x402 signer, error table
src/agent                   paying fetch and approval client for agents
src/mcp                     MCP server
src/gateway                 paid API and its data sources
src/facilitator             x402 facilitator
src/console, web            owner console API and UI
src/demo, scripts           demo provisioning, services and scenario
test                        unit tests
```

## License

MIT, see [LICENSE](LICENSE).

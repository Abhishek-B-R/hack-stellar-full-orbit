# Owner to-do

Things only the repository owner can do before the deadline (2026-12-29). Everything else is
in the repo and verified.

## 1. Merge and make the repository public

- [ ] Review and merge the open pull request into `main`. Judges look at the repo as it stands
      at the deadline, and the README links assume `main`.
- [ ] Optionally delete the working branch after merging so only `main` remains.
- [ ] Settings, General, Danger Zone, Change visibility: make the repository **public**.
- [ ] Add a short description and topics on the repo page, for example: `stellar`, `soroban`,
      `x402`, `mcp`, `smart-accounts`, `ai-agents`.
- [ ] Open the README on github.com once and check that the diagram and the Stellar Expert
      links render.

## 2. Run the demo once yourself

```bash
git clone https://github.com/Abhishek-B-R/hack-stellar-full-orbit.git
cd hack-stellar-full-orbit
npm install && npm run demo -- --interactive
```

Needs Node.js 22.12 or newer. When the run pauses, open <http://127.0.0.1:4020> and click
"Approve once". This is also the flow to record for the video.

## 3. Submit on DoraHacks

- [ ] Create the BUIDL for "Stellar Hacks: Full Orbit" and paste the description below.
- [ ] Link the public GitHub repo.
- [ ] Attach the video if you record one.
- [ ] Double check the submission shows the testnet contract and transaction links.

### Ready-to-paste submission

**Name:** Stipend

**Tagline:** Spending-controlled wallets for AI agents that pay for APIs over x402 on Stellar.

**Description:**

Agents are starting to pay for data and APIs with x402, but handing an agent a funded key means
trusting its prompt with your whole balance. Stipend puts the limits on chain.

The owner keeps USDC in a Soroban smart account and registers a session key per agent with a
policy: which token, which sellers, a per-call cap, a daily budget, a lifetime budget and an
expiry. The agent pays standard x402 `exact` invoices from that account. The contract checks
every payment in `__check_auth`, so a payment outside the policy cannot settle, whatever the
agent was told to do. When the policy refuses, the agent files a signed approval request, the
owner approves that one payment on chain from a web console, and the agent pays exactly once.
The owner can freeze any agent instantly.

What is built and running on Stellar testnet:

- A Soroban custom account contract with per-agent policies, one-time approvals, freeze and
  withdraw, covered by 41 tests. An agent key can authorize a plain token transfer and nothing
  else.
- A TypeScript client and a signer that plugs into the official x402 Stellar client without
  changes, so existing x402 sellers and facilitators work as they are.
- An MCP server with five tools (list paid tools, read the budget, buy, request approval,
  check approval) that gives any MCP-capable agent a budgeted way to buy.
- A paid API with six x402 endpoints serving live data from the Reflector oracle contracts,
  Horizon and the network settings, plus a self-hosted x402 facilitator.
- An owner console showing balances, budget meters, payments read from chain events, the
  approval inbox and a freeze switch.
- One command, `npm install && npm run demo`, that provisions everything on testnet and walks
  a scripted agent through every rule, printing an explorer link for each transaction.

What makes it different: payments are state-neutral (one fixed-size ledger entry per agent, no
events, no history vectors), so a policy-checked payment costs about 0.005 XLM in fees, in the
same range as a payment from a plain account; refusals come with the rule that was hit, read
from the contract before anything is signed; and refusals are not dead ends, because the
approval workflow is part of the protocol the agent speaks.

Stellar features used: Soroban custom accounts (`__check_auth`) with delegated session keys,
x402 on Stellar with sponsored fees, the Stellar Asset Contract for USDC, the Reflector oracle,
MCP for agent tooling.

Honest limits, also listed in the README: testnet only and unaudited; the demo console signs
with a throwaway owner key on the server instead of a wallet or passkey; approval requests are
stored off chain; the demo agent is scripted and the two sellers are demo accounts.

**Testnet:**

- Contract code (wasm hash): `9925080bce647fd41553aa5b04fb49ddefb3af9e66e6c0f5ec9307409f8d63bf`
- Example account: `CD5FFQNJ25QRGN5PMUUJP6H3MK6P5HZZPR5UKYPRBTIDAZMEBUCQJWOD`
- Policy-authorized x402 payment:
  https://stellar.expert/explorer/testnet/tx/63d789957de0b48f820bf9f8c8b474827e42bbc5c507826b215107b0a80410a8
- Owner approval:
  https://stellar.expert/explorer/testnet/tx/9a04c3d2094ee159ac943d4fcbd7d7fdc1b73dcf6f8f003d09fef0d80556ec8a
- Payment authorized by that approval:
  https://stellar.expert/explorer/testnet/tx/b86161ae4ebb1b8b283081e4dee20287df04c4d0f5a772b0f6af30caeb20b839

## 4. Optional: two-minute video

Record the terminal and the browser side by side. Run `npm run demo -- --interactive` once
beforehand so the environment exists and the recorded run starts quickly.

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | Title or README top | "Agents can now pay for APIs with x402. The problem: a funded key in an agent is one bad prompt away from an empty wallet. Stipend puts the spending rules on chain." |
| 0:15 | Terminal: `npm run demo -- --interactive` starting | "One command. It deploys a smart account on Stellar testnet, funds it with USDC and gives an agent a session key with a policy: one cent per call, five cents a day, one seller." |
| 0:35 | Terminal: step 2, payments with explorer links; open one link | "The agent buys oracle prices and account data through an MCP server. Each purchase is a standard x402 payment, checked by the contract and settled on Stellar in about five seconds." |
| 0:55 | Terminal: step 3 refusal | "Now it wants a premium report for 75 cents. The contract says no and tells the agent which rule it hit. Nothing was spent." |
| 1:05 | Browser: console with the pending request; click "Approve once" | "The agent asks. I see the request, the price and the reason, and approve that one payment on chain." |
| 1:20 | Terminal: paid by one-time approval; console payments table | "It pays exactly once. The approval is gone, the regular budget is untouched." |
| 1:30 | Terminal: step 4 and step 5 | "A seller that is not on the allowlist cannot be paid. And if something looks wrong, I freeze the agent and its key stops working immediately." |
| 1:45 | Console overview with budget meters | "Limits live in the contract, not in the agent. A hijacked agent can spend at most what its policy allows." |
| 1:55 | README testnet section | "Contract, tests, MCP server, paid API and console are in the repo, with every transaction linked. Thanks for watching." |

## 5. Things you may want to know

- Nothing was submitted anywhere and no accounts were created on any service. All on-chain
  activity used throwaway testnet keys funded by Friendbot; none of them are in the repo.
- The demo keeps its throwaway keys in `.stipend/demo.json`, which is git-ignored. Delete the
  folder or run with `--fresh` to start over.
- If Stellar testnet is reset before judging, the first `npm run demo` after the reset uploads
  the contract code again on its own. `deployments/testnet.json` will then change locally; commit
  it if you want the README hash and the record to stay in step.

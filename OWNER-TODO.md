# Owner to-do

Things only the repository owner can do before the deadline: **2026-12-30 01:30 IST** (the
DoraHacks countdown is the official clock; it is 2026-12-29 12:00 in UTC-8). Everything else is
in the repo and verified.

## 1. Push and make the repository public

- [ ] Push `main`. Judges look at the repo as it stands at the deadline, and the README links
      assume `main`.
- [ ] Settings, General, Danger Zone, Change visibility: make the repository **public**.
- [ ] Add a short description and topics on the repo page, for example: `stellar`, `soroban`,
      `x402`, `mcp`, `smart-accounts`, `passkeys`, `ai-agents`.
- [ ] Open the README on github.com once and check that the diagram and the Stellar Expert
      links render.

## 2. Run the demo once yourself

```bash
git clone https://github.com/Abhishek-B-R/hack-stellar-full-orbit.git
cd hack-stellar-full-orbit
npm install && npm run demo -- --interactive
```

Needs Node.js 22.12 or newer. When the run pauses, open the setup link it prints, click "Set
up passkey" once, then "Approve once". This is the flow to record for the video, and the one thing
that has only been tested with a simulated authenticator: please try it once with your own
Touch ID, Windows Hello or phone.

## 3. Submit on DoraHacks

Rules you agree to by submitting (official rules, last updated 2026-12-09): you are 18 or older,
not in a comprehensively sanctioned country or on a sanctions list, and not an SDF employee or
judge. A winner must pass an ID and sanctions check (Didit) and give a Stellar address and tax form
within 14 days of notice. Only work done between 2026-12-14 and the deadline is scored, and the
repository as it stands at the deadline is what is judged, so do not leave pushes for the last
minutes. Submit well before the countdown ends; late submissions are not accepted.

- [ ] Register on DoraHacks if you have not, then create the BUIDL for "Stellar Hacks: Full Orbit" and paste the description below.
- [ ] Link the public GitHub repo.
- [ ] Attach the video if you record one.
- [ ] Double check the submission shows the testnet contract and transaction links.

### Ready-to-paste submission

**Name:** Stipend

**Tagline:** Team expense control for AI agents: monthly USD budgets, vendor allowlists and
passkey approvals, enforced on Stellar.

**Description:**

A company does not give a new hire the bank login. It gives them a card with a limit, approved
vendors and someone to ask. Stipend does that for AI agents.

The team's USDC sits in one OpenZeppelin smart account that the lead controls with a passkey.
Each agent gets its own key with a monthly budget in US dollars, a per-call cap, a vendor
allowlist and an expiry. Agents pay standard x402 invoices. A policy contract checks every
payment before money moves and prices it in dollars through the Reflector oracle. When a purchase
does not fit, the agent files a request with a reason, and the lead approves that one payment
with a passkey.

What is built and running on Stellar testnet:

- A budget policy for OpenZeppelin's Stellar smart accounts, in Rust: monthly USD budget,
  per-call cap, vendor allowlist, freeze and one-time approvals. An agent's key can authorize a
  USDC transfer that fits, and nothing else.
- Passkey signing in the browser, verified on chain by a WebAuthn verifier contract.
- Real x402 settlement in Circle testnet USDC through a facilitator that runs the official
  scheme.
- An MCP server that gives any MCP-capable agent a way to buy, see its budget and ask for more.
- A team console with budgets, approval requests and a payment log that names the agent behind
  each payment.
- One command, `npm install && npm run demo`, that reproduces every case on testnet with new
  transactions: policy created, paid call, over-budget rejection, blocked vendor, expired policy.

The rejections are real failed transactions with the contract's error code in them. The demo
plays a hijacked agent that skips the client-side check and sends its payment straight to the
network, where the contract refuses it.

Stellar features used: smart accounts with context rules and policies, secp256r1 passkey
verification, x402 with sponsored fees, the Stellar Asset Contract for USDC, the Reflector
oracle, the Stellar DEX.

Honest limits, also in the README: testnet only and not audited; the scripted run uses a software
passkey while the interactive run uses yours; the demo agent is scripted; the two vendors are
ours; the facilitator is self-hosted because the hosted one refuses payments at current testnet
fees.

**Testnet links:** paste the table from the "Proof on testnet" section of the README.

## 4. Optional: two-minute video

Record the terminal and the browser side by side.

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | README top | "You would not give a new hire the bank login. You would give them a card with a limit. Stipend does that for AI agents, on Stellar." |
| 0:15 | Terminal: `npm run demo -- --interactive` | "One command. It creates a team account on testnet, controlled by a passkey, and gives an agent fifty cents a month, forty cents per call, and one approved vendor." |
| 0:35 | Terminal: section 2; open one link | "The agent buys data through an MCP server. Each purchase is a standard x402 payment in USDC, priced in dollars by the Reflector oracle and checked by the contract." |
| 0:55 | Terminal: section 3; open the failed transaction | "A second report would break the monthly budget. Even if the agent is hijacked and sends the payment anyway, it fails on chain." |
| 1:10 | Browser: request, "Set up passkey", "Approve once" | "The agent asks, with a reason. I approve this one payment with my fingerprint." |
| 1:30 | Terminal: paid by one-time approval, then sections 5 and 6 | "It pays exactly once. A vendor off the list is blocked. A key past its date is dead." |
| 1:45 | Browser: agents and payments | "One place to see who spent what, and the ledger to prove it." |
| 1:55 | README table | "Every row in this table is a real testnet transaction, and one command reruns them all." |

## 5. Things you may want to know

- Nothing was submitted anywhere and no accounts were created on any service. All on-chain
  activity used throwaway testnet keys funded by Friendbot; none of them are in the repo.
- Every demo run creates a new team. The agent key of the last run is in `.stipend/demo.json`,
  which is git-ignored.
- **The shared contracts pay rent.** `npm run deploy -- --keep-days 30` extends them with free
  testnet XLM; it was last run when the README table was recorded. If judging runs long, run it
  again. The demo also renews them when less than a day is left.
- If Stellar testnet is reset before judging, the next `npm run demo -- --record` deploys the
  contracts again and rewrites the README table. Commit both changed files.
- If GitHub secret scanning reports a finding in an old commit, it is the public address of
  Circle's testnet USDC contract, not a credential.

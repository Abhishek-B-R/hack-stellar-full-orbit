# Stipend

**Team expense control for AI agents, on Stellar.**

A company does not give a new hire the bank login. It gives them a card with a monthly limit, a
list of approved vendors and someone to ask when a purchase does not fit. Stipend does that for
AI agents. The team's USDC sits in one smart account that the lead controls with a passkey. Each
agent gets its own key with a **monthly budget in US dollars**, a per-call cap, a **vendor
allowlist** and an expiry date. Agents pay ordinary x402 invoices with it. Every payment is
checked by a contract before any money moves and is on the public ledger afterwards. When a
purchase does not fit the budget, the agent asks and the lead approves that single payment with
a **passkey**.

![The team console during a live run: an agent has asked the lead to approve one payment its budget refused, and the request is waiting](docs/console-approval.jpg)

Built for Stellar Hacks: Full Orbit, entirely inside the submission window (the first commit is
from 2026-12-22). Runs on Stellar testnet. One command reruns everything in the table below.

**What is on chain:** the team account (an OpenZeppelin smart account holding the USDC), a budget
policy contract written for this project in Rust, WebAuthn and ed25519 verifier contracts,
Circle testnet USDC transfers settled over x402, and Reflector oracle prices read inside each
payment. **What is off chain:** the MCP server, the paid API, the facilitator and the console,
all started by the demo on localhost.

## Proof on testnet

<!-- evidence:start -->

Recorded on 2026-12-22 by `npm run demo -- --record`.

| Event | What happened | Transaction |
| --- | --- | --- |
| Policy created | The lead's passkey gives `research-agent` $0.50 a month, $0.40 per call, one vendor | [`791124cf...`](https://stellar.expert/explorer/testnet/tx/791124cf1df9b336e8c7788dc68a236dadfbf3b2c77fd465533d12c55cc00bb5) |
| Paid call | x402 payment of 0.002 USDC for `oracle_price`, charged as $0.0019995 at the Reflector price | [`ef78cc81...`](https://stellar.expert/explorer/testnet/tx/ef78cc81c5ec35347041824a75e3842c09313ab3d238f378e780e54c55322534) |
| Over-budget rejection | Second 0.30 USDC payment fails in `__check_auth` with `OverPeriodLimit` (policy error 7) | [`58d707a9...`](https://stellar.expert/explorer/testnet/tx/58d707a9955558a68d209490614b720e246ec948ccbc75016c81df42f16c16d8) |
| Passkey approval | One-time approval for exactly that vendor and amount | [`db4a72e8...`](https://stellar.expert/explorer/testnet/tx/db4a72e889679b5003e656e4ecef972768f823a78d4ceae9c8cc189a137937d3) |
| Approved call | x402 payment of 0.3 USDC that uses the approval up | [`6bab870f...`](https://stellar.expert/explorer/testnet/tx/6bab870f85dc15aae437d85f4b5da007d0b49bf681a2b20680fc2c59e225e135) |
| Blocked vendor | Payment to a vendor off the allowlist fails with `PayeeNotAllowed` (policy error 5) | [`deddcea6...`](https://stellar.expert/explorer/testnet/tx/deddcea612fff4c6e787ca1e5c9cb35ecebd9b8d9dc8dd028300ca7b680f410d) |
| Expired policy | Allowed vendor, budget left, but the key is past its last ledger: smart account error 3002 | [`a2b7a152...`](https://stellar.expert/explorer/testnet/tx/a2b7a152cb852ebd9ec0d4a3d721d7850bdb3d34e7e61ead7c63cf9daa99b62d) |
| Agent frozen | The lead's passkey stops the agent | [`0dbb9df2...`](https://stellar.expert/explorer/testnet/tx/0dbb9df23ca9ca947ecd6ba21b89fd5359f74a6c45681be849a216a83dae5e64) |

| Contract | ID |
| --- | --- |
| Team account (this run) | [`CA6MTQGWQVSIXEHCC4KMJ5ZKCPUNHREUUVM4WOVLGG2P3FD7DUKQ6GTN`](https://stellar.expert/explorer/testnet/contract/CA6MTQGWQVSIXEHCC4KMJ5ZKCPUNHREUUVM4WOVLGG2P3FD7DUKQ6GTN) |
| Budget policy (shared) | [`CDHOADULUG7FGBTQ45I6HDNDAVGKBKNUCS4MTF5N2FPRRLCMKHSVJ33M`](https://stellar.expert/explorer/testnet/contract/CDHOADULUG7FGBTQ45I6HDNDAVGKBKNUCS4MTF5N2FPRRLCMKHSVJ33M) |
| WebAuthn verifier (shared) | [`CDOTEOOGEVGPDJ464GQCTAMVULIESOLUWA73O5K3ONSXTPGFWCO6SZLS`](https://stellar.expert/explorer/testnet/contract/CDOTEOOGEVGPDJ464GQCTAMVULIESOLUWA73O5K3ONSXTPGFWCO6SZLS) |
| Ed25519 verifier (shared) | [`CB47XLZWDQ4UIXKBEHC4RC264JRQMV2YNQ53Y2LLVVI4YGPOFLV2Y6UD`](https://stellar.expert/explorer/testnet/contract/CB47XLZWDQ4UIXKBEHC4RC264JRQMV2YNQ53Y2LLVVI4YGPOFLV2Y6UD) |
| USDC (Circle testnet) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |
| Reflector price oracle | [`CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`](https://stellar.expert/explorer/testnet/contract/CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63) |

<!-- evidence:end -->

The rejections are real failed transactions, not log lines. A well-behaved agent asks first and
never submits a payment that would be refused. For the table the demo plays an agent that has
been hijacked: it skips the check, signs with its valid key and sends the payment straight to
the network, where the contracts refuse it. The demo reads the contract's error code from each
failed transaction and stops with an error if it is not the expected one.

Reproduce all of it with new transactions:

```bash
npm install && npm run demo
```

## Two minutes, without running anything

1. Look at the screenshot above, then open two rows of the table in Stellar Expert: the
   **Over-budget rejection** is a failed transaction with the policy's error code in it, and the
   **Passkey approval** is the lead's signature checked by a WebAuthn verifier contract.
2. Read the rule that does the work: `contracts/stipend-policy/src`. It decides, per payment,
   whether an agent's key may move money.
3. Skim [Unfinished, mocked or simplified](#unfinished-mocked-or-simplified). What is not real is
   listed there, not hidden.

## Who it is for

- **Team leads whose agents buy data, compute or API calls**, and who today choose between
  handing out a funded key and approving every purchase by hand.
- **Finance and platform people** who need a hard limit per agent and an audit trail that does
  not depend on the agent's own logs.
- **API sellers using x402.** Nothing changes for them: the payments are the standard `exact`
  scheme on Stellar.

Limiting what one agent may spend has been done before. Stipend is about the team around it:
one shared account, a budget per agent in dollars instead of token units, a named person who
can say yes to an exception, and a record of who paid whom.

## How it works

```mermaid
sequenceDiagram
    participant A as Agent (MCP client)
    participant M as Stipend MCP server
    participant G as Paid API (x402)
    participant F as Facilitator
    participant T as Team account (OpenZeppelin)
    participant P as Budget policy
    participant R as Reflector oracle
    participant L as Lead (passkey)

    A->>M: call_paid_tool(oracle_price)
    M->>G: GET /v1/oracle/price
    G-->>M: 402 Payment Required, 0.002 USDC
    M->>P: quote, by simulation
    P-->>M: fits the budget
    M->>G: retry with payment signed by the agent's key
    G->>F: verify and settle
    F->>T: USDC transfer
    T->>P: enforce
    P->>R: USDC price in USD
    P-->>T: allowed, budget charged
    G-->>M: data and receipt
    Note over A,L: When the budget says no
    M->>L: approval request, signed by the agent's key
    L->>T: approve one payment, signed by the passkey
    M->>G: pay again, using up the approval
```

- **The account** is an [OpenZeppelin smart account](https://docs.openzeppelin.com/stellar-contracts/accounts/smart-account)
  (`stellar-accounts` 0.8.0). Its first context rule belongs to the lead's passkey. Each agent
  is one more rule: scoped to the USDC contract, signed by the agent's ed25519 key, valid until
  a given ledger, with the budget policy attached.
- **The policy** (`contracts/stipend-policy`) implements OpenZeppelin's `Policy` trait. It lets
  an agent's key authorize exactly one thing: a USDC `transfer` out of the account that fits
  the budget or uses up an approval. Not `approve`, not `burn`, no other contract, no change to
  the account itself.
- **Prices** come from Reflector, inside the payment. If the feed has no price or one older than
  an hour, the budget refuses. Conversions round up, so rounding never favours the agent.
- **Approvals** name one vendor, one exact amount and an expiry of about an hour. The first
  payment that needs the approval consumes it. It does not count against the monthly budget,
  because the lead signed off on it individually.
- **The audit trail** is the ledger. Each payment is a token transfer event, and the console
  names the agent behind it from the budget entry the policy rewrote in that same transaction,
  which only the policy can write. Budgets created, changed, frozen and approved emit events.

| Piece | Where |
| --- | --- |
| Team account, budget policy, ed25519 and WebAuthn verifiers (Rust) | `contracts/` |
| Account client, passkey and session key signing, x402 signer | `src/stipend` |
| Wallet that pays x402 invoices, with a check before signing | `src/agent` |
| MCP server with five tools: list, budget, buy, ask, check | `src/mcp` |
| Paid API with six endpoints serving live oracle and ledger data | `src/gateway` |
| x402 facilitator built on the unmodified `@x402/stellar` scheme | `src/facilitator` |
| Team console: budgets, approvals, payments, passkey signing | `src/console`, `web` |
| One-command demo | `src/demo`, `scripts/demo.ts` |

## How to run

You need Node.js 22.12 or newer and internet access. No Rust, no wallet, no account and no
`.env` file; the compiled contracts are in `artifacts/`.

```bash
git clone https://github.com/Abhishek-B-R/hack-stellar-full-orbit.git
```

```bash
cd hack-stellar-full-orbit
```

```bash
npm install && npm run demo
```

A run takes three to four minutes (about a minute of setup, then eight steps; the terminal
says what it is waiting for), depending on how busy testnet is. It creates throwaway testnet accounts, buys Circle
testnet USDC on the Stellar DEX, deploys a new team account, gives two agents a budget, starts
the facilitator, the paid API and the console on localhost, and walks a scripted agent through
every row of the table above. Then the console stays up at <http://localhost:4020>.

Approve with your own passkey (Touch ID, Windows Hello, a phone or a security key):

```bash
npm run demo -- --interactive
```

When the run pauses it prints a setup link. Open it, click "Set up passkey" once, then "Approve
once". The link carries a one-time code that only your terminal shows, so another program on
your machine, such as an agent, cannot make itself a lead.

Other flags: `--exit` stops when the script is done, `--record` also writes the run's
transactions into the table in this file.

### Use it from your own MCP client

Leave the demo running, take the two values from `.stipend/demo.json`, and register the server
with any MCP client that launches stdio servers:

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

### Checks

```bash
npm test
```

```bash
npm run typecheck && npm run format:check
```

```bash
cargo test
```

The last one needs Rust. Rebuilding the contracts also needs the `wasm32v1-none` target and
`stellar-cli`: `npm run contracts:build`, then `npm run deploy`.

## What testnet taught us

- **Rent decides whether agent payments are practical.** Testnet state is above its target size,
  so storage rent is steep. The OpenZeppelin account extends its own entries when it reads them,
  and the USDC contract does the same with balances. Left alone, that rent landed on a payment:
  one simulated at 62 XLM. Stipend prepays it when the lead adds an agent, and the policy writes
  nothing new and emits nothing while paying. A payment is then charged **0.0062 XLM** (62,080
  stroops), paid by the facilitator.
- **The lead's actions carry the cost instead.** In a recorded run adding an agent for 30 days
  was charged 163 XLM and an approval 13 XLM, in free testnet XLM. Mainnet prices rent
  differently; we have not measured it.
- **Why the facilitator is self-hosted.** The hosted one at x402.org keeps the scheme's default
  ceiling of 50,000 stroops per settlement. It refused our payments with a fee error, and at
  these prices a payment from a plain keypair account is over the ceiling too. Ours runs the
  same `@x402/stellar` code with the ceiling at 500,000, and settles real USDC on chain.

## Unfinished, mocked or simplified

- **Testnet only, not audited.** Do not use it with real funds.
- **In the scripted run the passkey is software.** It is a P-256 key held by the demo process
  that produces real WebAuthn assertions, checked by the same verifier contract. With
  `--interactive` you approve with a passkey on your own device.
- **Enrolling your browser is a demo shortcut.** The run's software passkey vouches for the
  browser that opens the setup link, once. A real deployment would start from the lead's own
  device.
- **The agent is scripted.** It is a real MCP client talking to the real MCP server, but no
  language model is involved.
- **The vendors are ours.** "Orbit Data" and "Ledger Lens" are two throwaway accounts behind one
  local server. Their data is live (Reflector, Horizon, network settings).
- **Approval requests wait off chain**, in a file next to the console. The approval itself is on
  chain.
- **The console is local and has no user accounts.** It listens on localhost only.
- **Budgets cannot be edited in the console**, only created, frozen and removed. The contract and
  the client library support changing them.
- **A month is 30 days of ledgers** counted from the first payment of the period, not a calendar
  month. As with any fixed window, spending late in one period and early in the next can add up
  to two budgets within a few days.
- **The oracle is trusted.** If Reflector reported a price far too low, an agent could spend more
  USDC than its dollar budget is worth. There is no second price source.
- **Storage needs renewing.** The demo tops up the shared contracts when they are about to
  expire. A testnet reset removes everything; the demo then deploys the contracts again, which
  takes longer.

## License

MIT, see [LICENSE](LICENSE).

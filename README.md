# Stipend

**Team expense control for AI agents, on Stellar.**

A company does not give a new hire the bank login. It gives them a card with a monthly limit, a
list of approved vendors and someone to ask when a purchase does not fit. Stipend does that for
AI agents. The team's USDC sits in one smart account that the lead controls with a passkey. Each
agent gets its own key with a **monthly budget in US dollars**, a per-call cap, a **vendor
allowlist** and an expiry date. Agents pay ordinary x402 invoices with it. Every payment is
checked by a contract before any money moves and is on the public ledger afterwards. When a
purchase does not fit the budget, the agent asks and the lead approves that single payment with
a **passkey**. The payment log then shows, from the ledger itself, which payments the budget paid
and which ones the lead approved.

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

Recorded on 2026-12-24 by `npm run demo -- --record`.

| Event | What happened | Transaction |
| --- | --- | --- |
| Policy created | The lead's passkey gives `research-agent` $0.50 a month, $0.40 per call, one vendor | [`3ec6ab02...`](https://stellar.expert/explorer/testnet/tx/3ec6ab02531ad3b241ffcefc066f9cd4ece657a249109a99017d36c342926f1a) |
| Paid call | x402 payment of 0.002 USDC for `oracle_price`, charged as $0.0019995 at the Reflector price | [`79d040a2...`](https://stellar.expert/explorer/testnet/tx/79d040a284d9b8d100a4ed6a7cc837927843837e61cb46f534c604313fdae17c) |
| Over-budget rejection | Second 0.30 USDC payment fails in `__check_auth` with `OverPeriodLimit` (policy error 7) | [`9c552054...`](https://stellar.expert/explorer/testnet/tx/9c55205418195096f9584ddce11990c068d8b77732e685ba605d17bf462b50bc) |
| Passkey approval | One-time approval for exactly that vendor and amount | [`b1f8a2ff...`](https://stellar.expert/explorer/testnet/tx/b1f8a2ffea75fefc9f8cc48ccd19b9bac57d593d171f91a5193637bc82fb930f) |
| Approved call | x402 payment of 0.3 USDC that uses the approval up | [`d1dab8a3...`](https://stellar.expert/explorer/testnet/tx/d1dab8a3b35204c0fd59f6574d9912561290dd614be5d49119bf354eea40c2eb) |
| Blocked vendor | Payment to a vendor off the allowlist fails with `PayeeNotAllowed` (policy error 5) | [`31a1c832...`](https://stellar.expert/explorer/testnet/tx/31a1c8325f6962f9c50cef08e8488871fecdfba8e4b8b628f867e6699bc53ace) |
| Expired policy | Allowed vendor, budget left, but the key is past its last ledger: smart account error 3002 | [`02abd971...`](https://stellar.expert/explorer/testnet/tx/02abd971a0d4927ea5ac3b1934ca3de017e4402d61fba8e6d9bc2d292bd841b5) |
| Agent frozen | The lead's passkey stops the agent | [`4b1b95e5...`](https://stellar.expert/explorer/testnet/tx/4b1b95e5c228e3291969aec17c4a39513c222e90c6f783dcbcc0f3b580b735c6) |
| Budget raised | The lead's passkey raises the monthly budget to $1.00; what was spent still counts | [`a7c96b2c...`](https://stellar.expert/explorer/testnet/tx/a7c96b2cf473011de290bfcc9f76443b4f48d003dc75e82761019842d71bb17b) |

| Contract | ID |
| --- | --- |
| Team account (this run) | [`CB4RHQTE6PWSFD4SFHMWWGR7JBM7AO7TTMN46OWXNQJXSA3WXUWUCEYW`](https://stellar.expert/explorer/testnet/contract/CB4RHQTE6PWSFD4SFHMWWGR7JBM7AO7TTMN46OWXNQJXSA3WXUWUCEYW) |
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

After the run the console shows every payment with the agent behind it and what covered it,
both read from the ledger, not from the demo's own logs:

![The console's payment log after a run: four payments charged to the budget with their dollar value, one covered by the lead's approval](docs/console-payments.jpg)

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
- **The audit trail** is the ledger. Each payment is a token transfer event. The console reads
  the agent's budget entry before and after that same transaction, an entry only the policy can
  write, and shows who paid and how: **charged to the budget**, with the dollar amount, or
  **covered by a lead approval**. Budgets created, changed, frozen and approved emit events.
- **Budgets change without starting over.** The lead edits an agent's limits and vendors in the
  console with the passkey. What was already spent this month still counts, so lowering and
  raising a limit cannot hand out a fresh budget.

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

A run takes two to four minutes (about a minute of setup, then nine steps; the terminal says
what it is waiting for), depending on how busy testnet is. It creates throwaway testnet accounts, buys Circle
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

- **Rent decides whether agent payments are practical.** The OpenZeppelin account extends its
  own entries when it reads them, and the USDC contract does the same with balances. Left alone,
  that rent lands on whichever payment happens to touch an entry first. Stipend prepays it when
  the lead adds an agent, and the policy writes nothing new and emits nothing while paying, so a
  payment costs only its own execution, paid by the facilitator.
- **The price of rent moves, so the lead's actions carry it.** Testnet rent fell by more than a
  hundred times between our first recorded run and the current one. These are the fees the
  ledger charged, in free testnet XLM; mainnet prices rent differently and we have not measured
  it.

  | Action | 2026-12-22 | 2026-12-24 |
  | --- | --- | --- |
  | Add an agent: budget, then storage prepaid for 30 days | 394.6 XLM ([`791124cf...`](https://stellar.expert/explorer/testnet/tx/791124cf1df9b336e8c7788dc68a236dadfbf3b2c77fd465533d12c55cc00bb5), [`dcf1fba1...`](https://stellar.expert/explorer/testnet/tx/dcf1fba1f8d648a10398f33ded34293609d43d07f14d029a5373026aaf505229)) | 0.163 XLM ([`3ec6ab02...`](https://stellar.expert/explorer/testnet/tx/3ec6ab02531ad3b241ffcefc066f9cd4ece657a249109a99017d36c342926f1a), [`20512274...`](https://stellar.expert/explorer/testnet/tx/20512274d5fbd8e7d7a95a6507198321991694cacc2faf483df947480e89c501)) |
  | One approval by the lead | 14.2 XLM ([`db4a72e8...`](https://stellar.expert/explorer/testnet/tx/db4a72e889679b5003e656e4ecef972768f823a78d4ceae9c8cc189a137937d3)) | 0.026 XLM ([`b1f8a2ff...`](https://stellar.expert/explorer/testnet/tx/b1f8a2ffea75fefc9f8cc48ccd19b9bac57d593d171f91a5193637bc82fb930f)) |
  | One x402 payment by an agent | 66,301 stroops ([`ef78cc81...`](https://stellar.expert/explorer/testnet/tx/ef78cc81c5ec35347041824a75e3842c09313ab3d238f378e780e54c55322534)) | 14,276 stroops ([`79d040a2...`](https://stellar.expert/explorer/testnet/tx/79d040a284d9b8d100a4ed6a7cc837927843837e61cb46f534c604313fdae17c)) |

- **Why the facilitator is self-hosted.** The hosted one at x402.org keeps the scheme's default
  ceiling of 50,000 stroops per settlement. On 22 December our payments were above it and it
  refused them with a fee error. At current prices they are well below it, but the demo should
  not stop working the next time rent goes up, nor depend on an outside service. Ours runs the
  same `@x402/stellar` code with the ceiling at 500,000, and settles real USDC on chain.

## From testnet to a real team

Nothing below is built yet. It is the order we would do it in, each step closing one of the
limits listed in the next section.

1. **Audit the policy.** It is about 900 lines of Rust and decides every payment, so it comes
   first. Then deploy it once on mainnet; any team's OpenZeppelin account can attach it, the
   way the demo's team account does.
2. **A second price source.** Take the lower of two oracles' USDC prices, or refuse when they
   disagree, so one bad feed cannot inflate a budget.
3. **Measure mainnet fees.** Run the same nine steps on mainnet with a few dollars and publish
   the fee per payment and per agent next to the testnet numbers above.
4. **The lead's own device from the start.** Deploy the team account with the lead's passkey
   instead of enrolling a browser through the demo's software key.
5. **A hosted console** with sign-in for leads and finance, holding the approval inbox. This is
   where a team would pay: the contracts stay public and free to use, and sellers keep plain
   x402.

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

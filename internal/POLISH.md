# Polish log

Notes for the owner. Judges do not need this folder.

## 2026-12-24: second-pass judge review

Criteria as published for Stellar Hacks: Full Orbit (DoraHacks listing, mirrored by Lumen Loop and
DevGrants Daily; the DoraHacks pages refuse automated reads, so they were not opened directly):
working product 30, innovation 25, market fit 25, code quality 20. Deadline 2026-12-29 20:00 UTC,
which is **2026-12-30 01:30 IST**. No rule change found compared with `OWNER-TODO.md`.

### Scores before this pass, as a strict judge

| Criterion | Score | Why |
| --- | --- | --- |
| Working product (30) | 24 | One command runs on testnet from a fresh clone (verified today: 1m 54s, all eight steps, every expected error code). Real failed transactions as evidence. Docked for: a lead cannot change a budget in the console, only create, freeze and remove it; there is no hosted demo, so a judge who does not run it sees two screenshots and a table. |
| Innovation (25) | 18 | A policy for OpenZeppelin smart accounts that prices each payment in USD through Reflector inside `__check_auth`, plus passkey one-off approvals and x402 over MCP. Spend caps for one agent exist already; the team angle is the new part, but the console did not show it: the payments table listed two identical 0.3 USDC rows with no way to tell the budgeted one from the approved one. |
| Market fit (25) | 16 | Clear buyer (team leads, finance) and zero change for x402 sellers. Docked for: no answer to "what does this cost a team" beyond testnet rent numbers, and the audit trail, the thing finance would buy it for, only said who paid, not under which authority. |
| Code quality (20) | 17 | Strict TypeScript, zod at every boundary, 143 TS tests and 44 Rust tests, CI with clippy `-D warnings`, honest limits section. Docked for: `setParamsCall` existed in the client with no caller and no test. |
| **Total** | **75** | |

### Three biggest weaknesses

1. **The audit trail did not say how a payment was authorized.** The README sells "a named person
   who can say yes to an exception" and "a record of who paid whom", but the console's payment log
   could not tell a budget payment from one the lead approved, nor what it cost in dollars.
2. **Budgets could not be edited.** The README listed it as a limitation. A team expense tool where
   the lead has to delete an agent to raise its limit is not credible to a finance reviewer.
3. **Judges who do not run it see little of the flow.** The demo showed no budget change, and the
   README did not say what a lead does when the budget is simply too small.

### What was done

1. The console now reads, for each payment, the agent's budget entry before and after the
   transaction from the ledger metadata, and shows **Covered by: Budget $0.0019997** or **Lead
   approval**. Only the policy can write that entry, so the label is proof, not a log line. A
   payment with an inconsistent change (two payments at once, both counters moved, an approval
   amount that does not match the transfer) is left unexplained instead of guessed. Tested
   against two real testnet transactions, one per route, plus edge cases.
2. **Edit budget** in the console: monthly limit, per-call limit and vendors, signed with the
   passkey, through the policy's `set_params`, which keeps what was already spent. Pricing and
   period length are carried over, never reset. Tested for validation, unknown agents and the
   lead's own rule.
3. The scripted demo gained step 8: the lead raises the budget with the passkey and the brief the
   budget refused in step 3 now goes through on the budget. It is a new row, **Budget raised**,
   in the README table.

Also: the budget tile no longer prints the same dollar amount twice, and the payment tile says
how many payments the lead approved one by one.

### Scores after this pass

| Criterion | Before | After |
| --- | --- | --- |
| Working product (30) | 24 | 26 |
| Innovation (25) | 18 | 19 |
| Market fit (25) | 16 | 17 |
| Code quality (20) | 17 | 18 |
| **Total** | **75** | **80** |

Still weak: no hosted demo and no video yet (the owner records it); mainnet cost per payment and
per agent is not measured; the oracle is a single trusted source.

## 2026-12-24: final-readiness pass, three strict judges

Criteria unchanged: working product 30, innovation 25, market fit 25, code quality 20. Judges
build and run submissions and check on-chain references, so each judge below cloned the repo,
ran the demo and clicked links.

- **Judge A, builder.** Runs `npm install && npm run demo` and opens the table links.
- **Judge B, product.** Reads the README as a buyer and checks the numbers against the ledger.
- **Judge C, security and code.** Reads the contract and the boundaries, looks at CI.

### Before this pass

| Criterion | A | B | C | Why points were lost |
| --- | --- | --- | --- | --- |
| Working product (30) | 26 | 25 | 26 | Runs from a fresh clone in about two minutes with every expected error code. No hosted demo and no video. |
| Innovation (25) | 19 | 18 | 19 | USD budgets priced in `__check_auth`, passkey one-offs, x402 over MCP. Single-agent spend caps exist already. |
| Market fit (25) | 16 | 15 | 16 | B opened the "163 XLM to add an agent" and "0.0062 XLM per payment" claims on Stellar Expert and found 0.163 XLM and 0.0014 XLM. The README also said the hosted facilitator refuses payments at current fees, which is no longer true. Numbers a judge can disprove cost more than missing numbers. |
| Code quality (20) | 17 | 17 | 15 | C saw a red cross on the last CI run and no run since 22 December. The MCP server took the seller's catalog with a bare type cast. |
| **Total** | **78** | **75** | **76** | Mean **76.3** |

### What was done

1. README "What testnet taught us" rewritten: a table of fees the ledger charged on both dates,
   with transaction links, and an honest reason for the self-hosted facilitator.
2. The seller's catalog is validated before use; the approval replay check holds under
   concurrent requests. Both with tests that fail without the fix.
3. CI can be started by hand. The red cross itself is a billing setting only the owner can fix;
   it is the owner's first step in OWNER-TODO.
4. IDEA.md scope list brought up to the nine steps the demo runs.

### After this pass

| Criterion | A | B | C |
| --- | --- | --- | --- |
| Working product (30) | 26 | 25 | 26 |
| Innovation (25) | 19 | 18 | 19 |
| Market fit (25) | 17 | 17 | 17 |
| Code quality (20) | 18 | 17 | 16 |
| **Total** | **80** | **77** | **78** |

Mean **78.3**. With CI green again C gives code quality 18 (mean about 79). With a video A and B
give working product one more point each (mean about 80). Still weak: no hosted demo, mainnet
cost not measured, the oracle is a single trusted source.

## 2026-12-25: independent judge review, fresh eyes

Rules re-checked today (Lumen Loop and DevGrants Daily; both DoraHacks pages still refuse
automated reads with HTTP 405). No change: closes 2026-12-29 20:00 UTC (**2026-12-30 01:30 IST**),
open worldwide except comprehensively sanctioned places, 18 or older, no entry fee mentioned,
judged on working product 30, innovation 25, market fit 25, code quality 20. A solo adult in
India is eligible. `internal/BRIEF.md` does not exist in this repo; the house rules were taken
from the task itself.

### What a judge did

- Fresh install with `npm ci`, then `npm test` (153 passed), `npm run typecheck`,
  `npm run format:check`, `cargo test` (44 passed), `cargo fmt --check` and
  `cargo clippy --all-targets -- -D warnings`: all clean.
- `npm run demo -- --exit` on live testnet exactly as the README says: **finished in 2m 4s**, all
  nine steps, error codes 7, 5 and 3002 as expected.
- Every transaction linked in the README looked up on Horizon: all exist, the three rejections
  are failed transactions, and the fee table was checked against `fee_charged`.
- Read the policy contract (`lib.rs`, `rules.rs`) for authorization, rounding, period and
  approval logic. No defect found: transfer is the only allowed call, the agent's signers must
  all sign, conversions round up, approvals need an exact amount and expire, frozen blocks
  both routes, `set_params` keeps what was spent.
- GitHub: the repo is public, the last CI runs (22 December) are red and nothing has run since,
  the description still says "x402 style" and there are no topics.

### Points lost, before this pass

| Criterion | Score | Points lost for |
| --- | --- | --- |
| Working product (30) | 26 | No hosted demo and no video, so a judge who does not run it sees two screenshots. The console exists only on localhost. |
| Innovation (25) | 19 | Single-agent spend caps exist already, including in earlier Stellar hackathons; the team layer (shared account, USD budgets, passkey one-offs) is the new part. |
| Market fit (25) | 17 | The README's per-payment fee for 24 December said 14,282 stroops, but the linked transaction was charged 14,276 (14,282 is the approved call). A product judge who checks one number and finds it wrong discounts the rest. No word on how this becomes something a team uses or pays for. |
| Code quality (20) | 16 | Red CI history and no run on the current commit (owner's billing). `src/console/app.ts` and `web/main.tsx` are close to 900 lines each. The approval cards used a decorative left-side accent stripe, which the house rules forbid and which reads as template styling. |
| **Total** | **78** | |

### What was fixed

1. README fee table: 14,282 corrected to **14,276 stroops**, the fee the linked transaction paid.
2. Approval card: the left-side accent stripe is gone. A waiting request keeps its full outline
   and ring; settled ones are told apart by their status pill, which was already there.
3. `docs/console-approval.jpg` retaken from a live `--interactive` run today with a genuine
   pending request (2x, dark scheme). It shows that run's team account, not the one in the
   README table; both are real testnet accounts.
4. README gained **From testnet to a real team**: audit, second price source, mainnet fee
   measurement, the lead's own device, a hosted console as the paid part. Marked as not built.

Tests, typecheck and format pass after the changes.

### After this pass

| Criterion | Before | After |
| --- | --- | --- |
| Working product (30) | 26 | 26 |
| Innovation (25) | 19 | 19 |
| Market fit (25) | 17 | 18 |
| Code quality (20) | 16 | 17 |
| **Total** | **78** | **80** |

With CI green the code quality score goes to 18, and a video adds about one point to working
product, so about 82 is in reach with only owner steps left. Still weak: no hosted demo, mainnet
cost unmeasured, one oracle, two large UI and server files (not split this close to the
deadline, as a refactor risks the working demo for little gain).

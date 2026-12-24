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

# Stipend

Team expense control for AI agents, on Stellar.

## The problem

Agents are starting to buy things: API calls, data, compute. x402 makes the payment easy. What is
missing is everything a company puts around a payment: a budget someone agreed to, a list of
vendors, a person to ask, and records that hold up later.

Without that, a team lead has two choices. Hand each agent a funded key and hope, or approve
every purchase by hand and lose the point of having agents.

## The idea

Treat agents like staff with an expense card.

- The team's USDC sits in one smart account. The lead controls it with a passkey.
- Each agent gets its own key with a monthly budget in US dollars, a per-call cap, a vendor
  allowlist and an expiry.
- Agents pay standard x402 invoices. A contract checks each payment before money moves.
- A purchase outside the budget becomes a request. The lead approves that one payment with a
  passkey, or does not.
- Every payment, approval and rejected attempt can be looked up on the ledger.

## Who it is for

- Leads of small teams running several agents that call paid APIs and MCP tools.
- Finance and platform people who need hard limits and an audit trail per agent.
- API sellers on x402, who get paying customers without changing anything.

## Why it is different

Pay-per-call MCP gateways and spend limits for a single agent exist, also from earlier Stellar
hackathons. Stipend starts one level up, at the team:

1. **Budgets in dollars.** People plan in USD. The policy prices each payment through the
   Reflector oracle inside the payment itself, and refuses when it has no fresh price.
2. **Exceptions are part of the design.** A refusal turns into a request with a reason. One
   passkey touch allows exactly that vendor and amount, once.
3. **Built on a shared standard.** The account is OpenZeppelin's smart account and the budget is
   a policy for it, so any team already using those accounts could attach it.
4. **It works with unmodified x402.** Same `exact` scheme, same official packages. Making that
   true took care with events, storage and rent; the README has the numbers.

## Scope for the hackathon

Built and run end to end on Stellar testnet:

- Budget policy contract, team account and signature verifiers in Rust, with tests.
- TypeScript client with session key and passkey signing.
- MCP server, paid API and x402 facilitator settling Circle testnet USDC.
- Team console where the lead signs with a browser passkey.
- `npm run demo`: one command that reproduces policy created, paid call, over-budget rejection,
  passkey approval, blocked vendor, expired policy, frozen agent and raised budget as new testnet
  transactions.

Not in scope: mainnet, a hosted service with user accounts, and a language model. The demo agent
is scripted so that every run shows the same thing and needs no API keys.

# Submission: final text for the DoraHacks BUIDL form

Final as of 2026-12-25. Copy each block as it is. Paragraphs are on one line each so that they
paste cleanly into a plain text box as well as a markdown one. Character counts include spaces.

DoraHacks refuses automated reads, so nobody could see the form's own limits. Every field
below is short enough for a typical BUIDL form; if a box shows a smaller limit, use the
fallback given for that field.

## BUIDL name (7 characters)

```text
Stipend
```

## Tagline / vision (118 characters)

```text
Team expense control for AI agents: monthly USD budgets, vendor allowlists and passkey approvals, enforced on Stellar.
```

Fallback if the box allows only 80 characters (67):

```text
Team expense control for AI agents: USD budgets enforced on Stellar
```

## Hackathon and track

Stellar Hacks: Full Orbit. The event has no required track; pick the only one offered.

## GitHub repository

```text
https://github.com/Abhishek-B-R/hack-stellar-full-orbit
```

Opens without a login (checked 2026-12-25, public, HTTP 200).

## Project website or demo link

Leave empty, or use the repository link above. There is no hosted demo; the README says how to
run it in one command.

## Demo video

Optional under the rules. If you recorded it (script in `OWNER-TODO.md`, step 4), paste the
unlisted YouTube link and open it once in a private window to check it plays without a login.
If not, leave the field empty.

## Description (3,982 characters, testnet links included)

Paste everything between the two lines.

---

A company does not give a new hire the bank login. It gives them a card with a limit, approved vendors and someone to ask. Stipend does that for AI agents.

The team's USDC sits in one OpenZeppelin smart account that the lead controls with a passkey. Each agent gets its own key with a monthly budget in US dollars, a per-call cap, a vendor allowlist and an expiry. Agents pay standard x402 invoices. A policy contract checks every payment before money moves and prices it in dollars through the Reflector oracle. When a purchase does not fit, the agent files a request with a reason, and the lead approves that one payment with a passkey, or raises the budget.

What is built and running on Stellar testnet:

- A budget policy for OpenZeppelin's Stellar smart accounts, in Rust: monthly USD budget, per-call cap, vendor allowlist, freeze, budget changes that keep what was spent, and one-time approvals. An agent's key can authorize a USDC transfer that fits, and nothing else.
- Passkey signing in the browser, verified on chain by a WebAuthn verifier contract.
- Real x402 settlement in Circle testnet USDC through a facilitator that runs the official scheme.
- An MCP server that gives any MCP-capable agent a way to buy, see its budget and ask for more.
- A team console with budgets, approval requests and a payment log that shows, from the ledger, which agent paid and whether the budget or the lead's approval covered it.
- One command, `npm install && npm run demo`, that reproduces every case on testnet with new transactions: policy created, paid call, over-budget rejection, passkey approval, blocked vendor, expired policy, frozen agent, raised budget.

The rejections are real failed transactions with the contract's error code in them. The demo plays a hijacked agent that skips the client-side check and sends its payment straight to the network, where the contract refuses it.

Stellar features used: smart accounts with context rules and policies, secp256r1 passkey verification, x402 with sponsored fees, the Stellar Asset Contract for USDC, the Reflector oracle, the Stellar DEX.

Proof on testnet (each link opens on Stellar Expert without a login):

- Policy created: https://stellar.expert/explorer/testnet/tx/3ec6ab02531ad3b241ffcefc066f9cd4ece657a249109a99017d36c342926f1a
- Paid call: https://stellar.expert/explorer/testnet/tx/79d040a284d9b8d100a4ed6a7cc837927843837e61cb46f534c604313fdae17c
- Over-budget rejection (policy error 7): https://stellar.expert/explorer/testnet/tx/9c55205418195096f9584ddce11990c068d8b77732e685ba605d17bf462b50bc
- Passkey approval: https://stellar.expert/explorer/testnet/tx/b1f8a2ffea75fefc9f8cc48ccd19b9bac57d593d171f91a5193637bc82fb930f
- Approved call: https://stellar.expert/explorer/testnet/tx/d1dab8a3b35204c0fd59f6574d9912561290dd614be5d49119bf354eea40c2eb
- Blocked vendor (policy error 5): https://stellar.expert/explorer/testnet/tx/31a1c8325f6962f9c50cef08e8488871fecdfba8e4b8b628f867e6699bc53ace
- Expired policy (smart account error 3002): https://stellar.expert/explorer/testnet/tx/02abd971a0d4927ea5ac3b1934ca3de017e4402d61fba8e6d9bc2d292bd841b5
- Agent frozen: https://stellar.expert/explorer/testnet/tx/4b1b95e5c228e3291969aec17c4a39513c222e90c6f783dcbcc0f3b580b735c6
- Budget raised: https://stellar.expert/explorer/testnet/tx/a7c96b2cf473011de290bfcc9f76443b4f48d003dc75e82761019842d71bb17b
- Budget policy contract: https://stellar.expert/explorer/testnet/contract/CDHOADULUG7FGBTQ45I6HDNDAVGKBKNUCS4MTF5N2FPRRLCMKHSVJ33M
- Team account of that run: https://stellar.expert/explorer/testnet/contract/CB4RHQTE6PWSFD4SFHMWWGR7JBM7AO7TTMN46OWXNQJXSA3WXUWUCEYW

Honest limits, also in the README: testnet only and not audited; the scripted run uses a software passkey while the interactive run uses a passkey on your own device; the demo agent is scripted; the two vendors are ours; the facilitator is self-hosted because the hosted one refused our payments when testnet rent was high, and rent can rise again.

---

If the description box is limited to 2,000 characters, paste a shorter version (1,468
characters): the first two paragraphs, then the line "Proof on testnet (more in the README
table):" with only the Over-budget rejection, Passkey approval and Budget policy contract links,
then the "Honest limits" paragraph.

## Before you press submit

- The links above are the same ones as the README table. If you rerun `npm run demo -- --record`
  (only needed after a testnet reset), the table changes: copy the new links from the README.
- By submitting you confirm you are 18 or older, not in a comprehensively sanctioned place or on
  a sanctions list, and not an SDF employee or judge.

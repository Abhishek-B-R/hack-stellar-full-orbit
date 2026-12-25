# Owner to-do

**Deadline: 2026-12-30 01:30 IST** (2026-12-29 20:00 UTC). The DoraHacks countdown is the
official clock. Late submissions are not accepted.

## Changes found on 2026-12-25 (independent judge review)

1. **Still open, and you are still eligible.** Deadline unchanged at 2026-12-29 20:00 UTC
   (2026-12-30 01:30 IST). Open worldwide except comprehensively sanctioned places, 18 or older,
   no entry fee mentioned. DoraHacks still refuses automated reads, so open its Detail and Rules
   tabs yourself once (step at 18:30 in `internal/SUBMIT-DAY.md`).
2. **CI has still not run since 22 December.** This is your step for today, 2026-12-25, by
   22:00 IST: fix the GitHub billing setting, then Actions, CI, "Run workflow" on `main`. Every
   check passes locally today (153 TypeScript tests, 44 Rust tests, typecheck, format, clippy).
3. **The repository description still says "x402 style" and has no topics.** It is real x402,
   so "style" undersells it. Use the text in step 2 below.
4. **Recommended: delete `internal/` before you submit.** `internal/POLISH.md` holds our own
   judge-style scores. A judge who opens it may read it as self-grading. The command is under
   "Decide about `internal/`"; keep a copy of `SUBMIT-DAY.md` first.
5. Fixed in this pass: one wrong fee figure in the README (14,282 is now 14,276 stroops, what
   the linked transaction paid), the approval card's left-side accent stripe, a fresh approval
   screenshot, and a short "From testnet to a real team" section. The demo ran clean today on
   testnet in 2m 4s.

## Changes found on 2026-12-24 (final-readiness pass)

1. **The repository is already public.** GitHub reports it as public today. Step 2 below is now
   only description and topics. Everything in `internal/`, these notes included, can be read by
   anyone right now (see "Decide about `internal/`" below).
2. **CI is red and has not run since 22 December.** The last two runs on GitHub show a red cross.
   GitHub did not start the jobs: "recent account payments have failed or your spending limit
   needs to be increased. Please check the 'Billing & plans' section in your settings". The code
   itself passes every check locally (153 TypeScript tests, 44 Rust tests, typecheck, format).
   Fix the billing setting, then Actions, CI, "Run workflow" on `main` (a manual trigger was
   added for this). A judge who opens the repo sees the red cross first.
3. **Testnet fees fell more than a hundred times since 22 December.** The README quoted 163 XLM
   to add an agent and 0.0062 XLM per payment; today it is 0.163 XLM and 0.0014 XLM. The README
   now shows both dates with transaction links, and no longer says the hosted x402 facilitator
   refuses payments "at current fees" (it would not today). The submission text below is fixed.
4. **A demo video is optional.** A news write-up of the official timeline says so in as many
   words; no maximum length is published anywhere. The two-minute script below stays.
5. **Rules otherwise unchanged.** DoraHacks still blocks automated reads (a human check page), so
   this was read from Lumen Loop, DevGrants Daily (checked against the organizer's page on
   24 December) and a 14 December news write-up. New details: winners get at most one prize per
   project, XLM is paid at the market rate on the payment day, and unclaimed places are not
   awarded if fewer than ten projects are eligible. **Open the DoraHacks Detail and Rules tabs
   yourself once** and check four things nobody could read for you: the SDF employee and judge
   exclusion, any rule about disclosing tools used, any change to the deadline, and the exact
   BUIDL form fields.

### Decide about `internal/`

The folder holds these notes and the scoring and bug-hunt logs. Judges do not need it. Because
the repo is public it is visible now, and deleting the folder does not remove it from the git
history. If you prefer judges not to see it, delete the folder in one commit before you submit:

```bash
git rm -r internal && git commit -m "Remove owner notes" && git push
```

Keep `internal/SUBMIT-DAY.md` somewhere on your own machine first.

## Contest rules, re-checked 2026-12-24

No change found. DoraHacks itself refuses automated reads, so this was checked against the
Lumen Loop event page and the DevGrants Daily listing ("checked against the organizer's page 24
December 2026"):

- Submissions close 2026-12-29 20:00 UTC = **2026-12-30 01:30 IST**. Opened 2026-12-14 16:00 UTC.
  Only work done in that window counts; the first commit here is from 2026-12-22.
- Judging: working product 30, innovation 25, market fit 25, code quality 20.
- Needed: a public repo (GitHub, GitLab or Bitbucket) with a README and run instructions, and a
  testnet or mainnet deployment judges can verify (contract IDs or transaction hashes). Judges
  build and run submissions. A video is optional.
- Prizes: $10,000 in XLM over ten places (1st $3,000). Winners pass a Didit ID check and send a
  W-9 or W-8BEN within 14 days.
- Please glance at the DoraHacks page once yourself in case anything changed there.

## Your steps

Everything else is done and was verified from a fresh clone on 2026-12-24 (demo: 2m 7s, all
nine steps, every expected error code). The exact submit-day steps are in `internal/SUBMIT-DAY.md`.

| By (IST) | Step |
| --- | --- |
| 2026-12-25 22:00 | Fix GitHub billing, then run CI by hand (change 2 above) until it is green. |
| 2026-12-26 22:00 | Try the passkey flow once with your own device (below). It has only been run with a browser's virtual authenticator. |
| 2026-12-27 22:00 | Record the two-minute video (script below) and upload it unlisted. Optional, but it helps judges who do not run the demo. |
| 2026-12-28 19:00 | Submit, following `internal/SUBMIT-DAY.md` step by step. |
| 2026-12-29 20:00 | Last safe moment to change anything. Do not push in the final hours. |
| 2026-12-30 01:30 | Hard deadline. |

### 1. Try the passkey flow (about 5 minutes)

```bash
git clone https://github.com/Abhishek-B-R/hack-stellar-full-orbit.git
cd hack-stellar-full-orbit
npm install && npm run demo -- --interactive
```

Needs Node.js 22.12 or newer. When the run pauses, open the setup link it prints, click "Set up
passkey" once, then "Approve once". If your device says it cannot create the passkey, use a
phone or a security key: the account only verifies P-256 (ES256) passkeys.

### 2. Repository description and topics

- The repository is public already. On its main page, the gear next to "About".
- Description: "Team expense control for AI agents: USD budgets, vendor allowlists and passkey
  approvals, enforced on Stellar." Topics: `stellar`, `soroban`, `x402`, `mcp`,
  `smart-accounts`, `passkeys`, `ai-agents`.
- Open the README on github.com once: the diagram, both screenshots and the Stellar Expert links
  should render.

### 3. Submit on DoraHacks

By submitting you confirm: 18 or older, not in a comprehensively sanctioned country or on a
sanctions list, not an SDF employee or judge.

- Create the BUIDL for "Stellar Hacks: Full Orbit", paste the text below, link the public repo,
  attach the video.
- Check that the submission shows the testnet transaction links.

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
with a passkey, or raises the budget.

What is built and running on Stellar testnet:

- A budget policy for OpenZeppelin's Stellar smart accounts, in Rust: monthly USD budget,
  per-call cap, vendor allowlist, freeze, budget changes that keep what was spent, and one-time
  approvals. An agent's key can authorize a USDC transfer that fits, and nothing else.
- Passkey signing in the browser, verified on chain by a WebAuthn verifier contract.
- Real x402 settlement in Circle testnet USDC through a facilitator that runs the official
  scheme.
- An MCP server that gives any MCP-capable agent a way to buy, see its budget and ask for more.
- A team console with budgets, approval requests and a payment log that shows, from the ledger,
  which agent paid and whether the budget or the lead's approval covered it.
- One command, `npm install && npm run demo`, that reproduces every case on testnet with new
  transactions: policy created, paid call, over-budget rejection, passkey approval, blocked
  vendor, expired policy, frozen agent, raised budget.

The rejections are real failed transactions with the contract's error code in them. The demo
plays a hijacked agent that skips the client-side check and sends its payment straight to the
network, where the contract refuses it.

Stellar features used: smart accounts with context rules and policies, secp256r1 passkey
verification, x402 with sponsored fees, the Stellar Asset Contract for USDC, the Reflector
oracle, the Stellar DEX.

Honest limits, also in the README: testnet only and not audited; the scripted run uses a software
passkey while the interactive run uses yours; the demo agent is scripted; the two vendors are
ours; the facilitator is self-hosted because the hosted one refused our payments when testnet rent
was high, and rent can rise again.

**Testnet links:** paste the table from the "Proof on testnet" section of the README.

### 4. Two-minute video

Record the terminal and the browser side by side, running `npm run demo -- --interactive`.

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | README top | "You would not give a new hire the bank login. You would give them a card with a limit. Stipend does that for AI agents, on Stellar." |
| 0:15 | Terminal: the run starting | "One command. It creates a team account on testnet, controlled by a passkey, and gives an agent fifty cents a month, forty cents per call, and one approved vendor." |
| 0:30 | Terminal: step 2; open one link | "The agent buys data through an MCP server. Each purchase is a standard x402 payment in USDC, priced in dollars by the Reflector oracle and checked by the contract." |
| 0:50 | Terminal: step 3; open the failed transaction | "A second report would break the monthly budget. Even if the agent is hijacked and sends the payment anyway, it fails on chain." |
| 1:05 | Browser: request, "Set up passkey", "Approve once" | "The agent asks, with a reason. I approve this one payment with my fingerprint." |
| 1:25 | Terminal: steps 5 to 8 | "A vendor off the list is blocked. A key past its date is dead. Freeze stops an agent at once. And when the budget is simply too small, I raise it; what was spent still counts." |
| 1:45 | Browser: payments table | "Every payment, with the agent behind it and what covered it: the budget, with its dollar charge, or my approval. Read from the ledger, not from logs." |
| 1:55 | README table | "Every row is a real testnet transaction, and one command reruns them all." |

## Good to know

- Nothing was submitted anywhere and no accounts were created on any service. All on-chain
  activity used throwaway testnet keys funded by Friendbot; none of them are in the repo.
- Every demo run creates a new team. The agent key of the last run is in `.stipend/demo.json`,
  which is git-ignored.
- **The shared contracts pay rent.** `npm run deploy -- --keep-days 30` extends them with free
  testnet XLM. They were last extended on 2026-12-22 for 30 days, so run it again if judging runs past 2027-01-20. The demo also renews them when
  less than a day is left.
- If Stellar testnet is reset before judging, `npm run demo -- --record` deploys the contracts
  again and rewrites the README table. Commit both changed files.
- If GitHub secret scanning reports a finding in an old commit, it is the public address of
  Circle's testnet USDC contract, not a credential.
- `internal/` holds these notes, the polish log and the bug-hunt log. The repo is already
  public, so they are visible now; see "Decide about `internal/`" above.

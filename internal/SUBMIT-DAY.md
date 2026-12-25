# After submission (all times IST)

**The BUIDL is submitted.** Hard deadline **Wednesday 2026-12-30 01:30 IST** (2026-12-29 20:00
UTC). DoraHacks lets you edit a submitted BUIDL until then, so the video link can still go in.

**Redeploy needed: no.** Rent was paid 60 days ahead on 2026-12-25; the shared contracts are live
until about 2027-02-23. Re-verified that day from a fresh clone: all tests pass, demo finished on
testnet in 2m 5s.

## Checklist

- [ ] By 2026-12-26 22:00: GitHub billing fixed, CI run by hand on `main`, green tick.
- [ ] By 2026-12-26 22:00: repo description and topics set (OWNER-TODO step 2).
- [ ] By 2026-12-27 22:00 (optional): video recorded, uploaded **unlisted**, plays in a private
  window, link pasted into the BUIDL's video field. Open the BUIDL page in a private window
  afterwards: repo link and one Stellar Expert link still open.
- [ ] 2026-12-29 20:00: last safe moment to edit the BUIDL or push to `main`.
- [ ] After the deadline: watch DoraHacks and email for the Winner tab, the Didit check and the
  W-8BEN request (14 days to reply). If asked for a payout address, give a fresh Stellar
  address you control; never send a secret key or seed phrase to anyone.

## Video script (about 90 seconds)

Setup: terminal on the left, browser on the right. Start `npm run demo -- --interactive` just
before recording; cut the minute of setup in editing or say "setup takes about a minute" over
it. Speak slowly; under 100 seconds is fine.

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | README top | "You would not give a new hire the bank login. You give them a card with a limit. Stipend does that for AI agents, on Stellar." |
| 0:12 | Terminal: run starting | "One command creates a team account on testnet, controlled by the lead's passkey, and gives an agent fifty cents a month and one approved vendor." |
| 0:25 | Terminal: step 2, open the paid call link | "The agent buys data through an MCP server. Each purchase is a real x402 payment in testnet USDC, priced in dollars by the Reflector oracle inside the contract." |
| 0:40 | Terminal: step 3, open the failed transaction | "The next purchase would break the budget. Even a hijacked agent that sends it anyway fails on chain, with the policy's error code." |
| 0:52 | Browser: "Set up passkey", then "Approve once" | "So the agent asks, with a reason, and I approve that one payment with my fingerprint." |
| 1:05 | Terminal: steps 5 to 8 | "A vendor off the list is blocked, an expired key is dead, freeze stops an agent at once, and raising a budget keeps what was spent." |
| 1:18 | Browser: payments table | "Every payment, which agent made it and what covered it, read from the ledger, not from logs. Every row in the README is a real testnet transaction. Thanks for watching." |

Do not show `.stipend/demo.json`, a terminal with secret keys, your email or any other tab.

## Commands

Node.js 22.12 or newer.

```bash
git clone https://github.com/Abhishek-B-R/hack-stellar-full-orbit.git stipend-check
```

```bash
cd stipend-check && npm install && npm test && npm run demo -- --exit
```

Rent, run inside `stipend-check` (uses a throwaway Friendbot key, nothing of yours):

```bash
npm run deploy -- --keep-days 60
```

## If something goes wrong

- **Demo fails at Friendbot or the DEX:** testnet is busy. Wait 15 minutes and run it again.
- **Contracts missing (testnet was reset):** this is the only case for a redeploy. In your own
  clone run `npm run demo -- --record`, commit `README.md` and `deployments/testnet.json`, push,
  and copy the new links from the README into the BUIDL description.
- **CI red with "billing" in the annotation:** the GitHub billing setting, not the code.
- **DoraHacks errors or is down:** retry after 30 minutes. Still down after 2026-12-29 18:00
  IST: message the organizers on the hackathon's community channel with the repo link and a
  timestamped screenshot, before the deadline.
- **A DoraHacks rule differs from these notes:** the DoraHacks page wins. Fix only what the
  rule needs, before 2026-12-29 20:00 IST.

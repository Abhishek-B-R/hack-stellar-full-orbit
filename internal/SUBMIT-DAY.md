# Submit day: Monday 2026-12-28 (all times IST)

Hard deadline **Wednesday 2026-12-30 01:30 IST** (2026-12-29 20:00 UTC). This plan submits about
30 hours early.

**Redeploy needed: no.** The shared contracts are live with rent until about 2027-01-21; step
19:00 only pays more rent ahead. Redeploy only if testnet was reset (see the end).

Last verified 2026-12-25 from a fresh clone: all tests pass, demo finished on testnet in 2m 5s.

## Before the day

- [ ] By 2026-12-25 22:00: GitHub billing fixed, CI run by hand on `main`, green tick.
- [ ] By 2026-12-25 22:00: repo description and topics set (OWNER-TODO step 2).
- [ ] By 2026-12-26 22:00: passkey flow tried once on your own device (OWNER-TODO step 1).
- [ ] By 2026-12-27 22:00: optional video uploaded unlisted and plays in a private window.

## On the day

- [ ] **18:30** Open the DoraHacks Detail and Rules tabs. Deadline still 2026-12-29 20:00 UTC?
  Any rule on disclosing tools used? Note the form's character limits.
- [ ] **18:45** Dry run in a new folder (commands below). Done when tests pass and the demo
  prints "Finished in" with nine rows under "Audit trail of this run".
- [ ] **19:00** Pay rent 60 days ahead (command below). Done when it prints the contract list.
- [ ] **19:10** On github.com: README renders, Stellar Expert links open, green tick on `main`.
- [ ] **19:20** Optional: delete `internal/` (OWNER-TODO, "Decide about `internal/`"). Copy
  this file and `SUBMISSION.md` to your machine first. Wait for the green tick again.
- [ ] **19:30** Create the BUIDL. Fill every field from `internal/SUBMISSION.md`; if a box is
  smaller than the text, use the fallback given there.
- [ ] **19:50** Submit. Open the BUIDL page in a private window: repo link and a Stellar Expert
  link both open.
- [ ] **20:00** Screenshot the submitted page and keep it.
- [ ] After that: no pushes to `main` unless something is broken.
- [ ] **2026-12-29 20:00** Last safe moment to change the BUIDL or the repo.
- [ ] **2026-12-30 01:30** Hard deadline.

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

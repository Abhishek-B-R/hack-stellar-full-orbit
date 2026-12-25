# Submit day: Monday 2026-12-28

Hard deadline **Wednesday 2026-12-30 01:30 IST** (2026-12-29 20:00 UTC). This plan submits about
30 hours early, so there is a full day left if something goes wrong. All times are IST.

Before the day: GitHub billing fixed and CI green (OWNER-TODO, 2026-12-25 change 2), passkey
flow tried on your own device, video uploaded unlisted if you made one.

Last checked 2026-12-25: rules unchanged, every local check passes, and the demo finished on
testnet in 2m 4s. CI was still not running then (billing).

| IST | Step | Done when |
| --- | --- | --- |
| 18:30 | Open the DoraHacks page for "Stellar Hacks: Full Orbit" in your browser. Read the Detail and Rules tabs. Check: deadline still 2026-12-29 20:00 UTC; the SDF employee and judge exclusion; any rule on disclosing tools used; the BUIDL form fields. | Nothing differs from OWNER-TODO, or you have noted what does. |
| 18:45 | Dry run from a fresh clone in a new folder (commands below). | Tests pass and the demo ends with "Finished in" and nine rows under "Audit trail of this run". |
| 19:00 | Pay storage rent ahead for judging (command below). | It prints the contract list. Rent is cheap now, under 1 XLM of free testnet XLM. |
| 19:10 | On github.com: README renders (diagram, two screenshots, Stellar Expert links open); the latest commit on `main` has a green tick; description and topics set (OWNER-TODO step 2). | All three true. |
| 19:20 | Recommended: delete `internal/` (OWNER-TODO, "Decide about `internal/`"); it holds our own judge-style scores. Keep a copy of this file first. Wait for CI to go green again. | Green tick on the new commit. |
| 19:30 | Create the BUIDL on DoraHacks. Paste name, tagline and description from OWNER-TODO step 3. Repo link: `https://github.com/Abhishek-B-R/hack-stellar-full-orbit`. Paste the "Proof on testnet" table from the README. Add the video link if you have one. Pick the Full Orbit hackathon. | The form saves without errors. |
| 19:50 | Submit. Open the public BUIDL page while logged out (a private window). | The page shows the repo link and at least one Stellar Expert transaction link that opens. |
| 20:00 | Screenshot the submitted BUIDL page and keep it. | Saved. |
| After | Do not push to `main` again unless something is broken. | |
| 2026-12-29 20:00 | Last safe moment to change the BUIDL or the repo. | |
| 2026-12-30 01:30 | Hard deadline. | |

## Commands

Dry run (Node.js 22.12 or newer):

```bash
git clone https://github.com/Abhishek-B-R/hack-stellar-full-orbit.git stipend-check
```

```bash
cd stipend-check && npm install && npm test && npm run demo -- --exit
```

Rent for the shared contracts, 60 days ahead (only extends what exists; uses a throwaway
Friendbot key, nothing of yours):

```bash
npm run deploy -- --keep-days 60
```

## If something goes wrong

- **Demo fails at Friendbot or the DEX:** testnet is busy. Wait 15 minutes and run it again. It
  passed on 2026-12-25 in 2m 4s.
- **Contracts missing (testnet was reset):** run `npm run demo -- --record` in your own clone of
  the repo, then commit `README.md` and `deployments/testnet.json` and push. The table then
  holds the new transactions. Paste the new table into the BUIDL.
- **CI red with "billing" in the annotation:** the GitHub billing setting again, not the code.
- **DoraHacks form errors or the site is down:** try again after 30 minutes. If it is still down
  after 2026-12-29 18:00 IST, contact the organizers on the hackathon page's community channel
  with your repo link and a timestamped screenshot, before the deadline.
- **A rule on the DoraHacks page differs from OWNER-TODO:** the DoraHacks page wins. Fix only
  what the rule needs, before 2026-12-29 20:00 IST.

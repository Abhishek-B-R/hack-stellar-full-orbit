# Owner to-do

**Deadline: 2026-12-30 01:30 IST** (2026-12-29 20:00 UTC). The DoraHacks countdown is the
official clock. Late submissions are not accepted.

## Post-submission check, 2026-12-25 (the BUIDL is submitted)

**Rules, as far as anyone outside DoraHacks can read them.** DoraHacks still refuses automated
reads (HTTP 405 on Detail, Rules and BUIDL tabs), so this comes from the Lumen Loop listing, the
DevGrants Daily listing and DoraHacks' own guides for other events. Open the Detail and Rules
tabs yourself once to confirm the lines marked "not published".

| Question | Answer | Source |
| --- | --- | --- |
| Deadline | 2026-12-29 20:00 UTC = **2026-12-30 01:30 IST**. Unchanged. | Lumen Loop, DevGrants Daily |
| Judging dates, winner announcement | **Not published** anywhere readable. Earlier Stellar Hacks events posted winners on a "Winner" tab of the DoraHacks page. | none |
| Video | Optional. No length limit found. | DevGrants Daily, news write-up |
| Demo day or live pitch | **None mentioned.** Judges build and run the repo themselves. | Lumen Loop |
| KYC | Winners only: ID and selfie check through **Didit**. | DevGrants Daily |
| Tax form | Winners only: **W-8BEN** (you are not a US person) within **14 days** of winning. | DevGrants Daily |
| Payout | In XLM at the market rate on the payment day. **No wallet address is asked for at submission**; expect DoraHacks or SDF to ask for one after the Didit check. Give a fresh Stellar address you control, never a seed or secret key. | DevGrants Daily |
| Edits after submitting | DoraHacks lets you **keep editing a submitted BUIDL until the deadline** (Profile, Overview, BUIDLs, then edit). Answers to the organizer's extra questions cannot be changed. Stated in DoraHacks guides for other events, not on this event's readable pages. | DoraHacks submission guides |
| AI tool disclosure | No rule found. | none |

**What a judge sees today (checked from a fresh clone of `main`, commit `93fc021`):**

- Repo public, README renders with the diagram, both screenshots and the proof table.
- `npm ci`, 153 TypeScript tests, typecheck, format, 44 Rust tests, `cargo fmt --check` and
  clippy with `-D warnings`: all pass.
- `npm run demo -- --exit` on live testnet: **finished in 2m 5s**, nine steps, error codes 7, 5
  and 3002 as expected.
- All 14 README transactions exist on Horizon with the stated outcome and fee; every link in the
  README returns HTTP 200 without a login.
- **Rent paid 60 days ahead today** with a throwaway Friendbot key: the shared contracts and
  their code are live until about **2027-02-23**, the README's team account until about
  2027-02-22. No redeploy needed, no file changed.
- No secret keys in any tracked file or in the history, no em or en dashes, every commit by
  "Abhishek B R".
- Still visible to judges: the **red CI cross** from 22 December (billing), the description
  saying "x402 style" with no topics (GitHub refused a settings change from here, so only you can
  set it), and this `internal/` folder.

**Your next steps:**

1. **By 2026-12-26 22:00 IST:** fix GitHub billing, then Actions, CI, "Run workflow" on `main`.
   Set the description and topics (step 2 below).
2. **By 2026-12-27 22:00 IST (optional):** record the 90-second video from the script in
   `internal/SUBMIT-DAY.md`, upload it unlisted, then edit the BUIDL and paste the link.
3. **2026-12-29 20:00 IST:** last safe moment to edit the BUIDL or push. Hard deadline
   2026-12-30 01:30 IST.
4. **After the deadline:** watch your DoraHacks inbox and email for the Winner tab, the Didit
   link and the W-8BEN request; reply within 14 days.

## Changes found on 2026-12-25 (final readiness pass, later the same day)

1. **No rule change.** Re-checked on Lumen Loop, DevGrants Daily (last checked against the
   organizer's page on 24 December) and a web search: closes 2026-12-29 20:00 UTC
   (2026-12-30 01:30 IST); judged on working product 30, innovation 25, market fit 25, code
   quality 20; video optional; no rule found on disclosing tools used. DoraHacks itself still
   refuses automated reads (HTTP 405), so its Rules tab and the form's character limits remain
   your 18:30 check on submit day.
2. **The submission text now lives in `internal/SUBMISSION.md`**, one block per form field, with
   character counts, the testnet links written out, and shorter fallbacks in case a box is
   smaller. Step 3 below points there instead of keeping a second copy.
3. **No redeploy is needed.** The shared contracts and their code have 27.4 days of rent left
   (until about 2027-01-21). Submit day pays 60 more days ahead with free testnet XLM.
4. **Verified today from a fresh clone of `main` on GitHub:** `npm ci`, 153 TypeScript tests,
   typecheck, format, 44 Rust tests, `cargo fmt --check`, clippy with `-D warnings`, and
   `npm run demo -- --exit` on live testnet: **2m 5s**, nine steps, error codes 7, 5 and 3002.
   All 14 transactions linked in the README exist on Horizon with the stated outcome and fees;
   every Stellar Expert and GitHub link opens without a login. No secret keys, private files,
   em or en dashes in any tracked file or in the history.
5. **Still yours:** CI (billing, still red since 22 December), repository description and topics,
   the passkey try on your own device, the optional video.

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

Keep `internal/SUBMIT-DAY.md` and `internal/SUBMISSION.md` somewhere on your own machine first.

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
| 2026-12-27 22:00 | Record the 90-second video (script in `internal/SUBMIT-DAY.md`), upload it unlisted, edit the BUIDL to add the link. Optional, but it helps judges who do not run the demo. |
| Done | Submitted on DoraHacks. |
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

- Create the BUIDL for "Stellar Hacks: Full Orbit" and fill each field from
  `internal/SUBMISSION.md` (name, tagline, repository, video, description with the testnet links).
- Check that the submitted page shows the testnet transaction links and that they open.

### 4. Video

The script is in `internal/SUBMIT-DAY.md` (90 seconds, replaces the older two-minute table).

## Good to know

- Nothing was submitted anywhere and no accounts were created on any service. All on-chain
  activity used throwaway testnet keys funded by Friendbot; none of them are in the repo.
- Every demo run creates a new team. The agent key of the last run is in `.stipend/demo.json`,
  which is git-ignored.
- **The shared contracts pay rent.** `npm run deploy -- --keep-days 30` extends them with free
  testnet XLM. They were last extended on 2026-12-25 for 60 days (live until about 2027-02-23), so run it again if judging runs past 2027-02-20. The demo also renews them when
  less than a day is left.
- If Stellar testnet is reset before judging, `npm run demo -- --record` deploys the contracts
  again and rewrites the README table. Commit both changed files.
- If GitHub secret scanning reports a finding in an old commit, it is the public address of
  Circle's testnet USDC contract, not a credential.
- `internal/` holds these notes, the polish log and the bug-hunt log. The repo is already
  public, so they are visible now; see "Decide about `internal/`" above.

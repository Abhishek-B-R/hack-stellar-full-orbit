# Bug hunt log

## 2026-12-24: ten rounds after the second polish pass

Each round picked one area, read the code, tried the failure case and fixed what was wrong.

| # | Area | What was checked | Result |
| --- | --- | --- | --- |
| 1 | Fresh clone | `git clone` (twice: before and after the changes, the second straight from GitHub), `npm install`, `npm test`, `npm run typecheck`, `npm run format:check`, `cargo test`, then `npm run demo -- --exit` on live testnet, exactly as the README says | All pass both times. Demo finished in 1m 54s, then 2m 6s with the new step 8, with every expected error code (7, 5, 3002). README now says "two to four minutes". |
| 2 | Console budget tile | Sums of limits with an expired agent present | **Fixed.** The tile counted the expired contractor's $0.50 ("$0.61 of $1.50"). It now counts only agents whose key still works, and no longer prints the amount twice. |
| 3 | Payment attribution | Two payments in one transaction, both counters moved, approval amount differs from the transfer | Covered: each case is left as "not recorded" instead of guessed. Tests added for all three. |
| 4 | Payment attribution | Budget entry archived and restored inside the paying transaction | **Fixed.** The before-state then arrives as `Restored`, not `State`, and the route was lost. Test fails without the fix. |
| 5 | Passkey setup | Prompt dismissed, device without ES256 | **Fixed.** The lead saw the browser's raw error text. Now: "dismissed or timed out, nothing was set up" and "this device cannot create a P-256 passkey, try a phone or a security key". |
| 6 | Edit budget, server | Per-call above monthly, zero, negative, bad address, lead rule 0, unknown rule, duplicate vendors | Refused with 400 or 404 before any passkey prompt; duplicates collapse. Pricing and period length are carried over from chain, never from the client. |
| 7 | Edit budget, UI | Failed save, cancel, two cards open, prefilled amounts | Form stays open with the error on failure and closes on success. Prefill showed "1" and "0.4"; **fixed** to "1.00" and "0.40". |
| 8 | Edit budget on chain | Raise the limit mid-period and pay again | Ran in three testnet runs: `set_params` signed by the lead passkey through the console API, and the brief refused in step 3 then paid from the budget. (In the interactive run a browser passkey signed the approval; the raise is always signed by the scripted lead.) Spent amount kept ($0.6068 of $1.00). |
| 9 | Seller input | x402 requirements naming another asset or network | Wallet only accepts `exact` on the configured network; another asset is refused by the policy anyway because the agent's rule is scoped to the USDC contract. No change. |
| 10 | Secrets and hygiene | Secret seeds in tracked files, new fixture contents, em and en dashes | None found. The new fixture holds a public testnet transaction only. |

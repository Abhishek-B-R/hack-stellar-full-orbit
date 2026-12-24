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
| 8 | Edit budget on chain | Raise the limit mid-period and pay again | Ran in two testnet runs: `set_params` signed by the lead passkey through the console API, and the brief refused in step 3 then paid from the budget. (In the interactive run a browser passkey signed the approval; the raise is always signed by the scripted lead.) Spent amount kept ($0.6068 of $1.00). |
| 9 | Seller input | x402 requirements naming another asset or network | Wallet only accepts `exact` on the configured network; another asset is refused by the policy anyway because the agent's rule is scoped to the USDC contract. No change. |
| 10 | Secrets and hygiene | Secret seeds in tracked files, new fixture contents, em and en dashes | None found. The new fixture holds a public testnet transaction only. |

## 2026-12-24: five rounds in the final-readiness pass

| # | Area | What was checked | Result |
| --- | --- | --- | --- |
| 1 | Approval requests, replay | The same signed request sent twice at once | **Fixed.** Both passed the replay check before either was recorded, because the signature was only remembered after the ledger lookups. The inbox merged them into one request, so nothing was approved twice, but the replay rule ("a signed request is taken once") did not hold. The signature is now held while the request is checked and released if it is turned away. Test fails without the fix. |
| 2 | Agent wallet | Invoice amount, asset, network, timeout from the seller; redirects; the same URL paid twice at once; a server that names someone else's transaction | Covered already: the invoice may not exceed the advertised price, redirects are errors, a second payment for an unconfirmed URL is refused, and the receipt is only given for a transfer found on the ledger. No change. |
| 3 | MCP server, seller catalog | A catalog that is not in the expected shape (amount "a lot", tools not a list) | **Fixed.** The catalog was taken with a type cast, so a malformed one surfaced as a JavaScript TypeError. It is now checked with a schema and refused with a clear message before anything is signed. Test fails without the fix. |
| 4 | Approval inbox on disk | Crash between write and rename, a failed write, a crash during an approval | Covered: write to a temporary file then rename; memory rolled back when the write fails; an approval stopped before sending reopens, one with a transaction is looked up. No change. |
| 5 | Console, text from agents | Agent-chosen reason, resource and payee shown to the lead | Shown as text, never as HTML or a link. An unknown payee is labelled "an unknown vendor" with its address. No change. |

Also found while checking claims: the README's rent figures were true on 22 December and
stale by 24 December (testnet rent fell more than a hundred times). Replaced with both dates and
transaction links. And CI on GitHub has not run since 22 December because of a billing setting
on the owner's account; see OWNER-TODO.

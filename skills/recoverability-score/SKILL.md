---
name: recoverability-score
description: Rank accounts by how much money a freeze could still recover using server-side scoring and minimized counter-evidence signals. Use after tracing and before drafting any freeze request.
---
# Recoverability score

`expected_recoverable = still_traced x exp(-d / tau)`
- `still_traced`: rupees from this victim's payment still sitting in the account.
- `d`: minutes until a freeze can land (default 30, ask the officer if they know better).
- `tau`: how fast this account usually empties, from its own history when it has at least 2 hold samples, otherwise 120 minutes.

Steps
1. Call `verify_recoverability` with the consenting case's `origin_utrs` (and optional `freeze_delay_minutes`). (`get_account_profile` and sandbox scoring are retired.)
2. Inspect `counter_evidence` (`merchant_like` and `signals`) on each ranked row. Counter-evidence is not proof of innocence and never excludes an account from investigation, but must be reported to the officer.
3. Present a ranked table: account, bank, still traced, tau and how it was chosen (`account history` or `default`), expected recoverable, and any counter-evidence signals. Say plainly that this is an estimate, not a promise.
4. Recommend the top account first unless counter-evidence indicates officer review is needed. Money in a cash-out point cannot be frozen. Do not list it as a target.

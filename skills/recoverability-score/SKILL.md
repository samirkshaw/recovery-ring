---
name: recoverability-score
description: Rank accounts by how much money a freeze could still recover, and show the working. Use after a trail is verified and before drafting any freeze request.
---
# Recoverability score

`expected_recoverable = still_traced x exp(-d / tau)`
- `still_traced`: rupees from this victim's payment still sitting in the account.
- `d`: minutes until a freeze can land (default 30, ask the officer if they know better).
- `tau`: how fast this account usually empties, from its own hold times. Needs at least 2 hold samples, otherwise 120 minutes.

Steps
1. `get_account_profile` for each candidate account (hold-time history, no balances).
2. Compute the score in the sandbox for each account.
3. Call `verify_recoverability` with the case's transaction IDs. Your ranking must match. Say so.
4. Present a ranked table: account, bank, still traced, tau and how it was chosen (history or default), expected recoverable. Say plainly that this is an estimate, not a promise.
5. Recommend the top account first. Money in a cash-out point cannot be frozen. Do not list it as a target.

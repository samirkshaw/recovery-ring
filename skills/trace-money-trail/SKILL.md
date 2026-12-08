---
name: trace-money-trail
description: Follow one victim payment through the bank ledger with FIFO accounting and check the result against the server. Use after a case has a verified first transaction ID and trace consent.
---
# Trace the money trail

Opening balances are unknown, so an account's outflow is matched to inflows first-in, first-out. An outflow larger than the observed inflows is treated as older money we cannot see.

Steps
1. `find_transaction` on the first payment to confirm it exists and matches the victim's amount.
2. Collect transactions: `get_account_transactions` for the receiving account, then for every account the money moved on to, until you reach cash-out points (`CASHOUT:`) or accounts with no outflow. Save them to `tx.json` in the sandbox as a list of `{id,time,from,to,amount}`.
3. In the sandbox run `python fifo_trace.py <origin_utr> tx.json` (file next to this skill). It needs no packages.
4. Call `trace_funds` for the same transaction ID and compare. The account-by-account remaining amounts and the cash-out total must match.
5. If they match, `record_trail` with `verified: true`. If they differ, say so, show both numbers, and record with `verified: false`.

Never state a balance. Say "from this payment, Rs X is still traced to account Y". Anything the transactions do not show is Unknown.

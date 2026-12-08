---
name: trace-money-trail
description: Follow one victim payment through the bank ledger using authoritative server-side FIFO accounting. Use after a case has a verified first transaction ID and active trace consent.
---
# Trace the money trail

Opening balances are unknown, so an account's outflow is matched to inflows first-in, first-out. An outflow larger than the observed inflows is treated as older money we cannot see.

Steps
1. `find_transaction` with `{ case_id, utr }` on the first payment to confirm it exists and matches the victim's amount.
2. Call `trace_funds` with `{ origin_utr }` for the same transaction ID. The server computes the authoritative FIFO trail under current trace consent and returns every hop, remaining amounts, and cash-out total. (Downstream multi-hop `get_account_transactions` collection and local `fifo_trace.py` reconstruction are retired.)
3. Call `verify_recoverability` with `{ origin_utrs: [origin_utr] }`.
4. Call `record_trail` with `{ case_id, trail, scores, verified: true }` using the server-returned `trace_funds` and `verify_recoverability` results.

Never state a balance. Say "from this payment, Rs X is still traced to account Y". Anything the transactions do not show is Unknown.
